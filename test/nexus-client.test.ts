import { afterEach, describe, expect, it } from 'vitest';
import { isProxy, reactive, readonly, ref } from 'vue';
import { NexusClient, NexusClosedError, NexusConfigError } from '../src/index';
import { type FetchMock, installFetch, jsonResponse, syncBody, testConfig } from './support';

let mock: FetchMock | undefined;
let client: NexusClient | undefined;

afterEach(() => {
  client?.close();
  client = undefined;
  mock?.restore();
  mock = undefined;
});

function respond(): FetchMock {
  return installFetch((url) => {
    if (url.endsWith('/v1/stream')) return jsonResponse({}, 503);
    if (url.endsWith('/v1/flags/evaluate-ab')) return jsonResponse({ results: { k: true } });
    return jsonResponse(syncBody());
  });
}

describe('NexusClient.create', () => {
  it.each([
    [null, 'null'],
    ['wxp_secret_value', 'string'],
    [[], 'an array'],
  ])('refuses %j as the config, naming only its kind', async (config, kind) => {
    mock = respond();
    const failure = NexusClient.create(config as never);

    await expect(failure).rejects.toBeInstanceOf(NexusConfigError);
    await expect(failure).rejects.toThrow(`must be an object, got ${kind}`);
    await expect(failure).rejects.not.toThrow('wxp_secret_value');
    expect(mock.calls).toHaveLength(0);
  });

  it('rejects NexusClosedError without a request when the signal is already aborted', async () => {
    mock = respond();
    const controller = new AbortController();
    controller.abort();

    await expect(NexusClient.create(testConfig, controller.signal)).rejects.toBeInstanceOf(
      NexusClosedError,
    );
    expect(mock.calls).toHaveLength(0);
  });
});

describe('a client held in Vue reactivity', () => {
  it('is never proxied, so its private fields keep working', async () => {
    mock = respond();
    client = await NexusClient.create(testConfig);
    const state = reactive({ client });
    const held = ref(client);
    const view = readonly(ref(client));

    expect(isProxy(state.client)).toBe(false);
    await state.client.sync();
    await held.value.sync();
    state.client.connectStream();
    await expect(view.value.evaluateAB(['k'], 'user-1')).resolves.toEqual({ k: true });
  });
});
