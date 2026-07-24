#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, watch } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import pg from "pg";

const { Pool } = pg;

const urlFile =
  process.env.CC_SWITCH_POSTGRES_URL_FILE ??
  "/etc/cc-switch-web/database-url";
const runtimeDir =
  process.env.CC_SWITCH_RUNTIME_DIR ?? "/run/cc-switch-web";
const runtimeDatabase =
  process.env.CC_SWITCH_DATABASE_PATH ?? join(runtimeDir, "cc-switch.db");
const serverBinary =
  process.env.CC_SWITCH_SERVER_BINARY ??
  "/srv/cc-switch-web/dist/cc-switch-server";
const defaultImportDatabase =
  process.env.CC_SWITCH_IMPORT_DB ?? "/root/.cc-switch/cc-switch.db";
const debounceMilliseconds = Number.parseInt(
  process.env.CC_SWITCH_POSTGRES_DEBOUNCE_MS ?? "1500",
  10,
);
const periodicSyncMilliseconds = Number.parseInt(
  process.env.CC_SWITCH_POSTGRES_SYNC_MS ?? "30000",
  10,
);

const tableName = "sqlite_runtime_snapshot";
const stateId = 1;
const sqliteNames = new Set([
  basename(runtimeDatabase),
  `${basename(runtimeDatabase)}-wal`,
  `${basename(runtimeDatabase)}-shm`,
  `${basename(runtimeDatabase)}-journal`,
]);

function log(message) {
  process.stdout.write(`[postgres-supervisor] ${message}\n`);
}

function fail(message) {
  process.stderr.write(`[postgres-supervisor] ${message}\n`);
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function run(command, args, options = {}) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(
        new Error(
          `${command} failed (${signal ?? code}): ${stderr.trim() || stdout.trim()}`,
        ),
      );
    });
  });
}

async function validateSqlite(databasePath) {
  const { stdout } = await run("sqlite3", [
    databasePath,
    "PRAGMA quick_check;",
  ]);
  if (stdout.trim() !== "ok") {
    throw new Error(`SQLite quick_check failed for ${databasePath}`);
  }
}

