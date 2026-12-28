# Changelog

## [0.22.0] - 2026-12-28

Shared core `@westyx-nexus/sdk-internal` `0.25.0`. Both packages share the version (`@westyx-nexus/openfeature-provider-vue` requires `@westyx-nexus/sdk-vue` `>=0.22.0`).

### Added
- Transport sync error observability: `useNexusLastSyncError()` (returns transport error on failed `createNexusPlugin()` startup, `null` while initializing), `useNexusConnectionState()` (returns `'offline'`/`'degraded'` on failed startup, `'online'` while initializing), and re-exported `NexusConnectionState` (`'online' | 'offline' | 'degraded'`).

### Changed
- Transport and oversized-response sync failures now notify `subscribe()` listeners.
- Read-driven TTL refreshes pause during sync retry backoff and for 5 minutes after an oversized response.

### Fixed
- `sameValue()` now treats distinct `Error` instances as unequal (parity across browser SDKs).

## [0.21.0] - 2026-12-23

Shared core `@westyx-nexus/sdk-internal` `0.24.0`.

### Added
- Keyless developer sessions accept the relative `/__westyx/api` endpoint, for `westyx dev run` against a `wxnet`-tunneled Nexus instance.

## [0.20.6] - 2026-12-10

### Changed
- Publish to npmjs.com through OIDC Trusted Publishing; no runtime changes.

## [0.20.5] - 2026-12-03

### Fixed
- Throw typed `NexusError` subclasses on Vue integration errors.

## [0.20.4] - 2026-12-02

### Changed
- Updated `cross-spawn` to `7.1.2` (CVE-2026-137199).

## [0.20.3] - 2026-11-30

### Changed
- Migrated repository to GitHub (`westyxdev/nexus-sdk-vuejs`) and published `@westyx-nexus/sdk-vue` and `@westyx-nexus/openfeature-provider-vue` to npmjs.com.

## [0.20.2] - 2026-11-27

Shared core `sdk-internal` `0.22.3` (final tagged release). Both packages share the version.

### Changed
- Re-sync vendored shared core from tagged `@westyx-nexus/sdk-internal` `v0.22.3`.

## [0.20.1] - 2026-11-27

Shared core `sdk-internal` `0.22.3`. Both packages share the version.

### Added
- Send `X-Nexus-SDK: vuejs/<version>` telemetry header on `/v1/sync`, `/v1/flags/evaluate-ab`, and `/v1/stream` requests.

## [0.20.0] - 2026-11-25

Shared core `sdk-internal` `0.22.2`. Both packages share the version.

### Breaking

