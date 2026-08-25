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
// cache is rolled back — including when the migration's failed repair rolls
// the module back to what a restart would restore (reconcileFailedRepair).
// detail carries { key } — the key name only, never the value. UI code
// outside this module can listen for it to tell the user why their change
// did not stick.
export const SECURE_PERSIST_FAILED_EVENT = "secure-storage-persist-failed";

// Keychain reads are async but every existing caller reads synchronously, so
// values are cached here. Hydration fills the cache at startup and dispatches
// synthetic `storage` events so app.context.tsx re-reads once values arrive.
//
// The cache is optimistic: setSecureItem/removeSecureItem update it before
// the Keychain confirms. `durable` records what would actually survive a
// restart — the last verified Keychain state, or a plaintext copy still in
// localStorage — and is what a failed write rolls the cache back to.
//
// Two rules with no exception in this file:
//
//   1. A plaintext value in localStorage is only ever replaced by a marker
//      after the Keychain copy has been read back and matched.
//   2. Durable state (`durable`, the marker, the Keychain's final word) is
//      only ever decided on the key's chain — see runLink below. Ordering is
//      a property of the chain, not a discipline each caller follows.
const cache = new Map<string, string | null>();
const durable = new Map<string, string | null>();
let hydrated = false;
let hydration: Promise<void> | null = null;
let suppressStorageEvents = false;

// --- the ordering core -----------------------------------------------------
//
// ONE serial chain per key. Every operation that decides secure-key state —
// a write, a removal, a cross-window refresh, each per-key hydration step —
// runs as a link on its key's chain, so invocation order alone decides the
// durable value. Links on different keys never wait on each other.
//
// Nothing in this module touches the Keychain outside a chain link, with one
// deliberate exception: the plaintext-migration seed attempt in
// migratePlaintext. Its save may not hold the chain (a user's write must not
// queue behind a slow first-launch migration), so it runs off-chain and its
// outcome is only trusted by the commit link that follows it — if the chain
// advanced meanwhile, the seed is discarded and the chain re-asserts its own
// state. A new write path built on persist()/runLink() is ordered by
// construction; it cannot forget to serialise.

// Tail of each key's chain. Entries are error-swallowed so a failed link
// never wedges the chain.
const chainTail = new Map<string, Promise<unknown>>();
// Bumped synchronously when a link settles, before its promise resolves.
// Comparing snapshots tells a later link whether the chain advanced.
const linkSeq = new Map<string, number>();
// Identity of the newest *submitted* write per key. Failure rollback and the
// success-path cache update are newest-only: an older write must not clobber
// the optimistic state of a newer one.
const latestWrite = new Map<string, object>();
// Bumped when a write is submitted (not when it runs). Lets a refresh link
// detect that its Keychain read went stale mid-flight.
const writeSubmitSeq = new Map<string, number>();

