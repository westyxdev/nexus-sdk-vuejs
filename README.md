# @westyx-nexus/sdk-vue

Official Vue 3 SDK for [Westyx Nexus](https://westyx.dev) - configs and feature flags delivered to
the browser and kept current: one sync fills an in-memory snapshot, a live stream pushes every
change, and reactive `ComputedRef` composables update templates automatically.

**Documentation: [docs.westyx.dev/sdks/vue](https://docs.westyx.dev/sdks/vue)** - start with
[Getting started](https://docs.westyx.dev/sdks/vue/getting-started).

## Packages

| Package | What it gives you |
|---|---|
| `@westyx-nexus/sdk-vue` | `provideNexus`, `createNexusPlugin`, reactive composables, and `NexusClient` |
| `@westyx-nexus/openfeature-provider-vue` | The OpenFeature provider for `@openfeature/vue-sdk` / `@openfeature/web-sdk` |

Both require **Vue 3.4 or newer** and share one version number. Latest release: **v0.22.0**.

## Install

```bash
npm install @westyx-nexus/sdk-vue
```

The SDK accepts only a **public key** (`wxp_...`), created on a frontend service in the Nexus
console. A public key never receives a secret; read secrets on the server with a backend SDK.

## Vue 3 (Vite + `<script setup>`)

```ts
// src/main.ts
import { createApp } from 'vue';
import { provideNexus } from '@westyx-nexus/sdk-vue';
import App from './App.vue';

const app = createApp(App);
await provideNexus(app, {
  baseUrl: import.meta.env.VITE_NEXUS_BASE_URL,
  apiKey: import.meta.env.VITE_NEXUS_API_KEY,
});
app.mount('#app');
```

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { computed } from 'vue';
import { useConfig, useFlag } from '@westyx-nexus/sdk-vue';

const newCheckout = useFlag('new.checkout');
const currencyConfig = useConfig<string>('checkout.currency');
const currency = computed(() => currencyConfig.value ?? 'EUR');
</script>

<template>
  <p>{{ newCheckout ? 'New checkout' : 'Classic checkout' }} - prices in {{ currency }}</p>
</template>
```

The [walkthrough](https://docs.westyx.dev/sdks/vue/getting-started) covers `.env.local`,
non-blocking startup with `createNexusPlugin`, keyless local development with `westyx dev run`,
and OpenFeature integration.

## What to know

- **Reactive keys.** `useFlag` and `useConfig` accept a plain string, a `Ref<string>`, or a getter
  function.
- **Status composables.** `useNexusDegraded()`, `useNexusHaltReason()`, `useNexusSyncErrors()`,
  `useNexusLastSyncError()`, `useNexusConnectionState()`, `useNexusQuarantinedUntil()` and
  `useNexusStreamStatus()` expose live health, transport errors and stream state.
- **Config values are deeply frozen.** Copy an object or array from `useConfig` / `getConfig`
  before mutating it.
- **SSR-safe.** `createNexusPlugin()` opens no client on the server; `provideNexus()` syncs on the
  server without opening a stream or timers (close the returned client after rendering).
- **`http:` only on loopback.** Remote `baseUrl` values must use `https:`; keyless local
  development (`provideNexus(app, {})`) works only on loopback origins in a browser.
- **OpenFeature.** `@westyx-nexus/openfeature-provider-vue` requires
  `@westyx-nexus/sdk-vue >=0.22.0` and `@openfeature/web-sdk ^1.10.0` as peer dependencies.

## Version history

Each release, with migration steps for breaking changes: [CHANGELOG.md](CHANGELOG.md) and the
[version history](https://docs.westyx.dev/sdks/vue/version-history) page.

## Building from source

```bash
npm ci
npm run lint && npm run typecheck
npm test
npm run build
```

The OpenFeature bridge lives in `openfeature/`, with its own `package.json`. The browser client is
vendored from the shared core; `npm run verify:core` checks its digest against `CORE.manifest.json`.

## License

MIT
