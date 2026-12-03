import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, watch } from 'vue';
import { NexusConfigError } from '../src/core';
import {
  NexusDuplicateRegistrationError,
  NexusError,
  NexusNotInitializedError,
  createNexusPlugin,
  provideNexus,
  useConfig,
  useFlag,
  useNexus,
  useNexusBillingOverdue,
  useNexusClient,
  useNexusError,
  useNexusKind,
  useNexusReady,
  useNexusStreamStatus,
  useNexusSync,
  useNexusSyncedAt,
} from '../src/index';
import {
  type FetchMock,
  installFetch,
  jsonResponse,
  sleep,
  streamResponse,
  syncBody,
  testConfig,
} from './support';

let mock: FetchMock | undefined;
const apps: { unmount(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) {
    try {
      app.unmount();
    } catch {
      // Already unmounted by the test.
    }
  }
  mock?.restore();
  mock = undefined;
});

function respondSyncOnly(handler: (url: string) => Response | Promise<Response>): FetchMock {
  return installFetch((url) => {
    if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
    return handler(url);
  });
}

/** Mounts a component and tracks the app so it is always torn down. */
function mount(setup: () => () => unknown): {
  app: ReturnType<typeof createApp>;
  host: HTMLElement;
} {
  const app = createApp(defineComponent({ setup }));
  const host = document.createElement('div');
  document.body.appendChild(host);
  apps.push(app);
  return { app, host };
}

// ── provideNexus ─────────────────────────────────────────────────────────────

describe('provideNexus', () => {
  it('populates the cache before the app renders', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    let seen: boolean | undefined;
    const { app, host } = mount(() => {
      const flag = useFlag('banner.enabled');
      return () => {
        seen = flag.value;
        return h('span', String(flag.value));
      };
    });

    await provideNexus(app, testConfig);
    app.mount(host);

    expect(seen).toBe(true);
  });

  it('reads a config value reactively', async () => {
    let call = 0;
    mock = respondSyncOnly(() => {
      call += 1;
      return jsonResponse(
        syncBody({
          configs: { 'api.url': { value: `https://api-${call}.example.com`, source: 's' } },
        }),
      );
    });

    const { app, host } = mount(() => {
      const url = useConfig<string>('api.url');
      const sync = useNexusSync();
      return () => h('button', { onClick: () => void sync() }, url.value ?? 'none');
    });

    const client = await provideNexus(app, testConfig);
    app.mount(host);
    expect(host.textContent).toBe('https://api-1.example.com');

    await client.sync();
    await nextTick();
    expect(host.textContent).toBe('https://api-2.example.com');
  });

  /**
   * The application owns the client, so tearing the application down releases
   * everything it holds - the retry timer of a failed sync included.
   */
  it('issues no request after app.unmount(), including a scheduled retry', async () => {
    let syncCalls = 0;
    mock = respondSyncOnly(() => {
      syncCalls += 1;
      return syncCalls === 1 ? jsonResponse(syncBody()) : jsonResponse({}, 503);
    });

    const { app, host } = mount(() => () => h('span', 'x'));
    const client = await provideNexus(app, testConfig);
    app.mount(host);

    await client.sync().catch(() => undefined);
    app.unmount();

    const before = mock.calls.length;
    await sleep(1500);
    expect(mock.calls).toHaveLength(before);
  });

  it('rejects an invalid option instead of coercing it', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));
    const { app } = mount(() => () => h('span'));

    await expect(
      provideNexus(app, { ...testConfig, sseReconnectCooldown: [] }),
    ).rejects.toBeInstanceOf(NexusConfigError);
  });
});

// ── createNexusPlugin ────────────────────────────────────────────────────────

/**
 * The handle is provided during `install()`, before anything mounts: a component
 * already in the tree cannot see a value provided later.
 */
