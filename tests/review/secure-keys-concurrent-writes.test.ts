import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const KEY = "curl_selected_ai_provider";
const FIRST = JSON.stringify({
  provider: "openai",
  variables: { API_KEY: "sk-first" },
});
const LAST = JSON.stringify({
  provider: "openai",
  variables: { API_KEY: "sk-last" },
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

it("persists the last of two overlapping writes to the same key", async () => {
  const storage = new FakeLocalStorage();
  const window = Object.assign(new EventTarget(), {
    __TAURI_INTERNALS__: {},
    localStorage: storage,
  });
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("StorageEvent", FakeStorageEvent);

  let keychainValue: string | null = null;
  const { invoke } = await import("@tauri-apps/api/core");
  const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;
  invokeMock.mockImplementation(async (command: unknown) => {
    if (command === "keychain_get") return keychainValue;
    return null;
  });

  const shim = await import("@/lib/storage/secure-keys");
  await shim.hydrateSecureKeys();

  let releaseFirst!: () => void;
  let releaseLast!: () => void;
  const firstSave = new Promise<void>((resolve) => {
    releaseFirst = () => {
      keychainValue = FIRST;
      resolve();
    };
  });
  const lastSave = new Promise<void>((resolve) => {
    releaseLast = () => {
      keychainValue = LAST;
      resolve();
    };
  });
  let saveCount = 0;
  invokeMock.mockImplementation(
    async (command: unknown, args?: { value?: string }) => {
      if (command === "keychain_save") {
        saveCount += 1;
        return saveCount === 1 ? firstSave : lastSave;
      }
      if (command === "keychain_get") return keychainValue;
      throw new Error(`unexpected command: ${String(command)} ${args?.value}`);
    }
  );

  const firstResult = shim.setSecureItem(KEY, FIRST);
  const lastResult = shim.setSecureItem(KEY, LAST);
  await Promise.resolve();

  // Let the newer save finish and verify first, then let the older request
  // land late. The call order, not completion order, must decide durability.
  releaseLast();
  await expect(lastResult).resolves.toBe(true);
  releaseFirst();

  await expect(firstResult).resolves.toBe(true);
  expect(keychainValue).toBe(LAST);
  expect(shim.getSecureItem(KEY)).toBe(LAST);
});
