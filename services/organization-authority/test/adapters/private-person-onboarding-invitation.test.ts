import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writePersonOnboardingInvitation } from "../../src/adapters/files/private-person-onboarding-invitation.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function directory(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "echo-person-invite-")));
  roots.push(root);
  chmodSync(root, 0o700);
  return root;
}

const LOGIN_GRANT = {
  login_grant: "G".repeat(43),
  expires_at: "2026-08-21T00:15:00.000Z",
};

function options(outputPath: string) {
  return {
    output_path: outputPath,
    authority_url: "https://authority.example.com",
    expected_email: "founder@example.com",
    issue_login_grant: vi.fn(() => LOGIN_GRANT),
  };
}

describe("private Person onboarding invitation", () => {
  it("writes only the canonical v2 bootstrap material as a 0600 file", () => {
    const path = join(directory(), "person.json");
    const invitation = writePersonOnboardingInvitation(options(path));

    expect(invitation).toMatchObject({
      schema_version: 2,
      expected_email: "founder@example.com",
    });
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toBe(
      '{"authority_url":"https://authority.example.com","expected_email":"founder@example.com","expires_at":"2026-08-21T00:15:00.000Z","kind":"echo-person-onboarding-invitation","login_grant":"GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG","schema_version":2}\n',
    );
  });

  it("refuses shell-shaped expected-email input before issuing a grant", () => {
    const path = join(directory(), "person.json");
    const input = { ...options(path), expected_email: "founder;$(id)@example.com" };

    expect(() => writePersonOnboardingInvitation(input)).toThrow("expected email is invalid");
    expect(input.issue_login_grant).not.toHaveBeenCalled();
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a parent directory others can read before issuing a grant", () => {
    const parent = directory();
    chmodSync(parent, 0o755);
    const input = options(join(parent, "person.json"));

    expect(() => writePersonOnboardingInvitation(input)).toThrow("0700 canonical directory");
    expect(input.issue_login_grant).not.toHaveBeenCalled();
    expect(existsSync(input.output_path)).toBe(false);
  });

  it("never replaces an existing recipient artifact or issues a grant for it", () => {
    const path = join(directory(), "person.json");
    writeFileSync(path, "existing\n", { mode: 0o600 });
    const input = options(path);

    expect(() => writePersonOnboardingInvitation(input)).toThrow("Person onboarding output file already exists");
    expect(input.issue_login_grant).not.toHaveBeenCalled();
    expect(readFileSync(path, "utf8")).toBe("existing\n");
  });

  it("removes the file when the grant cannot be issued", () => {
    const path = join(directory(), "person.json");
    const input = {
      ...options(path),
      issue_login_grant: () => {
        expect(existsSync(path)).toBe(true);
        throw new Error("no grant");
      },
    };

    expect(() => writePersonOnboardingInvitation(input)).toThrow("no grant");
    expect(existsSync(path)).toBe(false);
  });
});