describe('createNexusPlugin', () => {
  it('makes the client reachable from a component once it is ready', async () => {
    mock = respondSyncOnly(async () => {
      await sleep(20);
      return jsonResponse(syncBody());
    });

    const states: string[] = [];
    const { app, host } = mount(() => {
      const ready = useNexusReady();
      const flag = useFlag('banner.enabled');
      return () => {
        states.push(`${String(ready.value)}:${String(flag.value)}`);
        return h('span', `${String(ready.value)}:${String(flag.value)}`);
      };
    });

    app.use(createNexusPlugin(testConfig));
    app.mount(host);

    // Renders immediately with the default rather than throwing.
    expect(host.textContent).toBe('false:false');

    await sleep(80);
    await nextTick();
    expect(host.textContent).toBe('true:true');
  });

  it('useNexus() resolves once the client is ready', async () => {
    mock = respondSyncOnly(async () => {
      await sleep(20);
      return jsonResponse(syncBody());
    });

    let resolved: unknown;
    const { app, host } = mount(() => {
      const ready = useNexusReady();
      return () => {
        if (ready.value) resolved = useNexus();
        return h('span', String(ready.value));
      };
    });

    app.use(createNexusPlugin(testConfig));
    app.mount(host);
    await sleep(80);
    await nextTick();

    expect(resolved).toBeDefined();
  });

  it('closes the client when the application unmounts', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const { app, host } = mount(() => () => h('span', 'x'));
    app.use(createNexusPlugin(testConfig));
    app.mount(host);
    await sleep(40);

    app.unmount();
    const before = mock.calls.length;
    await sleep(600);
    expect(mock.calls).toHaveLength(before);
  });
});

// ── Composable scope ─────────────────────────────────────────────────────────

/**
 * Composables register no listener of their own, so there is nothing to release
 * and nothing to leak when they are called where Vue has no component instance
 * to attach a lifecycle hook to: a store, module scope, or after the first
 * `await` in an async `setup()`. The previous implementation called
 * `onUnmounted` unconditionally, which warned and then leaked one listener per
 * such call for the life of the page.
 */
describe('composables outside a component instance', () => {
  it('leak no listener and emit no Vue warning', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const warnings: string[] = [];
    const realWarn = console.warn;
    console.warn = (...args: unknown[]): void => {
      warnings.push(args.map((a) => String(a)).join(' '));
    };

    const { app, host } = mount(() => () => h('span', 'x'));
    const client = await provideNexus(app, testConfig);
    app.mount(host);

    const listeners = (client as unknown as { listeners: Set<unknown> }).listeners;
    const before = listeners.size;

    // Called outside any component setup, the way a Pinia store would.
    app.runWithContext(() => {
      for (let i = 0; i < 25; i += 1) {
        const flag = useFlag('banner.enabled');
        expect(flag.value).toBe(true);
      }
    });

    console.warn = realWarn;
    expect(listeners.size).toBe(before);
    expect(warnings.filter((w) => w.includes('onUnmounted'))).toEqual([]);
  });

  it('registers exactly one listener per client, whatever the component count', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const Child = defineComponent({
      setup() {
        useFlag('banner.enabled');
        useConfig('api.url');
        useNexusStreamStatus();
        return () => h('span', 'child');
      },
    });
    const app = createApp(
      defineComponent({
        setup: () => () =>
          h(
            'div',
            Array.from({ length: 10 }, () => h(Child)),
          ),
      }),
    );
    apps.push(app);

    const client = await provideNexus(app, testConfig);
    const host = document.createElement('div');
    document.body.appendChild(host);
    app.mount(host);

    const listeners = (client as unknown as { listeners: Set<unknown> }).listeners;
    expect(listeners.size).toBe(1);
  });
});

// ── State that changes without a snapshot ────────────────────────────────────

