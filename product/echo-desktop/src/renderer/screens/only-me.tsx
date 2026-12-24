import type { ProjectSummary } from '../../shared/protocol.js';
import { useCaptureStatuses } from './meeting-actions.js';
import { message } from '../messages.js';
import { altitudeProjects, moreList, openCapturedSummary, openListItem, retryList, type State } from '../store.js';
import { Caret } from './icons.js';
import { useKeptPlace } from './items.js';
import { OnlyMeRow, projectsByName } from './only-me-row.js';

/** The sidebar's rows are read more often than Home's list, so they are laid over it. */
function knownProjects(state: State): readonly ProjectSummary[] {
  const byId = new Map(altitudeProjects(state).map(project => [project.project_id, project]));
  for (const project of state.projects.items) if (project.status === 'active') byId.set(project.project_id, project);
  return [...byId.values()];
}

export function OnlyMe({ state }: { state: State }) {
  const list = state.list?.scope.kind === 'only-me' ? state.list : null;
  const meetings = useCaptureStatuses(list?.items.filter(item => item.ref.kind === 'note').map(item => item.ref.id) ?? [],
    (state.status?.account?.authority ?? '') + '/' + (state.status?.account?.membership_id ?? ''));
  const { column } = useKeptPlace(list ? `only-me:${list.opened}` : undefined);
  if (list?.failure && list.items.length === 0 && !list.next) {
    return (
      <div class="column center" data-testid="only-me-error">
        <div class="error">{message(list.failure)}</div>
        <button type="button" class="link-button" data-testid="only-me-retry" disabled={list.loading} onClick={() => void retryList()}>Try again</button>
      </div>
    );
  }
  const byName = projectsByName(knownProjects(state));
  const now = Date.now();
  return (
    <div class="column only-me" data-testid="only-me" aria-busy={list?.loading ?? true} ref={column}>
      {list?.items.map(item => (
        <OnlyMeRow key={`${item.ref.kind}:${item.ref.id}`} item={item} byName={byName} now={now} meeting={meetings.find(entry => entry.context_id === item.ref.id)} onTasks={() => void openCapturedSummary(item.ref.id, true)} onOpen={() => void openListItem(item)} />
      ))}
      {list?.next && (
        <button type="button" class="only-me-more" data-testid="only-me-more" disabled={list.loading} onClick={() => void moreList()}><Caret /><span>More</span></button>
      )}
      {list?.failure && (
        <div class="error more" data-testid="only-me-failure">
          {message(list.failure)}
          <button type="button" class="link-button" data-testid="only-me-retry" disabled={list.loading} onClick={() => void retryList()}>Try again</button>
        </div>
      )}
    </div>
  );
}
