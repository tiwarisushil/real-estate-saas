/**
 * Swappable cache interface. Today it's an in-memory Map (single-process, no TTL enforcement beyond
 * a lazy check on read). Swap this file's internals for an ioredis client later — call sites never
 * touch Redis directly.
 */

interface Entry {
  value: unknown;
  expiresAt: number | null;
}

const store = new Map<string, Entry>();

export async function get<T>(key: string): Promise<T | null> {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt !== null && entry.expiresAt < Date.now()) {
    store.delete(key);
    return null;
  }
  return entry.value as T;
}

export async function set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  store.set(key, {
    value,
    expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
  });
}

export async function del(key: string): Promise<void> {
  store.delete(key);
}

/** Deletes every cached key starting with `prefix` — used to invalidate a role's cached permissions. */
export async function invalidatePrefix(prefix: string): Promise<void> {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}
