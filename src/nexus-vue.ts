import {
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
  computed,
  getCurrentScope,
  hasInjectionContext,
  inject,
  onScopeDispose,
  toValue,
} from 'vue';
import {
  NexusApiError,
  NexusBillingError,
  NexusClosedError,
  NexusDevSessionError,
  NexusInitError,
  NexusNotFoundError,
  NexusQuarantinedError,
  NexusServerError,
  NexusUnauthorizedError,
} from './core';
import type { NexusConnectionState, NexusHaltReason, NexusStreamState, NexusSyncError } from './core';
import { sameValue } from './equality';
import type { NexusClient } from './nexus-client';
import { NexusNotInitializedError } from './nexus-errors';
import { NEXUS_HANDLE, type NexusHandle, armFreshening, registrationOf } from './registration';

// ── Handle access ─────────────────────────────────────────────────────────────

function useHandle(): NexusHandle {
  // Two different mistakes report the same symptom - `inject()` returning the
  // default - and they need different corrections, so they are told apart here.
  if (!hasInjectionContext()) {
    throw new NexusNotInitializedError(
      'nexus: a Nexus composable was called outside an injection context. ' +
        'Vue resolves `inject()` only synchronously inside `setup()` (or in a ' +
        "plugin's `install()`), so module scope and anything after the first " +
        '`await` in an async `setup()` cannot reach it. Call it synchronously, or ' +
        'wrap the call in `app.runWithContext(() => ...)`.',
    );
  }

  const handle = inject(NEXUS_HANDLE, null);
  if (!handle) {
    throw new NexusNotInitializedError(
      'nexus: the Nexus SDK is not registered on this application. ' +
        'Call `await provideNexus(app, config)` before `app.mount()`, or ' +
        '`app.use(createNexusPlugin(config))`.',
    );
  }
  return handle;
}

/**
 * The `NexusClient`.
 *
 * @throws {NexusNotInitializedError} When the SDK is not registered on the application, or when it
 * was registered with `createNexusPlugin()` and the initial sync has not
 * finished yet. In the plugin case, gate on `useNexusReady()` first, or use the
 * value composables, which handle the not-ready state themselves.
 */
export function useNexus(): NexusClient {
  const handle = useHandle();
  const client = handle.client.value;
  if (!client) {
    throw new NexusNotInitializedError(
      'nexus: the client is still initialising. ' +
        'With createNexusPlugin() the initial sync is asynchronous - gate on ' +
        'useNexusReady(), read values through useConfig()/useFlag(), or switch ' +
        'to `await provideNexus(app, config)`.',
    );
  }
  return client;
}

/** The client once it is ready, or `null` while the initial sync is running. */
export function useNexusClient(): ComputedRef<NexusClient | null> {
  const handle = useHandle();
  return computed(() => handle.client.value);
}

/** `true` once the initial sync has completed and the client is usable. */
export function useNexusReady(): ComputedRef<boolean> {
  const handle = useHandle();
  return computed(() => handle.client.value !== null);
}

/** The initialisation error, when `createNexusPlugin()`'s initial sync failed. */
export function useNexusError(): ComputedRef<Error | null> {
  const handle = useHandle();
  return computed(() => handle.error.value);
}

// ── Value composables ─────────────────────────────────────────────────────────

/**
 * Reads a value from the client, re-evaluating whenever anything observable changes; `fallback`
 * is returned while the client is still initialising.
 *
 * Vue's `computed` compares with `Object.is`, so a value rebuilt per read - a `Date`, an object -
 * would report a change on every re-evaluation; `same` lets the previous result keep its identity.
 */
function useNexusValue<T>(
  read: (client: NexusClient) => T,
  fallback: () => T,
  same?: (previous: T, next: T) => boolean,
): ComputedRef<T> {
  const handle = useHandle();
  let evaluated = false;
  return computed((previous?: T) => {
    track(handle.version);
    const client = handle.client.value;
    const next = client ? read(client) : fallback();
    const keep = evaluated && (same?.(previous as T, next) ?? false);
    evaluated = true;
    return keep ? (previous as T) : next;
  });
}

/**
 * Registers a ref as a dependency of the enclosing computed.
 *
 * The client's snapshot is plain state Vue cannot track, so a value composable
 * depends on the version ref the observer bumps; reading it is the registration,
 * and the value itself is never wanted.
 */
function track(ref: Readonly<Ref<number>>): number {
  return ref.value;
}

/** Config and flag values age out on the TTL, so binding one is what arms the freshening timer. */
function freshen(handle: NexusHandle): void {
  const registration = registrationOf(handle);
  if (registration) armFreshening(registration);
}

/**
 * The resolved value of a config key, or `undefined` when absent. The key may be a ref or a
 * getter, so a prop-driven key stays reactive.
 *
 * @example
 * ```ts
 * const apiUrl = useConfig<string>('api.url');
 * ```
 */
