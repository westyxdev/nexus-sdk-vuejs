import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  type EvaluationContext,
  type Logger,
  OpenFeature,
  ProviderEvents,
  StandardResolutionReasons,
} from '@openfeature/web-sdk';
import type { NexusClient, NexusHaltReason } from '@westyx-nexus/sdk-vue';
import { NexusVueProvider, createOpenFeatureProvider } from './provider';

/** The slice of the real client the provider reads, so the stub cannot drift from the class. */
type NexusClientLike = Pick<
  NexusClient,
  | 'getFlag'
  | 'hasFlag'
  | 'getFlagKeys'
  | 'getConfig'
  | 'snapshotRevision'
  | 'degraded'
  | 'haltReason'
  | 'subscribe'
  | 'evaluateAB'
>;

const noopCtx: EvaluationContext = {};

const noopLogger: Logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

interface EvaluateCall {
  keys: string[];
  userId: string;
  attributes: Record<string, string>;
  signal: AbortSignal | undefined;
}

interface Stub {
  client: NexusClient;
  /** Every `evaluate-ab` call the provider made, in order. */
  calls: EvaluateCall[];
  unsubscribe: ReturnType<typeof vi.fn>;
  /** Fires the client's change listener for a new snapshot, as a sync would. */
  notify(): void;
  /**
   * Fires the change listener without replacing the snapshot, as a stream state
   * transition or a 304 does. The client calls its listeners for those too, and
   * nothing about the configuration has moved.
   */
  notifyWithoutChange(): void;
  /** Adds a flag to the snapshot after the provider has already fetched. */
  addFlag(key: string, active: boolean): void;
  /** Puts the client into (a reason) or out of (`null`) its degraded state; billing degrades with no reason. */
  setDegraded(reason: NexusHaltReason | null, degraded?: boolean): void;
}

/**
 * A client stub.
 *
 * `evaluateAB` answers with the negation of the snapshot value by default, so a
 * targeted answer is visibly not the snapshot one - a test that asserted the two
 * happened to agree would pass whether or not targeting ran.
 */
function makeClient(
  options: {
    flags?: Record<string, boolean>;
    configs?: Record<string, unknown>;
    evaluate?: (call: EvaluateCall) => Promise<Record<string, boolean>>;
  } = {},
): Stub {
  const flags: Record<string, boolean> = { ...options.flags };
  const configs = options.configs ?? {};
  const calls: EvaluateCall[] = [];
  const unsubscribe = vi.fn();
  let listener: (() => void) | undefined;
  let revision = 0;
  let haltReason: NexusHaltReason | null = null;
  let degraded = false;

  const client: NexusClientLike = {
    getFlag: (key, defaultValue) => flags[key] ?? defaultValue ?? false,
    hasFlag: (key) => Object.prototype.hasOwnProperty.call(flags, key),
    getFlagKeys: () => Object.keys(flags),
    getConfig: (key) => configs[key],
    get snapshotRevision() {
      return revision;
    },
    get degraded() {
      return degraded;
    },
    get haltReason() {
      return haltReason;
    },
    subscribe: (l) => {
      listener = l;
      return unsubscribe;
    },
    evaluateAB: async (keys, userId, attributes, signal) => {
      const call: EvaluateCall = { keys, userId, attributes: attributes ?? {}, signal };
      calls.push(call);
      if (options.evaluate) return options.evaluate(call);
      return Object.fromEntries(keys.map((key) => [key, !(flags[key] ?? false)]));
    },
  };

  return {
    client: client as unknown as NexusClient,
    calls,
    unsubscribe,
    notify: () => {
      revision += 1;
      listener?.();
    },
    notifyWithoutChange: () => listener?.(),
    addFlag: (key, active) => {
      flags[key] = active;
    },
    setDegraded: (reason, isDegraded = reason !== null) => {
      haltReason = reason;
      degraded = isDegraded;
    },
  };
}

function recordingLogger(): { logger: Logger; debug: string[][]; warn: string[][] } {
  const debug: string[][] = [];
  const warn: string[][] = [];
  const render = (args: unknown[]): string[] => args.map((a) => JSON.stringify(a) ?? String(a));
  return {
    debug,
    warn,
    logger: {
      debug: (...args: unknown[]) => debug.push(render(args)),
      info: () => undefined,
      warn: (...args: unknown[]) => warn.push(render(args)),
      error: () => undefined,
    },
  };
}

