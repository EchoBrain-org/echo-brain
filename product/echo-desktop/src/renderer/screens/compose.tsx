import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ProjectSummary } from '../../shared/protocol.js';
import { bytes } from '../format.js';
import { message } from '../messages.js';
import {
  attachFile, checkCompose, choosePlace, choosingProjects, closeCaptureReview, closeCompose, closeProjects, composeWantsDocumentReview, keepUnresolved, newCompose, onlyYou, openProjects,
  projectNames, removeFile, sendCompose, setComposeText, tickProject, toggleOnlyMe, type ComposeState, type State,
} from '../store.js';
import { useDropTarget } from './drop.js';
import { ConnectedReview, type ConnectedEdits } from './connected-review.js';
import { Caret, Check, Clip, Close, Lock } from './icons.js';
import { ProjectPicker } from './project-picker.js';

const SAVE_HINT = navigator.userAgent.includes('Mac') ? '⌘↩' : 'Ctrl+↩';

export function trapTab(event: KeyboardEvent, sheet: HTMLElement | null): void {
  if (event.key !== 'Tab' || !sheet) return;
  const focusable = [...sheet.querySelectorAll<HTMLElement>(
    'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
  )];
  if (focusable.length === 0) { event.preventDefault(); sheet.focus(); return; }
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  // The sheet itself can hold the focus: it opens that way.
  const inside = document.activeElement !== sheet && sheet.contains(document.activeElement);
  if (event.shiftKey && (document.activeElement === first || !inside)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || !inside)) { event.preventDefault(); first.focus(); }
}

function readersLine(compose: ComposeState): string {
  if (compose.place === 'team') return 'Everyone in your org can read this.';
  const [first, ...rest] = compose.projects;
  if (compose.place === 'projects' && !first) return 'Choose one or more projects.';
  if (onlyYou(compose) || !first) return 'Only you can read this.';
  return rest.length === 0 ? `${first.name} members can read this.` : `Members of ${projectNames(compose.projects)} can read this.`;
}

function projectChoices(compose: ComposeState, listed: readonly ProjectSummary[]): ProjectSummary[] {
  const choices: ProjectSummary[] = [];
  const seen = new Set<string>();
  const add = (project: ProjectSummary | null) => {
    if (project && !seen.has(project.project_id)) { seen.add(project.project_id); choices.push(project); }
  };
  add(compose.context);
  compose.projects.filter(ticked => !listed.some(project => project.project_id === ticked.project_id)).forEach(add);
  listed.filter(project => project.status === 'active').forEach(add);
  return choices;
}

/** A project keeps the place it first showed in, so a click never lands on a row that moved when the list was read again. */
function keepPlaces(placed: Map<string, ProjectSummary>, choices: readonly ProjectSummary[]): ProjectSummary[] {
  for (const project of choices) placed.set(project.project_id, project);
  return [...placed.values()];
}

function PlaceList({ compose, projects, anchor }: {
  compose: ComposeState; projects: readonly ProjectSummary[]; anchor: { current: HTMLButtonElement | null };
}) {
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = list.current!;
    const button = anchor.current!;
    const room = (element.offsetParent as HTMLElement | null)?.clientWidth ?? element.offsetWidth;
    element.style.left = `${Math.max(0, Math.min(button.offsetLeft, room - element.offsetWidth))}px`;
    element.style.maxHeight = `${Math.max(160, Math.min(320, button.getBoundingClientRect().top - 16))}px`;
    element.querySelector<HTMLElement>('input, button')?.focus();
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!list.current?.contains(target) && !anchor.current?.contains(target)) closeProjects();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, []);

  return (
    <div
      class="project-list" id="projects-list" role="dialog" aria-label="Where it goes" data-testid="projects-list" ref={list} tabIndex={-1}
      onFocusOut={event => {
        const next = event.relatedTarget as Node | null;
        if (next && !list.current?.contains(next) && !anchor.current?.contains(next)) closeProjects();
      }}
    >
      <ProjectPicker
        projects={projects} ticked={compose.projects.map(project => project.project_id)}
        onTick={id => { const project = projects.find(candidate => candidate.project_id === id); if (project) tickProject(project); }}
      />
      <div class="place-choices" role="radiogroup" aria-label="Not in a project">
        <button type="button" class="place-choice" data-testid="place-none" role="radio" aria-checked={compose.place === 'none'} onClick={() => choosePlace('none')}>
          No project{compose.place === 'none' && <Check />}
        </button>
        <button type="button" class="place-choice" data-testid="place-team" role="radio" aria-checked={compose.place === 'team'} onClick={() => choosePlace('team')}>
          Organization{compose.place === 'team' && <Check />}
        </button>
      </div>
      <div class="project-list-foot">
        <button type="button" class="plain-button small" data-testid="projects-done" onClick={closeProjects}>Done</button>
      </div>
    </div>
  );
}

