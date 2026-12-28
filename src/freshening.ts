import { clampTimerMs } from './core/backoff';
import type { NexusClient } from './nexus-client';

/**
 * Keeps the cache refreshing on the TTL while the stream is down.
 *
 * A `computed` re-evaluates only when a dependency changes, so a value first read while fresh
 * would never ask again. A tick therefore reads through the core, which starts the background
 * refresh and holds it back during a halt, quarantine, billing, environment, retry backoff, or
 * oversized-response hold; the version moves only when the answer lands, so a tick alone never
 * re-renders anything.
 *
 * @returns A function that stops it.
 */
export function startFreshening(client: NexusClient): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (): void => {
    const ttl = client.ttlMs;
    // A clock stepped back would otherwise read as a snapshot from the future and stretch the wait.
    const age = Math.max(0, Date.now() - client.syncedAt.getTime());
    timer = setTimeout(
      () => {
        timer = undefined;
        if (client.isClosed) return;
        // A connected stream pushes its own changes.
        if (!client.streamConnected) client.getFlagKeys();
        schedule();
      },
      clampTimerMs(age < ttl ? ttl - age : ttl),
    );
  };

  schedule();

  return () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}
