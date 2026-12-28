import { createApp, effectScope, nextTick, type App, type ComputedRef, type EffectScope, type Ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NexusClient,
  NexusInitError,
  createNexusPlugin,
  useNexusClient,
  useNexusConnectionState,
  useNexusLastSyncError,
  type NexusConnectionState,
} from '../src';
import { sameValue } from '../src/equality';
import { installFetch, jsonResponse, syncBody } from './support';

let mountedApp: App | undefined;
let activeScope: EffectScope | undefined;

afterEach(() => {
  activeScope?.stop();
  activeScope = undefined;
  mountedApp?.unmount();
  mountedApp = undefined;
  vi.useRealTimers();
});

describe('transport sync error composables (#691)', () => {
  it('sameValue treats distinct Error instances as unequal', () => {
    const shared = new Error('same');
    expect(sameValue(shared, shared)).toBe(true);
    expect(sameValue(new Error('a'), new Error('a'))).toBe(false);
    expect(sameValue(new Error('a'), {})).toBe(false);
  });

  it('tracks online, offline (TypeError/503), degraded (402/423), and recovery', async () => {
    vi.useFakeTimers();
    let mode: 'ok' | 'err1' | 'err2' | '503' | '402' | '423' = 'ok';
    const mock = installFetch((url) => {
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      if (mode === 'err1') return Promise.reject(new TypeError('vue offline 1'));
      if (mode === 'err2') return Promise.reject(new TypeError('vue offline 2'));
      if (mode === '503') return jsonResponse({ error: 'unavailable' }, 503);
      if (mode === '402') return jsonResponse({ error: 'payment_required' }, 402);
      if (mode === '423') return jsonResponse({ error: 'service_locked' }, 423);
      return jsonResponse(syncBody());
    });

    try {
      let lastErr!: ComputedRef<Error | null>;
      let state!: ComputedRef<NexusConnectionState>;
      let clientRef!: Ref<NexusClient | null>;

      const plugin = createNexusPlugin(
        { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_test' },
        { isBrowser: true },
      );

      mountedApp = createApp({ template: '<div />' });
      mountedApp.use(plugin);
      activeScope = effectScope();
      mountedApp.runWithContext(() => {
        activeScope!.run(() => {
          lastErr = useNexusLastSyncError();
          state = useNexusConnectionState();
          clientRef = useNexusClient();
        });
      });
      mountedApp.mount(document.createElement('div'));

      expect(lastErr.value).toBeNull();
      expect(state.value).toBe('online');

      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      expect(state.value).toBe('online');

      mode = 'err1';
      await clientRef.value!.sync().catch(() => undefined);
      await nextTick();
      expect(state.value).toBe('offline');
      expect(lastErr.value?.message).toBe('vue offline 1');

      mode = 'err2';
      await clientRef.value!.sync().catch(() => undefined);
      await nextTick();
      expect(lastErr.value?.message).toBe('vue offline 2');

      mode = '503';
      await clientRef.value!.sync().catch(() => undefined);
      await nextTick();
      expect(state.value).toBe('offline');
      expect(lastErr.value).toBeInstanceOf(Error);

      mode = '402';
      await clientRef.value!.sync().catch(() => undefined);
      await nextTick();
      expect(state.value).toBe('degraded');
      expect(lastErr.value).toBeNull();

      mode = 'ok';
      await clientRef.value!.sync();
      await nextTick();
      expect(state.value).toBe('online');
      expect(lastErr.value).toBeNull();

      mode = '423';
      await clientRef.value!.sync().catch(() => undefined);
      await nextTick();
      expect(state.value).toBe('degraded');
      expect(lastErr.value).toBeNull();
    } finally {
      mock.restore();
    }
  });

  it('reports offline when initial createNexusPlugin() startup fails with a transport error', async () => {
    vi.useFakeTimers();
    const mock = installFetch(() => Promise.reject(new TypeError('boot offline')));
    try {
      let lastErr!: ComputedRef<Error | null>;
      let state!: ComputedRef<NexusConnectionState>;

      const plugin = createNexusPlugin(
        { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_test' },
        { isBrowser: true },
      );

      mountedApp = createApp({ template: '<div />' });
      mountedApp.use(plugin);
      activeScope = effectScope();
      mountedApp.runWithContext(() => {
        activeScope!.run(() => {
          lastErr = useNexusLastSyncError();
          state = useNexusConnectionState();
        });
      });
      mountedApp.mount(document.createElement('div'));

      await vi.advanceTimersByTimeAsync(0);
      await nextTick();

      expect(state.value).toBe('offline');
      expect(lastErr.value).toBeInstanceOf(TypeError);
      expect(lastErr.value?.message).toBe('boot offline');
    } finally {
      mock.restore();
    }
  });

  it('classifies refused (401, 429), 503, and invalid-config startups accurately', async () => {
    const cases: {
      name: string;
      config: { baseUrl: string; apiKey: string };
      respond: () => Response;
      wantState: NexusConnectionState;
      wantErr: boolean;
    }[] = [
      {
        name: '401',
        config: { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_test' },
        respond: () => jsonResponse({ error: 'unauthorized' }, 401),
        wantState: 'degraded',
        wantErr: false,
      },
      {
        name: '429',
        config: { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_test' },
        respond: () => jsonResponse({ error: 'rate_limited' }, 429),
        wantState: 'degraded',
        wantErr: false,
      },
      {
        name: '503',
        config: { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_test' },
        respond: () => jsonResponse({ error: 'unavailable' }, 503),
        wantState: 'offline',
        wantErr: true,
      },
      {
        name: 'invalid config',
        config: { baseUrl: 'http://example.com', apiKey: 'wxp_test' },
        respond: () => jsonResponse(syncBody()),
        wantState: 'degraded',
        wantErr: false,
      },
    ];

    for (const tc of cases) {
      vi.useFakeTimers();
      const mock = installFetch(tc.respond);
      const app = createApp({ template: '<div />' });
      const scope = effectScope();
      try {
        let lastErr!: ComputedRef<Error | null>;
        let state!: ComputedRef<NexusConnectionState>;
        app.use(createNexusPlugin(tc.config, { isBrowser: true }));
        app.runWithContext(() => {
          scope.run(() => {
            lastErr = useNexusLastSyncError();
            state = useNexusConnectionState();
          });
        });
        app.mount(document.createElement('div'));
        await vi.advanceTimersByTimeAsync(0);
        await nextTick();
        expect(state.value, tc.name).toBe(tc.wantState);
        expect(lastErr.value !== null, tc.name).toBe(tc.wantErr);
      } finally {
        scope.stop();
        app.unmount();
        mock.restore();
        vi.useRealTimers();
      }
    }
  });

  it('falls back to NexusInitError itself when its cause is not an Error', async () => {
    vi.useFakeTimers();
    const initErr = new NexusInitError('raw failure');
    const spy = vi.spyOn(NexusClient, 'create').mockRejectedValueOnce(initErr);
    const app = createApp({ template: '<div />' });
    const scope = effectScope();
    try {
      let lastErr!: ComputedRef<Error | null>;
      let state!: ComputedRef<NexusConnectionState>;
      app.use(
        createNexusPlugin(
          { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_test' },
          { isBrowser: true },
        ),
      );
      app.runWithContext(() => {
        scope.run(() => {
          lastErr = useNexusLastSyncError();
          state = useNexusConnectionState();
        });
      });
      app.mount(document.createElement('div'));
      await vi.advanceTimersByTimeAsync(0);
      await nextTick();
      expect(state.value).toBe('offline');
      expect(lastErr.value).toBe(initErr);
    } finally {
      spy.mockRestore();
      scope.stop();
      app.unmount();
      vi.useRealTimers();
    }
  });
});
