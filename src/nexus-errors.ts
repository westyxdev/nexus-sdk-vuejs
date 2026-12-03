import { NexusError } from './core';

/**
 * Thrown when a Nexus composable is called outside an injection context,
 * without registering the SDK on the application, or before the asynchronous
 * plugin initialisation has completed.
 */
export class NexusNotInitializedError extends NexusError {
  static override readonly errorName = 'NexusNotInitializedError';

  constructor(message = 'nexus: the client is not initialised.') {
    super(message);
    this.name = 'NexusNotInitializedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when `provideNexus()` or `createNexusPlugin()` is registered a second
 * time on the same Vue application. A second registration would overwrite the
 * provided handle and leave the earlier client running with nothing able to
 * reach it.
 */
export class NexusDuplicateRegistrationError extends NexusError {
  static override readonly errorName = 'NexusDuplicateRegistrationError';

  constructor(
    message = 'nexus: the Nexus SDK is already registered on this application. ' +
      'Call `provideNexus(app, config)` or `app.use(createNexusPlugin(config))` ' +
      'once; a second registration replaces the first and leaves its client ' +
      'running with nothing able to reach it.',
  ) {
    super(message);
    this.name = 'NexusDuplicateRegistrationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
