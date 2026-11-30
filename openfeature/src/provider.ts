import {
  type EvaluationContext,
  type JsonValue,
  type Logger,
  type Provider,
  type ProviderMetadata,
  type ResolutionDetails,
  OpenFeatureEventEmitter,
  ProviderEvents,
  ErrorCode,
  StandardResolutionReasons,
} from '@openfeature/web-sdk';
import type { NexusClient } from '@westyx-nexus/sdk-vue';
import { toJsonValue } from './bridge/json-value';
import { type NexusProviderOptions, type ResolvedOptions, resolveOptions } from './bridge/options';
import { TargetingStore, readTargetingKey } from './bridge/targeting';

/**
 * OpenFeature bridge provider wrapping an existing `NexusClient`.
 *
 * Bridges the Westyx Nexus Vue SDK into the OpenFeature Web SDK. Pass an
 * already-initialised `NexusClient` instance - the provider does not create or own
 * the client lifecycle, and opens no second connection and no second cache.
 *
 * Feature flags (`getFlag`) are exposed as boolean evaluations. Config values
 * (`getConfig`) are exposed as string / number / object evaluations.
 *
 * **Per-user targeting.** When the evaluation context carries a `targetingKey`,
 * boolean evaluations answer with the flag's value *for that user*, so AB tests,
 * cohort rules and percentage rollouts apply. The Web SDK's paradigm is a static
 * evaluation context and `resolveBooleanEvaluation` is synchronous, so the
 * provider asks the service when the context changes rather than during an
 * evaluation: `setContext` is awaited, and every evaluation afterwards is a local
 * read. One round trip covers every flag in the snapshot, so a page reading twenty
 * flags costs one call, and the answers are refreshed again whenever the client
 * reports a configuration change.
 *
 * Only string context fields are sent. The service's cohort matcher compares
 * strings with `eq` / `neq` / `in`, so a non-string field cannot participate in a
 * rule; one is dropped and reported through the provider's logger rather than
 * stringified.
 *
 * Non-boolean resolutions map to config values and are never targeted:
 * `evaluate-ab` is a flag concept, so there is no such thing as a targeted config
 * value.
 *
 * @example
 * ```ts
 * import { OpenFeature } from '@openfeature/vue-sdk';
 * import { createOpenFeatureProvider } from '@westyx-nexus/openfeature-provider-vue';
 *
 * const client = await NexusClient.create({ baseUrl: '...', apiKey: 'wxp_...' });
 * await OpenFeature.setProviderAndWait(createOpenFeatureProvider(client));
 *
 * // once the user is known
 * await OpenFeature.setContext({ targetingKey: user.id, plan: user.plan });
 * ```
 */
export class NexusVueProvider implements Provider {
  readonly runsOn = 'client' as const;
  readonly metadata: ProviderMetadata = { name: 'Nexus Vue Provider' };
  /** One context and one targeting store per instance, so the SDK refuses to bind it to two domains. */
  readonly domainScoped = true;
  readonly events = new OpenFeatureEventEmitter();

  private readonly options: ResolvedOptions;
  private readonly store: TargetingStore;
  private unsubscribe: (() => void) | undefined;
  private closed = false;

  /** Bumped by every `initialize` and by `onClose`, so a superseded one announces nothing. */
  #initEpoch = 0;

  /**
   * The newest snapshot revision a notification has been acted on for, so a
   * notification that changed no configuration is not mistaken for one.
   */
  private seenRevision = -1;

  /** The newest revision a ConfigurationChanged was emitted for. */
  #announcedRevision = -1;

  /** Whether the last status event was Stale, so Stale and Ready alternate. */
  #staleAnnounced = false;

  /** The context in force, so a configuration change can re-ask for it. */
  private context: EvaluationContext | undefined;

  constructor(
    private readonly client: NexusClient,
    options?: NexusProviderOptions,
  ) {
    this.options = resolveOptions(options);
    this.store = new TargetingStore(this.options.addonSuppressionMs);
  }

