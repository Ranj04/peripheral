import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const FIRST_KEY = "curl_custom_ai_providers";
const SELECTED_AI_KEY = "curl_selected_ai_provider";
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

it("keeps the last plaintext secret when a write races hydration and fails", async () => {
  const storage = new FakeLocalStorage();
  storage.setItem(SELECTED_AI_KEY, OLD_SECRET);
  const window = Object.assign(new EventTarget(), {
    __TAURI_INTERNALS__: {},
    localStorage: storage,
  });
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("StorageEvent", FakeStorageEvent);

  let releaseFirstRead!: (value: null) => void;
  const firstRead = new Promise<null>((resolve) => {
    releaseFirstRead = resolve;
  });
  const { invoke } = await import("@tauri-apps/api/core");
  const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;
  invokeMock.mockImplementation(async (command: unknown, args?: unknown) => {
    const { key } = (args ?? {}) as { key?: string };
    if (command === "keychain_get" && key === FIRST_KEY) return firstRead;
    if (command === "keychain_get") return null;
    if (command === "keychain_save") throw new Error("Keychain unavailable");
    return null;
  });

  const shim = await import("@/lib/storage/secure-keys");

  // Model app.context's persistence effect running while the module's
  // sequential startup hydration is still blocked on an earlier key.
  shim.setSecureItem(SELECTED_AI_KEY, NEW_SECRET);
  await Promise.resolve();
  releaseFirstRead(null);
  await shim.hydrateSecureKeys();

  // A failed secure write must not destroy the only persisted copy. The
  // current implementation replaces OLD_SECRET with a Keychain marker here.
  expect(storage.getItem(SELECTED_AI_KEY)).toBe(OLD_SECRET);
});
