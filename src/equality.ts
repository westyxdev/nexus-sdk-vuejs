/**
 * Value equality for config payloads.
 *
 * They come from the sync decoder, so they are acyclic, at most 64 levels deep and made of
 * plain objects, arrays and primitives - `bigint` included, which `JSON.stringify` cannot
 * serialise. `Error` values compare by identity (parity across browser SDKs; `name`/`message`
 * are non-enumerable). A false negative only costs the re-render that would happen without it.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Error || b instanceof Error) return false;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameValue(item, b[i]));
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}
