// @vitest-environment node
//
// The node environment is the point of this file: jsdom provides `window` and
// `document`, so the browser-only paths would be taken and the answers would be
// the wrong ones.
import { afterEach, describe, expect, it } from 'vitest';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { createNexusPlugin, provideNexus, useFlag, useNexusReady } from '../src/index';
import { type FetchMock, installFetch, jsonResponse, syncBody, testConfig } from './support';

let mock: FetchMock | undefined;

afterEach(() => {
  mock?.restore();
  mock = undefined;
});

describe('a server render', () => {
  it('renders the value, opens no stream, and leaves the client for the caller to close', async () => {
    mock = installFetch((url) => {
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      return jsonResponse(syncBody());
    });

    const app = createSSRApp(
      defineComponent({
        setup() {
          const flag = useFlag('banner.enabled');
          return () => h('span', String(flag.value));
        },
      }),
    );

    const client = await provideNexus(app, testConfig);
    const html = await renderToString(app);

    expect(html).toBe('<span>true</span>');
    expect(mock.streamCalls).toHaveLength(0);

    // `app.unmount` is never called on a server-rendered application, so the
    // registration's teardown does not run: the caller closes the client, and one
    // per rendered request is retained until it does.
    expect(client.isClosed).toBe(false);
    client.close();
    expect(client.isClosed).toBe(true);
  });

  it('arms no freshening timer on the server', async () => {
    mock = installFetch((url) => {
      if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
      return jsonResponse(syncBody());
    });

    const app = createSSRApp(
      defineComponent({
        setup() {
          const flag = useFlag('banner.enabled');
          return () => h('span', String(flag.value));
        },
      }),
    );

    const client = await provideNexus(app, { ...testConfig, ttlMs: 20 });
    await renderToString(app);

    const before = mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 120));
    // A single render pass has nothing to re-evaluate, and no hook would release
    // a repeating timer.
    expect(mock.calls).toHaveLength(before);
    client.close();
  });

  it('createNexusPlugin in a server render makes no request and renders the defaults', async () => {
    mock = installFetch(() => jsonResponse(syncBody()));
    const app = createSSRApp(
      defineComponent({
        setup() {
          const flag = useFlag('banner.enabled');
          const ready = useNexusReady();
          return () => h('span', `${String(flag.value)}/${String(ready.value)}`);
        },
      }),
    );
    app.use(createNexusPlugin(testConfig));

    const html = await renderToString(app);

    // The browser's first render has no client either, so hydration sees the same markup.
    expect(html).toBe('<span>false/false</span>');
    expect(mock.calls).toHaveLength(0);
  });

  describe('under a DOM polyfill', () => {
    const g = globalThis as { window?: unknown; document?: unknown };

    afterEach(() => {
      delete g.window;
      delete g.document;
    });

    it('isBrowser: false opens no stream and arms no timer', async () => {
      g.window = {};
      g.document = { createElement: () => ({}) };
      mock = installFetch((url) => {
        if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
        return jsonResponse(syncBody());
      });
      const app = createSSRApp(
        defineComponent({
          setup() {
            const flag = useFlag('banner.enabled');
            return () => h('span', String(flag.value));
          },
        }),
      );

      const client = await provideNexus(app, { ...testConfig, ttlMs: 20 }, { isBrowser: false });
      const html = await renderToString(app);
      const before = mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 120));

      client.close();
      expect(html).toBe('<span>true</span>');
      expect(mock.streamCalls).toHaveLength(0);
      expect(mock.calls).toHaveLength(before);
    });

    it('isBrowser: false keeps the plugin from creating a client', async () => {
      g.window = {};
      g.document = { createElement: () => ({}) };
      mock = installFetch(() => jsonResponse(syncBody()));
      const app = createSSRApp(defineComponent({ setup: () => () => h('span') }));
      app.use(createNexusPlugin(testConfig, { isBrowser: false }));

      await renderToString(app);

      expect(mock.calls).toHaveLength(0);
    });
  });
});
