// ── Client ────────────────────────────────────────────────────────────────────
export { NexusClient } from './nexus-client';
export type { NexusConfig } from './nexus-client';

// ── Vue integration ───────────────────────────────────────────────────────────
export { NexusDuplicateRegistrationError, NexusNotInitializedError } from './nexus-errors';
export { NEXUS_HANDLE, createNexusPlugin, provideNexus } from './registration';
export type { NexusHandle, NexusVueOptions } from './registration';
export {
  useConfig,
  useEvaluateAB,
  useFlag,
  useNexus,
  useNexusBillingOverdue,
  useNexusClient,
  useNexusConnectionState,
  useNexusDegraded,
  useNexusError,
  useNexusHaltReason,
  useNexusKind,
  useNexusLastSyncError,
  useNexusQuarantinedUntil,
  useNexusReady,
  useNexusStreamStatus,
  useNexusSync,
  useNexusSyncErrors,
  useNexusSyncedAt,
} from './nexus-vue';
export type { NexusStreamStatus } from './nexus-vue';

// ── Shared core ───────────────────────────────────────────────────────────────
// Re-exported from @westyx-nexus/sdk-internal, which the three browser SDKs
// share, so a consumer's imports stay on one package.

export {
  FALLBACK_REASON_ENVIRONMENT_DISABLED,
  FALLBACK_REASON_MAX_ERRORS,
  FALLBACK_REASON_RATE_LIMITED,
  FALLBACK_REASON_SERVICE_LOCKED,
  FALLBACK_REASON_TRANSPORT,
  NOOP_LOGGER,
  NOOP_STREAM_OBSERVER,
  assertPublicKey,
} from './core';

export type {
  NexusChangeListener,
  NexusConnectionState,
  NexusHaltReason,
  NexusLogFields,
  NexusLogger,
  NexusStreamObserver,
  NexusStreamState,
  NexusSyncError,
  PublicApiKey,
} from './core';

export {
  NexusAbAddonNotAvailableError,
  NexusApiError,
  NexusBillingError,
  NexusClosedError,
  NexusConfigError,
  NexusDevSessionError,
  NexusEnvironmentDisabledError,
  NexusError,
  NexusInitError,
  NexusNotFoundError,
  NexusQuarantinedError,
  NexusResponseTooLargeError,
  NexusServerError,
  NexusServiceLockedError,
  NexusTimeoutError,
  NexusUnauthorizedError,
} from './core';
