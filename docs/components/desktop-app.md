---
schema_version: 1
id: CMP-DESKTOP-APP
kind: component
title: Desktop app
owners:
  - unassigned
component_ids:
  - CMP-DESKTOP-APP
created_at: 2026-10-30
reviewed_at: 2026-10-30
reviewed_ref: aa92138e4a7d8386b2ff51a95c7d2f82e86236be
decision_ids:
  - ADR-0063
  - ADR-0061
  - ADR-0060
---

# Desktop app

## Responsibility

`product/echo-desktop/` owns the Electron app team members use: the window,
tray, global shortcuts, system notifications, the device-only Ask timeline, the
check-in after each change check with which the Authority starts the person's
queued impact checks, and self-update from the signed client feed. It holds no
Authority logic and no organization state. Every read and
write runs a [Person client](person-client.md) command in-process, in a host
utility process that is the only part of the app holding a token. The app is
its own package with its own `node_modules`, not a root workspace, and bundles
only public exports of `organization-api` and `federation-protocol`.

Non-goals: no direct Authority HTTP client, no local database, no processing,
no background work after the app quits.

## Data authority

The app owns local conveniences only: the Ask timeline file per account beside
the Person session, updater state under its app data, Chromium data,
`desktop.log`, and four renderer `localStorage` keys. The Person client owns
the session; the Authority owns everything organizational.

## Current references

- [ADMS handoff](../decisions/ADR-0063-stable-adms-endpoint.md) and
  [Desktop setup](../../product/echo-desktop/README.md#connect-echo-desktop-to-adms)
  cover the local review endpoint and how to check it after an upgrade.
- [Desktop app architecture](../architecture/desktop-app.md): processes, call
  path, screens, background work, local state.
- [Desktop README](../../product/echo-desktop/README.md): build, package,
  install and run.
- Regression proof: the `desktop-app` CI job (typecheck, unit tests,
  Playwright, packaging with its release leak check, packaged smoke) on macOS
  arm64 and Linux x64.
