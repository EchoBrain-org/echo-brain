import type { FollowUpProgress } from '../needs.js';

export function ProgressBar({ progress }: { progress: FollowUpProgress }) {
  if (progress.total === 0) return null;
  const share = (count: number) => `${(count / progress.total) * 100}%`;
  return (
    <div class="progress-bar" data-testid="follow-ups-progress" aria-hidden="true">
      {progress.done > 0 && <span class="done" style={{ width: share(progress.done) }} />}
      {progress.open > 0 && <span class="open" style={{ width: share(progress.open) }} />}
    </div>
  );
}
