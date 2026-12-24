import { message } from '../messages.js';
import { askOnScreen, dismissChange, findingSheet, keepChange, retryChange, type ChangeState, type State } from '../store.js';

function refusal(change: ChangeState): string {
  const member = change.change.kind.startsWith('member-');
  return member && change.failure?.code === 'conflict' ? 'A project must keep at least one lead.' : message(change.failure!);
}

/** An unknown outcome is never called made or not. */
export function ChangeLine({ change }: { change: ChangeState }) {
  if (change.status === 'sending') return <div class="change-line notice" data-testid="change-line" aria-live="polite">Saving</div>;
  if (change.status === 'failed') {
    return (
      <div class="change-line" data-testid="change-line" aria-live="polite">
        <span class="error" data-testid="change-error">{refusal(change)}</span>
        <button type="button" class="link-button" data-testid="change-dismiss" onClick={dismissChange}>Dismiss</button>
      </div>
    );
  }
  return (
    <div class="change-line" data-testid="change-line" aria-live="polite">
      {change.confirmDismiss ? (
        <>
          <span class="error">Dismiss it? It may still have been made.</span>
          <button type="button" class="link-button" data-testid="change-dismiss" onClick={dismissChange}>Dismiss</button>
          <button type="button" class="link-button" onClick={keepChange}>Keep it</button>
        </>
      ) : (
        <>
          <span class="error" data-testid="change-error">This may not have been sent.</span>
          <button type="button" class="link-button" data-testid="change-retry" onClick={retryChange}>Try again</button>
          <button type="button" class="link-button" data-testid="change-dismiss" onClick={dismissChange}>Dismiss</button>
        </>
      )}
    </div>
  );
}

export function changeShownInPlace(state: State): boolean {
  const change = state.change;
  if (!change || state.concealed) return false;
  if (change.origin === 'people') return findingSheet(state)?.project.project_id === change.project.project_id;
  const target = 'context_id' in change.change ? change.change.context_id : 'document_id' in change.change ? change.change.document_id : null;
  return state.reader?.ref.id === target && !askOnScreen(state);
}

/** The path as it was at the click: a menu may have changed since. */
export function within(event: Event, selector: string): boolean {
  return event.composedPath().some(node => node instanceof Element && node.matches(selector));
}
