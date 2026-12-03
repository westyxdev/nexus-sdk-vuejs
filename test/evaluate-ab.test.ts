import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineComponent, effectScope, h, nextTick, ref } from 'vue';
import {
  NexusClosedError,
  NexusError,
  NexusNotInitializedError,
  createNexusPlugin,
  provideNexus,
  useEvaluateAB,
} from '../src/index';
import {
  type FetchCall,
  type FetchMock,
  installFetch,
  jsonResponse,
  sleep,
  syncBody,
  testConfig,
} from './support';

let mock: FetchMock | undefined;
const apps: App[] = [];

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

function mount(setup: () => () => unknown): { app: App; host: HTMLElement } {
  const app = createApp(defineComponent({ setup }));
  const host = document.createElement('div');
  apps.push(app);
  return { app, host };
}

/** evaluate-ab answers only when released; every other request answers at once. */
function slowEvaluate(): {
  calls: () => FetchCall[];
  release: (results: Record<string, boolean>) => void;
} {
  const waiting: ((r: Response) => void)[] = [];
  mock = installFetch((url) => {
    if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
    if (url.endsWith('/v1/flags/evaluate-ab')) {
      return new Promise<Response>((resolve) => {
        waiting.push(resolve);
      });
    }
    return jsonResponse(syncBody());
  });
  return {
    calls: () => mock?.calls.filter((c) => c.url.endsWith('/v1/flags/evaluate-ab')) ?? [],
    release: (results) => {
      for (const resolve of waiting.splice(0)) resolve(jsonResponse({ results }));
    },
  };
}

async function readyEvaluate(): Promise<ReturnType<typeof useEvaluateAB>> {
  let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
  const { app, host } = mount(() => {
    evaluate = useEvaluateAB();
    return () => h('span');
  });
  await provideNexus(app, testConfig);
  app.mount(host);
  if (!evaluate) throw new Error('not mounted');
  return evaluate;
}

describe('useEvaluateAB', () => {
  it('posts the identity and returns the results map', async () => {
    mock = installFetch((url) => {
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      if (url.endsWith('/v1/flags/evaluate-ab')) {
        return jsonResponse({ results: { 'checkout-v2': true } });
      }
      return jsonResponse(syncBody());
    });

    let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
    const { app, host } = mount(() => {
      evaluate = useEvaluateAB();
      return () => h('span');
    });

    await provideNexus(app, testConfig);
    app.mount(host);

    await expect(evaluate?.(['checkout-v2'], 'user-1', { plan: 'pro' })).resolves.toEqual({
      'checkout-v2': true,
    });
  });

  it('aborts an in-flight evaluation when the application unmounts', async () => {
    let aborted = false;
    mock = installFetch(async (url, init) => {
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      if (url.endsWith('/v1/flags/evaluate-ab')) {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        await sleep(2_000);
        return jsonResponse({ results: {} });
      }
      return jsonResponse(syncBody());
    });

    let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
    const { app, host } = mount(() => {
      evaluate = useEvaluateAB();
      return () => h('span');
    });

    await provideNexus(app, testConfig);
    app.mount(host);

    const pending = evaluate?.(['x'], 'u').catch(() => undefined);
    await sleep(30);
    app.unmount();
    await pending;

    expect(aborted).toBe(true);
  });

  it('refuses to evaluate before the client is ready', async () => {
    mock = respondSyncOnly(async () => {
      await sleep(200);
      return jsonResponse(syncBody());
    });

    let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
    const { app, host } = mount(() => {
      evaluate = useEvaluateAB();
      return () => h('span');
    });

    app.use(createNexusPlugin(testConfig));
    app.mount(host);

    await expect(evaluate?.(['x'], 'u')).rejects.toThrow(/before the client is ready/);
  });

  it("a caller abort cancels the request and rejects with the caller's reason", async () => {
    const ab = slowEvaluate();
    const evaluate = await readyEvaluate();
    const controller = new AbortController();
    const pending = evaluate(['x'], 'u', {}, controller.signal);
    await vi.waitFor(() => {
      expect(ab.calls()).toHaveLength(1);
    });

    const reason = new Error('superseded');
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(ab.calls()[0]?.init?.signal?.aborted).toBe(true);
  });

  it('an already-aborted signal rejects with its reason and sends nothing', async () => {
    const ab = slowEvaluate();
    const evaluate = await readyEvaluate();
    const reason = new Error('gone');

    await expect(evaluate(['x'], 'u', {}, AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(ab.calls()).toHaveLength(0);
  });

  it('stopping the effect scope aborts in flight and refuses later calls', async () => {
    const ab = slowEvaluate();
    const { app, host } = mount(() => () => h('span'));
    await provideNexus(app, testConfig);
    app.mount(host);
    const scope = effectScope();
    const evaluate = app.runWithContext(() => scope.run(() => useEvaluateAB()));
    const pending = evaluate?.(['x'], 'u');
    await vi.waitFor(() => {
      expect(ab.calls()).toHaveLength(1);
    });

    scope.stop();

    await expect(pending).rejects.toBeDefined();
    expect(ab.calls()[0]?.init?.signal?.aborted).toBe(true);
    await expect(evaluate?.(['y'], 'u')).rejects.toBeInstanceOf(NexusClosedError);
    expect(ab.calls()).toHaveLength(1);
  });

  it('unmounting the calling component aborts in flight', async () => {
    const ab = slowEvaluate();
    const show = ref(true);
    let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
    const Child = defineComponent({
      setup() {
        evaluate = useEvaluateAB();
        return () => h('i');
      },
    });
    const { app, host } = mount(() => () => (show.value ? h(Child) : null));
    await provideNexus(app, testConfig);
    app.mount(host);
    const pending = evaluate?.(['x'], 'u');
    await vi.waitFor(() => {
      expect(ab.calls()).toHaveLength(1);
    });

    show.value = false;
    await nextTick();

    await expect(pending).rejects.toBeDefined();
    expect(ab.calls()[0]?.init?.signal?.aborted).toBe(true);
  });

  it('a slow answer for the previous user cannot land after the current one', async () => {
    const ab = slowEvaluate();
    const evaluate = await readyEvaluate();
    const forA = new AbortController();
    const a = evaluate(['x'], 'user-a', {}, forA.signal).then(
      () => 'landed',
      (err: unknown) => err,
    );
    await vi.waitFor(() => {
      expect(ab.calls()).toHaveLength(1);
    });

    forA.abort();
    const b = evaluate(['x'], 'user-b');
    await vi.waitFor(() => {
      expect(ab.calls()).toHaveLength(2);
    });
    ab.release({ x: true });

    expect(await a).toMatchObject({ name: 'AbortError' });
    await expect(b).resolves.toEqual({ x: true });
  });

  it('rejects with NexusNotInitializedError before the plugin client is ready', async () => {
    mock = respondSyncOnly(async () => {
      await sleep(200);
      return jsonResponse(syncBody());
    });

    let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
    const { app, host } = mount(() => {
      evaluate = useEvaluateAB();
      return () => h('span');
    });

    app.use(createNexusPlugin(testConfig));
    app.mount(host);

    const err: unknown = await evaluate?.(['checkout-v2'], 'user-1').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NexusError);
    expect(err).toBeInstanceOf(NexusNotInitializedError);
    expect((err as Error).message).toMatch(/before the client is ready/);
  });
});
