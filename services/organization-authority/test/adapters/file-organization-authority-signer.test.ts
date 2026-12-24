import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { FileOrganizationAuthoritySigner } from "../../src/adapters/security/file-organization-authority-signer.js";

it("creates one signing identity and refuses it to another organization", () => {
  const root = mkdtempSync(join(tmpdir(), "echo-authority-signer-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const own = {
    directory: join(root, "keys"),
    authority_id: "oau_00000000-0000-4000-8000-000000000001",
    organization_id: "org_00000000-0000-4000-8000-000000000001",
  };
  const other = { ...own, organization_id: "org_00000000-0000-4000-8000-000000000002" };

  const created = FileOrganizationAuthoritySigner.initialize(own).inspectSync();
  expect(created).toMatchObject({ authority_id: own.authority_id, organization_id: own.organization_id });
  expect(FileOrganizationAuthoritySigner.initialize(own).inspectSync()).toEqual(created);
  expect(FileOrganizationAuthoritySigner.openExisting(own).inspectSync()).toEqual(created);
  expect(() => FileOrganizationAuthoritySigner.initialize(other)).toThrow("another authority or organization");
  expect(() => FileOrganizationAuthoritySigner.openExisting(other)).toThrow("another authority or organization");
});

it("creates no key in a directory others can read", () => {
  const directory = mkdtempSync(join(tmpdir(), "echo-authority-signer-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  chmodSync(directory, 0o755);

  expect(() => FileOrganizationAuthoritySigner.initialize({
    directory,
    authority_id: "oau_00000000-0000-4000-8000-000000000001",
    organization_id: "org_00000000-0000-4000-8000-000000000001",
  })).toThrow("0700 directory");
  expect(readdirSync(directory)).toEqual([]);
});