function Place({ state, compose, locked }: { state: State; compose: ComposeState; locked: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const [placed] = useState(() => new Map<string, ProjectSummary>());
  const projects = keepPlaces(placed, projectChoices(compose, state.projects.items));
  const [first, ...rest] = compose.projects;
  const open = compose.picking !== null;
  const label = compose.place === 'none' ? 'No project' : compose.place === 'team' ? 'Organization' : first ? first.name : 'Projects';

  useLayoutEffect(() => {
    const cut = name.current !== null && name.current.scrollWidth - name.current.clientWidth > 1;
    if (cut || rest.length > 0) button.current!.title = compose.projects.map(project => project.name).join(', ');
    else button.current!.removeAttribute('title');
  });
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body) button.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // No project's lock is aria-disabled, not disabled, so it stays a Tab stop. The list comes right after the place button, so
  // Shift+Tab out of it goes back there.
  return (
    <div class="place-row" role="group" aria-label="Where it goes">
      <button type="button" class="place-button" data-testid="capture-place" ref={button} aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? 'projects-list' : undefined} aria-describedby="capture-readers" disabled={locked} onClick={openProjects}>
        <span class="name" ref={name}>{label}</span>
        {rest.length > 0 && <span class="count"> +{rest.length}</span>}
        <Caret />
      </button>
      {open && <PlaceList compose={compose} projects={projects} anchor={button} />}
      {compose.place !== 'team' && (
        <button type="button" class="lock-toggle" data-testid="capture-lock" aria-pressed={onlyYou(compose)} aria-describedby="capture-readers"
          aria-disabled={compose.place === 'none' ? 'true' : undefined} disabled={locked} onClick={toggleOnlyMe}>
          <Lock />Only me
        </button>
      )}
    </div>
  );
}

