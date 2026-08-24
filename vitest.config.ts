import { defineConfig } from "vitest/config";
import path from "path";

// Shared test harness for all three tracks (ADR-006). Upstream ships no test
// runner; this exists so a track can write tests without editing package.json,
// which no track owns.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    // A track with no TS tests yet (C4 is config-only) must not be blocked by
    // the runner itself. That tests EXIST is enforced by review, not by exit
    // code — see docs/04-protocol.md rule 1.
    passWithNoTests: true,
    include: [
      "src/**/*.{test,spec}.{ts,tsx}",
      "tests/**/*.{test,spec}.{ts,tsx}",
    ],
    environment: "node",
  },
});
