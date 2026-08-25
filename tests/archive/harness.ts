import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Test double for the app's SQLite database, driven through the system
 * `sqlite3` CLI so the suite needs no extra JS driver (node:sqlite is not
 * available on Node 20, and the test harness may not add dependencies).
 *
 * Every call runs the REAL migration SQL shipped in
 * src-tauri/src/db/migrations/, so what is tested is what production runs.
 * The one production behaviour reproduced explicitly is `foreign_keys = ON`:
 * sqlx's SqliteConnectOptions enables it by default, the sqlite3 CLI does not,
 * so each invocation turns it on before touching the schema.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(
  HERE,
  "../../src-tauri/src/db/migrations"
);

export function migrationSql(name: string): string {
  return readFileSync(path.join(MIGRATIONS_DIR, name), "utf8");
}

export interface QueryOutcome<T> {
  rows: T[];
  /** Execution time of the statement as reported by sqlite3's `.timer`, in ms. */
  queryMs: number;
}

/** SQL-quote a bound value so tests can run the same parameterised SQL text
 * production binds through tauri-plugin-sql. */
function sqlLiteral(value: string | number): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`non-finite bind: ${value}`);
    return String(value);
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** Substitute `?` placeholders with SQL-quoted literals. */
export function bindPlaceholders(
  sql: string,
  params: (string | number)[]
): string {
  let i = 0;
  const bound = sql.replace(/\?/g, () => {
    if (i >= params.length) throw new Error("more ? placeholders than params");
    return sqlLiteral(params[i++]);
  });
  if (i !== params.length) throw new Error("more params than ? placeholders");
  return bound;
}

export class FtsTestDb {
  private dir: string;
  private dbPath: string;

  constructor() {
    this.dir = mkdtempSync(path.join(tmpdir(), "aside-fts-"));
    this.dbPath = path.join(this.dir, "test.db");
  }

  private invoke(script: string): string {
    try {
      return execFileSync("sqlite3", ["-batch", "-bail", this.dbPath], {
        input: script,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (error: any) {
      const stderr = error?.stderr?.toString?.() ?? "";
      throw new Error(`sqlite3 failed: ${stderr || error.message}`);
    }
  }

  /** Execute one or more SQL statements. Throws on the first error. */
  exec(sql: string): void {
    this.invoke(`PRAGMA foreign_keys=ON;\n${sql}\n`);
  }

  /**
   * Run a single SELECT (with `?` placeholders) and return its rows plus the
   * sqlite-measured execution time.
   */
  query<T>(sql: string, params: (string | number)[] = []): QueryOutcome<T> {
    const bound = bindPlaceholders(sql, params).trim().replace(/;+\s*$/, "");
    const script = [
      "PRAGMA foreign_keys=ON;",
      ".timer on",
      ".mode json",
      `${bound};`,
      "",
    ].join("\n");
    const out = this.invoke(script);

    const jsonLines: string[] = [];
    let queryMs = NaN;
    for (const line of out.split("\n")) {
      const timing = line.match(/^Run Time:\s*real\s+([0-9.]+)/);
      if (timing) {
        queryMs = parseFloat(timing[1]) * 1000;
      } else if (line.trim() !== "") {
        jsonLines.push(line);
      }
    }
    const jsonText = jsonLines.join("\n").trim();
    const rows: T[] = jsonText === "" ? [] : JSON.parse(jsonText);
    if (Number.isNaN(queryMs)) {
      throw new Error(`could not parse .timer output from: ${out}`);
    }
    return { rows, queryMs };
  }

  close(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
