import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { canonicalJson } from "@echo-brain/federation-protocol";
import {
  isExpectedPersonEmail,
  validateOrganizationAuthorityOrigin,
} from "@echo-brain/organization-api";

interface IssuedPersonOnboardingLoginGrant {
  readonly login_grant: string;
  readonly expires_at: string;
}

/**
 * Version 2 deliberately changes the artifact version rather than extending
 * v1. Released v1 readers reject unknown keys, so a v1 artifact with an
 * additive `expected_email` field would strand recipients on older clients.
 */
export interface PersonOnboardingInvitationV2 {
  schema_version: 2;
  kind: "echo-person-onboarding-invitation";
  authority_url: string;
  login_grant: string;
  expires_at: string;
  /** The exact canonical work address selected for this one-time grant. */
  expected_email: string;
}

function outputPath(value: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\0") ||
    !isAbsolute(value) ||
    resolve(value) !== value ||
    value === resolve("/")
  ) {
    throw new Error(
      "Person onboarding output path must be a normalized absolute path below root",
    );
  }
  return value;
}

function assertPrivateParent(path: string): void {
  const parent = dirname(path);
  const state = lstatSync(parent);
  const currentUid = process.getuid?.();
  if (
    state.isSymbolicLink() ||
    !state.isDirectory() ||
    realpathSync(parent) !== parent ||
    (currentUid !== undefined && state.uid !== currentUid) ||
    (state.mode & 0o777) !== 0o700
  ) {
    throw new Error(
      "Person onboarding output parent must be a current-user 0700 canonical directory",
    );
  }
}

function fsyncParent(path: string): void {
  const descriptor = openSync(dirname(path), "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Creates the file before issuing the grant, so no grant exists for a path that
 * cannot be written.
 */
export function writePersonOnboardingInvitation(input: {
  readonly output_path: string;
  readonly authority_url: string;
  readonly expected_email: string;
  readonly issue_login_grant: () => IssuedPersonOnboardingLoginGrant;
}): PersonOnboardingInvitationV2 {
  const path = outputPath(input.output_path);
  validateOrganizationAuthorityOrigin(input.authority_url);
  if (!isExpectedPersonEmail(input.expected_email)) {
    throw new Error("Person onboarding expected email is invalid");
  }
  assertPrivateParent(path);
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error("Person onboarding output file already exists");
  }
  const descriptor = openSync(path, "wx", 0o600);
  try {
    fchmodSync(descriptor, 0o600);
    const issued = input.issue_login_grant();
    const invitation: PersonOnboardingInvitationV2 = {
      schema_version: 2,
      kind: "echo-person-onboarding-invitation",
      authority_url: input.authority_url,
      login_grant: issued.login_grant,
      expires_at: issued.expires_at,
      expected_email: input.expected_email,
    };
    writeFileSync(descriptor, `${canonicalJson(invitation)}\n`, "utf8");
    fsyncSync(descriptor);
    fsyncParent(path);
    return invitation;
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(descriptor);
  }
}
