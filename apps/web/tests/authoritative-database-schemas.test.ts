import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import {
  inspectSqliteDatabaseSchema,
  type AuthoritativeDatabaseSchemaReport,
} from "../lib/_node/authoritativeDatabaseSchemas";

type TestDatabase = {
  close: () => void;
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    get: (...params: unknown[]) => Record<string, unknown> | undefined;
  };
};

const execFileAsync = promisify(execFile);
const sqliteModule = (process as unknown as {
  getBuiltinModule: (id: string) => unknown;
}).getBuiltinModule("node:sqlite") as {
  DatabaseSync: new (filePath: string) => TestDatabase;
};

function openDatabase(filePath: string): TestDatabase {
  return new sqliteModule.DatabaseSync(filePath);
}

function cliEnvironment(root: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GENERATED_DIR: path.join(root, "generated"),
    RENDER_ARTIFACT_DB_PATH: path.join(root, "generated", "history", "render-artifacts.sqlite"),
    PUBLISHING_DB_PATH: path.join(root, "generated", "history", "publishing.sqlite"),
    VIDEO_WORKER_RUNTIME_DIR: path.join(root, "video-worker"),
    VIDEO_WORKER_DB_PATH: "",
  };
}

async function runSchemaCli(root: string, flags: string[] = []): Promise<{
  report: AuthoritativeDatabaseSchemaReport;
  stderr: string;
}> {
  const { stdout, stderr } = await execFileAsync(process.execPath, [
    "--conditions=react-server",
    "--import",
    "tsx",
    path.resolve(import.meta.dirname, "../scripts/migrate-authoritative-databases.ts"),
    ...flags,
  ], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: cliEnvironment(root),
  });
  return {
    report: JSON.parse(stdout) as AuthoritativeDatabaseSchemaReport,
    stderr,
  };
}

test("schema health reports missing objects and columns instead of accepting a partial database", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "parkourforge-schema-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = path.join(root, "partial.sqlite");
  const database = openDatabase(databasePath);
  database.exec("CREATE TABLE present (id TEXT PRIMARY KEY);");
  database.close();

  const health = inspectSqliteDatabaseSchema({
    name: "production",
    path: databasePath,
    objects: [
      { type: "table", name: "present" },
      { type: "table", name: "missing" },
      { type: "index", name: "missing_index" },
    ],
    columns: { present: ["id", "required_value"] },
  });

  assert.equal(health.ok, false);
  assert.deepEqual(health.integrity, ["ok"]);
  assert.equal(health.foreignKeyViolations, 0);
  assert.deepEqual(health.missingSchemaObjects, [
    "table:missing",
    "index:missing_index",
    "column:present.required_value",
  ]);
});

test("schema CLI initializes and idempotently verifies all four authoritative databases", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "parkourforge-schema-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const first = await runSchemaCli(root);
  assert.equal(first.report.ok, true, first.stderr);
  assert.deepEqual(first.report.databases.map((database) => database.name), [
    "render-artifacts",
    "production",
    "publishing",
    "video-worker",
  ]);
  assert.ok(first.report.databases.every((database) => database.ok));

  const renderDatabase = openDatabase(
    path.join(root, "generated", "history", "render-artifacts.sqlite"),
  );
  assert.equal(renderDatabase.prepare("PRAGMA user_version").get()?.user_version, 2);
  assert.equal(
    renderDatabase.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_schema WHERE name='trg_render_artifacts_validate_insert'",
    ).get()?.count,
    1,
  );
  assert.equal(
    renderDatabase.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_schema WHERE name='render_artifact_download_receipts'",
    ).get()?.count,
    1,
  );
  renderDatabase.close();

  const workerDatabase = openDatabase(path.join(root, "video-worker", "codex_video.sqlite"));
  assert.equal(
    workerDatabase.prepare(
      "SELECT COUNT(*) AS count FROM pragma_table_info('jobs') WHERE name='resume_attempts'",
    ).get()?.count,
    1,
  );
  workerDatabase.close();

  const second = await runSchemaCli(root);
  assert.equal(second.report.ok, true, second.stderr);
  assert.ok(second.report.databases.every((database) => database.missingSchemaObjects.length === 0));

  const readOnly = await runSchemaCli(root, ["--check"]);
  assert.equal(readOnly.report.ok, true, readOnly.stderr);
  assert.ok(readOnly.report.databases.every((database) => database.ok));
});

test("schema check is read-only and does not create missing authority databases", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "parkourforge-schema-check-missing-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(runSchemaCli(root, ["--check"]));
  await assert.rejects(access(path.join(root, "generated", "history")), /ENOENT/i);
  await assert.rejects(access(path.join(root, "video-worker", "codex_video.sqlite")), /ENOENT/i);
});

test("schema CLI refuses to downgrade a newer render-artifacts schema", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "parkourforge-schema-future-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const renderPath = path.join(root, "generated", "history", "render-artifacts.sqlite");
  await mkdir(path.dirname(renderPath), { recursive: true });
  const database = openDatabase(renderPath);
  database.exec("PRAGMA user_version=3;");
  database.close();

  let report: AuthoritativeDatabaseSchemaReport | null = null;
  try {
    await runSchemaCli(root);
    assert.fail("future schema should make the CLI exit non-zero");
  } catch (error) {
    const stdout = String((error as { stdout?: string }).stdout ?? "");
    report = JSON.parse(stdout) as AuthoritativeDatabaseSchemaReport;
  }

  assert.equal(report?.ok, false);
  const renderHealth = report?.databases.find((entry) => entry.name === "render-artifacts");
  assert.equal(renderHealth?.userVersion, 3);
  assert.equal(renderHealth?.expectedUserVersion, 2);
  assert.match(renderHealth?.migrationError ?? "", /newer than supported version 2/);

  const reopened = openDatabase(renderPath);
  assert.equal(reopened.prepare("PRAGMA user_version").get()?.user_version, 3);
  reopened.close();
});
