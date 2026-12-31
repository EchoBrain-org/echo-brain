import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ProjectSummary } from '../../shared/protocol.js';
import { identity, initial } from '../format.js';
import { message } from '../messages.js';
import {
  askOnScreen, installUpdate, loadArchivedProjects, loadProjects, needsCount, openCompose, openHome, openNewProject, openOnlyMe, openOrganization, openProject, openTools,
  openYourFollowUps, returnToAsk, settleWords, sheetUp, showAccountMenu, type State,
} from '../store.js';
import { useDropTarget } from './drop.js';
import { Ask, Capture, Chevron, Home as HomeIcon, Padlock, People, Person, Plug, Plus, Ticks, Up } from './icons.js';
import { ProjectSettingsButton } from './project-settings.js';

/** The focus moves to the bar only if it is still where the click left it, so a late answer never takes it from elsewhere. */
function backToAsk(): void {
  const left = document.activeElement;
  void returnToAsk().then((shown) => {
    if (!shown && !sheetUp() && document.activeElement === left) document.getElementById('ask-field')?.focus();
  });
}

const CAPTURE_HINT = navigator.userAgent.includes('Mac') ? '⌘⇧E' : 'Ctrl+Shift+E';
const noDrop = (event: DragEvent) => event.stopPropagation();

function NewsDot({ unread, testId }: { unread: boolean; testId: string }) {
  const wasUnread = useRef(unread);
  const dot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const arrived = unread && !wasUnread.current;
    wasUnread.current = unread;
    const element = dot.current;
    if (!arrived || !element || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
    const settle = () => element.classList.remove('arrived');
    element.addEventListener('animationend', settle, { once: true });
    element.addEventListener('animationcancel', settle, { once: true });
    element.classList.add('arrived');
  }, [unread]);
  return unread ? <span ref={dot} class="news-dot" data-testid={testId} aria-hidden="true" /> : null;
}

function SidebarProject({ project, current, state }: { project: ProjectSummary; current: boolean; state: State }) {
  const drop = useDropTarget(project);
  const news = !current && state.news.has(project.project_id);
  return (
    <div class={`side-project-row${current ? ' current' : ''}${drop.over ? ' drop-target' : ''}`} {...drop.handlers}>
      <button
        type="button" data-testid="sidebar-project" class="side-project" data-role={project.role}
        aria-current={current ? 'page' : undefined} aria-label={news ? `${project.name}, something new` : undefined} onClick={() => void openProject(project)}
      >
        <span class="dot" style={identity(project.project_id)} aria-hidden="true">{initial(project.name)}</span>
        <span class="label">{project.name}</span>
        <NewsDot unread={news} testId="project-news" />
      </button>
      <ProjectSettingsButton state={state} project={project} />
    </div>
  );
}

const twoPart = (what: string, action: string) => <span class="label"><span class="part">{what} ·</span> <span class="part">{action}</span></span>;

/** One button in every state, aria-disabled when inert, so a keyboard click keeps the focus. */
export function UpdateRow({ state }: { state: State }) {
  const { update, updateFailure: failure } = state;
  if (update.state === 'none') return null;
  const location = update.state === 'failed' && update.reason === 'location';
  const inert = update.state === 'installing' || update.state === 'off' || location;
  return (
    <div class="sidebar-rows update-rows" role="status" onDragOver={noDrop} onDrop={noDrop}>
      <button type="button" class="side-row update-row" data-testid="sidebar-update" aria-disabled={inert ? 'true' : undefined}
        onClick={inert ? undefined : () => void installUpdate()}>
        {update.state === 'installing' ? <><span class="asking" aria-hidden="true"><i /><i /><i /></span><span class="label">Updating</span></>
          : update.state === 'off' ? <><Up /><span class="label">Updates are off</span></>
          : location ? <><Up /><span class="label">Move ECHO to Applications to update</span></>
          : <><Up />{update.state === 'failed' ? twoPart('Couldn\'t update', 'Try again') : twoPart('New version', 'Restart')}</>}
      </button>
      {failure && (
        <p class="error update-note" data-testid="sidebar-update-note" aria-live="polite">
          {failure.code === 'update_held' ? settleWords(state) : message(failure)}
        </p>
      )}
    </div>
  );
}

