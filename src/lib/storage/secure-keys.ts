import { invoke } from "@tauri-apps/api/core";
import { STORAGE_KEYS } from "@/config";

// The four localStorage keys that carry provider secrets: API keys embedded
// in custom curl templates and in selected-provider variables. These are the
// only keys routed to the macOS Keychain; everything else stays in
// localStorage untouched.
export const SECURE_STORAGE_KEYS: readonly string[] = [
  STORAGE_KEYS.CUSTOM_AI_PROVIDERS,
  STORAGE_KEYS.CUSTOM_SPEECH_PROVIDERS,
  STORAGE_KEYS.SELECTED_AI_PROVIDER,
  STORAGE_KEYS.SELECTED_STT_PROVIDER,
];

const SECURE_KEY_SET = new Set<string>(SECURE_STORAGE_KEYS);

// Non-secret marker left in localStorage once a key has moved to the
// Keychain. Bumping it is also the cross-window change signal: the other
// window's `storage` listener (app.context.tsx) reloads provider state when
// one of these keys changes, and our own listener below refreshes the cache
// from the Keychain first.
const MARKER_PREFIX = "__keychain__";

// Dispatched on `window` when a Keychain write or removal fails and the
// cache is rolled back. detail carries { key } — the key name only, never
// the value. UI code outside this module can listen for it to tell the user
// why their change did not stick.
export const SECURE_PERSIST_FAILED_EVENT = "secure-storage-persist-failed";

// Keychain reads are async but every existing caller reads synchronously, so
// values are cached here. Hydration fills the cache at startup and dispatches
// synthetic `storage` events so app.context.tsx re-reads once values arrive.
//
// The cache is optimistic: setSecureItem/removeSecureItem update it before
// the Keychain confirms. `durable` records what would actually survive a
// restart — the last verified Keychain state, or a plaintext copy still in
// localStorage — and is what a failed write rolls the cache back to.
// `pendingWrites` holds the newest queued write per key: writes to one key
// are chained behind each other (see persist), and hydration waits on the
// chain instead of assuming a racing write succeeded.
//
// The one rule with no exception in this file: a plaintext value in
// localStorage is only ever replaced by a marker after the Keychain copy has
// been read back and matched.
const cache = new Map<string, string | null>();
const durable = new Map<string, string | null>();
const pendingWrites = new Map<string, Promise<boolean>>();
// Bumped every time a write for the key settles. Lets the cross-window
// refresh detect a write that completed while its own keychain_get was in
// flight — the read is stale then, and must be retried, not applied.
const writeEpoch = new Map<string, number>();
let hydrated = false;
let hydration: Promise<void> | null = null;
let suppressStorageEvents = false;

export function isSecureStorageKey(key: string): boolean {
  return SECURE_KEY_SET.has(key);
}

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function marker(): string {
  return `${MARKER_PREFIX}:${Date.now().toString(36)}:${Math.random()
    .toString(36)
    .slice(2)}`;
}

function isMarker(value: string | null): boolean {
  return value !== null && value.startsWith(MARKER_PREFIX);
}

function rawGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function rawSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function rawRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {}
}

function notifySameWindow(key: string): void {
  // app.context.tsx reloads provider state on `storage` events for these
  // keys; a synthetic event reaches it without a cross-window round trip.
  // The suppress flag keeps our own storage listener from re-processing it.
  suppressStorageEvents = true;
  try {
    window.dispatchEvent(new StorageEvent("storage", { key }));
  } catch {
    // StorageEvent unavailable; nothing to notify.
  }
  suppressStorageEvents = false;
}

function notifyPersistFailed(key: string): void {
  try {
    window.dispatchEvent(
      new CustomEvent(SECURE_PERSIST_FAILED_EVENT, { detail: { key } })
    );
  } catch {
    // CustomEvent unavailable; the storage-event revert above still fires.
  }
}

// Resolves once no write for `key` is in flight. Writes resolve false on
// failure instead of rejecting, and a new write can land while awaiting the
// previous one, hence the loop.
async function settledWrites(key: string): Promise<void> {
  let pending = pendingWrites.get(key);
  while (pending) {
    await pending;
    const next = pendingWrites.get(key);
    pending = next === pending ? undefined : next;
  }
}

// Persist `value` (null = removal) to the Keychain and verify it by reading
// it back. Writes to the same key are serialised: each one waits for the
// previous write on that key to settle before touching the Keychain, so
// invocation order — not completion order — decides the durable value. The
// chain is per key; unrelated keys never wait on each other.
//
// A write that completes with a newer write queued behind it still records
// its outcome (durable state, marker) — at that instant it IS the verified
// Keychain state, and the queued write will supersede it in turn. Failure
// handling is newest-only: rolling the cache back to the last durable state
// and notifying the window is only correct when no newer write is pending,
// and the events are skipped entirely when the rollback changes nothing —
// app.context.tsx re-persists what it re-reads on storage events, so
// notifying about a no-op revert would ping-pong failed writes forever.
function persist(key: string, value: string | null): Promise<boolean> {
  const prior = pendingWrites.get(key) ?? Promise.resolve(true);
  const write: Promise<boolean> = prior.then(async () => {
    try {
      if (value === null) {
        await invoke("keychain_remove", { key });
      } else {
        await invoke("keychain_save", { key, value });
      }
      const readBack = await invoke<string | null>("keychain_get", { key });
      if (readBack !== value) {
        throw new Error("Keychain read-back does not match the write");
      }
      durable.set(key, value);
      // Marker bump, not the value: replaces any plaintext copy (safe now
      // that the Keychain copy is verified) and signals other windows.
      if (value === null) {
        rawRemove(key);
      } else {
        rawSet(key, marker());
      }
      return true;
    } catch (error) {
      // `error` is a keychain.rs message or our own line above — no secrets.
      console.error(`Failed to persist ${key} to the Keychain:`, error);
      if (pendingWrites.get(key) === write) {
        const hadEntry = cache.has(key);
        const before = cache.get(key) ?? null;
        if (durable.has(key)) {
          cache.set(key, durable.get(key) ?? null);
        } else {
          // Hydration has not established this key yet: withdraw the entry
          // so hydrateKey treats the failed write as never having happened.
          cache.delete(key);
        }
        if (cache.has(key) !== hadEntry || (cache.get(key) ?? null) !== before) {
          notifyPersistFailed(key);
          notifySameWindow(key);
        }
      }
      return false;
    } finally {
      writeEpoch.set(key, (writeEpoch.get(key) ?? 0) + 1);
      if (pendingWrites.get(key) === write) {
        pendingWrites.delete(key);
      }
    }
  });
  pendingWrites.set(key, write);
  return write;
}

