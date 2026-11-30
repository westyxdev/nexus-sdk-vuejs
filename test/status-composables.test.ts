import { afterEach, describe, expect, it } from 'vitest';
import { type App, type ComputedRef, createApp, defineComponent, h } from 'vue';
import {
  type NexusClient,
  createNexusPlugin,
  provideNexus,
  useNexusBillingOverdue,
  useNexusDegraded,
  useNexusHaltReason,
  useNexusKind,
  useNexusQuarantinedUntil,
  useNexusStreamStatus,
  useNexusSyncErrors,
  useNexusSyncedAt,
} from '../src/index';
import { type FetchMock, installFetch, jsonResponse, syncBody, testConfig } from './support';

let mock: FetchMock | undefined;
const apps: App[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  mock?.restore();
  mock = undefined;
});

interface Status {
  degraded: ComputedRef<boolean>;
  haltReason: ComputedRef<string | null>;
  syncErrors: ComputedRef<readonly unknown[]>;
  quarantinedUntil: ComputedRef<Date | null>;
}

function statusApp(): { app: App; status: () => Status } {
  let status: Status | undefined;
  const app = createApp(
    defineComponent({
      setup() {
        status = {
          degraded: useNexusDegraded(),
          haltReason: useNexusHaltReason(),
          syncErrors: useNexusSyncErrors(),
          quarantinedUntil: useNexusQuarantinedUntil(),
        };
        return () => h('span');
      },
    }),
  );
  apps.push(app);
  return {
    app,
    status: () => {
      if (!status) throw new Error('not mounted');
      return status;
    },
  };
}

async function mountReady(
  respond: () => Response,
): Promise<{ client: NexusClient; status: Status }> {
  mock = installFetch((url) => (url.endsWith('/v1/stream') ? jsonResponse({}, 503) : respond()));
  const { app, status } = statusApp();
  const client = await provideNexus(app, testConfig);
  app.mount(document.createElement('div'));
  return { client, status: status() };
}

describe('status composables', () => {
  it('report a 423 halt and clear it on the next successful sync', async () => {
    let locked = false;
    const { client, status } = await mountReady(() =>
      locked ? jsonResponse({ error: 'service_locked' }, 423) : jsonResponse(syncBody()),
    );

    locked = true;
    await client.sync().catch(() => undefined);
    expect(status.degraded.value).toBe(true);
    expect(status.haltReason.value).toBe('service_locked');

    locked = false;
    await client.sync();
    expect(status.degraded.value).toBe(false);
    expect(status.haltReason.value).toBeNull();
  });

  it('carry the omissions the server reported, across a 304', async () => {
    let calls = 0;
    const { client, status } = await mountReady(() => {
      calls += 1;
      if (calls > 1) return new Response(null, { status: 304 });
      return jsonResponse(
        syncBody({
          errors: [
            {
              code: 'config_unresolved_secret',
              resource_type: 'config',
              key: 'db.url',
              detail: 'x',
            },
          ],
        }),
        200,
        { ETag: '"r1"' },
      );
    });

    expect(status.syncErrors.value).toHaveLength(1);
    await client.sync();
    expect(calls).toBe(2);
    expect(status.syncErrors.value).toEqual([
      { code: 'config_unresolved_secret', resourceType: 'config', key: 'db.url', detail: 'x' },
    ]);
  });

  it('report a quarantine and keep the Date identity while the instant is unchanged', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    let quarantined = false;
    const { client, status } = await mountReady(() =>
      quarantined
        ? jsonResponse(
            { error: 'quarantined', reason: 'brute_force', expires_at: expiresAt.toISOString() },
            429,
          )
        : jsonResponse(syncBody()),
    );

    quarantined = true;
    await client.sync().catch(() => undefined);
    const first = status.quarantinedUntil.value;
    expect(first?.getTime()).toBe(expiresAt.getTime());
    client.disconnectStream();
    expect(status.quarantinedUntil.value).toBe(first);
  });

  it('return their defaults while the plugin client is initialising', () => {
    mock = installFetch(() => new Promise<Response>(() => undefined));
    const { app, status } = statusApp();
    app.use(createNexusPlugin(testConfig));
    app.mount(document.createElement('div'));

    const s = status();
    expect([
      s.degraded.value,
      s.haltReason.value,
      s.syncErrors.value,
      s.quarantinedUntil.value,
    ]).toEqual([false, null, [], null]);
  });

  it('the older value composables also return their defaults while initialising', () => {
    mock = installFetch(() => new Promise<Response>(() => undefined));
    let read: (() => unknown[]) | undefined;
    const app = createApp(
      defineComponent({
        setup() {
          const values = [
            useNexusSyncedAt(),
            useNexusKind(),
            useNexusBillingOverdue(),
            useNexusStreamStatus(),
          ];
          read = () => values.map((v) => v.value);
          return () => h('span');
        },
      }),
    );
    apps.push(app);
    app.use(createNexusPlugin(testConfig));
    app.mount(document.createElement('div'));

    expect(read?.()).toEqual([null, '', false, { connected: false, state: 'idle' }]);
  });
});
