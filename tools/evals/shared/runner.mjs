import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClaudeAccountAnswerCompositionGenerationBundleV1 } from "@echo-brain/provider-openrouter/claude-account-answer-composition-generation-bundle-v1";
import { createOpenRouterAnswerCompositionGenerationBundleV1 } from "@echo-brain/provider-openrouter/openrouter-answer-composition-generation-bundle-v1";

export const sha256 = (value) => `sha256:${createHash("sha256").update(value).digest("hex")}`;
export const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

export function usage(value) {
  if (value === null || typeof value !== "object") return null;
  const integer = (entry) => typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0 ? entry : null;
  return Object.freeze({ input_tokens: integer(value.input_tokens), output_tokens: integer(value.output_tokens), total_tokens: integer(value.total_tokens) });
}

export async function observedGeneration(structuredOutput, input) {
  if (typeof structuredOutput.generate_with_observation === "function") return structuredOutput.generate_with_observation(input);
  if (typeof structuredOutput.generate_with_admission !== "function") return { value: await structuredOutput.generate(input), finish_reason: null, usage: null, provider_latency_ms: null };
  const usages = [];
  let finishReason = null;
  const value = await structuredOutput.generate_with_admission(input, async (request, forward) => {
    // The port times its own silence (`timeout_ms`), so no clock is added here.
    const result = await forward(request.signal ?? new AbortController().signal);
    usages.push(result.usage ?? null);
    finishReason = result.finish_reason ?? finishReason;
    return result.value;
  });
  const sum = (name) => usages.reduce((total, entry) => total + (Number.isSafeInteger(entry?.[name]) ? entry[name] : 0), 0);
  return { value, finish_reason: finishReason, usage: usages.every((entry) => entry === null) ? null : { input_tokens: sum("input_tokens"), output_tokens: sum("output_tokens"), total_tokens: sum("input_tokens") + sum("output_tokens") }, provider_latency_ms: null };
}

export const generationMetadata = (observed) => ({ finish_reason: observed.finish_reason ?? null, usage: usage(observed.usage),
  provider_latency_ms: Number.isSafeInteger(observed.provider_latency_ms) ? observed.provider_latency_ms : null });

/** Once a task fails no other starts, so a run that cannot write its report pays for no more model calls. */
export async function pooled(tasks, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("a pool's limit must be a positive integer");
  const results = new Array(tasks.length);
  let next = 0;
  let failure = null;
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (failure === null && next < tasks.length) {
      const at = next;
      next += 1;
      try {
        results[at] = await tasks[at]();
      } catch (error) {
        failure ??= { error };
      }
    }
  }));
  if (failure !== null) throw failure.error;
  return results;
}

/** Keeps a failure's class and status, never its message, payload or credential. */
export function safeError(error, { withUsage = false } = {}) {
  const detail = error !== null && typeof error === "object" && !Array.isArray(error) ? error : null;
  const diagnostic = detail?.diagnostic !== null && typeof detail?.diagnostic === "object" ? detail.diagnostic : null;
  const failure = {
    name: error instanceof Error ? error.name : "Error",
    failure_class: typeof diagnostic?.failure_class === "string" ? diagnostic.failure_class : null,
    http_status: Number.isSafeInteger(diagnostic?.http_status) ? diagnostic.http_status : null,
    finish_reason: typeof diagnostic?.finish_reason === "string" ? diagnostic.finish_reason : null,
  };
  if (!withUsage) return Object.freeze(failure);
  const observation = detail?.generation_observation;
  const latency = observation?.provider_latency_ms;
  return Object.freeze({
    ...failure,
    usage: usage(observation?.usage),
    provider_latency_ms: typeof latency === "number" && Number.isSafeInteger(latency) && latency >= 0 ? latency : null,
  });
}

export function boundedInteger(value, label, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`${label} must be an integer from ${minimum} to ${maximum}`);
  return value;
}

export function readFlags(argv, options, flags) {
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--help") return true;
    if (flag === "--run") { options.run = true; continue; }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${flag}`);
    index += 1;
    if (!Object.hasOwn(flags, flag)) throw new Error(`unknown option ${flag}`);
    flags[flag](value);
  }
  return false;
}

export const writerFlags = (options) => ({
  "--writer": (value) => { if (value !== "openrouter" && value !== "claude-account") throw new Error("--writer must be openrouter or claude-account"); options.writer = value; },
  "--claude-executable": (value) => { options.claudeExecutable = value; },
});

export function assertWriterRoute(options) {
  if (options.writer === "claude-account" && (options.claudeExecutable === null || !isAbsolute(options.claudeExecutable) || !existsSync(options.claudeExecutable))) throw new Error("--writer claude-account needs --claude-executable, the absolute path of the signed-in claude binary");
}

/** Native Claude Code owns the account sign-in; nothing here may read it. */
export function writerRoute(options, loaded) {
  const route = options.writer ?? "openrouter";
  return Object.freeze({ route, loaded: loaded ?? (route === "claude-account"
    ? createClaudeAccountAnswerCompositionGenerationBundleV1({ account: { home_directory: homedir(), executable_path: realpathSync(options.claudeExecutable) } })
    : createOpenRouterAnswerCompositionGenerationBundleV1({ credential_file: options.credentialFile })).load() });
}

export function outputDirectory(root, value) {
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error("--out must be an absolute private directory outside the repository");
  mkdirSync(value, { recursive: true, mode: 0o700 });
  const directory = realpathSync(value);
  const repository = realpathSync(root);
  if (directory === repository || directory.startsWith(`${repository}${sep}`)) throw new Error("--out must be outside the repository");
  if ((statSync(directory).mode & 0o077) !== 0) throw new Error("--out must not be readable by group or other users");
  return directory;
}

/** A static import or re-export, or a dynamic import of a literal specifier. */
const IMPORTS = /(?:^|[\s;])(?:import|export)(?:\s+|(?=[{*"']))(?:[\w$*{},\s]+?from\s*)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gu;

export function importedModules(root, entries) {
  const repository = realpathSync(root);
  const files = new Set();
  const visit = (url) => {
    const file = realpathSync(fileURLToPath(url));
    if (files.has(file)) return;
    files.add(file);
    for (const match of readFileSync(file, "utf8").matchAll(IMPORTS)) {
      const specifier = match[1] ?? match[2];
      if (specifier.startsWith(".")) visit(new URL(specifier, pathToFileURL(file)));
      else if (specifier.startsWith("@echo-brain/")) visit(import.meta.resolve(specifier));
    }
  };
  for (const entry of entries) visit(pathToFileURL(join(repository, entry)));
  return Object.freeze([...files].map((file) => relative(repository, file).split(sep).join("/")).sort());
}

export function codeIdentity(root, files) {
  return Object.freeze({
    source_sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    tracked_patch_sha256: sha256(execFileSync("git", ["diff", "--binary"], { cwd: root })),
    files_sha256: Object.freeze(Object.fromEntries(files.map((file) => [file, sha256(readFileSync(join(root, file)))]))),
  });
}

export function assertExplicitRun(options) {
  if (!options.run) throw new Error("this evaluator makes no network request unless --run is explicit");
  if (typeof options.credentialFile !== "string" || !isAbsolute(options.credentialFile)) throw new Error("--credential-file must be an absolute private file path");
  // Never read the credential here: stat alone shows that it is private.
  const credentialStat = statSync(options.credentialFile);
  if (!credentialStat.isFile()) throw new Error("--credential-file must name a file");
  if ((credentialStat.mode & 0o077) !== 0) throw new Error("--credential-file must not be readable by group or other users");
}
