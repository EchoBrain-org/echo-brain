import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { bootstrapOrganizationAuthorityState } from "../src/composition/organization-authority-state-bootstrap.js";
import { verifyAuthorityStateLineage } from "@echo-brain/organization-authority-kernel/composition/verify-authority-state-lineage";
import { READABLE_SEARCH_FACTS_BASELINE, readableSearchPlaneBaselineSha256 } from "@echo-brain/organization-retrieval/readable-search-engine-v1";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it("pins the readable-search facts baseline bytes, retired related-atom table included", () => {
  // The state-lineage guard checks every stored generation against these bytes (ADR-0044).
  expect(readableSearchPlaneBaselineSha256(READABLE_SEARCH_FACTS_BASELINE)).toBe("sha256:c14d07bb535ca7ba98e5f49506eced70b73bc479d187873618df732a322d94f5");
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
      if (file === "authority.sqlite") expect(db.prepare("SELECT revision FROM authority_project_authorization_state_v1").get()).toEqual({ revision: 0 });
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
