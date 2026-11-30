import { markRaw } from 'vue';
import {
  NexusConfigError,
  NexusCoreClient,
  type NexusCoreConfig,
  type ResolvedConfig,
  type SyncSnapshot,
  hasBrowserGlobals,
  hasStreamingPrimitives,
} from './core';

declare const __NEXUS_SDK_VERSION__: string;
const SDK_HEADER = `vuejs/${__NEXUS_SDK_VERSION__}`;

/**
 * Configuration for the Westyx Nexus Vue SDK.
 *
 * Every option is validated once, when the client is created; an invalid option
 * is rejected with `NexusConfigError` naming the option, the reason and the
 * value, rather than being coerced into something that misbehaves later.
 */
export type NexusConfig = NexusCoreConfig;

/**
 * The Westyx Nexus Vue SDK client.
 *
 * Holds a TTL cache of the service's configs and feature flags, populated by a
 * single bulk `GET /v1/sync` and kept current by a live event stream, with TTL
 * polling as the fallback.
 *
 * Create it with `provideNexus(app, config)`, which owns its lifecycle and
 * closes it when the application unmounts.
 *
 * @example
 * ```ts
 * const client = await NexusClient.create({
 *   baseUrl: 'https://blue-ocean-a5rx7.westyx.dev',
 *   apiKey: 'wxp_...',
 * });
 * const showBanner = client.getFlag('banner.enabled', false);
 * ```
 */
export class NexusClient extends NexusCoreClient {
  /**
   * Validates the configuration, performs the blocking initial sync, and
   * returns a ready client.
   *
   * The event stream is not opened here - `provideNexus()` opens it once the
   * client is registered on the application, and a directly created client opens
   * it with `connectStream()`. Opening it inside the factory would leave a
   * connection running behind any caller who never registered the client.
   *
   * `signal` belongs to the caller: aborting it cancels the developer-session fetch and the
   * initial sync. It has no effect once this resolves.
   *
   * @throws {NexusConfigError} On any invalid configuration option.
   * @throws {NexusClosedError} When `signal` aborted before the initial sync completed.
   * @throws {NexusInitError} When the initial sync cannot be completed.
   */
  static async create(config: NexusConfig, signal?: AbortSignal): Promise<NexusClient> {
    // A non-object config would otherwise read as "no baseUrl, no apiKey" and enter the developer session.
    if (config === null || typeof config !== 'object' || Array.isArray(config)) {
      // Only the type is named: a key passed in place of the config must not reach the message.
      throw new NexusConfigError('config', `must be an object, got ${describeKind(config)}`);
    }
    const { resolved, snapshot } = await NexusCoreClient.bootstrap(
      { ...config, sdkHeader: SDK_HEADER },
      undefined,
      signal,
    );
    return new NexusClient(resolved, snapshot);
  }

  private constructor(resolved: ResolvedConfig, snapshot: SyncSnapshot) {
    super(resolved, snapshot);
    // A reactive() or readonly() proxy cannot reach the core's #private fields, so it must never wrap the client.
    markRaw(this);
  }

  /**
   * The configured cache lifetime in milliseconds.
   *
   * The registration's invalidator follows it: a `computed` re-evaluates only when
   * a dependency changes, so something has to mark it dirty when the snapshot has
   * aged out.
   */
  get ttlMs(): number {
    return this.resolved.ttlMs;
  }

  /**
   * A long-lived connection is never opened during server-side rendering. In
   * Nuxt the server render has no teardown hook that would close it, so it would
   * hold the response open and leak one connection per rendered request.
   */
  protected override isStreamingSupported(): boolean {
    return hasStreamingPrimitives() && hasBrowserGlobals();
  }
}

function describeKind(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'an array' : typeof value;
}