async function consistentSnapshot(sourcePath) {
  if (!existsSync(sourcePath)) {
    throw new Error(`SQLite source does not exist: ${sourcePath}`);
  }

  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cc-switch-postgres-"),
  );
  const snapshotPath = join(temporaryDirectory, "snapshot.db");
  try {
    await run("sqlite3", [
      sourcePath,
      ".timeout 10000",
      `.backup ${snapshotPath}`,
    ]);
    await validateSqlite(snapshotPath);
    const snapshot = await readFile(snapshotPath);
    return {
      snapshot,
      hash: sha256(snapshot),
      size: snapshot.byteLength,
    };
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function readDatabaseUrl() {
  const value = (await readFile(urlFile, "utf8")).trim();
  if (!value) {
    throw new Error(`PostgreSQL URL file is empty: ${urlFile}`);
  }
  return value;
}

async function preparePostgres(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${tableName} (
      id smallint PRIMARY KEY CHECK (id = 1),
      snapshot bytea NOT NULL,
      sha256 char(64) NOT NULL,
      size_bytes bigint NOT NULL CHECK (size_bytes = octet_length(snapshot)),
      generation bigint NOT NULL DEFAULT 1,
      source text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(
    `COMMENT ON TABLE ${tableName} IS
      'Authoritative persistent snapshot for the ephemeral CC Switch SQLite compatibility runtime'`,
  );
}

async function acquireSupervisorLock(pool) {
  const client = await pool.connect();
  const result = await client.query(`
    SELECT pg_try_advisory_lock(
      hashtext(current_database() || ':cc-switch-web-supervisor')
    ) AS locked
  `);
  if (!result.rows[0]?.locked) {
    client.release();
    throw new Error("another CC Switch PostgreSQL supervisor is active");
  }
  return client;
}

async function loadPostgresSnapshot(pool) {
  const result = await pool.query(
    `SELECT snapshot, sha256, size_bytes, generation, updated_at
       FROM ${tableName}
      WHERE id = $1`,
    [stateId],
  );
  if (result.rowCount !== 1) {
    throw new Error(
      "PostgreSQL has no CC Switch snapshot; run with --initialize-only first",
    );
  }

  const row = result.rows[0];
  const snapshot = Buffer.from(row.snapshot);
  const expectedSize = Number(row.size_bytes);
  if (snapshot.byteLength !== expectedSize || sha256(snapshot) !== row.sha256) {
    throw new Error("PostgreSQL snapshot size or SHA-256 validation failed");
  }
  return {
    snapshot,
    hash: row.sha256,
    size: expectedSize,
    generation: Number(row.generation),
    updatedAt: row.updated_at,
  };
}

async function storePostgresSnapshot(pool, value, source) {
  const result = await pool.query(
    `INSERT INTO ${tableName}
       (id, snapshot, sha256, size_bytes, generation, source, updated_at)
     VALUES ($1, $2, $3, $4, 1, $5, now())
     ON CONFLICT (id) DO UPDATE SET
       snapshot = EXCLUDED.snapshot,
       sha256 = EXCLUDED.sha256,
       size_bytes = EXCLUDED.size_bytes,
       generation = ${tableName}.generation + 1,
       source = EXCLUDED.source,
       updated_at = now()
     RETURNING generation, updated_at`,
    [stateId, value.snapshot, value.hash, value.size, source],
  );
  return result.rows[0];
}

async function restoreRuntimeDatabase(value) {
  await mkdir(dirname(runtimeDatabase), { recursive: true, mode: 0o700 });
  await rm(`${runtimeDatabase}-wal`, { force: true });
  await rm(`${runtimeDatabase}-shm`, { force: true });
  await rm(`${runtimeDatabase}-journal`, { force: true });
  const temporaryPath = `${runtimeDatabase}.restore-${process.pid}`;
  await writeFile(temporaryPath, value.snapshot, { mode: 0o600 });
  await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, runtimeDatabase);
  await validateSqlite(runtimeDatabase);
}

async function initialize(pool, sourcePath, force) {
  const current = await pool.query(
    `SELECT sha256, generation FROM ${tableName} WHERE id = $1`,
    [stateId],
  );
  const value = await consistentSnapshot(sourcePath);
  if (current.rowCount === 1 && current.rows[0].sha256 === value.hash) {
    log(
      `PostgreSQL already contains the same validated snapshot (generation ${current.rows[0].generation})`,
    );
    return;
  }
  if (current.rowCount === 1 && !force) {
    throw new Error(
      "PostgreSQL already contains a different snapshot; pass --force only after reviewing both copies",
    );
  }
  const stored = await storePostgresSnapshot(
    pool,
    value,
    force ? "forced-initial-import" : "initial-import",
  );
  log(
    `Imported a validated ${value.size}-byte snapshot into PostgreSQL (generation ${stored.generation})`,
  );
}

async function showStatus(pool) {
  const result = await pool.query(
    `SELECT sha256, size_bytes, generation, source, updated_at
       FROM ${tableName}
      WHERE id = $1`,
    [stateId],
  );
  if (result.rowCount === 0) {
    log("PostgreSQL snapshot is not initialized");
    return;
  }
  const row = result.rows[0];
  log(
    `generation=${row.generation} size=${row.size_bytes} sha256=${row.sha256} source=${row.source} updated_at=${new Date(row.updated_at).toISOString()}`,
  );
}

async function supervise(pool) {
  const restored = await loadPostgresSnapshot(pool);
  await restoreRuntimeDatabase(restored);
  log(
    `Restored PostgreSQL generation ${restored.generation} to the ephemeral runtime`,
  );

  let lastStoredHash = restored.hash;
  let syncPromise = null;
  let syncAgain = false;
  let debounceTimer = null;
  let shuttingDown = false;
  let receivedSignal = null;

  const syncOnce = async (reason) => {
    const value = await consistentSnapshot(runtimeDatabase);
    if (value.hash === lastStoredHash) {
      return;
    }
    const stored = await storePostgresSnapshot(pool, value, reason);
    lastStoredHash = value.hash;
    log(
      `Persisted PostgreSQL generation ${stored.generation} (${value.size} bytes, ${reason})`,
    );
  };

  const requestSync = async (reason) => {
    if (syncPromise) {
      syncAgain = true;
      return await syncPromise;
    }
    syncPromise = (async () => {
      let currentReason = reason;
      do {
        syncAgain = false;
        await syncOnce(currentReason);
        currentReason = "queued-change";
      } while (syncAgain);
    })();
    try {
      await syncPromise;
    } finally {
      syncPromise = null;
    }
  };

  const scheduleSync = (reason) => {
    if (shuttingDown) {
      return;
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      requestSync(reason).catch((error) => {
        fail(`PostgreSQL sync failed; will retry: ${error.message}`);
      });
    }, debounceMilliseconds);
  };

  const watcher = watch(dirname(runtimeDatabase), (eventType, filename) => {
    if (filename && sqliteNames.has(filename.toString())) {
      scheduleSync(`filesystem-${eventType}`);
    }
  });
  watcher.on("error", (error) => {
    fail(`runtime database watcher error: ${error.message}`);
  });

  const periodicTimer = setInterval(() => {
    requestSync("periodic").catch((error) => {
      fail(`Periodic PostgreSQL sync failed; will retry: ${error.message}`);
    });
  }, periodicSyncMilliseconds);
  periodicTimer.unref();

  const child = spawn(serverBinary, [], {
    cwd: dirname(serverBinary),
    env: {
      ...process.env,
      CC_SWITCH_DATABASE_PATH: runtimeDatabase,
    },
    stdio: "inherit",
  });
  log(`Started CC Switch server with PID ${child.pid}`);

  const childExit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  const stopChild = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    receivedSignal = signal;
    log(`Received ${signal}; stopping CC Switch before final PostgreSQL sync`);
    child.kill(signal);
  };
  process.once("SIGINT", () => stopChild("SIGINT"));
  process.once("SIGTERM", () => stopChild("SIGTERM"));

  const exit = await childExit;
  shuttingDown = true;
  clearTimeout(debounceTimer);
  clearInterval(periodicTimer);
  watcher.close();

  let attempt = 0;
  const maximumAttempts = receivedSignal ? 8 : Number.POSITIVE_INFINITY;
  while (attempt < maximumAttempts) {
    attempt += 1;
    try {
      await requestSync("process-exit");
      break;
    } catch (error) {
      fail(`Final PostgreSQL sync attempt ${attempt} failed: ${error.message}`);
      if (attempt >= maximumAttempts) {
        throw error;
      }
      await wait(Math.min(attempt * 1000, 5000));
    }
  }

  log(
    `CC Switch server exited (${exit.signal ?? exit.code}); final PostgreSQL sync is complete`,
  );
  if (!receivedSignal) {
    process.exitCode = exit.code && exit.code !== 0 ? exit.code : 1;
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const initializeOnly = args.has("--initialize-only");
  const statusOnly = args.has("--status");
  const force = args.has("--force");
  const positional = process.argv
    .slice(2)
    .filter((argument) => !argument.startsWith("--"));

  const databaseUrl = await readDatabaseUrl();
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: "cc-switch-postgres-supervisor",
  });
  pool.on("error", (error) => {
    fail(`idle PostgreSQL connection error: ${error.message}`);
  });

  let lockClient;
  try {
    await preparePostgres(pool);
    if (statusOnly) {
      await showStatus(pool);
    } else {
      lockClient = await acquireSupervisorLock(pool);
      if (initializeOnly) {
        await initialize(pool, positional[0] ?? defaultImportDatabase, force);
      } else {
        await supervise(pool);
      }
    }
  } finally {
    lockClient?.release();
    await pool.end();
  }
}

main().catch((error) => {
  fail(error.stack ?? error.message);
  process.exitCode = 1;
});
