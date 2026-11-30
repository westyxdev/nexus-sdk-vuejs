import { afterEach, describe, expect, it } from 'vitest';
import { type App, createApp, defineComponent, h, nextTick, ref } from 'vue';
import { type NexusClient, provideNexus, useConfig, useFlag, useNexus } from '../src/index';
import {
  type FetchMock,
  LARGE_INT_SYNC_TEXT,
  installFetch,
  jsonResponse,
  syncBody,
  testConfig,
} from './support';

let mock: FetchMock | undefined;
const apps: App[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  mock?.restore();
  mock = undefined;
});

const twoConfigs = syncBody({
  configs: {
    a: { value: { name: 'a', n: 1 }, source: 'service' },
    b: { value: { name: 'b', n: 2 }, source: 'service' },
  },
  flags: { x: { is_active: true, source: 'service' }, y: { is_active: false, source: 'service' } },
});

async function mountWith(
  setup: () => () => unknown,
  body: () => Response = () => jsonResponse(twoConfigs),
) {
  mock = installFetch((url) => (url.endsWith('/v1/stream') ? jsonResponse({}, 503) : body()));
  const app = createApp(defineComponent({ setup }));
  const client = await provideNexus(app, testConfig);
  const host = document.createElement('div');
  app.mount(host);
  apps.push(app);
  return { client, host };
}

describe('reactive keys', () => {
  it('useConfig follows a ref key', async () => {
    const key = ref('a');
    let read: (() => unknown) | undefined;
    const { client } = await mountWith(() => {
      const value = useConfig(key);
      read = () => value.value;
      return () => h('span');
    });

    expect(read?.()).toEqual({ name: 'a', n: 1 });
    key.value = 'b';
    await nextTick();
    // The held value belongs to the previous key and is never handed back for the new one.
    expect(read?.()).toBe(client.getConfig('b'));
  });

  it('useConfig follows a getter key', async () => {
    const which = ref<'a' | 'b'>('a');
    const { host } = await mountWith(() => {
      const value = useConfig<{ name: string }>(() => which.value);
      return () => h('span', value.value?.name);
    });

    expect(host.textContent).toBe('a');
    which.value = 'b';
    await nextTick();
    expect(host.textContent).toBe('b');
  });

  it('useFlag follows a ref key and a ref default', async () => {
    const key = ref('x');
    const fallback = ref(false);
    const { host } = await mountWith(() => {
      const flag = useFlag(key, fallback);
      return () => h('span', String(flag.value));
    });

    expect(host.textContent).toBe('true');
    key.value = 'missing';
    await nextTick();
    expect(host.textContent).toBe('false');
    fallback.value = true;
    await nextTick();
    expect(host.textContent).toBe('true');
  });

  it('holds a bigint-carrying object across a sync that changed nothing', async () => {
    const text = () =>
      new Response(LARGE_INT_SYNC_TEXT, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    let read: (() => unknown) | undefined;
    let client: NexusClient | undefined;
    await mountWith(() => {
      const value = useConfig('limits');
      client = useNexus();
      read = () => value.value;
      return () => h('span');
    }, text);

    const first = read?.();
    await client?.sync();
    await nextTick();
    expect(read?.()).toBe(first);
    expect(first).toEqual({ max: 9007199254740993n, tiers: [1, 2] });
  });
});
