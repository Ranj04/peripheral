// C1 — Keychain-backed secret storage shim (src/lib/storage/secure-keys.ts).
//
// These tests run in the node environment (vitest.config.ts, ADR-006), so the
// browser surface the shim touches — window, localStorage, StorageEvent — is
// stubbed with minimal fakes instead of jsdom, and the Tauri IPC boundary is
// mocked with an in-memory keychain.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const AI_PROVIDERS_KEY = "curl_custom_ai_providers";
const STT_PROVIDERS_KEY = "curl_custom_speech_providers";
const SELECTED_AI_KEY = "curl_selected_ai_provider";
const SELECTED_STT_KEY = "curl_selected_stt_provider";
const ALL_SECURE_KEYS = [
  AI_PROVIDERS_KEY,
  STT_PROVIDERS_KEY,
  SELECTED_AI_KEY,
  SELECTED_STT_KEY,
];
const MARKER_PREFIX = "__keychain__";

const SECRET = JSON.stringify({
  provider: "openai",
  variables: { API_KEY: "sk-test-abc123" },
});

class FakeLocalStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

class FakeStorageEvent extends Event {
  key: string | null;
  newValue: string | null;
  constructor(type: string, init?: { key?: string | null; newValue?: string | null }) {
    super(type);
    this.key = init?.key ?? null;
    this.newValue = init?.newValue ?? null;
  }
}

let fakeWindow: EventTarget & { __TAURI_INTERNALS__?: object };
let fakeStorage: FakeLocalStorage;
let keychain: Map<string, string>;
let invokeMock: ReturnType<typeof vi.fn>;

function stubEnvironment({ tauri = true }: { tauri?: boolean } = {}) {
  fakeStorage = new FakeLocalStorage();
  fakeWindow = Object.assign(new EventTarget(), {
    localStorage: fakeStorage,
  }) as typeof fakeWindow;
  if (tauri) {
    fakeWindow.__TAURI_INTERNALS__ = {};
  }
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("localStorage", fakeStorage);
  vi.stubGlobal("StorageEvent", FakeStorageEvent);
}

async function wireKeychainMock() {
  keychain = new Map<string, string>();
  const { invoke } = await import("@tauri-apps/api/core");
  invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
    const { key, value } = (args ?? {}) as { key: string; value?: string };
    if (cmd === "keychain_get") return keychain.get(key) ?? null;
    if (cmd === "keychain_save") {
      keychain.set(key, value as string);
      return null;
    }
    if (cmd === "keychain_remove") {
      keychain.delete(key);
      return null;
    }
    throw new Error(`unexpected command: ${String(cmd)}`);
  });
}

async function loadShim() {
  const secureKeys = await import("@/lib/storage/secure-keys");
  const helper = await import("@/lib/storage/helper");
  return { ...secureKeys, ...helper };
}

async function flushMicrotasks() {
  // Settle the promise chains behind setSecureItem / removeSecureItem.
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("first run (no stored keys anywhere)", () => {
  it("returns null without errors and never writes to the keychain", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    for (const key of ALL_SECURE_KEYS) {
      expect(shim.safeLocalStorage.getItem(key)).toBeNull();
    }
    const saves = invokeMock.mock.calls.filter(([cmd]) => cmd === "keychain_save");
    expect(saves).toHaveLength(0);
  });
});