export function Compose({ state }: { state: State }) {
  const compose = state.compose!;
  const body = useRef<HTMLTextAreaElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const drop = useDropTarget('sheet');
  useEffect(() => { if (!compose.hidden) (body.current ?? sheet.current)?.focus(); }, [compose.seq, compose.hidden, compose.file]);
  useEffect(() => {
    if (sheet.current && !sheet.current.contains(document.activeElement)) sheet.current.focus();
  }, [compose.status, compose.confirmNew]);

  const busy = compose.status === 'sending' || compose.status === 'checking';
  const unresolved = compose.status === 'unknown' || compose.status === 'checking';
  const locked = busy || unresolved;
  const empty = compose.text.trim() === '' && !compose.file;
  const preview = locked ? compose.previewRequested === true : composeWantsDocumentReview(state, compose);

  return (
    <div class="overlay" onClick={closeCompose}>
      <div
        class={`sheet capture${drop.over ? ' drop-target' : ''}`} role="dialog" aria-label="Capture" data-testid="compose" ref={sheet} tabIndex={-1}
        {...drop.handlers}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !unresolved) { event.preventDefault(); void sendCompose(); }
          trapTab(event, sheet.current);
        }}
      >
        <div class="sheet-head">
          <h2>Capture</h2>
          <button type="button" class="circle small" aria-label="Close" data-testid="compose-close" onClick={closeCompose} disabled={busy}><Close /></button>
        </div>
        <div class="well">
          {compose.file ? (
            <div class="file-chip" data-testid="compose-file">
              <span>{compose.file.name}{compose.file.size === undefined ? '' : ` · ${bytes(compose.file.size)}`}</span>
              <button type="button" aria-label="Remove file" data-testid="compose-remove-file" onClick={removeFile} disabled={locked}><Close /></button>
            </div>
          ) : (
            <>
              <label for="compose-body" class="sr-only">What happened?</label>
              <textarea
                id="compose-body" ref={body} data-testid="compose-body" placeholder="What happened?" readOnly={locked}
                value={compose.text} onInput={event => setComposeText((event.target as HTMLTextAreaElement).value)}
              />
            </>
          )}
        </div>
        {compose.notice && <div class="notice-line" data-testid="compose-notice" aria-live="polite">{compose.notice}</div>}
        {/* The key starts a new capture with its projects placed afresh. */}
        <Place key={compose.seq} state={state} compose={compose} locked={locked} />
        <div class={`readers-line${compose.place === 'team' ? ' warning' : ''}`} id="capture-readers" data-testid="compose-readers" aria-live="polite">
          {readersLine(compose)}
        </div>
        {preview && <div class="notice-line" id="capture-preview" data-testid="compose-preview" aria-live="polite">Only you can approve changes. Folder previews may use a hosted model.</div>}
        {unresolved ? (
          <div class="unresolved" data-testid="compose-unresolved" aria-live="polite">
            {compose.confirmNew ? (
              <>
                <span class="error">Start over? The earlier one may still arrive.</span>
                <div class="choices">
                  <button type="button" class="plain-button" data-testid="compose-start-over" onClick={newCompose}>Start over</button>
                  <button type="button" class="plain-button" onClick={keepUnresolved}>Keep it</button>
                </div>
              </>
            ) : (
              <>
                <span class="error" data-testid="compose-error">
                  {compose.status === 'checking' ? 'Checking…'
                    : onlyYou(compose) ? 'This may not have been saved.' : 'This may not have been sent.'}
                </span>
                <div class="choices">
                  <button type="button" class="plain-button" data-testid="compose-check" disabled={busy} onClick={() => void checkCompose()}>Check status</button>
                  <button type="button" class="plain-button" data-testid="compose-retry" disabled={busy} onClick={() => void sendCompose()}>Try again</button>
                  <button type="button" class="plain-button" data-testid="compose-new" disabled={busy} onClick={newCompose}>Start over</button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div class="sheet-foot">
            {!compose.file && (
              <button type="button" class="circle" aria-label="Attach a file" data-testid="compose-attach" onClick={() => void attachFile()} disabled={locked}><Clip /></button>
            )}
            <div class="status" aria-live="polite">
              {compose.status === 'sending' && <span class="notice">Saving</span>}
              {compose.status === 'error' && compose.failure && <span class="error" data-testid="compose-error">{message(compose.failure)}</span>}
            </div>
            <button type="button" class="primary-button small" data-testid="compose-send" aria-describedby={preview ? 'capture-preview' : undefined} disabled={locked || empty || choosingProjects(compose)}
              onClick={() => void sendCompose()}>
              {preview ? 'Preview changes' : 'Save'} <span class="hint">{SAVE_HINT}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function CaptureReview({ target, concealed }: { target: NonNullable<State['captureReview']>; concealed: boolean }) {
  const sheet = useRef<HTMLDivElement>(null);
  const edits = useRef<ConnectedEdits>(null);
  useLayoutEffect(() => { sheet.current?.focus(); }, [concealed]);
  if (concealed) return null;
  return <div class="overlay">
    <div class="sheet capture-review" role="dialog" aria-modal="true" aria-label="Document review" tabIndex={-1}
      ref={sheet} onKeyDown={event => trapTab(event, sheet.current)}>
      <ConnectedReview target={target} close={closeCaptureReview} edits={edits} />
    </div>
  </div>;
}