- `http:` is accepted only for loopback hosts (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`),
  and the keyless developer session only on a loopback origin.
- Config values are deeply frozen: mutating an object or array from `useConfig` / `getConfig` throws
  a `TypeError` in strict mode.
- `NEXUS_HANDLE` provides read-only refs; only the SDK writes `client`, `version` and `error`.
- `createNexusPlugin()` creates no client outside a browser (no DOM, or `isBrowser: false`): a
  server render shows the defaults, as the browser's first render does.
- `@westyx-nexus/openfeature-provider-vue`: `@openfeature/web-sdk` is a peer dependency, `^1.10.0`
  (the first release whose core enforces `domainScoped`); `@westyx-nexus/sdk-vue` `>=0.20.0`.
- The OpenFeature provider reports `FLAG_NOT_FOUND` with reason `ERROR`, and every successful
  resolution as `STALE` while the client is degraded.

### Added

- `useNexusDegraded()`, `useNexusHaltReason()`, `useNexusSyncErrors()` and
  `useNexusQuarantinedUntil()`; the `NexusHaltReason`, `NexusSyncError` and `NexusVueOptions` types.
- `provideNexus(app, config, options?)` and `createNexusPlugin(config, options?)` take
  `{ isBrowser?: boolean }` for server renders under a DOM polyfill.
- `useConfig()` and `useFlag()` accept a ref or a getter for the key (and the default).
- `useEvaluateAB()` accepts an `AbortSignal` as its fourth argument.
- `NexusClient.create(config, signal?)`: aborting the signal cancels the developer-session fetch and
  the initial sync.
- `createNexusPlugin()` returns Vue's `ObjectPlugin`.
- OpenFeature provider: `domainScoped`, `Stale` / `Ready` events that follow the client's degraded
  state, and `ConfigurationChanged` once per snapshot revision, after the targeted values are in
  place.

### Fixed

- An object or array config holding an integer above 2^53 no longer crashes rendering
  (`Do not know how to serialize a BigInt`); value equality is structural and key-order independent.
- A `NexusClient` kept in `ref()`, `reactive()` or a Pinia store works: the client is marked raw, so
  no proxy reaches its private fields.
- An `app.unmount()` before the initial sync ends aborts the sync and the developer-session fetch,
  adopts no client and leaves no stream or timer running; `provideNexus()` rejects with
  `NexusClosedError`.
- A failed `provideNexus()` can be retried on the same application.
- Vue 3.5's `app.onUnmount()` is used for the teardown (3.4 keeps a wrapped `app.unmount`).
- A `null`, non-object or array `config` fails with `NexusConfigError` and makes no request.
- `useEvaluateAB()` aborts its requests when the calling component or effect scope is disposed,
  makes no request for an already-aborted signal or after that disposal, and rejects with the
  caller's abort reason.
- Freshening starts with the first bound `useConfig` / `useFlag`, asks the client for the refresh
  instead of re-rendering every bound value, ignores a clock stepped back and is clamped to the
  32-bit timer limit; it makes no request while the client holds back (halt, quarantine, billing).
- OpenFeature provider: targeted answers match the targeting key and the string attributes they were
  fetched for, `onContextChange` returns nothing when no fetch is needed, and `onClose()` aborts an
  in-flight `evaluate-ab`.
- From the shared core: background sync and the stream halt on 401, 404, 410, 423 and non-disabled
  403 (one attempt per five minutes), bounded body reads, clamped quarantine windows,
  `credentials: 'omit'` on every request, strict payload validation, secrets never kept, backend
  v0.4.1 typed config values, `service_kind` and sync omissions.

### Changed

- CI: both publishes need every check, a Trivy job (HIGH/CRITICAL, dev dependencies included) and,
  for the bridge, a peer-floor job; strict `vX.Y.Z` tags; Vitest 4 and jsdom 29; the bridge builds
  for ES2022.

## [0.19.0] - 2026-11-19

- **HTTP 423 `service_locked`:** exports `NexusServiceLockedError` and `FALLBACK_REASON_SERVICE_LOCKED`; stops SSE reconnects immediately and halts background sync retries until an explicit sync succeeds.
- **OpenFeature provider:** suppresses repeated `evaluate-ab` requests while the service is locked down, serving the cached snapshot as `STALE`.

## [v0.18.2] - 2026-11-12

### Fixed

- While the environment is switched off, the OpenFeature provider stops calling `evaluate-ab`: a 403
  `environment_disabled` keeps the targeted values it already had, logs one warning, and holds every
  further request - for any identity - for the `addonSuppressionMs` window; a successful evaluation
  clears it. It sent a new request for every new identity or context (shared core `0.20.1`).

### Changed

- CI images pinned to patch tags; the default image is Node 26.
- `@westyx-nexus/openfeature-provider-vue` requires `@westyx-nexus/sdk-vue` `>=0.18.2`

## [v0.18.1] - 2026-11-11

### Fixed

- The freshening timer ticks when the snapshot reaches the TTL rather than a fixed TTL after the
  previous tick, so a bound value refreshes once per TTL even when a sync takes longer than the
  render that follows a tick (it refreshed every other TTL)
- `@westyx-nexus/openfeature-provider-vue` requires `@westyx-nexus/sdk-vue` `>=0.18.1`

## [v0.18.0] - 2026-11-11

### Added

- `NexusEnvironmentDisabledError` for HTTP 403 `environment_disabled`; while it holds, the refresh
  waits five minutes between attempts and the stream moves to the polling schedule with
  `onFallback('environment-disabled')` (`FALLBACK_REASON_ENVIRONMENT_DISABLED`), counting no failure
- `NexusApiError` with `status` and `code` for any status with no dedicated class
- The `client ready` log record carries `config_keys` and `flag_keys` (names, never values)
- CI runs the suite on Node 20, 22, 24 and 26

### Changed

- A 403 outside AB evaluation, and any other unmapped non-5xx status, throws `NexusApiError` instead
  of a plain `NexusError`
- `@westyx-nexus/openfeature-provider-vue` requires `@westyx-nexus/sdk-vue` `>=0.18.0`

## [v0.17.0] - 2026-10-02

### Added

- A configuration with neither `baseUrl` nor `apiKey` uses the developer session `westyx dev run`
  serves at `/__westyx/session`
- `NexusDevSessionError`

### Changed

- `baseUrl` and `apiKey` are optional together; exactly one of them is still a `NexusConfigError`

## [v0.16.0] - 2026-08-30

### Removed

- **Breaking: `getSecret()` removed**, along with `NexusPublicKeyError` and
  `NexusSecretNotFoundError`. This SDK only ever holds a public key, and the backend
  never sends a secret to one, so the method could only ever throw. Configs and
  flags are unaffected; secrets belong in a backend SDK.

## [v0.15.0] - 2026-08-11

Shared browser core `v0.17.0`. Two changes to how the live stream behaves when it
cannot be established.

### Added

- **A stream that never connects is announced once.** A client that gives up before
  its first successful connection reports it through the configured logger, or on
  `console.warn` when no logger was supplied. Reads keep succeeding on the TTL and
  the default logger discards every level, so this state previously left no trace:
  the component tree looked healthy and its values never changed. A connection lost
  *after* connecting is not announced this way - `useNexusStreamStatus()` and the
  stream observer report that.

### Changed

- **The OpenFeature provider moves to `v0.15.0`**, with its peer range on this
  package raised to `>=0.15.0`. A provider paired with an older SDK would resolve
  a client that does not report an unestablished stream.
- **The stream request sends only the API key and `Accept`.** It also sent
  `Cache-Control: no-cache`, which is not a CORS-safelisted request header, so a
  browser sends it only when the deployment's `Access-Control-Allow-Headers` names
  it - while the response's own `Cache-Control: no-cache` is what keeps the stream
  uncached. One fewer name a CORS configuration has to allow, and no change to what
  the server does.

## [v0.14.0] - 2026-08-11

The round-3 audit of this SDK.

### Breaking

- **The `vue` peer range floor is now `>=3.4.0`.** Vue 3.4 changed `computed` to stop
  triggering effects when its value is unchanged; on 3.3 every background sync
  re-rendered every component bound to a flag - measured at four extra renders across
  three identical syncs, against none on 3.5. The SDK now requires the version where
  its behaviour is one behaviour. Consumers on Vue 3.3 stay on `v0.13.0`.

### Fixed

- **A composable keeps refreshing on the TTL when the live stream is unavailable.** A
  value first read while the snapshot was still fresh - which is every value in an
  application that awaits `provideNexus()` before mounting - never re-read
  afterwards, so it was frozen for the life of the page whenever the stream could not
  be established. Measured: ten TTL periods produced 0 refreshes, against 11 for the
  same client's `getFlag()`. The registration now invalidates the composables when
  the snapshot reaches its TTL; the request still comes from a read.
- **An unchanged value no longer fires a watcher.** `useNexusSyncedAt()`,
  `useNexusStreamStatus()` and an object-valued `useConfig()` were rebuilt on every
  read - each sync parses a fresh snapshot - and Vue's `computed` compares with
  `Object.is`. Each now holds its previous result and compares by value.
- **A second registration on one application is refused** with a directed error.
  `provideNexus()` followed by `createNexusPlugin()` produced two clients and two
  stream connections, with the first unreachable behind the replaced handle.
- **A composable called outside an injection context reports that**, and names
  `app.runWithContext()` as the escape hatch. Both failures previously reported that
  the SDK was not registered on the application, which was not the case.
- **`useEvaluateAB()` aborts its in-flight request** when the application is torn
  down, matching the React and Angular SDKs.
- The change listener's disposer is held and released with the rest of the
  registration, rather than discarded.

### Changed

- The server-rendering section states that the caller closes the client:
  `app.unmount()` is never called on a server-rendered application, so nothing else
  will. No freshening timer is armed there either.
- The bridge and the build scripts are inside the linter's scope, and the bridge
  compiles under the SDK's own strict compiler settings.
- Coverage rose from 76.19 % to 99.53 % of statements on `nexus-vue.ts`, with the
  thresholds moved up to match.

## [v0.13.0] - 2026-08-06

A numeric-exactness fix in the OpenFeature bridge; the SDK package is unchanged
apart from the version.

### Changed

- **An object or array evaluation carries an integer beyond `Number.MAX_SAFE_INTEGER`
  as its exact decimal string.** The client decodes such an integer losslessly as a
  `bigint`, and OpenFeature's `JsonValue` has no `bigint` member, so a resolved value
  holding one threw from `JSON.stringify`. Inside a composite resolution the field is
  now the string of its digits - at any depth, in objects and arrays alike; parse it
  with `BigInt(value)` where the magnitude matters. Everything else is untouched:
  ordinary numbers stay numbers, and a config without such an integer resolves to the
  identical object as before. The scalar number resolution still answers
  `TYPE_MISMATCH` for the same value, deliberately - there the caller asked for a
  `number` and cannot have one exactly, while the object exists and failing the whole
  structure over one field would lose the rest of it.

## [v0.12.1] - 2026-08-04

A targeting fix in the OpenFeature bridge, and the accessor the bridge needs to
make it.

### Fixed

- **The bridge no longer re-fetches targeted values, or announces a configuration
  change, for a client notification that changed no configuration.** `subscribe`
  fires for everything observable - a stream state transition, a 304, the billing
  and quarantine flags - as a status indicator needs. The bridge acted on all of
  them, so every stream connect, reconnect and fall-back-to-polling cost one
  `evaluate-ab` round trip per user and re-rendered every component bound to a flag,
  for a change that had not happened.
- **`TargetingStore.clear()` now voids a refresh that was requested but has not yet
  issued its request**, so a provider closed immediately after triggering one holds
  no identity afterwards. The refresh runs its request from a microtask, so the clear
  landed first and the run then wrote a targeting key into a store that had just been
  emptied.

### Added

- `NexusClient.snapshotRevision` - how many times the snapshot's *contents* have been
  replaced. `subscribe` cannot answer whether the configuration changed, and this is
  what distinguishes that from a stream state transition or a 304.
- `@westyx-nexus/openfeature-provider-vue` now exports `NexusProviderOptions`, so a caller can name the type of
  the options object it passes.

### Changed

- The bridge's `require` and `import` conditions in the export map name their own type
  entry points, so types resolve correctly for a CommonJS consumer. `engines.node`
  and `sideEffects` are declared, and the published package shape is checked in CI.
- The bridge's peer range on this SDK is `>=0.12.1`: it reads `snapshotRevision`,
  which earlier versions do not carry. A CI job now asserts that the peer floor is the
  version being released.
- The bridge's targeting store and provider options are compiled in from the
  repository where they are written and tested, rather than kept as a copy here. Four
  provider packages resolve one contract against that store; three of them held
  byte-identical hand-kept copies with nothing checking that they stayed identical.

## [v0.12.0] - 2026-08-03

Per-user targeting in the OpenFeature provider, and a set of resolution fixes in
it. The SDK itself gains the two accessors the provider needed.

### Added

- **Per-user targeting in `@westyx-nexus/openfeature-provider-vue`.** When the
  evaluation context carries a `targetingKey`, a boolean evaluation answers with
  the flag's value for that user - AB tests, cohort rules and percentage rollouts
  apply - and reports `TARGETING_MATCH`. The provider fetches when the context
  changes and when the client reports a configuration change, so an evaluation
  stays a synchronous local read; one round trip covers every flag in the
  snapshot. An evaluation with no targeting key is unchanged.
- `NexusProviderOptions` for the provider: `logger` (where its diagnostics go) and
  `addonSuppressionMs` (how long it stops asking after the service reports the AB
  Testing add-on inactive).
- `NexusClient.hasFlag(key)` - whether the service defines a flag at all, which
  `getFlag` cannot express, and `NexusClient.getFlagKeys()` - every flag key in the
  current snapshot.

### Changed

- **Breaking:** `evaluateAB()` and `useEvaluateAB()` take `Record<string, string>`
  attributes rather than `Record<string, unknown>`. The endpoint's request type has
  always been string-to-string and answers anything else with a 400, so a call
  passing a number or a boolean was already failing at runtime; it is now a compile
  error.
- The provider's peer range on this SDK is `>=0.12.0`, because it uses the two new
  accessors.

### Fixed

- An error resolution reports `DEFAULT` for a missing key and `ERROR` for a type
  mismatch, and carries a message. All six error paths returned `STATIC` alongside
  the error code, so a consumer switching on `reason` saw a successful static
  resolution and treated the default value as a configured one.
- A boolean evaluation of a flag the service does not define reports `DEFAULT` with
  `FLAG_NOT_FOUND` instead of the caller's default with a `STATIC` reason, which was
  indistinguishable from a flag that exists and is off.
- Every scalar resolution carries `variant` - the string form of the value, `true`
  and `false` in lowercase - which the boolean, string and number paths did not.
- A number resolution rejects a value that is not a number with `TYPE_MISMATCH`. A
  boolean, a numeric string, an empty string and an empty array were converted:
  `Number(true)` is 1 and `Number("")` and `Number([])` are both 0, so a
  confident-looking value came back as a successful resolution.
- A config value of JSON `null` is reported as `FLAG_NOT_FOUND` rather than
  converted to 0 by the number path.
- A config integer above 2^53 - decoded as a `bigint`, losslessly - is reported as
  `TYPE_MISMATCH` on a number resolution rather than rounded into a `number`.
- A type mismatch names the type that arrived, so the message is actionable without
  opening the configuration.

## [v0.11.0] - 2026-07-30

Rebuilt on a core shared with the Angular and React SDKs. The core is compiled
into this package, so installation is unchanged: one package, one registry.

### Added

- `useNexusReady()`, `useNexusClient()` and `useNexusError()` for the
  `createNexusPlugin()` path.
- `useNexusStreamStatus()` reports `{ connected, state }`;
  `useNexusBillingOverdue()` and `useNexusKind()` are reactive to every change.
- `requestTimeoutMs`, `streamConnectTimeoutMs` and `streamIdleTimeoutMs` options.
- `NexusConfigError`, `NexusResponseTooLargeError` and `NexusClosedError`.
- `NexusClient.close()`, which is final: it releases the stream, every timer and
  every listener.

### Changed

- `createNexusPlugin()` registers its handle during `install()`, so `useNexus()`
  and the value composables resolve in every component. Values fall back to their
  defaults until the initial sync completes, then update reactively.
- Composables register no listener of their own, so they are safe to call from a
  store, from module scope, or after the first `await` in an async `setup()`.
- Configuration is validated once at construction. `ttlMs: 0` and an empty
  `sseReconnectCooldown` array are rejected rather than coerced into a zero delay.
- `NexusLogger` methods take `(message, fields?)`; values travel in `fields`. A
  `warn` level was added.
- `useNexusSyncedAt()` returns `Date | null`.
- Reconnection backoff is jittered.
- Tested against Vue 3.3 and 3.5, on Node 20, 22 and 24.

### Removed

- `useSecret()`. A browser client holds a public key, so it could only return
  `undefined`.
- `NEXUS_CLIENT_KEY`, replaced by `NEXUS_HANDLE`.

### Fixed

- Every HTTP request carries a deadline. A request that never settles no longer
  holds the in-flight guard, which previously stopped background refresh for the
  life of the page.
- Refreshes are coalesced and ordered. Concurrent triggers share one request, and
  a slow response is never applied over a newer snapshot.
- A successful sync clears the billing state, including a `304 Not Modified`.
- Integers above 2^53 are decoded losslessly as `bigint`. Values of that size were
  previously rounded; check any config value holding an id, an amount in minor
  units, or a nanosecond timestamp.
- Teardown releases the retry timer of a failed sync along with the stream.
- The response body is bounded; exceeding the cap raises
  `NexusResponseTooLargeError` rather than parsing a truncated document.
- HTTP 429 is handled identically on every endpoint, including `evaluate-ab`,
  honouring `Retry-After` and quarantine windows.
- The stream carries a connect deadline and a liveness deadline that every
  received byte resets.

### Security

- A public key (`wxp_`) is required; any other key is rejected at construction,
  and the rejection message carries the key's prefix rather than its material.
- Requests are issued with `redirect: 'error'`, so a credential-bearing request is
  never replayed against an endpoint the caller did not address.

## [v0.10.0] - 2026-07-05

- Version alignment across the Westyx Nexus SDK suite.

## [v0.8.0] - 2026-06-16

### Added
- `openfeature/` sub-package (`@westyx-nexus/openfeature-provider-vue`): OpenFeature bridge provider wrapping an existing `NexusClient`. Emits `ConfigurationChanged` on every cache update. Boolean evaluations delegate to `getFlag()`; string/number/object evaluations delegate to `getConfig()` with `FLAG_NOT_FOUND` / `TYPE_MISMATCH` error codes.

## [v0.4.1] - 2026-06-04

### Security
- Response body removed from all exception messages (sync errors, evaluateAB, WIF token exchange) to prevent leaking server internals to telemetry.
- `NexusError.cause` is now non-enumerable, preventing accidental leakage via `JSON.stringify`.
- API key is now URL-encoded in the EventSource stream URL.
- All `fetch` calls now use `AbortSignal.timeout(30 s)` to prevent hanging requests.
- `response.json()` is now wrapped in try/catch so a malformed JSON error response does not bubble as an unhandled exception.

### Fixed
- `streamFailedAttempts` counter is now reset when `connectStream()` re-enters after a max-error fallback, allowing a fresh reconnect attempt.
- `baseUrl` normalisation now strips multiple trailing slashes.
- Initial sync result now has a null guard before use.
- `validateApiKey` existence checks added before invocation.

### Changed
- `RETRY_AFTER_*` constants moved to top-level scope.
- `sucrase` added to devDependencies; README documents minimum browser versions.
- CI: test stage added; runs on every MR push and `main` branch push before build and publish.

## [v0.4.0] - 2026-05-28

### Added
- `NexusQuarantinedError` - thrown when the server returns HTTP 429 with `{"error":"quarantined"}` body; carries `reason` (string) and `expiresAt` (Date).
- `onQuarantined(reason, expiresAt)` hook on `NexusStreamObserver` - fires on both sync and SSE pre-flight quarantine responses; the SDK automatically backs off until `expiresAt` without incrementing the stream failure counter.
- Quarantine guard in background sync (`ensureFresh`) - skips sync while the current time is before `_quarantineUntil`; clears automatically on the next successful sync.

### Changed
- **Breaking:** API path prefix changed from `/api/v1/` to `/v1/`. All URLs constructed from `baseUrl` now use `/v1/sync`, `/v1/stream`, and `/v1/flags/evaluate-ab`. Ensure your reverse proxy or network policy permits the new paths.
- `ConfigEntry` no longer carries `is_public` - the field has been removed from the sync response schema. Existing code that accessed `is_public` on raw snapshot data should be updated.

## [v0.3.1] - 2026-05-12

### Added
- 429 responses on the SSE stream pre-flight now emit `FALLBACK_REASON_RATE_LIMITED` with `Retry-After`-honoring reconnect (clamped 5–300 s).
- The Vue plugin now calls `disconnectStream()` automatically when the Vue app is unmounted, preventing leaked SSE connections during HMR and SSR teardown.

### Changed
- `FALLBACK_REASON_RATE_LIMITED` value changed from `'rate_limited'` to `'rate-limited'` for consistency with the Angular, React, and Node SDKs. Consumers should reference the constant rather than the literal; if you compare against the literal `'rate_limited'`, switch to the constant or to `'rate-limited'`.
