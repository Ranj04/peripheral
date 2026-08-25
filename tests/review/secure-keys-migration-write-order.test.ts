import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const KEY = "curl_selected_ai_provider";
const OLD_SECRET = JSON.stringify({
  provider: "openai",
  variables: { API_KEY: "sk-old" },
});
const NEW_SECRET = JSON.stringify({
  provider: "openai",
  variables: { API_KEY: "sk-new" },
});

class FakeLocalStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

class FakeStorageEvent extends Event {
  key: string | null;

  constructor(type: string, init?: { key?: string | null }) {
    super(type);
    this.key = init?.key ?? null;
  }
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("does not let an older plaintext migration overwrite a newer user write", async () => {
  const storage = new FakeLocalStorage();
  storage.setItem(KEY, OLD_SECRET);
  const window = Object.assign(new EventTarget(), {
    __TAURI_INTERNALS__: {},
    localStorage: storage,
  });
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("StorageEvent", FakeStorageEvent);

  let keychainValue: string | null = null;
  let releaseMigration!: () => void;
  const migrationGate = new Promise<void>((resolve) => {
    releaseMigration = resolve;
  });
  let migrationStarted!: () => void;
  const sawMigration = new Promise<void>((resolve) => {
    migrationStarted = resolve;
  });
  let savesForKey = 0;

  const { invoke } = await import("@tauri-apps/api/core");
  const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;
  invokeMock.mockImplementation(
    async (command: unknown, args?: { key?: string; value?: string }) => {
      if (command === "keychain_get") {
        return args?.key === KEY ? keychainValue : null;
      }
      if (command === "keychain_save") {
        if (args?.key !== KEY) throw new Error("unexpected save key");
        savesForKey += 1;
        if (savesForKey === 1) {
          migrationStarted();
          await migrationGate;
        }
        keychainValue = args.value ?? null;
        return null;
      }
      throw new Error(`unexpected command: ${String(command)}`);
    }
  );

  const shim = await import("@/lib/storage/secure-keys");
  await sawMigration;

  // The user changes the credential while startup is still migrating the
  // older plaintext value. The newer write lands and verifies first.
  await expect(shim.setSecureItem(KEY, NEW_SECRET)).resolves.toBe(true);
  expect(keychainValue).toBe(NEW_SECRET);

  // Hydration's unqueued save then lands late. The cache still shows the new
  // value, but a restart reads the overwritten old value from the Keychain.
  releaseMigration();
  await shim.hydrateSecureKeys();
  expect(keychainValue).toBe(NEW_SECRET);
  expect(shim.getSecureItem(KEY)).toBe(NEW_SECRET);
});
