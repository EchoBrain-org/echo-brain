import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { bootstrapOrganizationAuthorityState } from "../src/composition/organization-authority-state-bootstrap.js";
import { verifyAuthorityStateLineage } from "@echo-brain/organization-authority-kernel/composition/verify-authority-state-lineage";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

// Staging state made from other bytes is refused at start-up, so an edit to a shipped file is a new version.
// `control-plane-baseline.test.ts` holds the control plane's digest.
it.each([
  ["organization-authority-kernel/baselines/authority-baseline-v20.sql", "f502d8ace9f04cdcd58f5b029b1d9f6e669c0f6aad9921ad48b8989eecb1e16d"],
  ["organization-record/baselines/organization-record-log-baseline-v7.sql", "2cd78817e5d6c0919896514dff03b54335b95828d9795aba9f0480b1c1f79d00"],
  ["organization-retrieval/baselines/readable-search-facts-baseline-v4.sql", "b4c16af67c1d7f1b93d953fe59e9984ccc133c41b9b03c32840b9ee5f8426faf"],
  ["organization-retrieval/baselines/readable-search-content-baseline-v2.sql", "955e6124b0af1a446dc7c3f97532b2caa9f1579e477d640d2d6a83955389e12f"],
  ["organization-retrieval/baselines/readable-search-lexical-baseline-v2.sql", "3dd73cbd05896ca379f6f765b5f7b07507ea5d66129a408eadb9dbf245003477"],
])("pins the bytes of %s", (file, digest) => {
  const sql = readFileSync(new URL(`../../../packages/${file}`, import.meta.url));
  expect(createHash("sha256").update(sql).digest("hex")).toBe(digest);
});

it("initializes databases that pass their own foreign-key and integrity checks", () => {
  const root = mkdtempSync(join(tmpdir(), "echo-current-storage-"));
  chmodSync(root, 0o700);
  roots.push(root);
  const state = join(root, "state");
  bootstrapOrganizationAuthorityState({ state_directory: state,
    organization_display_name: "Schema fixture", owner_display_name: "Owner",
    created_at: "2026-09-12T00:00:00.000Z", creating_artifact_revision: "current-storage-test" });
  const verification = verifyAuthorityStateLineage(state);
  expect(verification.root.schema_version).toBe(2);
  expect(verification.root.databases).toHaveLength(6);
  for (const file of ["authority.sqlite", "integrations.sqlite", "record-log.sqlite"]) {
    const db = new Database(join(state, file), { readonly: true, fileMustExist: true });
    try {
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally { db.close(); }
  }
});

it("refuses a record log with an older schema header", () => {
  const root = mkdtempSync(join(tmpdir(), "echo-current-storage-"));
  chmodSync(root, 0o700);
  roots.push(root);
  const state = join(root, "state");
  bootstrapOrganizationAuthorityState({ state_directory: state,
    organization_display_name: "Schema fixture", owner_display_name: "Owner",
    created_at: "2026-09-12T00:00:00.000Z", creating_artifact_revision: "current-storage-test" });
  expect(verifyAuthorityStateLineage(state).root.databases).toHaveLength(6);
  // No migration reaches an older record log: it is refused before any writable open.
  const database = new Database(join(state, "record-log.sqlite"), { fileMustExist: true });
  try {
    database.pragma("user_version = 6");
  } finally {
    database.close();
  }
  expect(() => verifyAuthorityStateLineage(state)).toThrow();
});
