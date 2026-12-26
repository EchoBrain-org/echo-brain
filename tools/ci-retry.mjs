import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { REQUIRED_CHECK } from './ci-select-jobs.mjs';

const MAC_JOBS = new Set(['macOS arm64 Person-client package', 'macOS arm64 desktop app']);
const NO_RUNNER = 'The job was not acquired by Runner of type hosted even after multiple attempts';

function firstFailure(run) {
  return run?.name === 'ci' && run.event === 'pull_request' && run.run_attempt === 1 &&
    run.status === 'completed' && run.conclusion === 'failure';
}

export function shouldRetry({ run, jobs, annotations }) {
  if (!firstFailure(run) || !Array.isArray(jobs)) return false;
  const gates = jobs.filter((job) => job.name === REQUIRED_CHECK);
  if (gates.length !== 1 || gates[0].conclusion !== 'failure' || !Array.isArray(gates[0].steps)) return false;
  const failed = gates[0].steps.filter((step) => step.conclusion === 'failure');
  if (failed.length !== 1 || failed[0].name !== 'Require every selected CI proof to succeed') return false;

  let cancelled = false;
  for (const job of jobs) {
    if (job.status !== 'completed') return false;
    if (job === gates[0] || job.conclusion === 'success' || job.conclusion === 'skipped') continue;
    if (job.conclusion !== 'cancelled' || !MAC_JOBS.has(job.name) ||
        !Array.isArray(job.steps) || job.steps.length !== 0) return false;
    const notes = annotations?.[job.id];
    if (!Array.isArray(notes) || notes.length >= 100) return false;
    const errors = notes.filter((note) => note.annotation_level !== 'notice');
    if (errors.length !== 1 || errors[0].annotation_level !== 'failure' || errors[0].message !== NO_RUNNER) return false;
    cancelled = true;
  }
  return cancelled;
}

export async function retryCi({ event, repository, apiUrl, request }) {
  const run = event.workflow_run;
  if (event.action !== 'completed' || !firstFailure(run) || run.path !== '.github/workflows/ci.yml' ||
      !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.workflow_id) ||
      event.workflow?.id !== run.workflow_id || event.workflow.path !== run.path ||
      run.head_repository?.full_name !== repository || run.pull_requests?.length !== 1) return false;
  const pr = run.pull_requests[0];
  if (!Number.isSafeInteger(pr.number) || !/^[a-f0-9]{40}$/.test(run.head_sha) ||
      pr.head?.sha !== run.head_sha || !/^[a-f0-9]{40}$/.test(pr.base?.sha)) return false;

  const path = `/actions/runs/${run.id}`;
  const { jobs, total_count } = await request(`${path}/attempts/1/jobs?per_page=100`);
  if (!Array.isArray(jobs) || jobs.length !== total_count) return false;
  const annotations = {};
  const checkPrefix = `${apiUrl}/repos/${repository}/check-runs/`;
  for (const job of jobs) {
    if (job.conclusion !== 'cancelled') continue;
    if (!Number.isSafeInteger(job.id) || !MAC_JOBS.has(job.name)) return false;
    if (!job.check_run_url?.startsWith(checkPrefix)) return false;
    const checkId = job.check_run_url.slice(checkPrefix.length);
    if (!/^[1-9][0-9]*$/.test(checkId)) return false;
    annotations[job.id] = await request(`/check-runs/${checkId}/annotations?per_page=100`);
  }
  if (!shouldRetry({ run, jobs, annotations })) return false;

  const runs = await request(`/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${run.head_sha}&per_page=1`);
  if (runs.total_count !== 1 || runs.workflow_runs[0]?.id !== run.id) return false;
  const [pull, current] = await Promise.all([request(`/pulls/${pr.number}`), request(path)]);
  if (pull.number !== pr.number || pull.state !== 'open' ||
      pull.head?.repo?.full_name !== repository || pull.base?.repo?.full_name !== repository ||
      pull.head.sha !== run.head_sha || pull.head.ref !== pr.head.ref ||
      pull.base.sha !== pr.base.sha || pull.base.ref !== pr.base.ref ||
      !firstFailure(current) || current.id !== run.id || current.workflow_id !== run.workflow_id ||
      current.path !== run.path || current.head_sha !== run.head_sha) return false;
  await request(`${path}/rerun-failed-jobs`, 'POST');
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_API_URL, GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
  const retried = await retryCi({
    event: JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')),
    repository: GITHUB_REPOSITORY,
    apiUrl: GITHUB_API_URL,
    async request(path, method = 'GET') {
      const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
        method,
        redirect: 'error',
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${GITHUB_TOKEN}`,
          'x-github-api-version': '2022-11-28',
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`GitHub API returned ${response.status}`);
      if (method === 'GET') return response.json();
    },
  });
  console.log(retried ? 'Requested a retry of failed CI jobs.' : 'No retry requested.');
}