  async initialize(context?: EvaluationContext): Promise<void> {
    this.closed = false;
    const epoch = ++this.#initEpoch;
    this.context = context;

    // Idempotent: re-initialising a provider that was already listening would
    // otherwise leave the first listener registered with nothing able to remove it.
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.store.clear();

    // Awaited, so a provider set up with a known user is targeted before the
    // first evaluation rather than one render later. Nothing is subscribed yet,
    // so the state the provider starts from is announced by the SDK's Ready alone.
    const startRevision = this.client.snapshotRevision;
    await this.refresh(false);
    const revision = await this.settleInitialRevision(epoch, startRevision);
    if (revision === undefined) return;

    this.seenRevision = revision;
    this.#announcedRevision = revision;
    this.#staleAnnounced = this.client.degraded;
    this.unsubscribe = this.client.subscribe(() => {
      void this.onClientChange();
    });
  }

  /**
   * Fetches the targeted values for the new context.
   *
   * The Web SDK awaits a returned Promise, which is what sequences the fetch before
   * the next evaluation. A change that would fetch nothing - no identity, a context
   * rebuilt with the same contents, or a hold in force - returns nothing, so the SDK
   * does not enter RECONCILING for it. No ConfigurationChanged is emitted here: the
   * SDK announces the context change itself.
   */
  onContextChange(
    _oldContext: EvaluationContext,
    newContext: EvaluationContext,
  ): Promise<void> | void {
    this.context = newContext;
    if (this.closed) return;
    const fetches = this.store.needsRefresh(newContext, this.client.getFlagKeys());
    // The store sees every change, fetch or not: no identity clears it, and a hold
    // drops the answers held for another context. Only a fetch is worth awaiting.
    const refreshing = this.refresh(false);
    if (!fetches) {
      void refreshing;
      return;
    }
    return refreshing;
  }

  /**
   * Releases the subscription, the held identity and the targeted values.
   *
   * Every step is synchronous; the promise is what the `Provider` interface
   * declares, not something this waits on.
   */
  onClose(): Promise<void> {
    this.closed = true;
    this.#initEpoch += 1;
    this.seenRevision = -1;
    this.#announcedRevision = -1;
    this.#staleAnnounced = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.context = undefined;
    this.store.clear();
    return Promise.resolve();
  }

  resolveBooleanEvaluation(
    flagKey: string,
    defaultValue: boolean,
    ctx: EvaluationContext,
    _logger: Logger,
  ): ResolutionDetails<boolean> {
    // Answered first, and without consulting anything else: a flag that is off
    // and a flag that does not exist are different answers, and the second one
    // must not be reported as a successful static resolution.
    if (!this.client.hasFlag(flagKey)) return notFound(defaultValue, flagKey);
    const snapshotValue = this.client.getFlag(flagKey, defaultValue);

    // A consumer that passes no identity is completely unaffected by targeting.
    const targetingKey = readTargetingKey(ctx);
    if (targetingKey === undefined) {
      return success(snapshotValue, this.reason(StandardResolutionReasons.STATIC));
    }

    // For a project without the AB Testing add-on the snapshot *is*
    // authoritative, so this is STATIC rather than STALE - there is nothing
    // stale about it.
    if (this.store.addonSuppressed) {
      return success(snapshotValue, this.reason(StandardResolutionReasons.STATIC));
    }

    const targeted = this.store.lookup(ctx, flagKey);
    if (targeted !== undefined) {
      return success(targeted, this.reason(StandardResolutionReasons.TARGETING_MATCH));
    }

    // An identity is in force and there is no targeted answer for this flag: the
    // request failed, or the flag entered the snapshot after the last one. The
    // snapshot value is real but not targeted, which is what STALE means - and
    // it is strictly better than reporting an error, which per the specification
    // would hand back the caller's default for a flag that is genuinely on.
    return success(snapshotValue, StandardResolutionReasons.STALE);
  }