describe("migration of existing plaintext keys", () => {
  it("moves plaintext to the keychain and leaves only a marker behind", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);

    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    // The key still works…
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    // …the keychain holds it…
    expect(keychain.get(SELECTED_AI_KEY)).toBe(SECRET);
    // …and localStorage no longer contains the secret.
    const residue = fakeStorage.getItem(SELECTED_AI_KEY);
    expect(residue).not.toBeNull();
    expect(residue).not.toContain("sk-test-abc123");
    expect(residue!.startsWith(MARKER_PREFIX)).toBe(true);
  });

  it("keeps the plaintext copy when the keychain write fails", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);
    invokeMock.mockImplementation(async (cmd: unknown) => {
      if (cmd === "keychain_save") throw new Error("Keychain write failed");
      if (cmd === "keychain_get") return null;
      return null;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    // Not migrated, but also not lost.
    expect(fakeStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    errorSpy.mockRestore();
  });

  it("keeps the plaintext copy when the keychain read-back does not match", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);
    invokeMock.mockImplementation(async (cmd: unknown) => {
      if (cmd === "keychain_save") return null; // pretends to succeed
      if (cmd === "keychain_get") return null; // …but nothing was stored
      return null;
    });

    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    expect(fakeStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
  });

  it("still serves plaintext values before hydration completes", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(AI_PROVIDERS_KEY, SECRET);

    const shim = await loadShim();
    // Deliberately no await of hydrateSecureKeys here.
    expect(shim.safeLocalStorage.getItem(AI_PROVIDERS_KEY)).toBe(SECRET);
  });

  it("re-asserts a cross-window refresh the migration's late save landed on top of", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);
    const NEW_SECRET = JSON.stringify({
      provider: "openai",
      variables: { API_KEY: "sk-test-new456" },
    });

    // Hold the migration's save open. While it is in flight, another window
    // saves a newer value and bumps the marker; our refresh applies it. The
    // migration's save then lands last, putting the old plaintext back in
    // the keychain — the commit link must discard the stale migration and
    // re-assert the refreshed value.
    let releaseMigration!: () => void;
    const migrationGate = new Promise<void>((resolve) => {
      releaseMigration = resolve;
    });
    let migrationStarted!: () => void;
    const sawMigration = new Promise<void>((resolve) => {
      migrationStarted = resolve;
    });
    let saves = 0;
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_save") {
        saves += 1;
        if (saves === 1) {
          migrationStarted();
          await migrationGate;
        }
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      throw new Error(`unexpected command: ${String(cmd)}`);
    });

    const shim = await loadShim();
    await sawMigration;

    keychain.set(SELECTED_AI_KEY, NEW_SECRET);
    fakeWindow.dispatchEvent(
      new FakeStorageEvent("storage", {
        key: SELECTED_AI_KEY,
        newValue: `${MARKER_PREFIX}:other`,
      })
    );
    await flushMicrotasks();
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(NEW_SECRET);

    releaseMigration();
    await shim.hydrateSecureKeys();

    expect(keychain.get(SELECTED_AI_KEY)).toBe(NEW_SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(NEW_SECRET);
    const residue = fakeStorage.getItem(SELECTED_AI_KEY);
    expect(residue!.startsWith(MARKER_PREFIX)).toBe(true);
  });

  it("completes the migration through the chain when the superseding write failed", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);
    const NEW_SECRET = JSON.stringify({
      provider: "openai",
      variables: { API_KEY: "sk-test-new456" },
    });

    // A write races the in-flight migration save and fails. The failed write
    // withdrew its claim, so the plaintext is still the rightful value — the
    // deferred migration must re-persist it via the chain, not lose it.
    let releaseMigration!: () => void;
    const migrationGate = new Promise<void>((resolve) => {
      releaseMigration = resolve;
    });
    let migrationStarted!: () => void;
    const sawMigration = new Promise<void>((resolve) => {
      migrationStarted = resolve;
    });
    let saves = 0;
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_save") {
        saves += 1;
        if (saves === 1) {
          migrationStarted();
          await migrationGate;
        }
        if (value === NEW_SECRET) throw new Error("Keychain locked");
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      throw new Error(`unexpected command: ${String(cmd)}`);
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const shim = await loadShim();
    await sawMigration;

    await expect(shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET)).resolves.toBe(
      false
    );

    releaseMigration();
    await shim.hydrateSecureKeys();

    expect(keychain.get(SELECTED_AI_KEY)).toBe(SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    const residue = fakeStorage.getItem(SELECTED_AI_KEY);
    expect(residue!.startsWith(MARKER_PREFIX)).toBe(true);
    errorSpy.mockRestore();
  });
});