function runLink<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prior = chainTail.get(key) ?? Promise.resolve();
  const run = prior.then(async () => {
    try {
      return await task();
    } finally {
      // Synchronous, before `run` resolves: a snapshot taken right after
      // awaiting a link must already see that link counted.
      linkSeq.set(key, (linkSeq.get(key) ?? 0) + 1);
    }
  });
  chainTail.set(
    key,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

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

// Persist a value (null = removal) to the Keychain and verify it by reading
// it back — as a link on the key's chain, so writes to one key run in
// invocation order and never overlap. `value` may be a thunk, resolved when
// the link runs rather than when it is submitted: the migration repair path
// uses that to re-assert whatever the chain's newest verified state is by
// the time it reaches the head.
//
// A write that completes with a newer write submitted behind it still
// records its outcome (durable state, marker) — at that instant it IS the
// verified Keychain state, and the queued write will supersede it in turn.
// Cache updates and failure handling are newest-only: rolling the cache back
// to the last durable state and notifying the window is only correct when no
// newer write is pending, and the events are skipped entirely when the
// rollback changes nothing — app.context.tsx re-persists what it re-reads on
// storage events, so notifying about a no-op revert would ping-pong failed
// writes forever.
function persist(
  key: string,
  value: string | null | (() => string | null)
): Promise<boolean> {
  writeSubmitSeq.set(key, (writeSubmitSeq.get(key) ?? 0) + 1);
  const token = {};
  latestWrite.set(key, token);
  return runLink(key, async () => {
    const v = typeof value === "function" ? value() : value;
    try {
      if (v === null) {
        await invoke("keychain_remove", { key });
      } else {
        await invoke("keychain_save", { key, value: v });
      }
      const readBack = await invoke<string | null>("keychain_get", { key });
      if (readBack !== v) {
        throw new Error("Keychain read-back does not match the write");
      }
      durable.set(key, v);
      if (latestWrite.get(key) === token) {
        // No-op for setSecureItem/removeSecureItem (they set the cache at
        // submit time); establishes the cache for a repair write, whose
        // value only exists once the link runs.
        cache.set(key, v);
      }
      // Marker bump, not the value: replaces any plaintext copy (safe now
      // that the Keychain copy is verified) and signals other windows.
      if (v === null) {
        rawRemove(key);
      } else {
        rawSet(key, marker());
      }
      return true;
    } catch (error) {
      // `error` is a keychain.rs message or our own line above — no secrets.
      console.error(`Failed to persist ${key} to the Keychain:`, error);
      if (latestWrite.get(key) === token) {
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
      if (latestWrite.get(key) === token) {
        latestWrite.delete(key);
      }
    }
  });
}

type HydrationCase = { kind: "settled" } | { kind: "migrate"; plaintext: string };

async function hydrateKey(key: string): Promise<void> {
  // A link, so any write racing ahead of hydration settles first and its
  // verified outcome — not the mere existence of a cache entry — decides
  // what the hydration step sees (a failed write withdraws or rolls back its
  // entry before this runs).
  const decision = await runLink<HydrationCase>(key, async () => {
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
      return { kind: "settled" };
    }

    const local = rawGet(key);
    if (local !== null && !isMarker(local)) {
      // Plaintext from a pre-Keychain install: move it across, outside this
      // link — see migratePlaintext.
      return { kind: "migrate", plaintext: local };
    }

    const stored = await invoke<string | null>("keychain_get", { key });
    if (!durable.has(key)) durable.set(key, stored);
    if (!cache.has(key)) cache.set(key, stored);
    return { kind: "settled" };
  });

  if (decision.kind === "migrate") {
    await migratePlaintext(key, decision.plaintext);
  }
}

// First-launch migration of a plaintext value into the Keychain. The save is
// an off-chain *attempt*, not an authoritative write: it may not hold the
// chain, because a user saving a credential during a slow migration must
// neither wait behind it nor be overwritten by it (C2-004). The commit link
// afterwards is where the outcome is decided, in chain order:
//
//   ratify — no link ran since the seed began, so the seed's save is the
//            only thing that touched the Keychain: verify it by read-back
//            and record it like any verified write.
//   defer  — the chain advanced (a write or refresh ran), so the seed's save
//            may have landed on top of newer state: discard the seed outcome
//            entirely and re-assert the chain's own value — the verified
//            durable state if one exists, else the plaintext itself — with
//            an ordinary chained write, verified read-back and all.
//
// The defer repair is the one write whose failure cannot lean on `durable`
// still being true: the seed may have landed on top of the very state
// `durable` records, which is what the repair exists to undo (C2-005). So
// it gets REPAIR_ATTEMPTS chained tries — a transient failure heals without
// a restart — and when every one of them fails the chain stops claiming:
// reconcileFailedRepair reads what the Keychain actually holds and rolls
// the module back to what genuinely survives a restart.
async function migratePlaintext(key: string, plaintext: string): Promise<void> {
  const seq = linkSeq.get(key) ?? 0;
  let seedError: unknown = null;
  try {
    await invoke("keychain_save", { key, value: plaintext });
  } catch (error) {
    seedError = error;
  }

  const outcome = await runLink(key, async (): Promise<"ratified" | "defer"> => {
    if ((linkSeq.get(key) ?? 0) !== seq) {
      return "defer";
    }
    if (seedError !== null) {
      // Nothing intervened and the seed itself failed: surface it, so
      // hydrateSecureKeys falls back to the plaintext copy (still intact —
      // the marker is only ever set after a verified read-back).
      throw seedError;
    }
    const readBack = await invoke<string | null>("keychain_get", { key });
    if (!durable.has(key)) durable.set(key, plaintext);
    if (!cache.has(key)) cache.set(key, plaintext);
    if (readBack === plaintext) {
      rawSet(key, marker());
    }
    return "ratified";
  });

  if (outcome === "defer") {
    // Bounded, so a Keychain that stays down cannot wedge hydration. Each
    // attempt is an ordinary chained persist: a user write submitted
    // between attempts is ordered ahead or behind it as usual, and the
    // thunk re-reads the chain's newest state — no ordering hole.
    let persisted = false;
    for (
      let attempt = 0;
      attempt < REPAIR_ATTEMPTS && !persisted;
      attempt += 1
    ) {
      persisted = await persist(key, () =>
        durable.has(key) ? durable.get(key) ?? null : plaintext
      );
    }
    if (!persisted) {
      await reconcileFailedRepair(key, plaintext);
    }
  }
}

// Chained tries the post-seed repair gets before the module stops claiming
// its durable state and reconciles against the Keychain instead.
const REPAIR_ATTEMPTS = 3;

// Every repair attempt failed, so `durable`'s claim is unverified: the
// off-chain seed may have landed on top of the last verified write, and
// nothing since has confirmed what the Keychain holds. The cache must never
// claim durability the Keychain does not have, so find out and stop claiming
// what cannot be verified — as a link on the chain, like every other
// durable-state decision.
//
// What survives a restart: a still-plaintext localStorage copy re-migrates
// over anything, otherwise the marker points hydration at whatever the
// Keychain now holds. When the Keychain cannot even be read, the original
// plaintext goes back into localStorage — the marker's attestation just
// failed every check, and the pre-migration copy is the one value a restart
// can still deterministically recover. (If the Keychain in fact held the
// newer value and was merely unreadable, that value is dropped in favour of
// the recoverable one: a surfaced rollback, where trusting the marker would
// risk a silent one.)
async function reconcileFailedRepair(
  key: string,
  plaintext: string
): Promise<void> {
  await runLink(key, async () => {
    const claimed = durable.has(key) ? durable.get(key) ?? null : plaintext;
    let survives: string | null;
    let verified = false;
    try {
      const actual = await invoke<string | null>("keychain_get", { key });
      const local = rawGet(key);
      survives = local !== null && !isMarker(local) ? local : actual;
      verified = true;
    } catch {
      rawSet(key, plaintext);
      survives = plaintext;
    }
    durable.set(key, survives);
    if (verified && survives === claimed) {
      // The Keychain agrees with the claim after all — the seed landed
      // before the write it raced, or its save never took. Nothing was
      // lost; nothing to report.
      if (!cache.has(key)) cache.set(key, survives);
      return;
    }
    // Key name only — never the values.
    console.error(
      `Secure storage repair failed for ${key}; reverting to what a restart would restore`
    );
    if (latestWrite.has(key)) {
      // A newer write owns the cache. Its own outcome supersedes this:
      // success re-verifies the Keychain, failure rolls back to the durable
      // value recorded above.
      return;
    }
    const hadEntry = cache.has(key);
    const before = cache.get(key) ?? null;
    cache.set(key, survives);
    if (!hadEntry || before !== survives) {
      notifyPersistFailed(key);
      notifySameWindow(key);
    }
  });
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
// The refresh is a chain link, so it runs after every already-queued write
// and never interleaves with one. The one hazard left is a write *submitted*
// while the link's read is in flight — its optimistic cache value and
// eventual verified outcome are the newer truth — so the link detects that
// via writeSubmitSeq, applies nothing, and retries behind it.
async function refreshFromKeychain(key: string): Promise<void> {
  for (;;) {
    const applied = await runLink(key, async () => {
      const submits = writeSubmitSeq.get(key) ?? 0;
      const value = await invoke<string | null>("keychain_get", { key });
      if ((writeSubmitSeq.get(key) ?? 0) !== submits) {
        return false;
      }
      cache.set(key, value);
      durable.set(key, value);
      return true;
    });
    if (applied) break;
  }
  notifySameWindow(key);
}

if (typeof window !== "undefined" && isTauri()) {
  window.addEventListener("storage", (e: StorageEvent) => {
    if (suppressStorageEvents || !e.key || !SECURE_KEY_SET.has(e.key)) return;
    const key = e.key;
    void refreshFromKeychain(key).catch((error) => {
      console.error(`Secure storage refresh failed for ${key}:`, error);
    });
  });
}

// Start hydration as soon as the storage layer is loaded, so values are
// usually ready before the first React render needs them.
void hydrateSecureKeys();
