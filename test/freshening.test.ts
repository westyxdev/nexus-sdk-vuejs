import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineComponent, h, inject, nextTick } from 'vue';
import { HALT_RETRY_INTERVAL_MS } from '../src/core';
import { MAX_TIMER_MS } from '../src/core/backoff';
import { startFreshening } from '../src/freshening';
import { NEXUS_HANDLE, NexusClient, provideNexus, useFlag, useNexus } from '../src/index';
import { type FetchMock, installFetch, jsonResponse, sleep, syncBody, testConfig } from './support';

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
  vi.restoreAllMocks();
});

/** The stream never answers, so its state stays put and only a tick could move the version. */
function respondStreamSilent(handler: () => Response | Promise<Response>): FetchMock {
  return installFetch((url) =>
    url.endsWith('/v1/stream') ? new Promise<Response>(() => undefined) : handler(),
  );
}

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

async function idle(ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await sleep(10);
    await nextTick();
  }
}

const flagComponent = () => {
  const flag = useFlag('banner.enabled');
  return () => h('span', String(flag.value));
};

describe('freshening', () => {
  /**
   * The shape a real application always has: the registration syncs before the
   * first render, so the first read happens while the snapshot is still fresh. A
   * memoised `computed` re-evaluates only when a dependency changes, so nothing
   * would ever read again - and the read is what drives freshening.
   */
  it('keeps refreshing on the TTL after a value was primed while fresh', async () => {
    let syncCalls = 0;
    mock = respondSyncOnly(() => {
      syncCalls += 1;
      return jsonResponse(syncBody());
    });

    const { app, host } = mount(() => {
      const flag = useFlag('banner.enabled');
      return () => h('span', String(flag.value));
    });

    await provideNexus(app, { ...testConfig, ttlMs: 20 });
    app.mount(host);
    expect(host.textContent).toBe('true');
    const after = syncCalls;

    for (let i = 0; i < 10; i += 1) {
      await sleep(20);
      await nextTick();
    }

    expect(syncCalls).toBeGreaterThan(after);
  });

  it('refreshes once per TTL, not every other TTL', async () => {
    let syncCalls = 0;
    // A sync that takes longer than the read after a tick is what exposed every-other-TTL.
    mock = respondSyncOnly(async () => {
      syncCalls += 1;
      await sleep(60);
      return jsonResponse(syncBody());
    });

    const { app, host } = mount(() => {
      const flag = useFlag('banner.enabled');
      return () => h('span', String(flag.value));
    });

    await provideNexus(app, { ...testConfig, ttlMs: 150 });
    app.mount(host);
    const after = syncCalls;

    const until = Date.now() + 1_500;
    while (Date.now() < until) {
      await sleep(10);
      await nextTick();
    }

    expect(syncCalls - after).toBeGreaterThanOrEqual(6);
    app.unmount();
  });

  it('stops invalidating once the application unmounts', async () => {
    mock = respondSyncOnly(() => jsonResponse(syncBody()));

    const { app, host } = mount(() => {
      const flag = useFlag('banner.enabled');
      return () => h('span', String(flag.value));
    });

    await provideNexus(app, { ...testConfig, ttlMs: 20 });
    app.mount(host);
    app.unmount();

    const before = mock.calls.length;
    await sleep(120);
    expect(mock.calls).toHaveLength(before);
  });

  it('arms no timer while no value composable is bound', async () => {
    mock = respondStreamSilent(() => jsonResponse(syncBody()));
    let version: (() => number) | undefined;
    const { app, host } = mount(() => {
      const handle = inject(NEXUS_HANDLE);
      useNexus();
      version = () => handle?.version.value ?? -1;
      return () => h('span');
    });
    await provideNexus(app, { ...testConfig, ttlMs: 20 });
    app.mount(host);
    const before = version?.();

    await idle(120);

    expect(version?.()).toBe(before);
    expect(mock.syncCalls).toHaveLength(1);
  });

  it('a tick starts the refresh itself and never bumps the version', async () => {
    let syncCalls = 0;
    mock = respondStreamSilent(async () => {
      syncCalls += 1;
      // Every refresh after the initial sync stays unanswered, so only a tick could move the version.
      if (syncCalls > 1) await new Promise(() => undefined);
      return jsonResponse(syncBody());
    });
    let version: (() => number) | undefined;
    const { app, host } = mount(() => {
      const handle = inject(NEXUS_HANDLE);
      version = () => handle?.version.value ?? -1;
      return flagComponent();
    });
    await provideNexus(app, { ...testConfig, ttlMs: 20 });
    app.mount(host);
    const before = version?.();

    await idle(120);

    expect(syncCalls).toBe(2);
    expect(version?.()).toBe(before);
  });

  it('makes no request during a 423 halt until the halt window has passed', async () => {
    let locked = false;
    let syncCalls = 0;
    mock = respondSyncOnly(() => {
      syncCalls += 1;
      return locked ? jsonResponse({ error: 'service_locked' }, 423) : jsonResponse(syncBody());
    });
    const { app, host } = mount(flagComponent);
    const client = await provideNexus(app, { ...testConfig, ttlMs: 20 });
    app.mount(host);
    locked = true;
    await client.sync().catch(() => undefined);
    expect(client.haltReason).toBe('service_locked');
    const halted = syncCalls;

    await idle(150);
    expect(syncCalls).toBe(halted);

    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + HALT_RETRY_INTERVAL_MS + 1_000);
    await vi.waitFor(() => {
      expect(syncCalls).toBe(halted + 1);
    });
  });

  it('makes no request while quarantined', async () => {
    let quarantined = false;
    let syncCalls = 0;
    mock = respondSyncOnly(() => {
      syncCalls += 1;
      if (!quarantined) return jsonResponse(syncBody());
      return jsonResponse(
        {
          error: 'quarantined',
          reason: 'brute_force',
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
        429,
      );
    });
    const { app, host } = mount(flagComponent);
    const client = await provideNexus(app, { ...testConfig, ttlMs: 20 });
    app.mount(host);
    quarantined = true;
    await client.sync().catch(() => undefined);
    expect(client.quarantinedUntil).not.toBeNull();
    const held = syncCalls;

    await idle(150);

    expect(syncCalls).toBe(held);
  });
});

