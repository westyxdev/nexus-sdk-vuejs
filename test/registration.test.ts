import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  type App,
  type ObjectPlugin,
  createApp,
  defineComponent,
  h,
  inject,
  nextTick,
  onUnmounted,
} from 'vue';
import {
  NEXUS_HANDLE,
  NexusClient,
  NexusClosedError,
  NexusInitError,
  type NexusHandle,
  createNexusPlugin,
  provideNexus,
  useFlag,
} from '../src/index';
import { type FetchMock, installFetch, jsonResponse, syncBody, testConfig } from './support';

type AppWithOnUnmount = Omit<App, 'onUnmount'> & {
  onUnmount?: ((cb: () => void) => void) | undefined;
};

const hasNativeOnUnmount = typeof (createApp({}) as AppWithOnUnmount).onUnmount === 'function';

let mock: FetchMock | undefined;
const live: App[] = [];

afterEach(() => {
  for (const app of live.splice(0)) app.unmount();
  mock?.restore();
  mock = undefined;
  vi.restoreAllMocks();
});

/** Holds every `/v1/sync` (and the dev-session read) until the test releases it. */
function holdSync(): { release: () => void } {
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  mock = installFetch(async (url) => {
    if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
    await gate;
    return jsonResponse(syncBody());
  });
  return { release: open };
}

function handleOf(app: App): NexusHandle {
  const handle = app.runWithContext(() => inject(NEXUS_HANDLE));
  if (!handle) throw new Error('no handle provided');
  return handle;
}

function mountFlag(app: App): HTMLElement {
  const host = document.createElement('div');
  app.mount(host);
  return host;
}

function flagApp(): App {
  return createApp(
    defineComponent({
      setup() {
        const flag = useFlag('banner.enabled');
        return () => h('span', String(flag.value));
      },
    }),
  );
}

/** Runs a test body once on the native unmount hook (3.5) and once on the 3.4 fallback. */
function onBothHooks(name: string, body: (prepare: (app: App) => App) => Promise<void>): void {
  // The body asserts; `hasAssertions` makes a body that forgot to fail instead of passing silently.
  it.skipIf(!hasNativeOnUnmount)(`${name} (app.onUnmount)`, async () => {
    expect.hasAssertions();
    await body((app) => app);
  });
  it(`${name} (app.unmount fallback)`, async () => {
    expect.hasAssertions();
    await body((app) => {
      (app as AppWithOnUnmount).onUnmount = undefined;
      return app;
    });
  });
}

describe('unmount before the bootstrap ends', () => {
  onBothHooks('provideNexus aborts the sync and adopts no client', async (prepare) => {
    holdSync();
    const app = prepare(flagApp());
    const pending = provideNexus(app, testConfig);
    const handle = handleOf(app);
    mountFlag(app);
    await vi.waitFor(() => {
      expect(mock?.syncCalls).toHaveLength(1);
    });

    app.unmount();

    await expect(pending).rejects.toBeInstanceOf(NexusClosedError);
    const sync = mock?.syncCalls[0];
    expect(sync?.init?.signal?.aborted).toBe(true);
    expect(mock?.streamCalls).toHaveLength(0);
    expect(handle.client.value).toBeNull();
  });

  onBothHooks('createNexusPlugin aborts the sync and reports no error', async (prepare) => {
    holdSync();
    const app = prepare(flagApp());
    app.use(createNexusPlugin(testConfig));
    const handle = handleOf(app);
    mountFlag(app);
    await vi.waitFor(() => {
      expect(mock?.syncCalls).toHaveLength(1);
    });

    app.unmount();
    await nextTick();
    await Promise.resolve();

    expect(mock?.syncCalls[0]?.init?.signal?.aborted).toBe(true);
    expect(mock?.streamCalls).toHaveLength(0);
    expect(handle.client.value).toBeNull();
    expect(handle.error.value).toBeNull();
  });

  it('the developer-session fetch is aborted too', async () => {
    holdSync();
    const app = flagApp();
    const pending = provideNexus(app, {});
    mountFlag(app);
    await vi.waitFor(() => {
      expect(mock?.calls).toHaveLength(1);
    });
    app.unmount();

    await expect(pending).rejects.toBeInstanceOf(NexusClosedError);
    const session = mock?.calls.find((c) => c.url.includes('/__westyx/session'));
    expect(session?.init?.signal?.aborted).toBe(true);
    expect(mock?.syncCalls).toHaveLength(0);
  });

  it('a client that lands after the unmount is closed and never adopted', async () => {
    mock = installFetch((url) =>
      url.endsWith('/v1/stream') ? jsonResponse({}, 503) : jsonResponse(syncBody()),
    );
    const late = await NexusClient.create(testConfig);
    let land: () => void = () => undefined;
    const landed = new Promise<void>((resolve) => {
      land = resolve;
    });
    vi.spyOn(NexusClient, 'create').mockImplementation(async () => {
      await landed;
      return late;
    });
    const app = flagApp();
    const pending = provideNexus(app, testConfig);
    const handle = handleOf(app);
    mountFlag(app);

    app.unmount();
    land();

    await expect(pending).rejects.toBeInstanceOf(NexusClosedError);
    expect(late.isClosed).toBe(true);
    expect(handle.client.value).toBeNull();
    expect(mock.streamCalls).toHaveLength(0);
  });
});