  resolveStringEvaluation(
    flagKey: string,
    defaultValue: string,
    _ctx: EvaluationContext,
    _logger: Logger,
  ): ResolutionDetails<string> {
    const raw = this.client.getConfig(flagKey);
    if (raw === undefined || raw === null) return notFound(defaultValue, flagKey);
    if (typeof raw !== 'string') return typeMismatch(defaultValue, flagKey, 'a string', raw);
    return success(raw, this.reason(StandardResolutionReasons.STATIC));
  }

  resolveNumberEvaluation(
    flagKey: string,
    defaultValue: number,
    _ctx: EvaluationContext,
    _logger: Logger,
  ): ResolutionDetails<number> {
    const raw = this.client.getConfig(flagKey);
    if (raw === undefined || raw === null) return notFound(defaultValue, flagKey);

    if (typeof raw === 'number') return success(raw, this.reason(StandardResolutionReasons.STATIC));

    // A config integer beyond 2^53 is decoded as a bigint, because the SDK does
    // not round one silently. Returning it as a number would hand back a
    // different value than the one configured, so only an exactly representable
    // one converts.
    if (typeof raw === 'bigint') {
      return bigintFitsNumber(raw)
        ? success(Number(raw), this.reason(StandardResolutionReasons.STATIC))
        : typeMismatch(defaultValue, flagKey, 'a number', raw);
    }

    // Everything else is a type mismatch, and is reported as one. `Number()`
    // would have accepted most of it: `Number(true)` is 1, and `Number("")`,
    // `Number([])` and `Number(null)` are all 0, so a boolean, an empty string
    // or an empty array resolved to a confident-looking zero.
    return typeMismatch(defaultValue, flagKey, 'a number', raw);
  }

  resolveObjectEvaluation<T extends JsonValue>(
    flagKey: string,
    defaultValue: T,
    _ctx: EvaluationContext,
    _logger: Logger,
  ): ResolutionDetails<T> {
    const raw = this.client.getConfig(flagKey);
    if (raw === undefined || raw === null) return notFound(defaultValue, flagKey);
    if (typeof raw !== 'object') return typeMismatch(defaultValue, flagKey, 'an object', raw);
    // No `variant`: a composite value has no short semantic identifier, and
    // serialising one would produce an unbounded string nobody can use as a
    // variant name.
    let value: JsonValue;
    try {
      value = toJsonValue(raw);
    } catch (err) {
      // Defence in depth: the sync decoder already drops a config nested past the depth cap.
      if (!(err instanceof RangeError)) throw err;
      return {
        value: defaultValue,
        reason: StandardResolutionReasons.ERROR,
        errorCode: ErrorCode.PARSE_ERROR,
        errorMessage: `Config '${flagKey}' is nested too deeply`,
      };
    }
    return { value: value as T, reason: this.reason(StandardResolutionReasons.STATIC) };
  }

