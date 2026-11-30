import { afterEach, describe, expect, it } from 'vitest';
import { type App, createApp, defineComponent, h, isReactive, reactive } from 'vue';
import { NexusClient, provideNexus, useConfig } from '../src/index';
import {
  type FetchMock,
  LARGE_INT_SYNC_TEXT,
  installFetch,
  jsonResponse,
  syncBody,
  testConfig,
} from './support';

let mock: FetchMock | undefined;
let client: NexusClient | undefined;
const apps: App[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  client?.close();
  client = undefined;
  mock?.restore();
  mock = undefined;
});

const objectConfig = syncBody({
  configs: { theme: { value: { dark: true, accents: ['teal'] }, source: 'service' } },
});

function respond(body: () => Response): FetchMock {
  return installFetch((url) => (url.endsWith('/v1/stream') ? jsonResponse({}, 503) : body()));
}

describe('config cache isolation', () => {
  it('a getConfig() object is frozen and a second read returns the original', async () => {
    mock = respond(() => jsonResponse(objectConfig));
    client = await NexusClient.create(testConfig);
    const theme = client.getConfig('theme') as { dark: boolean; accents: string[] };

    expect(() => {
      theme.dark = false;
    }).toThrow(TypeError);
    expect(() => {
      theme.accents.push('red');
    }).toThrow(TypeError);
    expect(client.getConfig('theme')).toEqual({ dark: true, accents: ['teal'] });
  });

  it('a getConfig() object holding a bigint is frozen too', async () => {
    mock = respond(
      () =>
        new Response(LARGE_INT_SYNC_TEXT, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    client = await NexusClient.create(testConfig);
    const limits = client.getConfig('limits') as { max: bigint };

    expect(() => {
      limits.max = 1n;
    }).toThrow(TypeError);
    expect(client.getConfig('limits')).toEqual({ max: 9007199254740993n, tiers: [1, 2] });
  });

  it('a useConfig() object is frozen, so another component still reads the original', async () => {
    mock = respond(() => jsonResponse(objectConfig));
    let mutation: unknown;
    const Writer = defineComponent({
      setup() {
        const theme = useConfig<{ dark: boolean }>('theme');
        try {
          if (theme.value) theme.value.dark = false;
        } catch (err) {
          mutation = err;
        }
        return () => h('i');
      },
    });
    const Reader = defineComponent({
      setup() {
        const theme = useConfig<{ dark: boolean }>('theme');
        return () => h('b', String(theme.value?.dark));
      },
    });
    const app = createApp(defineComponent({ setup: () => () => [h(Writer), h(Reader)] }));
    apps.push(app);
    await provideNexus(app, testConfig);
    const host = document.createElement('div');
    app.mount(host);

    expect(mutation).toBeInstanceOf(TypeError);
    expect(host.querySelector('b')?.textContent).toBe('true');
  });

  it('reactive() leaves a frozen config value unproxied', async () => {
    mock = respond(() => jsonResponse(objectConfig));
    client = await NexusClient.create(testConfig);
    const state = reactive({ theme: client.getConfig('theme') });

    expect(isReactive(state.theme)).toBe(false);
    expect(state.theme).toBe(client.getConfig('theme'));
  });
});