describe('an unmount before the first mount', () => {
  onBothHooks(
    'is a no-op in Vue, so the bootstrap completes for the later mount',
    async (prepare) => {
      mock = installFetch((url) =>
        url.endsWith('/v1/stream') ? jsonResponse({}, 503) : jsonResponse(syncBody()),
      );
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const app = prepare(flagApp());
      const pending = provideNexus(app, testConfig);

      app.unmount();
      const client = await pending;
      const host = mountFlag(app);

      expect(client.isClosed).toBe(false);
      expect(host.textContent).toBe('true');
      app.unmount();
      expect(client.isClosed).toBe(true);
    },
  );
});

describe('registration', () => {
  it('a failed provideNexus can be retried on the same application', async () => {
    let attempt = 0;
    mock = installFetch((url) => {
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      attempt += 1;
      return attempt === 1 ? jsonResponse({ error: 'boom' }, 500) : jsonResponse(syncBody());
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const app = flagApp();
    live.push(app);

    await expect(provideNexus(app, testConfig)).rejects.toBeInstanceOf(NexusInitError);
    const first = handleOf(app);
    const client = await provideNexus(app, testConfig);

    expect(handleOf(app)).toBe(first);
    expect(first.client.value).toBe(client);
    expect(warn.mock.calls.filter(([m]) => String(m).includes('already provides'))).toHaveLength(0);
  });

  it('still refuses a second live registration', async () => {
    mock = installFetch((url) =>
      url.endsWith('/v1/stream') ? jsonResponse({}, 503) : jsonResponse(syncBody()),
    );
    const app = flagApp();
    live.push(app);
    await provideNexus(app, testConfig);

    expect(() => app.use(createNexusPlugin(testConfig))).toThrow('already registered');
  });

  it('refuses a registration after the application unmounted', async () => {
    mock = installFetch((url) =>
      url.endsWith('/v1/stream') ? jsonResponse({}, 503) : jsonResponse(syncBody()),
    );
    const app = flagApp();
    await provideNexus(app, testConfig);
    mountFlag(app);
    app.unmount();

    await expect(provideNexus(app, testConfig)).rejects.toBeInstanceOf(NexusClosedError);
  });

  it('the public handle is read-only', async () => {
    mock = installFetch((url) =>
      url.endsWith('/v1/stream') ? jsonResponse({}, 503) : jsonResponse(syncBody()),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const app = flagApp();
    live.push(app);
    const client = await provideNexus(app, testConfig);
    const handle = handleOf(app);
    const before = handle.version.value;

    (handle.version as { value: number }).value = Number.NaN;
    (handle.client as { value: unknown }).value = null;

    expect(handle.version.value).toBe(before);
    expect(handle.client.value).toBe(client);
    expect(warn).toHaveBeenCalled();
    await client.sync();
    expect(handle.version.value).toBeGreaterThan(before);
  });

  onBothHooks('a failing teardown does not stop Vue from unmounting', async (prepare) => {
    mock = installFetch((url) =>
      url.endsWith('/v1/stream') ? jsonResponse({}, 503) : jsonResponse(syncBody()),
    );
    const unmounted = vi.fn();
    const app = prepare(
      createApp(
        defineComponent({
          setup() {
            onUnmounted(unmounted);
            return () => h('span');
          },
        }),
      ),
    );
    const client = await provideNexus(app, testConfig);
    mountFlag(app);
    vi.spyOn(client, 'close').mockImplementation(() => {
      throw new Error('close failed');
    });

    app.unmount();

    expect(unmounted).toHaveBeenCalledOnce();
  });

  it('createNexusPlugin returns an ObjectPlugin', () => {
    expectTypeOf(createNexusPlugin(testConfig)).toEqualTypeOf<ObjectPlugin>();
    expect(typeof createNexusPlugin(testConfig).install).toBe('function');
  });

  it('the plugin carries a non-Error rejection as an Error', async () => {
    vi.spyOn(NexusClient, 'create').mockRejectedValue('offline');
    const app = flagApp();
    app.use(createNexusPlugin(testConfig));
    const handle = handleOf(app);

    await vi.waitFor(() => {
      expect(handle.error.value).toBeInstanceOf(Error);
    });
    expect(handle.error.value?.message).toBe('offline');
  });
});
