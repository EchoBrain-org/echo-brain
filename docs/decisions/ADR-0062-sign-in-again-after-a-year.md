---
schema_version: 1
id: ADR-0062
kind: decision
title: A person signs in again after a year, not a week
component_ids:
  - CMP-IDENTITY-ACCESS
  - CMP-ORGANIZATION-AUTHORITY
created_at: 2026-12-25
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
status: proposed
supersedes: []
superseded_by: []
updates:
  - ADR-0002
---

# ADR-0062: A person signs in again after a year, not a week

## Context and options

[ADR-0002](ADR-0002-external-oidc-person-sessions.md) ends every session seven
days after the sign-in at the identity provider, so everyone signs in again
every week. On 2026-11-08 the founder decided to stretch that to about a year:
"no need for that at this stage". The change waited for a staging reset,
because the Authority database repeated the seven days in a CHECK. Authority
V20 ([ADR-0061](ADR-0061-fresh-state-for-authority-v20.md)) no longer does.

The options were to keep the week, to remove the limit, or to lengthen it. This
record lengthens it and keeps every check, so that a shorter limit can come
back for real customers.

## Decision and consequences

1. A session ends 365 days after the sign-in at the identity provider. A
   refresh still never moves that end. The other three lifetimes stay: 12 hours
   for access, 15 minutes for a sign-in grant, 10 minutes for a sign-in
   attempt.
2. Access still ends at the next request when an owner removes the person in
   ECHO, when the person signs out, or when a refresh credential is used twice.
3. Removal from the identity provider alone no longer ends access within a
   week. ECHO does not ask the provider between sign-ins, so that person can
   keep access for up to a year. Remove them in ECHO too. The founder accepted
   this on 2026-11-08.
4. A lost computer that is still signed in can also keep access for up to a
   year. An owner ends it by removing the person.
5. The limit is one constant, `PERSON_SESSION_HARD_REAUTHENTICATION_MS` in
   `person-session-rules.ts`, and can be shortened again without a reset. Each
   session keeps the end it was given, so a new limit applies from a person's
   next sign-in.

## Migration, rollback, and evidence

- **Migration:** none, on Authority V20. A session opened before this change
  still ends after its seven days.
- **Rollback:** set the constant back. Sessions opened meanwhile keep their
  year unless the person signs out or is removed.
- **Evidence:** `organization-authority-api-runtime.test.ts` pins the 365 days,
  counted from the provider's sign-in time, and the refusals at the end.
  `person-session-short-limit.test.ts` runs a five-minute limit on the V20
  database. `person-employee-lifecycle.test.ts` proves that a removed person is
  refused. Not deployed or qualified.