describe("the migration repair's own failure (C2-005)", () => {
  const NEW_SECRET = JSON.stringify({
    provider: "openai",
    variables: { API_KEY: "sk-test-new456" },
  });

  it("stops claiming a clobbered write is durable when every repair attempt fails", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);

    // Hold the migration's off-chain seed save open while a user write lands
    // and verifies; the seed then lands late, putting the old plaintext back
    // in the Keychain — and every chained repair attempt fails.
    let releaseMigration!: () => void;
    const migrationGate = new Promise<void>((resolve) => {
      releaseMigration = resolve;
    });
    let migrationStarted!: () => void;
    const sawMigration = new Promise<void>((resolve) => {
      migrationStarted = resolve;
    });
    let saves = 0;
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_save") {
        saves += 1;
        if (saves === 1) {
          migrationStarted();
          await migrationGate;
        } else if (saves >= 3) {
          // Only the seed (1) and the user's write (2) reach the Keychain.
          throw new Error("Keychain locked");
        }
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      throw new Error(`unexpected command: ${String(cmd)}`);
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const shim = await loadShim();
    await sawMigration;
    const failures: string[] = [];
    fakeWindow.addEventListener(shim.SECURE_PERSIST_FAILED_EVENT, (e) => {
      failures.push((e as CustomEvent<{ key: string }>).detail.key);
    });

    await expect(shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET)).resolves.toBe(
      true
    );
    expect(keychain.get(SELECTED_AI_KEY)).toBe(NEW_SECRET);

    releaseMigration();
    await shim.hydrateSecureKeys();

    // The Keychain kept the old value and the module no longer pretends
    // otherwise: the cache reports exactly what a restart would restore, and
    // the loss was surfaced on the ADR-018 event.
    expect(keychain.get(SELECTED_AI_KEY)).toBe(SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(failures).toEqual([SELECTED_AI_KEY]);
    // The Keychain answered, so its (old) copy is what a restart reads — the
    // marker stays and no plaintext returns to localStorage.
    expect(
      fakeStorage.getItem(SELECTED_AI_KEY)!.startsWith(MARKER_PREFIX)
    ).toBe(true);
    const logged = errorSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("sk-test");
    errorSpy.mockRestore();
  });

  it("restores the plaintext copy when the failed repair cannot read the Keychain", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_AI_KEY, SECRET);

    // Same clobbered-seed shape, but after the seed lands the Keychain goes
    // fully down: repair saves fail and the reconciling read fails too, so
    // nothing about the Keychain's content can be verified any more.
    let releaseMigration!: () => void;
    const migrationGate = new Promise<void>((resolve) => {
      releaseMigration = resolve;
    });
    let migrationStarted!: () => void;
    const sawMigration = new Promise<void>((resolve) => {
      migrationStarted = resolve;
    });
    let keychainDown = false;
    let saves = 0;
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_save") {
        saves += 1;
        if (saves === 1) {
          migrationStarted();
          await migrationGate;
          keychain.set(key, value as string); // the seed lands…
          keychainDown = true; // …and the Keychain then goes down
          return null;
        }
        if (keychainDown) throw new Error("Keychain locked");
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_get") {
        if (keychainDown) throw new Error("Keychain locked");
        return keychain.get(key) ?? null;
      }
      throw new Error(`unexpected command: ${String(cmd)}`);
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const shim = await loadShim();
    await sawMigration;
    const failures: string[] = [];
    fakeWindow.addEventListener(shim.SECURE_PERSIST_FAILED_EVENT, (e) => {
      failures.push((e as CustomEvent<{ key: string }>).detail.key);
    });

    await expect(shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET)).resolves.toBe(
      true
    );
    expect(keychain.get(SELECTED_AI_KEY)).toBe(NEW_SECRET);

    releaseMigration();
    await shim.hydrateSecureKeys();

    // The marker's attestation could not be verified, so the plaintext copy
    // is back in localStorage — the one value a restart deterministically
    // recovers — and the cache reports it instead of the unverifiable write.
    expect(fakeStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(failures).toEqual([SELECTED_AI_KEY]);
    const logged = errorSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("sk-test");
    errorSpy.mockRestore();
  });
});

