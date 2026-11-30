# @westyx-nexus/sdk-vue

Official Vue SDK for [Westyx Nexus](https://westyx.dev) - configuration and
feature flags, delivered to the browser and kept current.

```ts
// main.ts
import { createApp } from 'vue';
import { provideNexus } from '@westyx-nexus/sdk-vue';
import App from './App.vue';

const app = createApp(App);
await provideNexus(app, {
  baseUrl: 'https://blue-ocean-a5rx7.westyx.dev',
  apiKey: 'wxp_...',
});
app.mount('#app');
```

```vue
<script setup lang="ts">
import { useConfig, useFlag } from '@westyx-nexus/sdk-vue';

const showNewCheckout = useFlag('checkout.v2');
const apiUrl = useConfig<string>('api.url');
</script>

<template>
  <CheckoutV2 v-if="showNewCheckout" :endpoint="apiUrl" />
  <CheckoutV1 v-else />
</template>
```

Two packages share one version number: `@westyx-nexus/sdk-vue` (the plugin, the composables and
`NexusClient`) and `@westyx-nexus/openfeature-provider-vue` (the OpenFeature provider). Latest
release: **v0.20.2**.

## What to know

- **Status composables.** `useNexusDegraded()` is `true` while reads come from a snapshot the client
  cannot refresh; `useNexusHaltReason()` says why (`'service_locked'`, `'unauthorized'`, ...),
  `useNexusQuarantinedUntil()` when a quarantine ends, and `useNexusSyncErrors()` lists what the
  server left out of the last payload.
- **Config values are frozen.** An object or array from `useConfig` / `getConfig` throws on mutation
  in strict mode, so no component can change what another one reads. Copy it to edit it.
- **Reactive keys.** `useConfig` and `useFlag` take a string, a ref or a getter, so a prop-driven key
  stays reactive.
- **Cancel stale AB evaluations.** `useEvaluateAB()` takes an `AbortSignal` as its fourth argument,
  and aborts its own requests when the calling component or effect scope is disposed.
- **`http:` only on loopback.** A remote `baseUrl` must be `https:`; the keyless developer session
  works only on a loopback origin.
- **Browser main thread only.** The SDK runs in a browser tab or a server render; it is not
  supported in a Web or Service Worker.
- **OpenFeature.** `@westyx-nexus/openfeature-provider-vue` needs `@westyx-nexus/sdk-vue` `>=0.20.0`
  and `@openfeature/web-sdk` `^1.10.0` as peers.

## Version history

Each release, with migration steps for the breaking ones: [CHANGELOG.md](CHANGELOG.md) and the
[public version history](https://docs.westyx.dev/sdks/vue/version-history).

## Installation

```bash
npm install @westyx-nexus/sdk-vue
```

Requires Vue 3.4 or newer, and Node 20.19 or newer for server-side rendering.

## Design decisions and deviations

**Public keys only, by design.** A browser SDK ships inside a bundle any visitor
can read, so it accepts only a public key (`wxp_`). Public keys cannot read
secrets, and the backend's Double-Gate check ties them to one service host. No
configuration makes a secret key work here, and that is deliberate.

**The shared core is compiled in, not installed.** The client - cache, sync,
event stream, error mapping - lives in one repository shared with the Angular and
React SDKs and is compiled into this package. You install one package: there is
no second dependency to resolve, no extra registry to configure, and the three
SDKs cannot drift into different behaviour.

**Two integration paths, and what each guarantees.** `provideNexus()` with
`await` guarantees a populated cache before the first render, so no component
shows a default it will immediately replace - prefer it. `createNexusPlugin()`
does not block mounting; components render with defaults and update when the
client is ready. Both close the client on `app.unmount()`, and an unmount while the
initial sync is still running cancels it: no client is adopted, and `provideNexus()`
rejects with `NexusClosedError`.

**Server-side rendering.** The client works during a server render: `provideNexus()`
performs its sync and the composables read from the resulting snapshot, so values
appear in the server-rendered markup. The live stream is not opened there - in Nuxt
a long-lived connection has no teardown hook and would hold the response open - and
neither is the freshening timer, a single render pass having nothing to
re-evaluate. `createNexusPlugin()` creates no client on the server and sends nothing:
the markup carries the defaults, which is also what the browser's first render shows.
The server is recognised by the absence of a real DOM; a process that polyfills
`window` and `document` (jsdom, happy-dom) passes `{ isBrowser: false }` as the third
argument, for example `{ isBrowser: !import.meta.env.SSR }`. **Close the client
yourself on the server:** `app.unmount()` is never
called on a server-rendered application, so the registration's teardown does not
run, and the client `provideNexus()` returns is retained until you close it.

```ts
const client = await provideNexus(app, config, { isBrowser: false });
try {
  return await renderToString(app);
} finally {
  client.close();
}
```

**Values keep their identity while they are unchanged.** A composite config, the
stream status and the sync timestamp are all rebuilt on each read - each sync parses
a fresh snapshot - and Vue's `computed` compares with `Object.is`, so each is
compared by value and the previous one is returned when nothing changed. A watcher
fires for a real change, not for a refresh.

**Composables need an injection context.** Vue resolves `inject()` only
synchronously inside `setup()` or a plugin's `install()`, so a composable called
from module scope or after the first `await` in an async `setup()` throws a message
saying so; wrap such a call in `app.runWithContext(() => ...)`.

**Tested framework versions.** Vue 3.4 and 3.5, on Node 20, 22, 24 and 26. The peer
range is `>=3.4.0`, and both ends are exercised in CI - each type-checked as well as
tested, since a type that breaks on the older minor is invisible to a test runner
that strips types.

## API

### Registration

| | |
|---|---|
| `await provideNexus(app, config, options?)` | Creates the client, registers it, opens the stream. Returns the client. |
| `app.use(createNexusPlugin(config, options?))` | Registers synchronously; the client arrives when its sync completes. |

`options.isBrowser` (default: a real DOM is present) - `false` opens no stream and no timer, and
keeps the plugin form from creating a client. `NEXUS_HANDLE` injects a read-only
`{ client, version, error }`.

### Value composables

Each returns a `ComputedRef`.

| Composable | Value |
|---|---|
| `useConfig<T>(key)` | `T \| undefined`; `key` may be a ref or a getter |
| `useFlag(key, defaultValue?)` | `boolean`; both may be refs or getters |
| `useNexusKind()` | `"backend"`, `"frontend"` or `""` |
| `useNexusSyncedAt()` | `Date \| null` |
| `useNexusBillingOverdue()` | `true` while the server answers HTTP 402 |
| `useNexusStreamStatus()` | `{ connected, state }` |
| `useNexusDegraded()` | `true` while the snapshot cannot currently be refreshed |
| `useNexusHaltReason()` | `NexusHaltReason \| null` |
| `useNexusQuarantinedUntil()` | `Date \| null` |
| `useNexusSyncErrors()` | `readonly NexusSyncError[]` |
| `useNexusReady()` | `true` once the client is usable |
| `useNexusError()` | the initialisation error, or `null` |
| `useNexusClient()` | the client, or `null` while it initialises |

### Actions

| Composable | Returns |
|---|---|
| `useNexus()` | the `NexusClient` - including `hasFlag(key)` and `getFlagKeys()`; throws while the plugin path is still initialising |
| `useNexusSync()` | `() => Promise<void>`, coalesced |
| `useEvaluateAB()` | `(keys, userId, attributes?: Record<string, string>, signal?: AbortSignal) => Promise<Record<string, boolean>>` |

### Configuration

| Option | Default | Notes |
|---|---|---|
| `baseUrl` | required with `apiKey` | absolute `https:` URL (`http:` only for loopback hosts); a path prefix is preserved |
| `apiKey` | required with `baseUrl` | must start with `wxp_` |
| `ttlMs` | `60000` | positive, at most 2^31-1 |
| `requestTimeoutMs` | `30000` | deadline for sync and evaluate-ab |
| `streamConnectTimeoutMs` | `15000` | deadline for opening the stream |
| `streamIdleTimeoutMs` | `90000` | liveness deadline, reset by every byte |
| `sseReconnectCooldown` | `[5, 10, 20, 40, 60]` | minutes; a number or a non-empty array |
| `logger` | none | `debug`/`info`/`warn`/`error`, each `(message, fields?)` |
| `streamObserver` | none | stream lifecycle callbacks |

`baseUrl` and `apiKey` are given together. With both omitted (absent, `null` or blank), the client
uses the developer session described under "Local development"; exactly one of them is a
`NexusConfigError`.

## Local development

Start the app with `westyx dev run` and give the SDK no `baseUrl` and no `apiKey`:

```ts
app.use(createNexusPlugin({}));
```

`westyx dev run` starts a local session broker and passes its address as `WESTYX_DEV_BROKER`. The dev
server forwards `/__westyx` to it, and the SDK reads the service endpoint and a Developer WIF session
from `/__westyx/session` on the page's own origin, renewing the session before it expires. Only the
dev server forwards that path, so a production build never reaches a session; production keeps
`baseUrl` and `apiKey`.

Add the proxy entry to `vite.config.ts`, inside `defineConfig({ ... })`; `westyx dev setup` prints it
for your project:

```ts
server: {
  proxy: process.env.WESTYX_DEV_BROKER
    ? { '/__westyx': process.env.WESTYX_DEV_BROKER }
    : undefined,
},
```

The developer session exists only in a browser: a keyless configuration in a server render is a
`NexusConfigError`. When the session cannot be obtained, `NexusInitError` carries a
`NexusDevSessionError` that says why - most often that the app was not started with
`westyx dev run`, or that the proxy entry is missing.

## How data reaches your components

One bulk `GET /v1/sync` populates an in-memory snapshot. A live event stream
pushes changes as they happen; when it is unavailable the TTL drives polling
instead, and reads keep being served from the last snapshot throughout.

A read never blocks. A stale snapshot is served while a refresh runs in the
background, so a render never waits on the network.

A bound `useConfig` / `useFlag` arms a freshening timer that asks the client for a
refresh when the snapshot reaches its TTL while the stream is down; the composables
re-evaluate when the answer lands.

**When the server pushes back.** HTTP 401, 404, 410, 423 and a 403 other than a
switched-off environment halt background refresh and the stream to one attempt every
five minutes, and the next successful sync clears it. HTTP 402 slows the refresh loop to one attempt
every five minutes rather than stopping it, so the client recovers on its own
once the invoice is settled. A 429 carrying `Retry-After` is honoured within a
5-300 second window, and a quarantine until it expires. Three consecutive stream
failures fall back to polling, with the stream retried on the cooldown schedule.

## Errors

`NexusConfigError`, `NexusUnauthorizedError`, `NexusNotFoundError`,
`NexusBillingError`, `NexusQuarantinedError`, `NexusServerError`,
`NexusTimeoutError`, `NexusInitError`, `NexusAbAddonNotAvailableError`,
`NexusResponseTooLargeError`, `NexusClosedError`, `NexusDevSessionError`,
`NexusApiError` (any other status, carrying `status` and `code`),
`NexusEnvironmentDisabledError` and `NexusServiceLockedError`, all extending
`NexusError`.

## OpenFeature

```bash
npm install @westyx-nexus/openfeature-provider-vue @openfeature/web-sdk @openfeature/core
```

`@openfeature/web-sdk` (`^1.10.0`) is a peer dependency, so the application and the provider share
one `OpenFeature` singleton.

```ts
// main.ts
import { OpenFeature } from '@openfeature/web-sdk';
import { createOpenFeatureProvider } from '@westyx-nexus/openfeature-provider-vue';
import { provideNexus } from '@westyx-nexus/sdk-vue';

// provideNexus returns the client it created, so the provider wraps that one
// rather than opening a second.
const client = await provideNexus(app, { baseUrl: '...', apiKey: 'wxp_...' });
await OpenFeature.setProviderAndWait(createOpenFeatureProvider(client));

const enabled = OpenFeature.getClient().getBooleanValue('checkout.v2', false);
```

The provider wraps the client you already have: no second connection, no second
cache. It is domain-scoped (bind one instance per domain), reports
`PROVIDER_STALE` while the client is degraded and `PROVIDER_READY` when it recovers -
every successful resolution then reports `STALE` with an unchanged value - and emits
`ConfigurationChanged` once per snapshot change, after the targeted values are in
place. An unknown flag resolves with `FLAG_NOT_FOUND` and reason `ERROR`. Boolean evaluations map to feature flags; string, number and object
evaluations map to config values. Inside an object or array resolution, an integer
beyond `Number.MAX_SAFE_INTEGER` is carried as its exact decimal string -
OpenFeature's `JsonValue` has no numeric slot that holds it exactly, and the
decimal string is the lossless one, so the resolved value survives
`JSON.stringify`; a scalar number resolution of the same value answers
`TYPE_MISMATCH` instead.

### Per-user targeting

When the evaluation context carries a `targetingKey`, a boolean evaluation is
resolved per user through the Nexus AB Testing add-on: the flag's rollout
percentage and cohort rules are applied to that identity, and the resolution
reports `TARGETING_MATCH`. Without a targeting key the provider reads the synced
snapshot, which is a pure in-memory lookup.

```ts
await OpenFeature.setContext({ targetingKey: user.id, plan: 'pro', region: 'eu' });

// resolved for user.id, synchronously, from what setContext fetched
const enabled = OpenFeature.getClient().getBooleanValue('checkout.v2', false);
```

`setContext` is where the request happens, and the Web SDK awaits it - so
evaluation itself stays synchronous and free of I/O, and one round trip covers
every flag in the snapshot however many are read afterwards. The targeted answers
are refreshed again whenever the client reports a configuration change, so a flag
edited in the console reaches a targeted evaluation as well as a plain one.

Cohort attribute values are compared as strings, so pass strings: a non-string
context field is left out of the evaluation and reported once as a warning. A
targeted answer belongs to the targeting key and the string attributes it was
fetched for; a context with other attributes resolves as `STALE` from the snapshot
until its own answer arrives.

If the AB Testing add-on is not active for the project, evaluations serve the
snapshot with a `STATIC` reason and the provider stops asking for five minutes at a
time, so an inactive add-on costs one request per window rather than one per
context change.

## Documentation

- [Public documentation](https://docs.westyx.dev/sdks/vue)

## Development

```bash
npm ci
npm test              # vitest
npm run lint          # eslint, typescript-eslint strictTypeChecked
npm run typecheck     # tsc --noEmit, tests included
npm run verify:core   # the vendored core matches its manifest
npm run verify:bridge # the vendored OpenFeature bridge matches its manifest
npm run check:package # build + publint --strict + attw
```

`src/core/` and `openfeature/src/bridge/` are generated from the `sdk/internal`
repository and are not edited here; `verify:core` and `verify:bridge` fail the
pipeline if they have been.

## Licence

MIT