export function useConfig<T = unknown>(key: MaybeRefOrGetter<string>): ComputedRef<T | undefined> {
  const handle = useHandle();
  freshen(handle);
  // Each sync parses a fresh snapshot, so a composite value changes identity even when its data
  // does not; the previous one is kept while it is equal and still belongs to the same key.
  let heldKey: string | undefined;
  return computed<T | undefined>((previous) => {
    track(handle.version);
    const name = toValue(key);
    const client = handle.client.value;
    const next = client ? client.getConfigAs<T>(name) : undefined;
    const keep = heldKey === name && previous !== undefined && sameValue(previous, next);
    heldKey = name;
    return keep ? previous : next;
  });
}

/**
 * The `is_active` state of a feature flag, or `defaultValue` when absent. Both may be refs or
 * getters.
 *
 * @example
 * ```ts
 * const showBanner = useFlag('banner.enabled');
 * ```
 */
export function useFlag(
  key: MaybeRefOrGetter<string>,
  defaultValue: MaybeRefOrGetter<boolean> = false,
): ComputedRef<boolean> {
  freshen(useHandle());
  return useNexusValue(
    (client) => client.getFlag(toValue(key), toValue(defaultValue)),
    () => toValue(defaultValue),
  );
}

/**
 * The timestamp of the last successful sync, or `null` before the first one.
 *
 * The `Date` is constructed per read, so the instant - not the object - is what
 * counts as the value: an unchanged instant keeps its identity and triggers no
 * watcher. (The React SDK returns epoch milliseconds instead, because a
 * `useSyncExternalStore` snapshot cannot hold identity this way.)
 */
export function useNexusSyncedAt(): ComputedRef<Date | null> {
  return useNexusValue<Date | null>(
    (client) => client.syncedAt,
    () => null,
    sameInstant,
  );
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return a !== null && b !== null && a.getTime() === b.getTime();
}

/** The service kind the server reported: `"backend"`, `"frontend"` or `""`. */
export function useNexusKind(): ComputedRef<string> {
  return useNexusValue(
    (client) => client.kind,
    () => '',
  );
}

/**
 * `true` while the server is answering HTTP 402 for this tenant.
 *
 * Reads keep working from the cache; the refresh loop slows down rather than
 * stopping, so the banner clears on its own once the invoice is settled.
 */
export function useNexusBillingOverdue(): ComputedRef<boolean> {
  return useNexusValue(
    (client) => client.billingOverdue,
    () => false,
  );
}

/**
 * `true` while reads are served from a snapshot the client cannot currently refresh: a halt, a
 * quarantine, an overdue invoice or a switched-off environment.
 */
export function useNexusDegraded(): ComputedRef<boolean> {
  return useNexusValue(
    (client) => client.degraded,
    () => false,
  );
}

/** Why background refresh has stopped (`'service_locked'`, `'unauthorized'`, ...), or `null`. */
export function useNexusHaltReason(): ComputedRef<NexusHaltReason | null> {
  return useNexusValue(
    (client) => client.haltReason,
    () => null,
  );
}

/**
 * What the server left out of the last payload - a config whose secret reference did not resolve,
 * for one. Never carries a value. Kept across a 304.
 */
export function useNexusSyncErrors(): ComputedRef<readonly NexusSyncError[]> {
  return useNexusValue(
    (client) => client.syncErrors,
    () => NO_SYNC_ERRORS,
  );
}

function isRefusalError(err: unknown): boolean {
  if (
    err instanceof NexusBillingError ||
    err instanceof NexusQuarantinedError ||
    err instanceof NexusUnauthorizedError ||
    err instanceof NexusNotFoundError ||
    err instanceof NexusDevSessionError
  ) {
    return true;
  }
  return (
    (err instanceof NexusApiError || err instanceof NexusServerError) &&
    err.status >= 400 &&
    err.status < 500
  );
}

/**
 * Most recent transport, timeout, 5xx, oversized, or invalid-JSON sync error, or `null`.
 * Does not arm the TTL freshening timer; reflects syncs triggered elsewhere.
 * When initial startup under `createNexusPlugin()` fails with a transport error (`NexusInitError`),
 * returns its underlying error; config or refusal errors return `null` (use `useNexusError()`).
 */
export function useNexusLastSyncError(): ComputedRef<Error | null> {
  const handle = useHandle();
  return computed(() => {
    const client = handle.client.value;
    if (client) {
      track(handle.version);
      return client.lastSyncError;
    }
    const initErr = handle.error.value;
    if (!(initErr instanceof NexusInitError)) return null;
    const cause = initErr.cause;
    if (isRefusalError(cause)) return null;
    return cause instanceof Error ? cause : initErr;
  });
}

