import { PGlite } from "@electric-sql/pglite";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { Pool } from "pg";

export interface DatabaseSession {
  query<Row extends object = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Row[]>;
}

export interface Database {
  transaction<T>(run: (session: DatabaseSession) => Promise<T>): Promise<T>;
}

export async function localDatabase(path: string): Promise<Database & { close(): Promise<void> }> {
  if (path !== "memory://") await mkdir(path, { recursive: true, mode: 0o700 });
  const database = await PGlite.create(path);
  await database.exec(await readFile(resolve("db/001_ledger.sql"), "utf8"));
  await database.exec(await readFile(resolve("db/002_account_types.sql"), "utf8"));
  await database.exec(await readFile(resolve("db/003_books.sql"), "utf8"));
  return {
    close: () => database.close(),
    transaction: (run) => database.transaction((tx) => run({
      async query<Row extends object>(sql: string, params?: unknown[]) {
        return (await tx.query<Row>(sql, params)).rows;
      },
    })),
  };
}

async function cloudDatabase(): Promise<Database> {
  if (!process.env.DATABASE_URL) throw new Error("缺少 DATABASE_URL");
  const url = new URL(process.env.DATABASE_URL);
  for (const option of ["sslmode", "sslrootcert", "sslcert", "sslkey", "ssl"]) url.searchParams.delete(option);
  const ca = process.env.DATABASE_CA_FILE ? await readFile(process.env.DATABASE_CA_FILE, "utf8") : undefined;
  const pool = new Pool({
    connectionString: url.toString(), max: 4, connectionTimeoutMillis: 5_000,
    ssl: { ca, rejectUnauthorized: true },
  });
  pool.on("error", (error) => console.error("PostgreSQL connection error", error.message));
  return {
    async transaction<T>(run: (session: DatabaseSession) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await run({
          query: async (sql, params) => (await client.query(sql, params)).rows,
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

const globalDatabase = globalThis as typeof globalThis & { financeDatabase?: Promise<Database> };

function localDatabasePath() {
  if (process.env.LEDGER_DATA_DIR) return process.env.LEDGER_DATA_DIR;

  const legacyDirectory = resolve(".data/ledger");
  if (existsSync(join(legacyDirectory, "PG_VERSION"))) return legacyDirectory;

  const home = homedir();
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "MyCost", "ledger");
  if (process.platform === "win32") {
    const appData = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    return join(appData, "MyCost", "ledger");
  }
  const xdgData = process.env.XDG_DATA_HOME;
  const dataHome = xdgData && isAbsolute(xdgData) ? xdgData : join(home, ".local", "share");
  return join(dataHome, "MyCost", "ledger");
}

export function getDatabase() {
  globalDatabase.financeDatabase ??= (
    process.env.LEDGER_MODE === "cloud"
      ? cloudDatabase()
      : localDatabase(localDatabasePath())
  ).catch((error) => {
    globalDatabase.financeDatabase = undefined;
    throw error;
  });
  return globalDatabase.financeDatabase;
}
