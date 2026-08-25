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

it("does not accept an old migration value when its repair transiently fails", async () => {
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
        } else if (savesForKey === 3) {
          throw new Error("transient repair failure");
        }
        keychainValue = args.value ?? null;
        return null;
      }
      throw new Error(`unexpected command: ${String(command)}`);
    }
  );
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  const shim = await import("@/lib/storage/secure-keys");
  await sawMigration;

  await expect(shim.setSecureItem(KEY, NEW_SECRET)).resolves.toBe(true);
  expect(keychainValue).toBe(NEW_SECRET);

  releaseMigration();
  await shim.hydrateSecureKeys();
  errorSpy.mockRestore();

  expect(keychainValue).toBe(NEW_SECRET);
  expect(shim.getSecureItem(KEY)).toBe(NEW_SECRET);
});
