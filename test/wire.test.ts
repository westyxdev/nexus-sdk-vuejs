import { afterEach, describe, expect, it, vi } from 'vitest';
import { NexusClient, type NexusHaltReason, type NexusSyncError } from '../src/index';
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

afterEach(() => {
  client?.close();
  client = undefined;
  mock?.restore();
  mock = undefined;
});

function spyLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('the backend v0.4.1 wire', () => {
  it('a payload carrying secrets keeps none and warns once', async () => {
    mock = installFetch(() =>
      jsonResponse(
        syncBody({ secrets: { 'db.password': { value: 'hunter2', source: 'service' } } }),
      ),
    );
    const logger = spyLogger();
    client = await NexusClient.create({ ...testConfig, logger });
    await client.sync();

    const warnings = logger.warn.mock.calls.filter(([message]) =>
      String(message).includes('secrets'),
    );
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('hunter2');
    expect(client.getConfig('api.url')).toBe('https://api.example.com');
  });

  it('keeps an integer above 2^53 inside a config object exact', async () => {
    mock = installFetch(
      () =>
        new Response(LARGE_INT_SYNC_TEXT, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    client = await NexusClient.create(testConfig);

    expect(client.getConfig('limits')).toEqual({ max: 9007199254740993n, tiers: [1, 2] });
    expect(client.kind).toBe('frontend');
  });
});

describe('re-exported core types', () => {
  it('names the halt reason and the sync error the composables return', async () => {
    mock = installFetch(() => jsonResponse(syncBody()));
    client = await NexusClient.create(testConfig);
    const reason: NexusHaltReason | null = client.haltReason;
    const errors: readonly NexusSyncError[] = client.syncErrors;

    expect(reason).toBeNull();
    expect(errors).toHaveLength(0);
  });
});