async function hydrateKey(key: string): Promise<void> {
  // A write racing ahead of hydration settles first; its verified outcome —
  // not the mere existence of a cache entry — decides what happens to any
  // plaintext copy (a failed write withdraws or rolls back its entry).
  await settledWrites(key);

  if (cache.has(key)) {
    const local = rawGet(key);
    if (local !== null && !isMarker(local)) {
      // Belt and braces: a plaintext copy is only replaced once the
      // Keychain verifiably holds the cached value.
      const readBack = await invoke<string | null>("keychain_get", { key });
      if (readBack === cache.get(key)) {
        rawSet(key, marker());
      }
    }
    return;
  }

  const local = rawGet(key);
  if (local !== null && !isMarker(local)) {
    // Plaintext from a pre-Keychain install: move it across. The plaintext
    // copy is replaced only once the Keychain write is read back and matches.
    await invoke("keychain_save", { key, value: local });
    const readBack = await invoke<string | null>("keychain_get", { key });
    if (!durable.has(key)) durable.set(key, local);
    if (!cache.has(key)) cache.set(key, local);
    if (readBack === local) {
      rawSet(key, marker());
    }
    return;
  }

  const stored = await invoke<string | null>("keychain_get", { key });
  if (!durable.has(key)) durable.set(key, stored);
  if (!cache.has(key)) cache.set(key, stored);
}

export function hydrateSecureKeys(): Promise<void> {
  if (!isTauri()) {
    // Outside Tauri (plain browser dev) there is no Keychain; the shim
    // becomes a localStorage passthrough.
    hydrated = true;
    return Promise.resolve();
  }
  if (hydration) return hydration;
  hydration = (async () => {
    for (const key of SECURE_STORAGE_KEYS) {
      try {
        await hydrateKey(key);
      } catch (error) {
        // Fall back to whatever localStorage still holds, so a failing
        // Keychain never locks a user out of keys they already had.
        const local = rawGet(key);
        if (!cache.has(key)) {
          cache.set(key, isMarker(local) ? null : local);
        }
        if (!durable.has(key)) {
          durable.set(key, isMarker(local) ? null : local);
        }
        console.error(`Secure storage hydration failed for ${key}:`, error);
      }
    }
    hydrated = true;
    for (const key of SECURE_STORAGE_KEYS) {
      notifySameWindow(key);
    }
  })();
  return hydration;
}

export function getSecureItem(key: string): string | null {
  if (!isTauri()) return rawGet(key);
  if (hydrated || cache.has(key)) return cache.get(key) ?? null;
  // Hydration still in flight: the only place a value can exist yet is a
  // not-yet-migrated plaintext copy. Post-hydration synthetic events make
  // app.context.tsx re-read migrated values once they arrive.
  const local = rawGet(key);
  return isMarker(local) ? null : local;
}

// Resolves true once the value is verified in the Keychain, false if
// persistence failed (the cache has then been rolled back and a
// SECURE_PERSIST_FAILED_EVENT dispatched). Existing callers that ignore the
// result still get the rollback and the events.
export function setSecureItem(key: string, value: string): Promise<boolean> {
  if (!isTauri()) {
    rawSet(key, value);
    return Promise.resolve(true);
  }
  cache.set(key, value);
  return persist(key, value);
}

export function removeSecureItem(key: string): Promise<boolean> {
  if (!isTauri()) {
    rawRemove(key);
    return Promise.resolve(true);
  }
  cache.set(key, null);
  return persist(key, null);
}

// Another window changed a secure key: refresh from the Keychain, then
// re-dispatch locally so app.context.tsx picks up the fresh value (its own
// listener fires on the original event too, but reads the stale cache).
if (typeof window !== "undefined" && isTauri()) {
  window.addEventListener("storage", (e: StorageEvent) => {
    if (suppressStorageEvents || !e.key || !SECURE_KEY_SET.has(e.key)) return;
    const key = e.key;
    void (async () => {
      // An in-flight local write settles first, so the refresh reads the
      // Keychain's final word rather than a value about to change. A write
      // that starts or settles while the read is in flight makes the read
      // stale — its outcome is the newer truth, so read again instead of
      // applying it.
      for (;;) {
        await settledWrites(key);
        const epoch = writeEpoch.get(key) ?? 0;
        const value = await invoke<string | null>("keychain_get", { key });
        if (pendingWrites.has(key) || (writeEpoch.get(key) ?? 0) !== epoch) {
          continue;
        }
        cache.set(key, value);
        durable.set(key, value);
        break;
      }
      notifySameWindow(key);
    })().catch((error) => {
      console.error(`Secure storage refresh failed for ${key}:`, error);
    });
  });
}

// Start hydration as soon as the storage layer is loaded, so values are
// usually ready before the first React render needs them.
void hydrateSecureKeys();