describe('state that changes without a new snapshot', () => {
  it('useNexusStreamStatus updates when the stream connects', async () => {
    mock = installFetch((url) => {
      if (url.endsWith('/v1/stream')) return streamResponse([': keepalive\n\n']);
      return jsonResponse(syncBody());
    });

    const { app, host } = mount(() => {
      const stream = useNexusStreamStatus();
      return () => h('span', stream.value.connected ? 'live' : stream.value.state);
    });

    await provideNexus(app, testConfig);
    app.mount(host);

    await vi.waitFor(async () => {
      await nextTick();
      expect(host.textContent).toBe('live');
    });
  });

  it('useNexusBillingOverdue updates when the server answers 402', async () => {
    let call = 0;
    mock = respondSyncOnly(() => {
      call += 1;
      return call === 1 ? jsonResponse(syncBody()) : jsonResponse({}, 402);
    });

    const { app, host } = mount(() => {
      const overdue = useNexusBillingOverdue();
      return () => h('span', overdue.value ? 'overdue' : 'current');
    });

    const client = await provideNexus(app, testConfig);
    app.mount(host);
    expect(host.textContent).toBe('current');

    await client.sync().catch(() => undefined);
    await nextTick();
    expect(host.textContent).toBe('overdue');
  });
});

// ── Freshening ───────────────────────────────────────────────────────────────

// ── Value identity ───────────────────────────────────────────────────────────

describe('value identity', () => {
  it('holds an object-valued config across a sync that changed nothing', async () => {
    mock = respondSyncOnly(() =>
      jsonResponse(
        syncBody({
          configs: { 'ui.theme': { value: { dark: true, accent: 'blue' }, source: 's' } },
        }),
      ),
    );

    let theme: ReturnType<typeof useConfig<{ dark: boolean }>> | undefined;
    const { app, host } = mount(() => {
      theme = useConfig<{ dark: boolean }>('ui.theme');
      return () => h('span', String(theme?.value?.dark));
    });

    const client = await provideNexus(app, testConfig);
    app.mount(host);
    const first = theme?.value;

    await client.sync();
    await nextTick();

    expect(theme?.value).toBe(first);
  });

  it('holds the stream status and the sync timestamp while they are unchanged', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    let statusChanges = 0;
    let syncedAtChanges = 0;
    const { app, host } = mount(() => {
      const status = useNexusStreamStatus();
      const syncedAt = useNexusSyncedAt();
      watch(status, () => {
        statusChanges += 1;
      });
      watch(syncedAt, () => {
        syncedAtChanges += 1;
      });
      return () =>
        h('span', `${String(status.value.connected)}:${String(syncedAt.value !== null)}`);
    });

    const client = await provideNexus(app, testConfig);
    app.mount(host);
    statusChanges = 0;
    syncedAtChanges = 0;

    // A stream state transition notifies without replacing the snapshot, so the
    // timestamp must not report a change - and it is constructed per read.
    client.connectStream();
    await sleep(30);
    await nextTick();

    expect(syncedAtChanges).toBe(0);
    // The stream did change state, so the status is allowed to have changed - but
    // only once per real transition, not once per re-evaluation.
    expect(statusChanges).toBeLessThanOrEqual(2);
  });
});

// ── Registration ─────────────────────────────────────────────────────────────

describe('registration', () => {
  it('refuses a second registration on the same application', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const { app } = mount(() => () => h('span'));
    await provideNexus(app, testConfig);

    let syncErr: unknown;
    try {
      app.use(createNexusPlugin(testConfig));
    } catch (err: unknown) {
      syncErr = err;
    }
    expect(syncErr).toBeInstanceOf(NexusError);
    expect(syncErr).toBeInstanceOf(NexusDuplicateRegistrationError);
    expect((syncErr as Error).message).toMatch(/already registered/);

    const asyncErr: unknown = await provideNexus(app, testConfig).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(asyncErr).toBeInstanceOf(NexusError);
    expect(asyncErr).toBeInstanceOf(NexusDuplicateRegistrationError);
    expect((asyncErr as Error).message).toMatch(/already registered/);
    expect(mock.syncCalls).toHaveLength(1);
  });

  it('names the cause when a composable runs outside an injection context', () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    let caught: unknown;
    try {
      useFlag('banner.enabled');
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NexusError);
    expect(caught).toBeInstanceOf(NexusNotInitializedError);
    expect((caught as Error).message).toMatch(/outside an injection context/);
  });

  it('reports an unregistered application separately', () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const app = createApp(defineComponent({ setup: () => () => h('span') }));
    let caught: unknown;
    try {
      app.runWithContext(() => useFlag('banner.enabled'));
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NexusError);
    expect(caught).toBeInstanceOf(NexusNotInitializedError);
    expect((caught as Error).message).toMatch(/is not registered/);
  });

  it('resolves through app.runWithContext, which is the documented escape hatch', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const { app } = mount(() => () => h('span'));
    await provideNexus(app, testConfig);

    expect(app.runWithContext(() => useFlag('banner.enabled').value)).toBe(true);
  });
});

