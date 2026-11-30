import {
  type App,
  type InjectionKey,
  type ObjectPlugin,
  type Ref,
  shallowReadonly,
  shallowRef,
} from 'vue';
import { NexusClosedError, hasBrowserGlobals } from './core';
import { startFreshening } from './freshening';
import { NexusClient, type NexusConfig } from './nexus-client';

// ── The provided handle ───────────────────────────────────────────────────────

/**
 * What the SDK provides to the component tree.
 *
 * A handle rather than the client itself: it is available synchronously, so the plugin form -
 * where the client is still being created when `install()` returns - provides something real at
 * install time. The version ref is bumped by one change listener owned by the registration, so no
 * composable registers a listener of its own (one a store function called from `setup()` could
 * never release). Every ref is read-only: the registration alone writes them.
 */
export interface NexusHandle {
  /** The client, or `null` while the plugin's initial sync is still running. */
  readonly client: Readonly<Ref<NexusClient | null>>;
  /** Bumped whenever anything observable on the client changes. */
  readonly version: Readonly<Ref<number>>;
  /** The initialisation error, when the plugin's initial sync failed. */
  readonly error: Readonly<Ref<Error | null>>;
}

/** Options for `provideNexus()` and `createNexusPlugin()`. */
export interface NexusVueOptions {
  /**
   * Whether this render runs in a browser. Defaults to the presence of a real DOM. Pass `false`
   * for a server render in a process that polyfills `window` and `document` (jsdom, happy-dom):
   * no stream and no timer is opened, and the plugin form creates no client at all.
   */
  readonly isBrowser?: boolean;
}

/** Injection key for the handle `provideNexus()` and the plugin register. */
export const NEXUS_HANDLE: InjectionKey<NexusHandle> = Symbol('nexus-handle');

// ── Registration ──────────────────────────────────────────────────────────────

type Status = 'pending' | 'ready' | 'failed' | 'unmounted';

/** Everything one application's registration owns; never handed to application code. */
export interface Registration {
  readonly handle: NexusHandle;
  readonly client: Ref<NexusClient | null>;
  readonly version: Ref<number>;
  readonly error: Ref<Error | null>;
  /** Aborted when the application unmounts. */
  readonly lifetime: AbortController;
  /** In-flight AB evaluations, aborted on unmount. */
  readonly pending: Set<AbortController>;
  isBrowser: boolean;
  status: Status;
  release: (() => void) | undefined;
  stopFreshening: (() => void) | undefined;
  /** Set by the first value composable; the timer starts once a client is adopted in a browser. */
  wantsFreshening: boolean;
}

type AppWithOnUnmount = Omit<App, 'onUnmount'> & {
  onUnmount?: ((cb: () => void) => void) | undefined;
};

const registrations = new WeakMap<App, Registration>();
const byHandle = new WeakMap<NexusHandle, Registration>();

/** The registration behind a provided handle. */
export function registrationOf(handle: NexusHandle): Registration | undefined {
  return byHandle.get(handle);
}

/** Arms the freshening timer for a registration, now or when its client is adopted. Idempotent. */
export function armFreshening(registration: Registration): void {
  registration.wantsFreshening = true;
  const client = registration.client.value;
  if (registration.status !== 'ready' || !registration.isBrowser || client === null) return;
  registration.stopFreshening ??= startFreshening(client);
}

/**
 * One live registration per application: a second one would overwrite the provided handle and
 * leave the first client running with nothing able to reach it. A failed one may be retried and
 * reuses the handle already provided, since Vue warns on providing a key twice.
 */
function claim(app: App, options: NexusVueOptions | undefined): Registration {
  const isBrowser = options?.isBrowser ?? hasBrowserGlobals();
  const existing = registrations.get(app);
  if (existing !== undefined) {
    if (existing.status === 'unmounted') throw new NexusClosedError();
    if (existing.status !== 'failed') {
      throw new Error(
        'nexus: the Nexus SDK is already registered on this application. ' +
          'Call `provideNexus(app, config)` or `app.use(createNexusPlugin(config))` ' +
          'once; a second registration replaces the first and leaves its client ' +
          'running with nothing able to reach it.',
      );
    }
    existing.status = 'pending';
    existing.isBrowser = isBrowser;
    existing.error.value = null;
    return existing;
  }

  const client = shallowRef<NexusClient | null>(null);
  const version = shallowRef(0);
  const error = shallowRef<Error | null>(null);
  const handle: NexusHandle = Object.freeze({
    client: shallowReadonly(client),
    version: shallowReadonly(version),
    error: shallowReadonly(error),
  });
  const registration: Registration = {
    handle,
    client,
    version,
    error,
    lifetime: new AbortController(),
    pending: new Set(),
    isBrowser,
    status: 'pending',
    release: undefined,
    stopFreshening: undefined,
    wantsFreshening: false,
  };
  registrations.set(app, registration);
  byHandle.set(handle, registration);
  // Provided before anything mounts: a component already in the tree cannot see a later value.
  app.provide(NEXUS_HANDLE, handle);
  onAppUnmount(app, () => {
    teardown(registration);
  });
  return registration;
}