  /**
   * Re-asks the targeted answers until no revision moved during the last fetch, so a
   * configuration change that arrived while `initialize` was fetching is taken in
   * silently.
   *
   * @returns The revision the answers belong to, or `undefined` once a close or a
   *   newer `initialize` superseded this one.
   */
  private async settleInitialRevision(
    epoch: number,
    revision: number,
  ): Promise<number | undefined> {
    if (this.closed || epoch !== this.#initEpoch) return undefined;
    const current = this.client.snapshotRevision;
    if (current === revision) return revision;
    await this.refresh(true);
    return this.settleInitialRevision(epoch, current);
  }

  /**
   * Reacts to a client notification: the status first, then a configuration change.
   *
   * The client notifies for everything observable, a stream state transition
   * included, and most of those changed no flag. A new revision re-asks the targeted
   * answers for the same context, and the change is announced only once they are in
   * place, so a handler reads the new values.
   */
  private async onClientChange(): Promise<void> {
    this.announceStatus();

    const revision = this.client.snapshotRevision;
    if (revision === this.seenRevision) return;
    this.seenRevision = revision;
    const epoch = this.#initEpoch;

    await this.refresh(true);

    // A newer revision that arrived meanwhile superseded this refresh (the store
    // aborts it, so it settles first) and is the one to announce; so is anything
    // after a close or a re-initialise.
    if (
      revision !== this.seenRevision ||
      revision <= this.#announcedRevision ||
      epoch !== this.#initEpoch ||
      this.closed
    ) {
      return;
    }
    this.#announcedRevision = revision;
    this.events.emit(ProviderEvents.ConfigurationChanged);
  }

  /** Emits Stale when the client starts serving a snapshot it cannot refresh, and Ready once it can. */
  private announceStatus(): void {
    const degraded = this.client.degraded;
    if (degraded === this.#staleAnnounced) return;
    this.#staleAnnounced = degraded;
    if (degraded) {
      this.events.emit(ProviderEvents.Stale, {
        message: `nexus-openfeature: serving cached values (${this.client.haltReason ?? 'degraded'})`,
      });
    } else {
      this.events.emit(ProviderEvents.Ready);
    }
  }

  /** `STALE` while the client cannot refresh its snapshot, the resolution's own reason otherwise. */
  private reason(normal: string): string {
    return this.client.degraded ? StandardResolutionReasons.STALE : normal;
  }

  /** Runs a targeted refresh for the context in force. */
  private async refresh(force: boolean): Promise<void> {
    const context = this.context;
    if (this.closed || context === undefined) return;

    await this.store.refresh(
      context,
      this.client.getFlagKeys(),
      (keys, userId, attributes, signal) =>
        this.client.evaluateAB(keys, userId, attributes, signal),
      this.options.logger,
      force,
    );
  }
}

/**
 * Creates an OpenFeature `Provider` wrapping an existing `NexusClient`.
 *
 * Convenience factory - equivalent to `new NexusVueProvider(client, options)`.
 */
export function createOpenFeatureProvider(
  client: NexusClient,
  options?: NexusProviderOptions,
): NexusVueProvider {
  return new NexusVueProvider(client, options);
}

/**
 * Builds a successful resolution.
 *
 * Per the specification the error-message field must not be populated in normal
 * execution, so nothing here sets one - including the STALE path, which is a
 * success.
 *
 * `variant` is the string form of the resolved value, which is the rule the whole
 * SDK suite follows for scalar flag types; in JavaScript that is already the
 * lowercase `true` / `false` the other bridges spell out by hand.
 */
function success<T extends boolean | string | number>(
  value: T,
  reason: string,
): ResolutionDetails<T> {
  return { value, reason, variant: String(value) };
}

function notFound<T>(defaultValue: T, flagKey: string): ResolutionDetails<T> {
  return {
    value: defaultValue,
    reason: StandardResolutionReasons.ERROR,
    errorCode: ErrorCode.FLAG_NOT_FOUND,
    errorMessage: `Flag '${flagKey}' not found`,
  };
}

function typeMismatch<T>(
  defaultValue: T,
  flagKey: string,
  expected: string,
  actual: unknown,
): ResolutionDetails<T> {
  return {
    value: defaultValue,
    reason: StandardResolutionReasons.ERROR,
    errorCode: ErrorCode.TYPE_MISMATCH,
    // Naming what arrived turns "it is not a number" into something actionable
    // without the reader having to go and look at the config.
    errorMessage: `Config '${flagKey}' is not ${expected} (got ${describeValueType(actual)})`,
  };
}

/** Names a config value's type usefully, distinguishing arrays (`null` resolves as not found). */
function describeValueType(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** A bigint round-trips through `number` only inside the safe-integer range. */
function bigintFitsNumber(value: bigint): boolean {
  return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER);
}
