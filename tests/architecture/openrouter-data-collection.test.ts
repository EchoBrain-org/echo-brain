import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callOpenRouterV1 } from '../../providers/openrouter/src/openrouter-stream-v1.js';

const REPO = resolve(import.meta.dirname, '../..');
const { repositoryWorktree, textFile } = await import(
  pathToFileURL(join(REPO, 'tools/lib/repository-files.mjs')).href
) as {
  repositoryWorktree: (root: string) => ReadonlyMap<string, string>;
  textFile: (tree: ReadonlyMap<string, string>, path: string) => string | null;
};
const { createOpenRouterJudge } = await import(
  pathToFileURL(join(REPO, 'tools/evals/research-loop/lib/judge.mjs')).href
) as {
  createOpenRouterJudge: (options: {
    readonly credential_file: string;
    readonly model: string;
    readonly fetch?: typeof fetch;
  }) => Promise<(input: unknown) => Promise<unknown>>;
};

const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE_RE = /(?:^|\/)(?:test|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

// Every non-test code path that targets OpenRouter must be reviewed here:
// `/chat/completions` callers must route through `callOpenRouterV1` or prove
// `provider: { require_parameters: true, data_collection: "deny" }` directly.
const REVIEWED_OPENROUTER_ENDPOINT_FILES = new Set([
  'providers/openrouter/src/adapters/answer-composition/openrouter/openrouter-structured-generation-adapter.ts',
  'providers/openrouter/src/claude-research/model-transport.ts',
  'providers/openrouter/src/llm/openrouter-client.ts',
  'tools/evals/research-loop/lib/judge.mjs',
]);

function referencesOpenRouterHost(path: string, source: string): boolean {
  const parsed = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.tsx') || path.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      if (node.text.toLowerCase().includes('openrouter.ai')) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('OpenRouter data-collection and parameter-routing enforcement', () => {
  const url = 'https://openrouter.ai/api/v1/chat/completions';

  it.each([
    [
      'PR #449 regression: extraction payload with require_parameters only and no data_collection',
      JSON.stringify({
        model: 'provider-model',
        messages: [{ role: 'user', content: 'meeting transcript' }],
        stream: true,
        max_tokens: 100,
        provider: { require_parameters: true },
      }),
    ],
    [
      'missing provider object',
      JSON.stringify({ model: 'provider-model', messages: [{ role: 'user', content: 'hi' }] }),
    ],
    [
      'permissive data_collection: "allow"',
      JSON.stringify({
        model: 'provider-model',
        messages: [{ role: 'user', content: 'hi' }],
        provider: { require_parameters: true, data_collection: 'allow' },
      }),
    ],
    [
      'missing require_parameters: true',
      JSON.stringify({
        model: 'provider-model',
        messages: [{ role: 'user', content: 'hi' }],
        provider: { data_collection: 'deny' },
      }),
    ],
    [
      'non-JSON body',
      'not-json',
    ],
    [
      'missing body',
      undefined,
    ],
  ])('refuses /chat/completions before fetch on %s', async (_label, body) => {
    const fetchSpy = vi.fn<typeof fetch>();
    await expect(
      callOpenRouterV1({
        fetch: fetchSpy,
        url,
        init: { method: 'POST', ...(body === undefined ? {} : { body }) },
        silence_ms: 1_000,
        max_output_tokens: 100,
      }),
    ).rejects.toThrow(/provider\.data_collection.*deny.*provider\.require_parameters/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows /chat/completions with provider.data_collection="deny" and require_parameters=true, and GET model lookups', async () => {
    const okJson = () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const fetchSpy = vi.fn<typeof fetch>(async () => okJson());
    await callOpenRouterV1({
      fetch: fetchSpy,
      url,
      init: {
        method: 'POST',
        body: JSON.stringify({
          model: 'provider-model',
          messages: [{ role: 'user', content: 'hi' }],
          provider: { require_parameters: true, data_collection: 'deny' },
        }),
      },
      silence_ms: 1_000,
      max_output_tokens: 100,
    });
    await callOpenRouterV1({
      fetch: fetchSpy,
      url: 'https://openrouter.ai/api/v1/model/openai/gpt-test',
      init: { method: 'GET' },
      silence_ms: 1_000,
      max_output_tokens: 0,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('detects OpenRouter host references in string and template literals while ignoring comments', () => {
    expect(referencesOpenRouterHost('probe.ts', 'fetch("https://openrouter.ai/api/v1/chat/completions")')).toBe(true);
    expect(referencesOpenRouterHost('probe.ts', 'fetch(`https://openrouter.ai/api/v1/${path}`)')).toBe(true);
    expect(referencesOpenRouterHost('probe.ts', '// https://openrouter.ai/api/v1/chat/completions\nexport const x = 1;')).toBe(false);
  });

  it('confines every non-test OpenRouter host reference to the reviewed transport files', () => {
    const tree = repositoryWorktree(REPO);
    const unexpected: string[] = [];
    for (const path of tree.keys()) {
      if (!SOURCE_FILE_RE.test(path) || TEST_FILE_RE.test(path)) continue;
      const source = textFile(tree, path);
      if (source === null || !source.toLowerCase().includes('openrouter.ai')) continue;
      if (referencesOpenRouterHost(path, source) && !REVIEWED_OPENROUTER_ENDPOINT_FILES.has(path)) {
        unexpected.push(path);
      }
    }
    expect(
      unexpected,
      'Route OpenRouter /chat/completions calls through providers/openrouter/src/openrouter-stream-v1.ts (callOpenRouterV1) with provider: { require_parameters: true, data_collection: "deny" }.',
    ).toEqual([]);
  });

  it('denies data collection and requires parameters in the research-loop OpenRouter judge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'echo-openrouter-judge-'));
    tempDirs.push(dir);
    chmodSync(dir, 0o700);
    const credFile = join(dir, 'openrouter.key');
    writeFileSync(credFile, 'offline-fixture-openrouter-key-0001', { mode: 0o600 });
    chmodSync(credFile, 0o600);

    let capturedBody: Record<string, unknown> | undefined;
    const judge = await createOpenRouterJudge({
      credential_file: credFile,
      model: 'anthropic/claude-sonnet-5.5',
      fetch: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    await expect(judge({ case: { id: 'fixture' } })).resolves.toEqual({ ok: true });
    expect(capturedBody?.provider).toEqual({
      require_parameters: true,
      data_collection: 'deny',
    });
  });
});