// ── AB evaluation ────────────────────────────────────────────────────────────

// ── The plugin's failure path and the remaining composables ──────────────────

describe('plugin initialisation failure', () => {
  it('carries the error on the handle and reports not-ready', async () => {
    mock = respondSyncOnly(() => jsonResponse({}, 500));

    let ready: ReturnType<typeof useNexusReady> | undefined;
    let error: ReturnType<typeof useNexusError> | undefined;
    let client: ReturnType<typeof useNexusClient> | undefined;
    const { app, host } = mount(() => {
      ready = useNexusReady();
      error = useNexusError();
      client = useNexusClient();
      return () => h('span', String(ready?.value));
    });

    app.use(createNexusPlugin({ ...testConfig, requestTimeoutMs: 200 }));
    app.mount(host);

    await vi.waitFor(() => {
      expect(error?.value).toBeInstanceOf(Error);
    });
    expect(ready?.value).toBe(false);
    expect(client?.value).toBeNull();
    expect(error?.value?.name).toBe('NexusInitError');
  });

  it('useNexus() names the not-ready state rather than the missing registration', () => {
    mock = respondSyncOnly(async () => {
      await sleep(200);
      return jsonResponse(syncBody());
    });

    let caught: unknown;
    const { app, host } = mount(() => {
      try {
        useNexus();
      } catch (err: unknown) {
        caught = err;
      }
      return () => h('span');
    });

    app.use(createNexusPlugin(testConfig));
    app.mount(host);

    expect(caught).toBeInstanceOf(NexusError);
    expect(caught).toBeInstanceOf(NexusNotInitializedError);
    expect((caught as Error | undefined)?.message).toMatch(/still initialising/);
  });
});

describe('the remaining composables', () => {
  it('read the service kind and the sync callback', async () => {
    let syncCalls = 0;
    mock = respondSyncOnly(() => {
      syncCalls += 1;
      return jsonResponse(syncBody());
    });

    let sync: (() => Promise<void>) | undefined;
    const { app, host } = mount(() => {
      const kind = useNexusKind();
      sync = useNexusSync();
      return () => h('span', kind.value);
    });

    await provideNexus(app, testConfig);
    app.mount(host);
    expect(host.textContent).toBe('frontend');

    await sync?.();
    expect(syncCalls).toBeGreaterThan(1);
  });

  it('sync resolves without doing anything while the client is initialising', async () => {
    mock = respondSyncOnly(async () => {
      await sleep(200);
      return jsonResponse(syncBody());
    });

    let sync: (() => Promise<void>) | undefined;
    const { app, host } = mount(() => {
      sync = useNexusSync();
      return () => h('span');
    });

    app.use(createNexusPlugin(testConfig));
    app.mount(host);

    await expect(sync?.()).resolves.toBeUndefined();
  });
});

// ── Developer session ────────────────────────────────────────────────────────

describe('developer session', () => {
  it('a config with neither baseUrl nor apiKey syncs with the session from /__westyx', async () => {
    mock = installFetch((url) => {
      if (url === '/__westyx/session') {
        return jsonResponse({
          endpoint: 'https://neon-ocean.westyx.dev',
          token: 'dev-session-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      return jsonResponse(syncBody());
    });

    const { app, host } = mount(() => {
      const flag = useFlag('banner.enabled');
      return () => h('span', String(flag.value));
    });
    app.use(createNexusPlugin({}));
    app.mount(host);
    await sleep(80);
    await nextTick();

    expect(host.textContent).toBe('true');
    const sync = mock.syncCalls[0]!;
    expect(sync.url).toBe('https://neon-ocean.westyx.dev/v1/sync');
    expect((sync.init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer dev-session-token',
    );
  });
});