describe("a previously migrated user", () => {
  it("reads keys back from the keychain across a restart", async () => {
    stubEnvironment();
    await wireKeychainMock();
    fakeStorage.setItem(SELECTED_STT_KEY, SECRET);
    let shim = await loadShim();
    await shim.hydrateSecureKeys();
    expect(keychain.get(SELECTED_STT_KEY)).toBe(SECRET);

    // "Restart": fresh module state, same keychain and localStorage.
    const survivingKeychain = keychain;
    const survivingStorage = fakeStorage;
    vi.resetModules();
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("localStorage", survivingStorage);
    const { invoke } = await import("@tauri-apps/api/core");
    (invoke as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      async (cmd: unknown, args?: unknown) => {
        const { key, value } = (args ?? {}) as { key: string; value?: string };
        if (cmd === "keychain_get") return survivingKeychain.get(key) ?? null;
        if (cmd === "keychain_save") {
          survivingKeychain.set(key, value as string);
          return null;
        }
        if (cmd === "keychain_remove") {
          survivingKeychain.delete(key);
          return null;
        }
        return null;
      }
    );

    shim = await loadShim();
    await shim.hydrateSecureKeys();
    expect(shim.safeLocalStorage.getItem(SELECTED_STT_KEY)).toBe(SECRET);
    // The marker never turns back into a value.
    expect(survivingStorage.getItem(SELECTED_STT_KEY)!.startsWith(MARKER_PREFIX)).toBe(true);
  });
});

describe("writes and removals", () => {
  it("setItem serves the value immediately and persists it to the keychain only", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    shim.safeLocalStorage.setItem(SELECTED_AI_KEY, SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);

    await flushMicrotasks();
    expect(keychain.get(SELECTED_AI_KEY)).toBe(SECRET);
    const residue = fakeStorage.getItem(SELECTED_AI_KEY);
    expect(residue === null || residue.startsWith(MARKER_PREFIX)).toBe(true);
    expect(residue ?? "").not.toContain("sk-test-abc123");
  });

  it("removeItem clears the cache and the keychain", async () => {
    stubEnvironment();
    await wireKeychainMock();
    keychain.set(SELECTED_AI_KEY, SECRET);
    const shim = await loadShim();
    await shim.hydrateSecureKeys();
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);

    shim.safeLocalStorage.removeItem(SELECTED_AI_KEY);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBeNull();

    await flushMicrotasks();
    expect(keychain.has(SELECTED_AI_KEY)).toBe(false);
  });

  it("leaves non-secret keys in plain localStorage untouched", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();
    invokeMock.mockClear();

    shim.safeLocalStorage.setItem("theme", "dark");
    expect(fakeStorage.getItem("theme")).toBe("dark");
    expect(shim.safeLocalStorage.getItem("theme")).toBe("dark");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("failed writes are rolled back, not swallowed", () => {
  it("rolls the cache back to the last durable value and reports the failure", async () => {
    stubEnvironment();
    await wireKeychainMock();
    keychain.set(SELECTED_AI_KEY, SECRET);
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    const NEW_SECRET = JSON.stringify({
      provider: "openai",
      variables: { API_KEY: "sk-test-new456" },
    });
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key } = (args ?? {}) as { key: string };
      if (cmd === "keychain_save") throw new Error("Keychain locked");
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      return null;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failures: string[] = [];
    fakeWindow.addEventListener(shim.SECURE_PERSIST_FAILED_EVENT, (e) => {
      failures.push((e as CustomEvent<{ key: string }>).detail.key);
    });
    const reverts: Array<string | null> = [];
    fakeWindow.addEventListener("storage", (e) => {
      reverts.push((e as FakeStorageEvent).key);
    });

    const saved = shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET);
    // Optimistic until the Keychain answers…
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(NEW_SECRET);

    // …then the failure rolls it back and both signals fire.
    await expect(saved).resolves.toBe(false);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(failures).toEqual([SELECTED_AI_KEY]);
    expect(reverts).toContain(SELECTED_AI_KEY);
    errorSpy.mockRestore();
  });

  it("treats a write whose read-back does not match as failed", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    invokeMock.mockImplementation(async (cmd: unknown) => {
      if (cmd === "keychain_save") return null; // pretends to succeed
      if (cmd === "keychain_get") return null; // …but nothing was stored
      return null;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(shim.setSecureItem(SELECTED_AI_KEY, SECRET)).resolves.toBe(
      false
    );
    // Rolled back to the durable state (nothing), and no marker pretends a
    // Keychain copy exists.
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBeNull();
    expect(fakeStorage.getItem(SELECTED_AI_KEY)).toBeNull();
    errorSpy.mockRestore();
  });

  it("rolls back a removal the keychain rejected", async () => {
    stubEnvironment();
    await wireKeychainMock();
    keychain.set(SELECTED_AI_KEY, SECRET);
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key } = (args ?? {}) as { key: string };
      if (cmd === "keychain_remove") throw new Error("Keychain locked");
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      return null;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const removed = shim.removeSecureItem(SELECTED_AI_KEY);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBeNull();
    await expect(removed).resolves.toBe(false);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    errorSpy.mockRestore();
  });
});