/**
 * Overall sync connectivity state:
 * - `'online'`: last sync succeeded and no server refusal hold is active (also the fallback before startup completes).
 * - `'offline'`: last sync (or initial `NexusInitError` startup under `createNexusPlugin()`) failed with a transport, timeout, 5xx, oversized, or invalid-JSON error.
 * - `'degraded'`: server refused the sync, or startup failed with a non-sync error (e.g. `NexusConfigError`).
 *   Broader than `useNexusDegraded()`, which excludes plain 429 and unmapped 4xx.
 * Does not arm the TTL freshening timer.
 */
export function useNexusConnectionState(): ComputedRef<NexusConnectionState> {
  const handle = useHandle();
  return computed<NexusConnectionState>(() => {
    const client = handle.client.value;
    if (client) {
      track(handle.version);
      return client.connectionState;
    }
    const initErr = handle.error.value;
    if (!initErr) return 'online';
    if (!(initErr instanceof NexusInitError)) return 'degraded';
    return isRefusalError(initErr.cause) ? 'degraded' : 'offline';
  });
}

const NO_SYNC_ERRORS: readonly NexusSyncError[] = Object.freeze([]);

/** When the current quarantine (HTTP 429) expires, or `null`; the `Date` keeps its identity per instant. */
export function useNexusQuarantinedUntil(): ComputedRef<Date | null> {
  return useNexusValue(
    (client) => client.quarantinedUntil,
    () => null,
    sameInstant,
  );
}

const IDLE_STREAM: NexusStreamStatus = Object.freeze({ connected: false, state: 'idle' });

/** The live stream's status. */
export interface NexusStreamStatus {
  readonly connected: boolean;
  readonly state: NexusStreamState;
}

/**
 * The live stream's status, updated as the stream connects, drops and recovers.
 *
 * @example
 * ```ts
 * const stream = useNexusStreamStatus();
 * // template: <span>{{ stream.connected ? 'Live' : 'Polling' }}</span>
 * ```
 */
export function useNexusStreamStatus(): ComputedRef<NexusStreamStatus> {
  // Built per read, so the object's identity is held while both fields are unchanged.
  return useNexusValue<NexusStreamStatus>(
    (client) => ({ connected: client.streamConnected, state: client.streamState }),
    () => IDLE_STREAM,
    (a, b) => a.connected === b.connected && a.state === b.state,
  );
}

// ── Actions ───────────────────────────────────────────────────────────────────

/**
 * A function that refreshes the cache.
 *
 * Concurrent calls share a single request, so binding it to a button a user can
 * hold down cannot produce a request per click. Resolves without doing anything
 * while the client is still initialising.
 */
export function useNexusSync(): () => Promise<void> {
  const handle = useHandle();
  return async () => {
    await handle.client.value?.sync();
  };
}

/**
 * A function that evaluates flags through the AB Testing endpoint.
 *
 * Always a live call - targeting rules and rollout buckets depend on the
 * identity you pass, so a cached answer would be the wrong answer. Pass a
 * `signal` to cancel a request the caller no longer needs, such as one for the
 * previous user; in-flight requests are also aborted when the calling component
 * or effect scope is disposed and when the application unmounts, and a call
 * after that is refused with `NexusClosedError` without a request.
 *
 * Attribute values are strings, because that is what the service's cohort matcher
 * compares; see `NexusClient.evaluateAB`.
 *
 * @example
 * ```ts
 * const evaluateAB = useEvaluateAB();
 * const results = await evaluateAB(['checkout-v2'], userId.value, { plan: 'pro' });
 * ```
 */
export function useEvaluateAB(): (
  keys: string[],
  userId: string,
  attributes?: Record<string, string>,
  signal?: AbortSignal,
) => Promise<Record<string, boolean>> {
  const handle = useHandle();
  // The calling component's or effect scope's in-flight requests, aborted when it is disposed.
  const own = new Set<AbortController>();
  let disposed = false;
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      for (const controller of own) controller.abort();
      own.clear();
    });
  }

  return async (keys, userId, attributes, signal) => {
    // Refused here: the client would still resolve credentials and reach fetch for an aborted signal.
    if (signal?.aborted) throw signal.reason;
    if (disposed) throw new NexusClosedError();
    const client = handle.client.value;
    if (!client) {
      throw new NexusNotInitializedError(
        'nexus: cannot evaluate AB flags before the client is ready - gate on useNexusReady().',
      );
    }

    // The application's teardown aborts these too, so a request never outlives its client.
    const controller = new AbortController();
    const pending = registrationOf(handle)?.pending;
    const forward = (): void => {
      controller.abort(signal?.reason);
    };
    signal?.addEventListener('abort', forward, { once: true });
    pending?.add(controller);
    own.add(controller);
    try {
      return await client.evaluateAB(keys, userId, attributes ?? {}, controller.signal);
    } catch (err) {
      // The core aborts its request without a reason; the caller hears its own.
      if (signal?.aborted) throw signal.reason;
      throw err;
    } finally {
      signal?.removeEventListener('abort', forward);
      pending?.delete(controller);
      own.delete(controller);
    }
  };
}
