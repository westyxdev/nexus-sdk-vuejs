import { afterEach, describe, expect, it, vi } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { NexusClient } from '../src';

describe('X-Nexus-SDK header', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends vuejs/<version> matching package.json on sync requests', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ configs: {}, flags: {}, service_kind: 'frontend' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = await NexusClient.create({
      baseUrl: 'https://demo.westyx.dev',
      apiKey: 'wxp_testkey123',
    });
    client.close();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-Nexus-SDK']).toBe(`vuejs/${pkg.version}`);
  });
});
