# Project context command and HTTP fixtures

- `operations.json`: one accepted request and response for each project and
  original-context operation. A row with no `argv` has no CLI command, so the
  CLI test skips it.
- `invalid.json`: bodies the public codecs must reject, and the CLI output for
  each HTTP failure.
- `visibility.json`: note submissions that keep audience and project
  association independent.

The cursor tokens are examples, not a prescribed encoding.

`tests/person-client/project-context-cli.test.ts` reads all three files.
`packages/organization-api/test/project-context-invalid-v1.test.ts` reads
`invalid.json`, and the Authority's `project-context-http.test.ts` and
`project-context-integration/synthetic.test.ts` read `operations.json`.
