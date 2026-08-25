import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Finding D1 (Codex): removing the updater from package.json left three
// references in package-lock.json, so `npm install` would reinstate it.
// Adjudicated fix (OBS-007): the stale npm lockfile is deleted rather than
// regenerated — the repo is Bun-only and a second lockfile can silently
// disagree with bun.lock. The assertions below cover the original finding
// under that resolution: no npm lockfile exists to reinstate anything, and
// the one remaining JS lockfile carries no updater reference.
describe("Track D updater removal", () => {
  it("keeps the stale npm lockfile deleted", () => {
    expect(existsSync("package-lock.json")).toBe(false);
  });

  it("removes the updater package from the Bun lockfile", () => {
    const lock = readFileSync("bun.lock", "utf8");

    expect(lock).not.toContain("@tauri-apps/plugin-updater");
  });
});
