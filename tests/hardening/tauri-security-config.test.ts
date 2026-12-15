import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { AI_PROVIDERS } from "../../src/config/ai-providers.constants";
import { SPEECH_TO_TEXT_PROVIDERS } from "../../src/config/stt.constants";

type Csp = Record<string, string[]>;
type Permission =
  | string
  | {
      identifier: string;
      allow?: Array<{ url: string }>;
    };

const projectPath = (...parts: string[]) => resolve(process.cwd(), ...parts);
const readJson = (path: string) => JSON.parse(readFileSync(projectPath(path), "utf8"));

const tauriConfig = readJson("src-tauri/tauri.conf.json");
const capabilityPaths = [
  "src-tauri/capabilities/default.json",
  "src-tauri/capabilities/cross-platform.json",
];
const capabilities = capabilityPaths.map((path) => ({ path, config: readJson(path) }));

function getCsp(): Csp {
  const csp = tauriConfig.app?.security?.csp;
  expect(csp).not.toBeNull();
  expect(typeof csp).toBe("object");
  expect(Array.isArray(csp)).toBe(false);
  return csp as Csp;
}

function getDirective(csp: Csp, directive: string): string[] {
  const values = csp[directive];
  expect(Array.isArray(values), `${directive} must be an array`).toBe(true);
  return values;
}

function getHttpAllowList(config: { permissions: Permission[] }): string[] {
  const permission = config.permissions.find(
    (entry): entry is Exclude<Permission, string> =>
      typeof entry !== "string" && entry.identifier === "http:default"
  );
  expect(permission, "http:default permission must exist").toBeDefined();
  expect(Array.isArray(permission?.allow), "http:default allow list must exist").toBe(true);
  return permission!.allow!.map(({ url }) => url);
}

function isStrictHttpsOrigin(value: string): boolean {
  if (value.startsWith("https://*.")) {
    return /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(value);
  }

  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === "" &&
      url.hostname.includes(".") &&
      !url.hostname.includes("*")
    );
  } catch {
    return false;
  }
}

function isScopedWildcardOrigin(value: string): boolean {
  return (
    /^https?:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(value) ||
    /^http:\/\/(?:localhost|127\.0\.0\.1):\*$/.test(value)
  );
}

function extractProviderOrigin(curl: string): string {
  const match = curl.match(/https?:\/\/[^/\s"'\\]+/);
  if (!match) throw new Error(`No provider URL found in curl template: ${curl}`);
  return match[0];
}

function isOriginAllowed(origin: string, allowedValue: string): boolean {
  const pattern = allowedValue
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace("\\*\\.", "[^./:]+\\.")
    .replace(":\\*", ":\\d+");
  return new RegExp(`^${pattern}$`, "i").test(origin);
}

function extractVadDefault(source: string, option: string): string {
  const match = source.match(new RegExp(`${option}:\\s*["']([^"']+)["']`));
  if (!match) throw new Error(`Could not find the default ${option}`);
  return match[1];
}

describe("Tauri webview security configuration", () => {
  it("uses a strict object-form CSP", () => {
    const csp = getCsp();
    const allDirectiveValues = Object.values(csp).flat();
    const scriptSrc = getDirective(csp, "script-src");
    const connectSrc = getDirective(csp, "connect-src");

    for (const forbidden of ["'unsafe-eval'", "*", "https:", "http:"]) {
      expect(allDirectiveValues, `CSP must not contain ${forbidden}`).not.toContain(forbidden);
    }
    expect(scriptSrc).not.toContain("data:");
    expect(connectSrc).not.toContain("data:");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(connectSrc).toContain("ipc:");
    expect(connectSrc).toContain("http://ipc.localhost");
  });

  it.each(capabilities)("keeps $path HTTP access host-scoped", ({ config }) => {
    for (const allowedUrl of getHttpAllowList(config)) {
      if (allowedUrl.includes("*")) {
        expect(
          isScopedWildcardOrigin(allowedUrl),
          `${allowedUrl} must scope its wildcard to a fixed domain or a local port`
        ).toBe(true);
      }

      if (allowedUrl.startsWith("https://")) {
        expect(
          isStrictHttpsOrigin(allowedUrl),
          `${allowedUrl} must be an exact HTTPS host or a fixed-domain subdomain wildcard`
        ).toBe(true);
      }
    }
  });

  it("allows every built-in provider host in the CSP and both capabilities", () => {
    const connectSrc = getDirective(getCsp(), "connect-src");
    const providerOrigins = [...AI_PROVIDERS, ...SPEECH_TO_TEXT_PROVIDERS].map(
      ({ id, curl }) => ({ id, origin: extractProviderOrigin(curl) })
    );

    for (const { id, origin } of providerOrigins) {
      expect(
        connectSrc.some((allowedValue) => isOriginAllowed(origin, allowedValue)),
        `${id} (${origin}) must be allowed by CSP connect-src`
      ).toBe(true);

      for (const { path, config } of capabilities) {
        expect(
          getHttpAllowList(config).some((allowedValue) => isOriginAllowed(origin, allowedValue)),
          `${id} (${origin}) must be allowed by ${path}`
        ).toBe(true);
      }
    }
  });

  it("allows the bundled VAD asset defaults in the required CSP directives", () => {
    const vadSource = readFileSync(
      projectPath("node_modules/@ricky0123/vad-web/dist/real-time-vad.js"),
      "utf8"
    );
    const baseAssetPath = extractVadDefault(vadSource, "baseAssetPath");
    const onnxWasmBasePath = extractVadDefault(vadSource, "onnxWASMBasePath");
    const csp = getCsp();

    expect(getDirective(csp, "connect-src")).toContain(baseAssetPath);
    expect(getDirective(csp, "connect-src")).toContain(onnxWasmBasePath);
    expect(getDirective(csp, "script-src")).toContain(baseAssetPath);
  });
});
