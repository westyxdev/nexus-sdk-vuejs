import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, createApp, defineComponent, h, nextTick, shallowRef } from 'vue';
import {
  NEXUS_HANDLE,
  NexusClient,
  type NexusHandle,
  createNexusPlugin,
  provideNexus,
  useConfig,
  useEvaluateAB,
  useFlag,
} from '../src/index';
import { type FetchMock, installFetch, jsonResponse, syncBody, testConfig } from './support';

let mock: FetchMock | undefined;
const apps: App[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  mock?.restore();
  mock = undefined;
});

function respond(): FetchMock {
  return installFetch((url) => {
    if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
    if (url.endsWith('/v1/flags/evaluate-ab')) return jsonResponse({ results: { x: true } });
    return jsonResponse(syncBody());
  });
}

describe('a hand-provided handle', () => {
  it('serves values and AB evaluations without a registration (a component test double)', async () => {
    mock = respond();
    const client = await NexusClient.create(testConfig);
    const handle: NexusHandle = {
      client: shallowRef(client),
      version: shallowRef(0),
      error: shallowRef(null),
    };
    let evaluate: ReturnType<typeof useEvaluateAB> | undefined;
    const app = createApp(
      defineComponent({
        setup() {
          const flag = useFlag('banner.enabled');
          const url = useConfig<string>('api.url');
          evaluate = useEvaluateAB();
          return () => h('span', `${String(flag.value)} ${url.value ?? ''}`);
        },
      }),
    );
    app.provide(NEXUS_HANDLE, handle);
    apps.push(app);
    const host = document.createElement('div');
    app.mount(host);

    expect(host.textContent).toBe('true https://api.example.com');
    await expect(evaluate?.(['x'], 'u')).resolves.toEqual({ x: true });
    client.close();
  });
});

describe('useConfig before the client lands', () => {
  it('is undefined until the plugin client is ready, then the value', async () => {
    mock = respond();
    const app = createApp(
      defineComponent({
        setup() {
          const url = useConfig<string>('api.url');
          return () => h('span', url.value ?? 'none');
        },
      }),
    );
    apps.push(app);
    app.use(createNexusPlugin(testConfig));
    const host = document.createElement('div');
    app.mount(host);

    expect(host.textContent).toBe('none');
    await vi.waitFor(async () => {
      await nextTick();
      expect(host.textContent).toBe('https://api.example.com');
    });
  });
});

describe('useEvaluateAB outside an effect scope', () => {
  it('still evaluates; only the application teardown aborts it', async () => {
    mock = respond();
    const app = createApp(defineComponent({ setup: () => () => h('span') }));
    apps.push(app);
    await provideNexus(app, testConfig);
    app.mount(document.createElement('div'));
    const evaluate = app.runWithContext(() => useEvaluateAB());

    await expect(evaluate(['x'], 'u')).resolves.toEqual({ x: true });
  });
});