/** While another app is in front the page is covered, but the project rows stay, so a dropped file lands. */
export function Sidebar({ state }: { state: State }) {
  const account = state.status?.account ?? null;
  const { items, loading, failure } = state.projects;
  const askOpen = !state.concealed && askOnScreen(state);
  const page = !state.concealed && !askOpen ? state.route.page : null;
  const current = page === 'project' && state.route.page === 'project' ? state.route.project.project_id : null;
  const tools = page === 'tools';
  const followUps = page === 'follow-ups';
  const onlyMe = page === 'only-me';
  const onlyMeNews = !onlyMe && state.news.has('only-me');
  const home = page === 'home' || page === 'decision';
  const needs = needsCount(state);
  const waiting = state.home?.open?.waiting ?? 0;
  const archived = state.archivedProjects;
  const [archivedOpen, setArchivedOpen] = useState(false);
  return (
    <aside class="sidebar" data-testid="sidebar">
      <div class="sidebar-drag" />
      {account && (
        <div class="sidebar-rows">
          <button type="button" class={`side-row${home ? ' current' : ''}`} data-testid="sidebar-home" aria-current={home ? 'page' : undefined}
            onClick={() => openHome()} onDragOver={noDrop} onDrop={noDrop}>
            <HomeIcon /><span class="label">Home</span>{needs > 0 && <span class="badge" data-testid="sidebar-badge">{needs}</span>}
          </button>
          <button type="button" class={`side-row${askOpen ? ' current' : ''}`} data-testid="sidebar-ask" aria-current={askOpen ? 'page' : undefined}
            disabled={state.timeline.loading} onClick={backToAsk} onDragOver={noDrop} onDrop={noDrop}>
            <Ask /><span class="label">Ask</span>
          </button>
          <button type="button" class="side-row" data-testid="sidebar-capture" onClick={() => openCompose()}>
            <Capture /><span class="label">Capture</span><span class="hint">{CAPTURE_HINT}</span>
          </button>
          <button type="button" class={`side-row${followUps ? ' current' : ''}`} data-testid="sidebar-follow-ups" aria-current={followUps ? 'page' : undefined}
            aria-label={waiting > 0 ? `Follow-ups, ${waiting} waiting on others` : undefined} onClick={() => void openYourFollowUps()} onDragOver={noDrop} onDrop={noDrop}>
            <Ticks /><span class="label">Follow-ups</span>
            {waiting > 0 && <span class="side-count" data-testid="sidebar-follow-ups-count" title={`${waiting} waiting on others`}>{waiting}</span>}
          </button>
          <button type="button" class={`side-row${onlyMe ? ' current' : ''}`} data-testid="sidebar-only-me" aria-current={onlyMe ? 'page' : undefined}
            aria-label={onlyMeNews ? 'Only me, something new' : undefined} onClick={() => void openOnlyMe()} onDragOver={noDrop} onDrop={noDrop}>
            <Padlock /><span class="label">Only me</span>
            <NewsDot unread={onlyMeNews} testId="only-me-news" />
          </button>
        </div>
      )}
      <nav class="sidebar-list" aria-label="Projects">
        {account && (
          <>
            <div class="side-header with-action" data-testid="sidebar-projects-header">
              <span>Projects</span>
              <button type="button" class="icon-button" data-testid="sidebar-new-project" aria-label="New project" title="New project" onClick={openNewProject}>
                <Plus />
              </button>
            </div>
            {items.filter(project => project.status === 'active').map(project => <SidebarProject key={project.project_id} project={project} current={project.project_id === current} state={state} />)}
            {failure && <div class="error side-more" data-testid="sidebar-projects-error">{message(failure)} <button type="button" class="link-button"
              disabled={loading} onClick={() => void loadProjects()}>Try again</button></div>}
          </>
        )}
        {account && (archived.items.length > 0 || archived.loading || archived.failure) && (
          <section class="archived-projects" data-testid="archived-projects" aria-label="Archived projects">
            <button type="button" class="disclosure archived-heading" data-testid="archived-projects-toggle" aria-expanded={archivedOpen}
              onClick={() => setArchivedOpen(!archivedOpen)}><Chevron /><span>Archived</span></button>
            {archivedOpen && archived.items.map(project => (
              <button type="button" key={project.project_id} data-testid="archived-project-row" class="side-project" onClick={() => void openProject(project)}>
                <span class="dot" style={identity(project.project_id)} aria-hidden="true">{initial(project.name)}</span>
                <span class="label">{project.name}</span>
              </button>
            ))}
            {archivedOpen && archived.failure && <div class="error side-more" data-testid="archived-projects-error">{message(archived.failure)} <button type="button" class="link-button"
              disabled={archived.loading} onClick={() => void loadArchivedProjects()}>Try again</button></div>}
          </section>
        )}
      </nav>
      {account?.role === 'owner' && (
        <div class="sidebar-rows organization-rows">
          <div class="side-header">Organization</div>
          <button type="button" data-testid="sidebar-organization" onClick={() => openOrganization()}
            class={`side-row${page === 'organization' ? ' current' : ''}`} aria-current={page === 'organization' ? 'page' : undefined}>
            <People /><span class="label">People &amp; invites</span>
          </button>
        </div>
      )}
      {account && (
        <div class="sidebar-rows tools-rows">
          <button type="button" data-testid="sidebar-tools" onClick={() => openTools()}
            class={`side-row${tools ? ' current' : ''}`} aria-current={tools ? 'page' : undefined}>
            <Plug /><span class="label">Tools</span>
          </button>
        </div>
      )}
      <UpdateRow state={state} />
      <button type="button" class="account-row" data-testid="account-row" aria-haspopup="menu"
        aria-label={account ? `Account, ${account.display_name}, ${account.role}` : undefined}
        onClick={event => showAccountMenu(event.currentTarget, 'row')}>
        {account ? (
          <>
            <span class="avatar" style={identity(account.membership_id)} aria-hidden="true">{initial(account.display_name)}</span>
            <span class="who"><span class="name">{account.display_name}</span><span class="role">{account.role}</span></span>
          </>
        ) : (
          <><span class="avatar signed-out" aria-hidden="true"><Person /></span><span class="who"><span class="name">Account · Sign in</span></span></>
        )}
      </button>
    </aside>
  );
}