/** Lets a `void`-dispatched refresh settle before the assertions run. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

describe('NexusVueProvider - lifecycle', () => {
  it('subscribes on initialize and unsubscribes on close', async () => {
    const stub = makeClient();
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize(noopCtx);
    await provider.onClose();

    expect(stub.unsubscribe).toHaveBeenCalledOnce();
  });

  it('does not leave a second listener behind when initialised twice', async () => {
    const stub = makeClient();
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize(noopCtx);
    await provider.initialize(noopCtx);

    // The first listener is removed by the second initialize; nothing else could
    // reach it afterwards.
    expect(stub.unsubscribe).toHaveBeenCalledOnce();
    await provider.onClose();
    expect(stub.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('closes cleanly without a prior initialize', async () => {
    const stub = makeClient();
    const provider = new NexusVueProvider(stub.client);

    await expect(provider.onClose()).resolves.toBeUndefined();
    expect(stub.unsubscribe).not.toHaveBeenCalled();
  });

  it('emits ConfigurationChanged when the client reports a change', async () => {
    const stub = makeClient();
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize(noopCtx);

    const handler = vi.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);
    stub.notify();
    await flush();

    expect(handler).toHaveBeenCalledOnce();
  });

  it('reports its metadata and paradigm', () => {
    const provider = createOpenFeatureProvider(makeClient().client);
    expect(provider).toBeInstanceOf(NexusVueProvider);
    expect(provider.metadata.name).toBe('Nexus Vue Provider');
    expect(provider.runsOn).toBe('client');
  });
});

// ── Boolean evaluation, untargeted ───────────────────────────────────────────

describe('NexusVueProvider - boolean evaluation without an identity', () => {
  it('serves the snapshot as STATIC, and makes no request', async () => {
    const stub = makeClient({ flags: { 'demo.flag': true } });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize(noopCtx);

    const result = provider.resolveBooleanEvaluation('demo.flag', false, noopCtx, noopLogger);

    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
    expect(result.variant).toBe('true');
    expect(stub.calls).toHaveLength(0);
  });

  it('spells a false variant in lowercase, as every other bridge does', async () => {
    const stub = makeClient({ flags: { 'demo.off': false } });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize(noopCtx);

    const result = provider.resolveBooleanEvaluation('demo.off', true, noopCtx, noopLogger);

    expect(result.value).toBe(false);
    expect(result.variant).toBe('false');
  });

  it('reports a flag the service does not define as FLAG_NOT_FOUND', async () => {
    const stub = makeClient({ flags: { 'demo.flag': true } });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize({ targetingKey: 'user-1' });

    // An unknown key must not reach `evaluate-ab`: the backend answers `false`
    // for a key it does not know, which is indistinguishable from a real value.
    const before = stub.calls.length;
    const result = provider.resolveBooleanEvaluation(
      'typo.flag',
      true,
      { targetingKey: 'user-1' },
      noopLogger,
    );

    expect(result.value).toBe(true);
    // OpenFeature spec 1.4.7: an error resolution carries reason ERROR.
    expect(result.reason).toBe(StandardResolutionReasons.ERROR);
    expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
    expect(result.errorMessage).toContain('typo.flag');
    expect(stub.calls).toHaveLength(before);
  });
});

// ── Boolean evaluation, targeted ─────────────────────────────────────────────

describe('NexusVueProvider - boolean evaluation with an identity', () => {
  it('fetches at initialize and resolves as TARGETING_MATCH', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1', plan: 'pro' });

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]).toMatchObject({
      keys: ['demo.flag'],
      userId: 'user-1',
      attributes: { plan: 'pro' },
    });

    const result = provider.resolveBooleanEvaluation(
      'demo.flag',
      false,
      { targetingKey: 'user-1', plan: 'pro' },
      noopLogger,
    );
    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
    expect(result.variant).toBe('true');
  });

  it('asks once for every flag in the snapshot, however many are evaluated', async () => {
    const stub = makeClient({ flags: { one: false, two: false, three: false } });
    const provider = new NexusVueProvider(stub.client);
    const ctx = { targetingKey: 'user-1' };

    await provider.initialize(ctx);
    for (const key of ['one', 'two', 'three']) {
      expect(provider.resolveBooleanEvaluation(key, false, ctx, noopLogger).reason).toBe(
        StandardResolutionReasons.TARGETING_MATCH,
      );
    }

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]!.keys).toEqual(['one', 'two', 'three']);
  });

  it('splits a snapshot larger than the endpoint cap into successive calls', async () => {
    const flags = Object.fromEntries(
      Array.from({ length: 250 }, (_, i) => [`flag.${String(i)}`, false]),
    );
    const stub = makeClient({ flags });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });

    expect(stub.calls.map((c) => c.keys.length)).toEqual([200, 50]);
  });

  it('replaces the stored answers when the identity changes', async () => {
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: ({ userId }) => Promise.resolve({ 'demo.flag': userId === 'user-2' }),
    });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });
    expect(
      provider.resolveBooleanEvaluation('demo.flag', false, { targetingKey: 'user-1' }, noopLogger)
        .value,
    ).toBe(false);

    await provider.onContextChange({ targetingKey: 'user-1' }, { targetingKey: 'user-2' });

    expect(stub.calls).toHaveLength(2);
    const result = provider.resolveBooleanEvaluation(
      'demo.flag',
      false,
      { targetingKey: 'user-2' },
      noopLogger,
    );
    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
  });

  it('makes no request for a context whose contents did not change', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1', plan: 'pro' });
    // A context object rebuilt with the same contents is a re-render, not a new
    // question.
    await provider.onContextChange(
      { targetingKey: 'user-1', plan: 'pro' },
      { targetingKey: 'user-1', plan: 'pro' },
    );

    expect(stub.calls).toHaveLength(1);
  });

  it('re-asks when an attribute changes under the same identity', async () => {
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: ({ attributes }) => Promise.resolve({ 'demo.flag': attributes.plan === 'pro' }),
    });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1', plan: 'free' });
    expect(
      provider.resolveBooleanEvaluation(
        'demo.flag',
        false,
        { targetingKey: 'user-1', plan: 'free' },
        noopLogger,
      ).value,
    ).toBe(false);

    // A cohort rule matches on attributes, so the same user on a different plan
    // is a different question. Comparing the targeting key alone would keep
    // reporting the free-plan answer as TARGETING_MATCH.
    await provider.onContextChange(
      { targetingKey: 'user-1', plan: 'free' },
      { targetingKey: 'user-1', plan: 'pro' },
    );

    expect(stub.calls).toHaveLength(2);
    expect(
      provider.resolveBooleanEvaluation(
        'demo.flag',
        false,
        { targetingKey: 'user-1', plan: 'pro' },
        noopLogger,
      ).value,
    ).toBe(true);
  });

  it('drops the identity when the context no longer carries one', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });
    await provider.onContextChange({ targetingKey: 'user-1' }, {});

    const result = provider.resolveBooleanEvaluation('demo.flag', true, {}, noopLogger);
    expect(result.value).toBe(false);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
  });

  it('answers a stale identity from the snapshot, never from another user map', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });

    // An evaluation carrying an identity the store has not fetched for must not
    // be answered out of the previous user's map.
    const result = provider.resolveBooleanEvaluation(
      'demo.flag',
      false,
      { targetingKey: 'user-9' },
      noopLogger,
    );
    expect(result.value).toBe(false);
    expect(result.reason).toBe(StandardResolutionReasons.STALE);
  });

  it('coalesces concurrent refreshes for one identity into a single request', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: async () => {
        await gate;
        return { 'demo.flag': true };
      },
    });
    const provider = new NexusVueProvider(stub.client);
    const ctx = { targetingKey: 'user-1' };

    const first = provider.initialize(ctx);
    const second = provider.onContextChange(ctx, ctx);
    release?.();
    await Promise.all([first, second]);

    expect(stub.calls).toHaveLength(1);
  });

  it('reports a flag that entered the snapshot after the fetch as STALE', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);
    const ctx = { targetingKey: 'user-1' };

    await provider.initialize(ctx);
    stub.addFlag('late.flag', true);

    const result = provider.resolveBooleanEvaluation('late.flag', false, ctx, noopLogger);
    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.STALE);
  });

  it('re-asks for the same identity when the client reports a configuration change', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });
    expect(stub.calls).toHaveLength(1);

    // Without this, a flag change arriving over the stream would update the
    // snapshot while every targeted evaluation kept serving the old answer.
    stub.notify();
    await flush();

    expect(stub.calls).toHaveLength(2);
  });

  it('spends nothing on a notification that changed no configuration', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });
    expect(stub.calls).toHaveLength(1);

    const handler = vi.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);

    // The client calls its listeners for a stream state transition and for a 304
    // as well as for a new snapshot. Acting on all of them cost one `evaluate-ab`
    // round trip per user on every connect, reconnect and fall-back-to-polling,
    // and re-rendered every component bound to a flag for a change that never
    // happened.
    stub.notifyWithoutChange();
    stub.notifyWithoutChange();
    await flush();

    expect(stub.calls).toHaveLength(1);
    expect(handler).not.toHaveBeenCalled();
  });

  it('announces each snapshot revision once, after its targeted refresh', async () => {
    let value = true;
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: () => Promise.resolve({ 'demo.flag': value }),
    });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize({ targetingKey: 'user-1' });

    const handler = vi.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);

    // One event per snapshot revision, after its targeted refresh - never a second one for the
    // refresh's own outcome.
    stub.notify();
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);

    value = false;
    stub.notify();
    await flush();
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

// ── Failure handling ─────────────────────────────────────────────────────────

describe('NexusVueProvider - when the targeted request fails', () => {
  it('serves the snapshot as STALE, with no error reported to the consumer', async () => {
    const stub = makeClient({
      flags: { 'demo.flag': true },
      evaluate: () => Promise.reject(new Error('network down')),
    });
    const { logger, debug } = recordingLogger();
    const provider = new NexusVueProvider(stub.client, { logger });
    const ctx = { targetingKey: 'user-1' };

    await provider.initialize(ctx);
    const result = provider.resolveBooleanEvaluation('demo.flag', false, ctx, noopLogger);

    // Reporting an error here would hand back the caller's default for a flag
    // that is genuinely on, because of one failed request.
    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.STALE);
    expect(result.errorCode).toBeUndefined();
    expect(result.errorMessage).toBeUndefined();
    expect(debug.some((entry) => entry.join(' ').includes('targeted evaluation failed'))).toBe(
      true,
    );
  });

  it('keeps the previous answers rather than flipping a flag back', async () => {
    let fail = false;
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: () =>
        fail ? Promise.reject(new Error('network down')) : Promise.resolve({ 'demo.flag': true }),
    });
    const provider = new NexusVueProvider(stub.client);
    const ctx = { targetingKey: 'user-1' };

    await provider.initialize(ctx);
    fail = true;
    stub.notify();
    await flush();

    // Clearing the map on a failed refresh would turn a transient error into a
    // visible flag flip for every component bound to it.
    const result = provider.resolveBooleanEvaluation('demo.flag', false, ctx, noopLogger);
    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
  });

  it('treats an inactive add-on as the snapshot being authoritative, and throttles', async () => {
    const addonMissing = Object.assign(new Error('no add-on'), {
      name: 'NexusAbAddonNotAvailableError',
    });
    const stub = makeClient({
      flags: { 'demo.flag': true },
      evaluate: () => Promise.reject(addonMissing),
    });
    const { logger, debug } = recordingLogger();
    const provider = new NexusVueProvider(stub.client, { logger, addonSuppressionMs: 60_000 });
    const ctx = { targetingKey: 'user-1' };

    await provider.initialize(ctx);
    expect(stub.calls).toHaveLength(1);

    const result = provider.resolveBooleanEvaluation('demo.flag', false, ctx, noopLogger);
    // For a project without the add-on the snapshot *is* authoritative, so this
    // is STATIC rather than STALE.
    expect(result.value).toBe(true);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
    expect(debug.some((entry) => entry.join(' ').includes('add-on is not active'))).toBe(true);

    stub.notify();
    await flush();
    expect(stub.calls).toHaveLength(1);
  });

  it('retries once the suppression window has passed - a throttle, not a latch', async () => {
    let attempts = 0;
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: () => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(
            Object.assign(new Error('no add-on'), { name: 'NexusAbAddonNotAvailableError' }),
          );
        }
        return Promise.resolve({ 'demo.flag': true });
      },
    });
    const provider = new NexusVueProvider(stub.client, { addonSuppressionMs: 10 });
    const ctx = { targetingKey: 'user-1' };

    await provider.initialize(ctx);
    await new Promise((resolve) => setTimeout(resolve, 20));

    stub.notify();
    await flush();

    // A project that buys the add-on starts getting targeted results with
    // nothing to restart.
    expect(attempts).toBe(2);
    expect(provider.resolveBooleanEvaluation('demo.flag', false, ctx, noopLogger).reason).toBe(
      StandardResolutionReasons.TARGETING_MATCH,
    );
  });
});

// ── Context attributes ──────────────────────────────────────────────────────

describe('NexusVueProvider - context attributes', () => {
  it('sends string fields, and drops a non-string one with a diagnostic', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const { logger, warn } = recordingLogger();
    const provider = new NexusVueProvider(stub.client, { logger });

    await provider.initialize({
      targetingKey: 'user-1',
      plan: 'pro',
      age: 30,
      beta: true,
      tags: ['a'],
      missing: null,
    });

    // Coercing these would produce a value that matches no cohort rule, which is
    // harder to diagnose than an absent one.
    expect(stub.calls[0]!.attributes).toEqual({ plan: 'pro' });
    // Reported at warn: the symptom is a cohort rule that never matches for
    // anyone, and the default OpenFeature logger discards debug.
    const dropped = warn.filter((entry) => entry.join(' ').includes('dropping non-string'));
    expect(dropped).toHaveLength(4);
    expect(dropped.some((entry) => entry.join(' ').includes('"number"'))).toBe(true);
    expect(dropped.some((entry) => entry.join(' ').includes('"array"'))).toBe(true);
    expect(dropped.some((entry) => entry.join(' ').includes('"null"'))).toBe(true);
  });

  it('never sends the targeting key as an attribute as well', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: 'user-1' });

    expect(stub.calls[0]!.userId).toBe('user-1');
    expect(stub.calls[0]!.attributes).toEqual({});
  });

  it('treats an empty targeting key as no identity at all', async () => {
    const stub = makeClient({ flags: { 'demo.flag': true } });
    const provider = new NexusVueProvider(stub.client);

    await provider.initialize({ targetingKey: '' });

    expect(stub.calls).toHaveLength(0);
    expect(
      provider.resolveBooleanEvaluation('demo.flag', false, { targetingKey: '' }, noopLogger)
        .reason,
    ).toBe(StandardResolutionReasons.STATIC);
  });

  it('makes no request when the snapshot holds no flags', async () => {
    const stub = makeClient({ flags: {} });
    const provider = new NexusVueProvider(stub.client);

    // The endpoint's `keys` field is required and rejects an empty array.
    await provider.initialize({ targetingKey: 'user-1' });

    expect(stub.calls).toHaveLength(0);
  });
});

// ── Config-backed resolutions ────────────────────────────────────────────────

describe('NexusVueProvider - string resolution', () => {
  let provider: NexusVueProvider;

  beforeEach(async () => {
    provider = new NexusVueProvider(
      makeClient({ configs: { greeting: 'hello', count: 42, nothing: null } }).client,
    );
    await provider.initialize(noopCtx);
  });

  it('resolves a string config as STATIC, with the value as the variant', () => {
    const result = provider.resolveStringEvaluation('greeting', 'default', noopCtx, noopLogger);
    expect(result.value).toBe('hello');
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
    expect(result.variant).toBe('hello');
  });

  it('reports an absent key as FLAG_NOT_FOUND', () => {
    const result = provider.resolveStringEvaluation('missing', 'default', noopCtx, noopLogger);
    expect(result.value).toBe('default');
    expect(result.reason).toBe(StandardResolutionReasons.ERROR);
    expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
  });

  it('reports a JSON null the same way as an absent key', () => {
    const result = provider.resolveStringEvaluation('nothing', 'default', noopCtx, noopLogger);
    expect(result.value).toBe('default');
    expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
  });

  it('reports a non-string config as TYPE_MISMATCH, naming what arrived', () => {
    const result = provider.resolveStringEvaluation('count', 'default', noopCtx, noopLogger);
    expect(result.value).toBe('default');
    expect(result.reason).toBe(StandardResolutionReasons.ERROR);
    expect(result.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
    expect(result.errorMessage).toContain('number');
  });
});

describe('NexusVueProvider - number resolution', () => {
  function providerFor(configs: Record<string, unknown>): NexusVueProvider {
    return new NexusVueProvider(makeClient({ configs }).client);
  }

  it('resolves a number config as STATIC', () => {
    const result = providerFor({ count: 99 }).resolveNumberEvaluation(
      'count',
      0,
      noopCtx,
      noopLogger,
    );
    expect(result.value).toBe(99);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
    expect(result.variant).toBe('99');
  });

  it.each([
    ['a numeric string', '3.14'],
    ['a boolean', true],
    ['an empty string', ''],
    ['an empty array', []],
  ])('reports %s as TYPE_MISMATCH rather than coercing it', (_name, value) => {
    // `Number()` accepted all of these: `Number(true)` is 1, and `Number("")`
    // and `Number([])` are both 0, so a confident-looking zero came back as a
    // successful static resolution.
    const result = providerFor({ bad: value }).resolveNumberEvaluation(
      'bad',
      7,
      noopCtx,
      noopLogger,
    );
    expect(result.value).toBe(7);
    expect(result.reason).toBe(StandardResolutionReasons.ERROR);
    expect(result.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
  });

  it('reports a JSON null as FLAG_NOT_FOUND, not as zero', () => {
    const result = providerFor({ nothing: null }).resolveNumberEvaluation(
      'nothing',
      7,
      noopCtx,
      noopLogger,
    );
    expect(result.value).toBe(7);
    expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
  });

  it('accepts a bigint that a number holds exactly', () => {
    const result = providerFor({ big: 42n }).resolveNumberEvaluation('big', 0, noopCtx, noopLogger);
    expect(result.value).toBe(42);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
  });

  it('refuses a bigint beyond the safe-integer range rather than rounding it', () => {
    // The SDK decodes an integer above 2^53 as a bigint precisely so it is not
    // rounded; handing back a rounded number here would undo that.
    const result = providerFor({ big: 9007199254740993n }).resolveNumberEvaluation(
      'big',
      0,
      noopCtx,
      noopLogger,
    );
    expect(result.value).toBe(0);
    expect(result.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
  });
});

describe('NexusVueProvider - object resolution', () => {
  function providerFor(configs: Record<string, unknown>): NexusVueProvider {
    return new NexusVueProvider(makeClient({ configs }).client);
  }

  it('resolves an object config as STATIC, and carries no variant', () => {
    const value = { a: 1, b: 'two' };
    const result = providerFor({ 'my.obj': value }).resolveObjectEvaluation(
      'my.obj',
      {},
      noopCtx,
      noopLogger,
    );
    expect(result.value).toEqual(value);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
    // A composite has no short semantic identifier; serialising one would produce
    // an unbounded string nobody can use as a variant name.
    expect(result.variant).toBeUndefined();
  });

  it('resolves an array config', () => {
    const result = providerFor({ list: [1, 2] }).resolveObjectEvaluation(
      'list',
      [],
      noopCtx,
      noopLogger,
    );
    expect(result.value).toEqual([1, 2]);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
  });

  it('reports a primitive as TYPE_MISMATCH', () => {
    const result = providerFor({ bad: 'not-an-object' }).resolveObjectEvaluation(
      'bad',
      {},
      noopCtx,
      noopLogger,
    );
    expect(result.value).toEqual({});
    expect(result.reason).toBe(StandardResolutionReasons.ERROR);
    expect(result.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
  });

  it('reports a JSON null as FLAG_NOT_FOUND', () => {
    const result = providerFor({ nothing: null }).resolveObjectEvaluation(
      'nothing',
      {},
      noopCtx,
      noopLogger,
    );
    expect(result.value).toEqual({});
    expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
  });

  it('carries an integer beyond 2^53 as its exact decimal string, at any depth', () => {
    const result = providerFor({
      payload: {
        tenant: 'acme',
        snowflake: 9007199254740993n,
        nested: { id: 9007199254740993n },
      },
    }).resolveObjectEvaluation('payload', {}, noopCtx, noopLogger);
    expect(result.reason).toBe(StandardResolutionReasons.STATIC);
    expect(result.value).toEqual({
      tenant: 'acme',
      snowflake: '9007199254740993',
      nested: { id: '9007199254740993' },
    });
    // The assertion that would have caught the defect: a bigint left in the
    // structure throws "Do not know how to serialize a BigInt" here.
    expect(() => JSON.stringify(result.value)).not.toThrow();
  });

  it('carries an out-of-range integer inside an array as its exact decimal string', () => {
    const result = providerFor({ ids: [3, 9007199254740993n] }).resolveObjectEvaluation(
      'ids',
      [],
      noopCtx,
      noopLogger,
    );
    expect(result.value).toEqual([3, '9007199254740993']);
    expect(() => JSON.stringify(result.value)).not.toThrow();
  });

  it('leaves ordinary numbers unchanged, and the scalar path still refuses the large value', () => {
    // The two paths differ on purpose: resolveNumberEvaluation answers
    // TYPE_MISMATCH because the caller asked for a number and cannot have one
    // exactly, while the object exists and failing the whole structure over one
    // field would lose the rest of it.
    const provider = providerFor({
      payload: { retries: 3, ratio: 0.25 },
      big: 9007199254740993n,
    });
    const composite = provider.resolveObjectEvaluation('payload', {}, noopCtx, noopLogger);
    expect(composite.value).toEqual({ retries: 3, ratio: 0.25 });
    const scalar = provider.resolveNumberEvaluation('big', 0, noopCtx, noopLogger);
    expect(scalar.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
  });
});

// ── Audit 2611: OpenFeature contract ─────────────────────────────────────────

function abortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/** An `evaluate` that answers after `ms`, or rejects at once when its request is aborted. */
function delayed(
  answer: (call: EvaluateCall) => Record<string, boolean>,
  ms: number,
): (call: EvaluateCall) => Promise<Record<string, boolean>> {
  return (call) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(answer(call));
      }, ms);
      call.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(abortError());
      });
    });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('NexusVueProvider - OpenFeature contract', () => {
  it('declares itself domain scoped', () => {
    expect(new NexusVueProvider(makeClient().client).domainScoped).toBe(true);
  });

  it('the SDK refuses to bind one instance to a second domain', async () => {
    const provider = new NexusVueProvider(makeClient().client);
    try {
      await OpenFeature.setProviderAndWait('domain-a', provider);
      expect(() => OpenFeature.setProvider('domain-b', provider)).toThrow();
    } finally {
      await OpenFeature.clearProviders();
    }
  });

  it('reports STALE for every resolution while the client is degraded, then Ready on recovery', async () => {
    const stub = makeClient({
      flags: { 'demo.flag': true },
      configs: { title: 'Hi', port: 8080, theme: { dark: true } },
    });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize(noopCtx);
    const stale = vi.fn();
    const ready = vi.fn();
    provider.events.addHandler(ProviderEvents.Stale, stale);
    provider.events.addHandler(ProviderEvents.Ready, ready);

    stub.setDegraded('service_locked');
    stub.notifyWithoutChange();
    stub.notifyWithoutChange();
    await flush();

    expect(stale).toHaveBeenCalledOnce();
    expect(JSON.stringify(stale.mock.calls[0])).toContain('service_locked');
    const stalled = [
      provider.resolveBooleanEvaluation('demo.flag', false, noopCtx, noopLogger),
      provider.resolveStringEvaluation('title', '', noopCtx, noopLogger),
      provider.resolveNumberEvaluation('port', 0, noopCtx, noopLogger),
      provider.resolveObjectEvaluation('theme', {}, noopCtx, noopLogger),
    ];
    expect(stalled.map((r) => r.reason)).toEqual(Array(4).fill(StandardResolutionReasons.STALE));
    expect(stalled.map((r) => r.value)).toEqual([true, 'Hi', 8080, { dark: true }]);

    stub.setDegraded(null);
    stub.notifyWithoutChange();
    await flush();

    expect(ready).toHaveBeenCalledOnce();
    expect(provider.resolveBooleanEvaluation('demo.flag', false, noopCtx, noopLogger).reason).toBe(
      StandardResolutionReasons.STATIC,
    );
  });

  it('emits no Ready, Stale or ConfigurationChanged of its own at startup', async () => {
    const stub = makeClient({ flags: { 'demo.flag': true } });
    stub.setDegraded('unauthorized');
    const provider = new NexusVueProvider(stub.client);
    const events = vi.fn();
    for (const e of [
      ProviderEvents.Ready,
      ProviderEvents.Stale,
      ProviderEvents.ConfigurationChanged,
    ]) {
      provider.events.addHandler(e, events);
    }

    await provider.initialize({ targetingKey: 'user-1' });
    stub.notifyWithoutChange();
    await flush();

    expect(events).not.toHaveBeenCalled();
  });

  it('announces ConfigurationChanged once, after the newest targeted values are in place', async () => {
    let round = 0;
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client, { logger: recordingLogger().logger });
    await provider.initialize({ targetingKey: 'user-1' });
    const ctx = { targetingKey: 'user-1' };

    const seen: boolean[] = [];
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, () => {
      seen.push(provider.resolveBooleanEvaluation('demo.flag', true, ctx, noopLogger).value);
    });
    // Revision 1's answer is slow; revision 2 supersedes it before it lands.
    stub.client.evaluateAB = (keys, userId, attributes, signal) => {
      round += 1;
      const call: EvaluateCall = { keys, userId, attributes: attributes ?? {}, signal };
      stub.calls.push(call);
      return round === 1
        ? delayed(() => ({ 'demo.flag': false }), 40)(call)
        : delayed(() => ({ 'demo.flag': true }), 10)(call);
    };
    stub.notify();
    await sleep(5);
    stub.notify();
    await sleep(80);

    expect(stub.calls.at(-2)?.signal?.aborted).toBe(true);
    expect(seen).toEqual([true]);
  });

  it('a downgrade with a failing refresh resolves STALE, never the previous TARGETING_MATCH', async () => {
    let fail = false;
    const stub = makeClient({
      flags: { 'admin.panel': false },
      evaluate: (call) =>
        fail
          ? Promise.reject(new Error('nexus: server error 503'))
          : Promise.resolve({ 'admin.panel': call.attributes.role === 'admin' }),
    });
    const provider = new NexusVueProvider(stub.client, { logger: recordingLogger().logger });
    const admin = { targetingKey: 'user-1', role: 'admin' };
    await provider.initialize(admin);
    expect(
      provider.resolveBooleanEvaluation('admin.panel', false, admin, noopLogger),
    ).toMatchObject({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
    });

    fail = true;
    const viewer = { targetingKey: 'user-1', role: 'viewer' };
    await provider.onContextChange(admin, viewer);

    expect(
      provider.resolveBooleanEvaluation('admin.panel', false, viewer, noopLogger),
    ).toMatchObject({
      value: false,
      reason: StandardResolutionReasons.STALE,
    });
  });

  it('a new identity during a quarantine hold resolves STALE, never the previous user', async () => {
    let quarantined = false;
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: () => {
        if (!quarantined) return Promise.resolve({ 'demo.flag': true });
        const err = Object.assign(new Error('quarantined'), {
          name: 'NexusQuarantinedError',
          expiresAt: new Date(Date.now() + 60_000),
        });
        return Promise.reject(err);
      },
    });
    const provider = new NexusVueProvider(stub.client, { logger: recordingLogger().logger });
    const first = { targetingKey: 'user-1' };
    await provider.initialize(first);
    quarantined = true;
    stub.notify();
    await flush();
    const calls = stub.calls.length;

    const second = { targetingKey: 'user-2' };
    expect(provider.onContextChange(first, second)).toBeUndefined();
    await flush();

    expect(stub.calls).toHaveLength(calls);
    expect(provider.resolveBooleanEvaluation('demo.flag', false, second, noopLogger)).toMatchObject(
      {
        value: false,
        reason: StandardResolutionReasons.STALE,
      },
    );
  });

  it('onContextChange returns nothing when no fetch is needed', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);
    const ctx = { targetingKey: 'user-1', plan: 'pro' };
    await provider.initialize(ctx);

    expect(provider.onContextChange(ctx, { ...ctx })).toBeUndefined();
    expect(provider.onContextChange(ctx, { targetingKey: 'user-2' })).toBeInstanceOf(Promise);
  });

  it('clears the targeted answers when the identity is removed', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = new NexusVueProvider(stub.client);
    const ctx = { targetingKey: 'user-1' };
    await provider.initialize(ctx);

    expect(provider.onContextChange(ctx, {})).toBeUndefined();
    await flush();

    expect(provider.resolveBooleanEvaluation('demo.flag', true, ctx, noopLogger).reason).toBe(
      StandardResolutionReasons.STALE,
    );
  });

  it('forwards an abort signal and aborts it on close', async () => {
    const stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: delayed(() => ({ 'demo.flag': true }), 1_000),
    });
    const provider = new NexusVueProvider(stub.client);
    void provider.initialize({ targetingKey: 'user-1' });
    await flush();
    const signal = stub.calls[0]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    await provider.onClose();

    expect(signal?.aborted).toBe(true);
  });

  it('works end to end through the OpenFeature Web SDK', async () => {
    const stub = makeClient({ flags: { 'demo.flag': false } });
    const provider = createOpenFeatureProvider(stub.client);
    try {
      await OpenFeature.setProviderAndWait(provider);
      const client = OpenFeature.getClient();
      expect(client.getBooleanDetails('demo.flag', true).reason).toBe(
        StandardResolutionReasons.STATIC,
      );

      await OpenFeature.setContext({ targetingKey: 'user-1' });
      expect(client.getBooleanDetails('demo.flag', false)).toMatchObject({
        value: true,
        reason: StandardResolutionReasons.TARGETING_MATCH,
      });
      expect(() => OpenFeature.setProvider('other-domain', provider)).toThrow();
    } finally {
      await OpenFeature.clearProviders();
      await OpenFeature.clearContexts();
    }
  });

  it('reports a config nested past the depth cap as PARSE_ERROR', () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 70; i += 1) deep = { next: deep };
    const provider = new NexusVueProvider(makeClient({ configs: { deep } }).client);

    expect(provider.resolveObjectEvaluation('deep', { d: 1 }, noopCtx, noopLogger)).toMatchObject({
      value: { d: 1 },
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.PARSE_ERROR,
    });
  });

  it('lets an unexpected conversion failure propagate', () => {
    const hostile = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get: () => {
        throw new Error('getter failed');
      },
    });
    const provider = new NexusVueProvider(makeClient({ configs: { hostile } }).client);

    expect(() => provider.resolveObjectEvaluation('hostile', {}, noopCtx, noopLogger)).toThrow(
      'getter failed',
    );
  });

  it('takes in a revision that moved during initialize silently, then announces the next', async () => {
    let calls = 0;
    const stub: Stub = makeClient({
      flags: { 'demo.flag': false },
      evaluate: () => {
        calls += 1;
        // A sync lands while the first targeted request is in flight; nothing is subscribed yet.
        if (calls === 1) stub.notify();
        return Promise.resolve({ 'demo.flag': true });
      },
    });
    const provider = new NexusVueProvider(stub.client);
    const changed = vi.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, changed);

    await provider.initialize({ targetingKey: 'user-1' });
    expect(calls).toBe(2);
    expect(changed).not.toHaveBeenCalled();

    stub.notify();
    await flush();
    expect(changed).toHaveBeenCalledOnce();
  });

  it('names a degraded state that has no halt reason', async () => {
    const stub = makeClient({ flags: { 'demo.flag': true } });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize(noopCtx);
    const stale = vi.fn();
    provider.events.addHandler(ProviderEvents.Stale, stale);

    stub.setDegraded(null, true);
    stub.notifyWithoutChange();

    expect(JSON.stringify(stale.mock.calls[0])).toContain('(degraded)');
  });

  it('makes no request for a context that never arrived, nor after close', async () => {
    const stub = makeClient({ flags: { 'demo.flag': true } });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize();
    expect(stub.calls).toHaveLength(0);

    await provider.onClose();
    expect(provider.onContextChange({}, { targetingKey: 'user-1' })).toBeUndefined();
    await flush();
    expect(stub.calls).toHaveLength(0);
  });
});