describe("overlapping writes (C2-001)", () => {
  const NEW_SECRET = JSON.stringify({
    provider: "openai",
    variables: { API_KEY: "sk-test-new456" },
  });

  it("serialises writes to one key so call order decides the durable value", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    // A faithful keychain: a save's value lands when the OS call completes.
    // The first save is held open so the second is issued while it is still
    // in flight — the reviewer's scenario, with completion order inverted.
    let releaseFirstSave!: () => void;
    const firstSaveGate = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });
    let saves = 0;
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_save") {
        saves += 1;
        if (saves === 1) await firstSaveGate;
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      if (cmd === "keychain_remove") {
        keychain.delete(key);
        return null;
      }
      throw new Error(`unexpected command: ${String(cmd)}`);
    });

    const first = shim.setSecureItem(SELECTED_AI_KEY, SECRET);
    const second = shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET);
    await flushMicrotasks();

    // The newer write must not reach the Keychain while the older one is
    // still in flight — that overlap is what let an older value land last.
    expect(saves).toBe(1);

    releaseFirstSave();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);

    expect(keychain.get(SELECTED_AI_KEY)).toBe(NEW_SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(NEW_SECRET);
  });

  it("does not make unrelated keys wait on each other's writes", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    // Hold the AI key's save open forever; the STT key's write must still
    // complete — the serialisation is per key, not a global lock.
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_save" && key === SELECTED_AI_KEY) {
        return new Promise(() => {});
      }
      if (cmd === "keychain_save") {
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      return null;
    });

    void shim.setSecureItem(SELECTED_AI_KEY, SECRET);
    await expect(shim.setSecureItem(SELECTED_STT_KEY, SECRET)).resolves.toBe(
      true
    );
    expect(keychain.get(SELECTED_STT_KEY)).toBe(SECRET);
  });

  it("stays silent when a failed write rolls back to what was already shown", async () => {
    stubEnvironment();
    await wireKeychainMock();
    keychain.set(SELECTED_AI_KEY, SECRET);
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key } = (args ?? {}) as { key: string };
      if (cmd === "keychain_save") throw new Error("Keychain locked");
      if (cmd === "keychain_get") return keychain.get(key) ?? null;
      return null;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failures: string[] = [];
    fakeWindow.addEventListener(shim.SECURE_PERSIST_FAILED_EVENT, (e) => {
      failures.push((e as CustomEvent<{ key: string }>).detail.key);
    });
    const reverts: Array<string | null> = [];
    fakeWindow.addEventListener("storage", (e) => {
      reverts.push((e as FakeStorageEvent).key);
    });

    // Re-writing the value that is already durable (app.context re-persists
    // whatever it re-reads after a revert) fails, but nothing changed: no
    // events, or the revert would re-trigger the write in a loop.
    await expect(shim.setSecureItem(SELECTED_AI_KEY, SECRET)).resolves.toBe(
      false
    );
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(failures).toEqual([]);
    expect(reverts).toEqual([]);
    errorSpy.mockRestore();
  });
});

