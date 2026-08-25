import {
  getSecureItem,
  isSecureStorageKey,
  removeSecureItem,
  setSecureItem,
} from "./secure-keys";

export const safeLocalStorage = {
  getItem: (key: string): string | null => {
    if (typeof window === "undefined") return null;
    if (isSecureStorageKey(key)) return getSecureItem(key);
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    if (typeof window === "undefined") return;
    if (isSecureStorageKey(key)) {
      setSecureItem(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {}
  },
  removeItem: (key: string): void => {
    if (typeof window === "undefined") return;
    if (isSecureStorageKey(key)) {
      removeSecureItem(key);
      return;
    }
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};
