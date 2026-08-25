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

// Keychain reads are async but every existing caller reads synchronously, so
// values are cached here. Hydration fills the cache at startup and dispatches
// synthetic `storage` events so app.context.tsx re-reads once values arrive.
const cache = new Map<string, string | null>();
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

async function hydrateKey(key: string): Promise<void> {
  // A value written through setSecureItem while hydration was still running
  // is newer than anything in the Keychain — don't clobber it. Any plaintext
  // copy is obsolete either way.
  if (cache.has(key)) {
    if (!isMarker(rawGet(key))) {
      rawSet(key, marker());
    }
    return;
  }

  const local = rawGet(key);
  if (local !== null && !isMarker(local)) {
    // Plaintext from a pre-Keychain install: move it across. The plaintext
    // copy is replaced only once the Keychain write is read back and matches.
    await invoke("keychain_save", { key, value: local });
    const readBack = await invoke<string | null>("keychain_get", { key });
    cache.set(key, local);
    if (readBack === local) {
      rawSet(key, marker());
    }
    return;
  }

  cache.set(key, await invoke<string | null>("keychain_get", { key }));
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
        if (!cache.has(key)) {
          const local = rawGet(key);
          cache.set(key, isMarker(local) ? null : local);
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

export function setSecureItem(key: string, value: string): void {
  if (!isTauri()) {
    rawSet(key, value);
    return;
  }
  cache.set(key, value);
  void invoke("keychain_save", { key, value })
    .then(() => {
      // Marker bump, not the value: signals other windows without putting
      // the secret back in localStorage.
      rawSet(key, marker());
    })
    .catch((error) => {
      console.error(`Failed to save ${key} to the Keychain:`, error);
    });
}

export function removeSecureItem(key: string): void {
  if (!isTauri()) {
    rawRemove(key);
    return;
  }
  cache.set(key, null);
  void invoke("keychain_remove", { key })
    .then(() => {
      // Marker removal is itself a change event for other windows.
      rawRemove(key);
    })
    .catch((error) => {
      console.error(`Failed to remove ${key} from the Keychain:`, error);
    });
}

// Another window changed a secure key: refresh from the Keychain, then
// re-dispatch locally so app.context.tsx picks up the fresh value (its own
// listener fires on the original event too, but reads the stale cache).
if (typeof window !== "undefined" && isTauri()) {
  window.addEventListener("storage", (e: StorageEvent) => {
    if (suppressStorageEvents || !e.key || !SECURE_KEY_SET.has(e.key)) return;
    const key = e.key;
    void invoke<string | null>("keychain_get", { key })
      .then((value) => {
        cache.set(key, value);
        notifySameWindow(key);
      })
      .catch((error) => {
        console.error(`Secure storage refresh failed for ${key}:`, error);
      });
  });
}

// Start hydration as soon as the storage layer is loaded, so values are
// usually ready before the first React render needs them.
void hydrateSecureKeys();