describe("window-to-window synchronisation", () => {
  it("dispatches synthetic storage events after hydration so app.context reloads", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const seen: Array<string | null> = [];
    fakeWindow.addEventListener("storage", (e) => {
      seen.push((e as FakeStorageEvent).key);
    });

    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    for (const key of ALL_SECURE_KEYS) {
      expect(seen).toContain(key);
    }
  });

  it("refreshes the cache from the keychain when another window changes a key", async () => {
    stubEnvironment();
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBeNull();

    // Another window saved a key to the keychain, then bumped the marker.
    keychain.set(SELECTED_AI_KEY, SECRET);
    fakeWindow.dispatchEvent(
      new FakeStorageEvent("storage", { key: SELECTED_AI_KEY, newValue: `${MARKER_PREFIX}:x` })
    );
    await flushMicrotasks();

    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
  });

  it("re-reads instead of applying a refresh made stale by a local write", async () => {
    stubEnvironment();
    await wireKeychainMock();
    keychain.set(SELECTED_AI_KEY, SECRET);
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    // Hold the refresh's keychain_get open while a local write is submitted:
    // the value it eventually returns predates the write and must not
    // overwrite the write's cache and durable state. The write queues behind
    // the refresh link (one ordering model), lands after it, and the refresh
    // retries with a fresh read instead of applying the stale one.
    let releaseStaleGet!: (value: string | null) => void;
    const staleGet = new Promise<string | null>((resolve) => {
      releaseStaleGet = resolve;
    });
    let gets = 0;
    let saves = 0;
    invokeMock.mockImplementation(async (cmd: unknown, args?: unknown) => {
      const { key, value } = (args ?? {}) as { key: string; value?: string };
      if (cmd === "keychain_get") {
        gets += 1;
        return gets === 1 ? staleGet : keychain.get(key) ?? null;
      }
      if (cmd === "keychain_save") {
        saves += 1;
        keychain.set(key, value as string);
        return null;
      }
      if (cmd === "keychain_remove") {
        keychain.delete(key);
        return null;
      }
      throw new Error(`unexpected command: ${String(cmd)}`);
    });

    fakeWindow.dispatchEvent(
      new FakeStorageEvent("storage", { key: SELECTED_AI_KEY, newValue: `${MARKER_PREFIX}:y` })
    );
    await flushMicrotasks();

    const NEW_SECRET = JSON.stringify({
      provider: "openai",
      variables: { API_KEY: "sk-test-new456" },
    });
    const saved = shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET);
    await flushMicrotasks();
    // The write is on the chain behind the still-reading refresh: its save
    // must not have been issued yet, but the cache already serves it.
    expect(saves).toBe(0);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(NEW_SECRET);

    releaseStaleGet(SECRET);
    await expect(saved).resolves.toBe(true);
    await flushMicrotasks();

    // The stale read was discarded, the write landed, and the refresh's
    // retry re-read the keychain's final word.
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(NEW_SECRET);
    expect(keychain.get(SELECTED_AI_KEY)).toBe(NEW_SECRET);
  });
});

describe("outside Tauri (plain browser dev)", () => {
  it("passes secure keys straight through to localStorage", async () => {
    stubEnvironment({ tauri: false });
    await wireKeychainMock();
    const shim = await loadShim();
    await shim.hydrateSecureKeys();

    shim.safeLocalStorage.setItem(SELECTED_AI_KEY, SECRET);
    expect(fakeStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(shim.safeLocalStorage.getItem(SELECTED_AI_KEY)).toBe(SECRET);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
