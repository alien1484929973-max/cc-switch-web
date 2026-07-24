#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { basename, resolve } from "node:path";

const source = resolve(
  process.argv[2] ?? "/var/lib/cc-switch-web/cc-switch.db",
);
const backupDirectory = resolve(
  process.argv[3] ?? "/var/backups/cc-switch-web",
);
const configuredRetention = Number.parseInt(
  process.env.CC_SWITCH_BACKUP_RETENTION ?? "30",
  10,
);
const retention =
  Number.isInteger(configuredRetention) && configuredRetention > 0
    ? configuredRetention
    : 30;

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolvePromise({ stdout, stderr });
      } else {
        reject(
          new Error(
            `${command} failed (${signal ?? code}): ${stderr.trim() || stdout.trim()}`,
          ),
        );
      }
    });
  });
}

function sqliteQuote(path) {
  return `'${path.replaceAll("'", "''")}'`;
}

await stat(source);
await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
await chmod(backupDirectory, 0o700);
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const target = resolve(backupDirectory, `cc-switch-${stamp}.sqlite`);
const temporary = `${target}.tmp-${process.pid}`;

try {
  await run("/usr/bin/sqlite3", [
    source,
    ".timeout 10000",
    `.backup ${sqliteQuote(temporary)}`,
  ]);
  const { stdout } = await run("/usr/bin/sqlite3", [
    temporary,
    "PRAGMA quick_check;",
  ]);
  if (stdout.trim() !== "ok") {
    throw new Error("backup failed SQLite quick_check");
  }
  await chmod(temporary, 0o600);
  await rename(temporary, target);

  const backups = (await readdir(backupDirectory))
    .filter((file) => /^cc-switch-\d{14}\.sqlite$/.test(file))
    .map((file) => resolve(backupDirectory, file));
  const ordered = (
    await Promise.all(
      backups.map(async (file) => ({
        file,
        modified: (await stat(file)).mtimeMs,
      })),
    )
  ).sort((left, right) => right.modified - left.modified);
  for (const old of ordered.slice(retention)) {
    await rm(old.file, { force: true });
  }

  const digest = createHash("sha256")
    .update(await readFile(target))
    .digest("hex");
  console.log(
    `[cc-switch-backup] created ${basename(target)} sha256=${digest}`,
  );
} catch (error) {
  await rm(temporary, { force: true });
  throw error;
}