describe('NexusVueProvider - superseded refreshes', () => {
  interface Gate {
    evaluate(): Promise<Record<string, boolean>>;
    /** From now on, requests wait until released. */
    hold(): void;
    release(): void;
  }

  /** An evaluate-ab that can be held, so a refresh can be caught in flight. */
  function gate(): Gate {
    const waiting: (() => void)[] = [];
    let held = false;
    return {
      evaluate: () =>
        held
          ? new Promise((resolve) => waiting.push(() => { resolve({ 'demo.flag': true }); }))
          : Promise.resolve({ 'demo.flag': true }),
      hold: () => { held = true; },
      release: () => {
        held = false;
        for (const go of waiting.splice(0)) go();
      },
    };
  }

  it('announces nothing for a revision whose refresh outlives onClose', async () => {
    const g = gate();
    const stub = makeClient({ flags: { 'demo.flag': false }, evaluate: () => g.evaluate() });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize({ targetingKey: 'user-1' });
    const handler = vi.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);

    g.hold();
    stub.notify();
    await flush();
    await provider.onClose();
    g.release();
    await flush();

    expect(handler).not.toHaveBeenCalled();
  });

  it('announces nothing for a revision whose refresh outlives a re-initialise', async () => {
    const g = gate();
    const stub = makeClient({ flags: { 'demo.flag': false }, evaluate: () => g.evaluate() });
    const provider = new NexusVueProvider(stub.client);
    await provider.initialize({ targetingKey: 'user-1' });
    const handler = vi.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);

    g.hold();
    stub.notify();
    await flush();
    const reinit = provider.initialize({ targetingKey: 'user-1' });
    g.release();
    await reinit;
    await flush();

    expect(handler).not.toHaveBeenCalled();
  });

  it('a downgrade whose refresh is still in flight resolves STALE, never the previous TARGETING_MATCH', async () => {
    const g = gate();
    const stub = makeClient({ flags: { 'demo.flag': false }, evaluate: () => g.evaluate() });
    const provider = new NexusVueProvider(stub.client);
    const pro = { targetingKey: 'user-1', plan: 'pro' };
    const free = { targetingKey: 'user-1', plan: 'free' };
    await provider.initialize(pro);
    expect(provider.resolveBooleanEvaluation('demo.flag', false, pro, noopLogger).reason).toBe(
      StandardResolutionReasons.TARGETING_MATCH,
    );

    g.hold();
    const changing = provider.onContextChange(pro, free);
    const result = provider.resolveBooleanEvaluation('demo.flag', false, free, noopLogger);
    expect(result.reason).toBe(StandardResolutionReasons.STALE);
    expect(result.value).toBe(false);
    g.release();
    await changing;
  });
});