describe('startFreshening', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A client stand-in and the spy behind its `getFlagKeys`, kept apart so no method is read unbound. */
  function stub(
    overrides: Partial<Record<'ttlMs' | 'syncedAt' | 'streamConnected' | 'isClosed', unknown>>,
  ): { client: NexusClient; reads: ReturnType<typeof vi.fn> } {
    const reads = vi.fn(() => [] as string[]);
    const client = {
      ttlMs: 1_000,
      syncedAt: new Date(),
      streamConnected: false,
      isClosed: false,
      getFlagKeys: reads,
      ...overrides,
    } as unknown as NexusClient;
    return { client, reads };
  }

  it('clamps the delay to the 32-bit timer limit', () => {
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const stop = startFreshening(stub({ ttlMs: MAX_TIMER_MS + 10_000 }).client);

    stop();
    expect(timeout.mock.calls[0]?.[1]).toBe(MAX_TIMER_MS);
  });

  it('floors the age at zero when the clock was stepped back', () => {
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const stop = startFreshening(
      stub({ ttlMs: 1_000, syncedAt: new Date(Date.now() + 600_000) }).client,
    );

    stop();
    expect(timeout.mock.calls[0]?.[1]).toBe(1_000);
  });

  it('reads through the client on a tick while the stream is down, and not while it is up', () => {
    vi.useFakeTimers();
    const down = stub({ ttlMs: 50 });
    const up = stub({ ttlMs: 50, streamConnected: true });
    const stopDown = startFreshening(down.client);
    const stopUp = startFreshening(up.client);

    vi.advanceTimersByTime(60);

    stopDown();
    stopUp();
    expect(down.reads).toHaveBeenCalledOnce();
    expect(up.reads).not.toHaveBeenCalled();
  });

  it('stops on a closed client and tolerates a second stop', () => {
    vi.useFakeTimers();
    const closed = stub({ ttlMs: 50, isClosed: true });
    const stop = startFreshening(closed.client);

    vi.advanceTimersByTime(200);
    stop();
    stop();

    expect(closed.reads).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