/** Vue 3.5's `app.onUnmount()`, or a one-time wrap of `app.unmount` on 3.4. */
function onAppUnmount(app: App, fn: () => void): void {
  const hooks = app as AppWithOnUnmount;
  if (typeof hooks.onUnmount === 'function') {
    hooks.onUnmount(fn);
    return;
  }
  const original = app.unmount.bind(app);
  app.unmount = () => {
    // Vue runs no unmount on an application that was never mounted; neither does 3.5's hook.
    if (app._container) fn();
    original();
  };
}

/** Releases the stream, every timer, every listener and every in-flight request, once. */
function teardown(registration: Registration): void {
  registration.status = 'unmounted';
  try {
    registration.lifetime.abort();
    registration.release?.();
    registration.release = undefined;
    registration.client.value?.close();
  } catch {
    // Teardown must not prevent Vue from finishing its own unmount path.
  }
}

/**
 * Attaches the client: wires the single change listener that drives every composable, opens the
 * stream in a browser, and arms the freshening invalidator.
 */
function adopt(registration: Registration, client: NexusClient): void {
  const unsubscribe = client.subscribe(() => {
    registration.version.value += 1;
  });
  registration.release = () => {
    unsubscribe();
    registration.stopFreshening?.();
    registration.stopFreshening = undefined;
    for (const controller of registration.pending) controller.abort();
    registration.pending.clear();
  };
  registration.status = 'ready';
  registration.client.value = client;
  registration.error.value = null;
  registration.version.value += 1;
  if (registration.isBrowser) {
    if (registration.wantsFreshening) armFreshening(registration);
    client.connectStream();
  }
}

/** Creates the client for a registration; a client landing after the unmount is closed. */
async function bootstrap(registration: Registration, config: NexusConfig): Promise<NexusClient> {
  let client: NexusClient;
  try {
    client = await NexusClient.create(config, registration.lifetime.signal);
  } catch (err) {
    if (registration.status !== 'unmounted') registration.status = 'failed';
    throw err;
  }
  if (registration.status === 'unmounted') {
    client.close();
    throw new NexusClosedError();
  }
  adopt(registration, client);
  return client;
}

// ── provideNexus ──────────────────────────────────────────────────────────────

/**
 * Creates the client, registers it on the application, and opens the live stream. `await` it
 * before `app.mount()` so the cache is populated before the first render.
 *
 * An `app.unmount()` before it resolves cancels the initial sync, and the promise rejects with
 * `NexusClosedError`. A server render never unmounts: close the returned client yourself.
 *
 * @throws {NexusConfigError} On any invalid configuration option.
 * @throws {NexusClosedError} When the application unmounted before the initial sync completed.
 * @throws {NexusInitError} When the initial sync cannot be completed.
 *
 * @example
 * ```ts
 * // main.ts
 * const app = createApp(App);
 * await provideNexus(app, {
 *   baseUrl: 'https://blue-ocean-a5rx7.westyx.dev',
 *   apiKey: 'wxp_...',
 * });
 * app.mount('#app');
 * ```
 */
export async function provideNexus(
  app: App,
  config: NexusConfig,
  options?: NexusVueOptions,
): Promise<NexusClient> {
  const registration = claim(app, options);
  return bootstrap(registration, config);
}

// ── createNexusPlugin ─────────────────────────────────────────────────────────

/**
 * The `app.use()` form, for setups that cannot await before mounting.
 *
 * The handle is provided synchronously during `install()`, so every component resolves it. Value
 * composables return their defaults until the client lands and then update reactively;
 * `useNexusReady()` reports when that has happened and `useNexusError()` carries a failure.
 *
 * Outside a browser (`isBrowser: false`, or no DOM) it creates no client and sends nothing: the
 * server renders the defaults, which is also what the browser's first render shows.
 *
 * @example
 * ```ts
 * const app = createApp(App);
 * app.use(createNexusPlugin({
 *   baseUrl: 'https://blue-ocean-a5rx7.westyx.dev',
 *   apiKey: 'wxp_...',
 * }));
 * app.mount('#app');
 * ```
 */
export function createNexusPlugin(config: NexusConfig, options?: NexusVueOptions): ObjectPlugin {
  return {
    install(app: App) {
      const registration = claim(app, options);
      if (!registration.isBrowser) return;
      bootstrap(registration, config).catch((err: unknown) => {
        // An unmount is the application's own decision, not a failure to report.
        if (registration.status === 'unmounted') return;
        registration.error.value = err instanceof Error ? err : new Error(String(err));
        registration.version.value += 1;
      });
    },
  };
}
