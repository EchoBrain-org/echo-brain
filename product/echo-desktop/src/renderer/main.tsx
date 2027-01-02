import { render, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect } from 'preact/hooks';
import { on } from './api.js';
import { itemTitle } from './needs.js';
import { ConfirmSignOut } from './screens/account.js';
import { AskTitle, AskView, Bar, Door } from './screens/ask.js';
import { CaptureReview, Compose } from './screens/compose.js';
import { Decision } from './screens/decision.js';
import { Stops } from './screens/altitude.js';
import { FollowUp, FollowUps } from './screens/follow-ups.js';
import { Home } from './screens/home.js';
import { ChangeLine, changeShownInPlace } from './screens/change.js';
import { Back, Saved, SidebarIcon, Warning } from './screens/icons.js';
import { NewProject } from './screens/new-project.js';
import { OnlyMe } from './screens/only-me.js';
import { Organization } from './screens/organization.js';
import { People } from './screens/people.js';
import { MembersButton, Project } from './screens/project.js';
import { ProjectSettings, ProjectSettingsButton, ProjectToolsButton } from './screens/project-settings.js';
import { Reader } from './screens/reader.js';
import { Sidebar, UpdateRow } from './screens/sidebar.js';
import { SignedOut } from './screens/signin.js';
import { ToolConnect, ToolManage, Tools } from './screens/tools.js';
import {
  acceptDrop, accountCommand, askOnScreen, askProgress, canDrop, cardOwnerPickerShown, cancelMemberChange, cancelProjectSettingsAction, cancelRevoke, cancelSkip, clearBar, clearToast, closeAsk, closeCaptureReview, closeCompose, closeDoor, closeSources,
  closeFollowUp, closeOwnerPicker, closeProjects, closeReader, closeSheet, closeSigninForm, dismissProjectSetting, findingSheet, followUpShown, followUpsShown, getState, goHome,
  hostFailed, keepNewProject, newProjectProgress, openCapture, openCapturedSummary, openNotified, openOnlyMe, pageCovered, readUpdate, sidebarShown, refreshStatus,
  retryStart, sheetShown, sheetUp, shownItem, signinPhase, toastOpensOnlyMe, toggleEmployeeMenu, toggleMemberMenu, toggleReaderMenu, toggleSidebar, trayOrganization, updateChanged,
  useStore, WARNINGS, windowState, zoomOut, type State,
} from './store.js';
import { woke } from './freshness.js';

if (navigator.userAgent.includes('Mac')) document.documentElement.classList.add('mac');

const TOAST_MS = 8_000;

/** Counts clicks and keys, so a caret waiting for a frame can tell the person acted before it came. */
let inputs = 0;
for (const type of ['pointerdown', 'keydown'] as const) document.addEventListener(type, () => { inputs += 1; }, true);

function focusBar(): void {
  if (sheetUp()) return;
  const seen = inputs;
  requestAnimationFrame(() => { if (!sheetUp() && inputs === seen) document.getElementById('ask-field')?.focus(); });
}

function escape(): void {
  const state = getState();
  const inBar = document.activeElement?.id === 'ask-field';
  if (state.status?.signed_in && !sheetUp() && !state.ask?.door && state.sources?.open != null) return closeSources();
  if (state.status?.signed_in && !sheetUp() && state.barText !== '' && inBar) return clearBar();
  back();
}

function back(): void {
  const state = getState();
  const finding = findingSheet(state);
  if (finding?.confirm) return cancelMemberChange();
  if (finding?.menu) return toggleMemberMenu(finding.menu);
  const sheet = sheetShown(state);
  if (sheet?.kind === 'new-project' && sheet.skip !== null) return cancelSkip();
  if (sheet?.kind === 'new-project' && sheet.confirmClose) return keepNewProject();
  if (sheet) return closeSheet();
  const settings = state.projectSettings;
  if (settings?.write) { if (settings.write.status !== 'sending') dismissProjectSetting(); return; }
  if (settings && (settings.tools || settings.rename !== null || settings.confirm)) return cancelProjectSettingsAction();
  if (!state.status?.signed_in) return closeSigninForm();
  if (state.captureReview) return closeCaptureReview();
  if (state.compose && !state.compose.hidden) return state.compose.picking ? closeProjects() : closeCompose();
  if (cardOwnerPickerShown()) return closeOwnerPicker();
  if (state.ask?.door) return closeDoor();
  if (askOnScreen(state)) return closeAsk();
  const view = followUpShown(state);
  if (view?.kind !== 'decision' && view?.picker) return closeOwnerPicker();
  if (view) return closeFollowUp();
  if (state.reader?.menu !== undefined && state.reader.menu !== 'closed') return toggleReaderMenu();
  if (state.reader) return closeReader();
  if (state.organization?.confirm) return cancelRevoke();
  if (state.organization?.menu) return toggleEmployeeMenu(state.organization.menu);
  if (state.route.page === 'home' && zoomOut()) return;
  if (state.route.page !== 'home') return goHome();
}

function App() {
  const state = useStore();

  const capturing = Boolean(state.captureReview || (state.compose && !state.compose.hidden));
  useLayoutEffect(() => { if (!capturing) focusBar(); }, [capturing]);
  const making = sheetShown(state)?.kind === 'new-project';
  useLayoutEffect(() => { if (!making) focusBar(); }, [making]);
  const door = !pageCovered(state) && state.ask?.door === true;
  useLayoutEffect(() => { if (!door) focusBar(); }, [door]);

  useEffect(() => {
    const toast = state.toast;
    if (!toast || WARNINGS.has(toast) || state.concealed) return;
    const shown = state.toastShown;
    const timer = setTimeout(() => clearToast(shown), TOAST_MS);
    return () => clearTimeout(timer);
  }, [state.toastShown, state.toast, state.concealed]);

  useEffect(() => {
    void refreshStatus().then(focusBar);
    void readUpdate();
    const stops = [
      on('capture.open', () => { if (getState().status?.signed_in) openCapture(); }),
      on('window.state', next => { if (windowState(next)) focusBar(); }),
      on('system.woke', woke),
      on('signin.phase', payload => signinPhase(payload.browser_opened)),
      on('host.restarted', () => { void refreshStatus(); }),
      on('host.failed', hostFailed),
      on('account.command', payload => accountCommand(payload.command)),
      on('organization.open', () => { if (getState().status?.signed_in) trayOrganization(); }),
      on('update.changed', updateChanged),
      on('meeting.open', payload => { void openCapturedSummary(payload.contextId, payload.draft, payload.expect); }),
      on('notice.open', payload => openNotified(payload.target)),
      on('ask.progress', askProgress),
    ];
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); escape(); } };
    window.addEventListener('keydown', onKey);
    return () => { stops.forEach(stop => stop()); window.removeEventListener('keydown', onKey); };
  }, []);

  if (state.booting) return <div class="app"><div class="titlebar"><div class="side" /><div class="title brand">ECHO</div><div class="side" /></div></div>;
  if (state.startFailed) {
    return (
      <div class="app">
        <div class="titlebar"><div class="side" /><div class="title brand">ECHO</div><div class="side" /></div>
        <div class="page"><div class="signin" data-testid="start-failed">
          <h1>ECHO could not start</h1>
          <button type="button" class="primary-button" data-testid="start-retry" onClick={() => void retryStart()}>Try again</button>
          <UpdateRow state={state} />
        </div></div>
      </div>
    );
  }
  if (!state.status?.signed_in) {
    return <Shell state={state} title="ECHO" backLabel={null}><SignedOut state={state} /></Shell>;
  }

  const inProject = state.route.page === 'project' ? state.route.project : null;
  const decision = state.route.page === 'decision' ? state.decision : null;
  const view = followUpShown(state);
  const listDecision = view?.kind === 'decision' && state.decision?.seq === view.seq ? state.decision : null;
  // The Follow-ups page is itself the first view: only views over it count as over the page.
  const over = (followUpsShown(state)?.views.length ?? 0) - (state.route.page === 'follow-ups' ? 1 : 0);
  const organization = state.route.page === 'organization' ? state.organization : null;
  const onlyMe = state.route.page === 'only-me';
  const tools = state.route.page === 'tools' ? state.tools : null;
  const covered = pageCovered(state);
  const asking = askOnScreen(state);
  const homeShows = !covered && !asking && !view && !state.reader && state.route.page === 'home';
  const pageName = inProject ? inProject.name : organization ? 'People & invites' : tools ? 'Tools' : onlyMe ? 'Only me' : decision ? 'Decision'
    : state.route.page === 'follow-ups' ? 'Follow-ups' : null;
  const viewName = view?.kind === 'list' ? view.title ?? 'Follow-ups'
    : view?.kind === 'item' ? (view.item ? itemTitle(shownItem(view.item, view.live)) : 'Follow-up') : view?.kind === 'decision' ? 'Decision' : null;
  const title = covered ? 'ECHO' : asking ? 'Ask' : viewName ?? pageName ?? 'ECHO';
  const overlay = over > 0;
  const covering = state.reader !== null || overlay;
  const sidebarPage = state.route.page === 'follow-ups' || state.route.page === 'only-me';
  const backLabel = covered ? null : (asking && covering) || (overlay && (state.reader !== null || over > 1)) ? 'Back'
    : asking || covering ? pageName ?? 'Home' : pageName ? (sidebarPage ? null : 'Home') : homeShows && state.altitude.category !== null ? 'Home' : null;
  const banner = state.change && !state.concealed && !changeShownInPlace(state) ? state.change : null;
  const sheet = state.sheet;
  const progress = sheet?.kind === 'new-project' ? newProjectProgress(sheet) : null;
  const toasts = !state.concealed;
  return (
    <Shell state={state} title={title} center={homeShows ? <Stops state={state} /> : asking && !covered ? <AskTitle state={state} /> : null} backLabel={backLabel}
      trailing={inProject && !covered && !asking ? <><MembersButton state={state} /><ProjectToolsButton state={state} /><ProjectSettingsButton state={state} /></> : null}>
      <main class="page">
        {covered ? <div class="cover" data-testid="concealed">ECHO</div>
          : asking ? <AskView state={state} />
          : view?.kind === 'item' ? <FollowUp state={state} page={view} />
          : view?.kind === 'list' ? <FollowUps state={state} list={view} />
          : listDecision ? <Decision state={state} decision={listDecision} />
          : state.reader ? <Reader state={state} reader={state.reader} backTo={pageName ?? 'Home'} />
          : inProject ? <Project state={state} project={inProject} />
          : organization ? <Organization state={state} page={organization} />
          : tools ? <Tools state={state} page={tools} />
          : decision ? <Decision state={state} decision={decision} />
          : onlyMe ? <OnlyMe state={state} /> : <Home state={state} />}
      </main>
      {/* Always mounted, so a screen reader announces each toast. */}
      <div role="status">
        {toasts && state.toast ? (toastOpensOnlyMe(state.toast) ? (
          <button type="button" class="toast" data-testid="toast" onClick={() => void openOnlyMe()}><Saved /><span>{state.toast}</span></button>
        ) : (
          <div class="toast" data-testid="toast">{WARNINGS.has(state.toast) ? <Warning /> : <Saved />}<span>{state.toast}</span></div>
        )) : toasts && progress && (
          <div class="toast" data-testid="new-project-progress">
            <span class="asking" aria-hidden="true"><i /><i /><i /></span><span>{progress.words}</span>
            {progress.total > 0 && <span class="toast-count">{progress.done} of {progress.total}</span>}
          </div>
        )}
      </div>
      {banner && <div class={`banner${state.toast ? ' below' : ''}`} data-testid="change-banner"><ChangeLine change={banner} /></div>}
      <Bar state={state} />
      {door && <Door state={state} />}
      {state.compose && !state.compose.hidden && <Compose state={state} />}
      {state.captureReview && <CaptureReview key={state.captureReview.contextId} target={state.captureReview} concealed={state.concealed} />}
      {!state.concealed && <ProjectSettings state={state} />}
      {sheet?.kind === 'tool-connect' ? !state.concealed && <ToolConnect sheet={sheet} />
        : sheet?.kind === 'tool-manage' ? !state.concealed && <ToolManage sheet={sheet} />
        : sheet?.kind === 'people' ? !state.concealed && <People state={state} sheet={sheet} />
        : sheet?.kind === 'new-project' ? !sheet.hidden && <NewProject state={state} sheet={sheet} />
        : sheet && <ConfirmSignOut state={state} sheet={sheet} />}
    </Shell>
  );
}

function Shell({ state, title, center = null, backLabel, trailing = null, children }: {
  state: State; title: string; center?: ComponentChildren; backLabel: string | null; trailing?: ComponentChildren; children: ComponentChildren;
}) {
  const open = sidebarShown(state);
  const onDrop = (event: DragEvent) => {
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    event.preventDefault();
    const capturing = Boolean(state.compose && !state.compose.hidden);
    if (files.length === 1) void acceptDrop(files[0]!, capturing ? 'sheet' : 'window');
  };
  return (
    <div class={`app shell${open ? ' with-sidebar' : ''}`} onDragOver={event => { if (canDrop(event)) event.preventDefault(); }}
      onDrop={onDrop}>
      {open && <Sidebar state={state} />}
      <div class="main">
        <header class="titlebar">
          <div class="side">
            <button type="button" class="icon-button" data-testid="sidebar-toggle" aria-label={open ? 'Hide sidebar' : 'Show sidebar'}
              aria-pressed={open} onClick={toggleSidebar}><SidebarIcon /></button>
            {backLabel && <button type="button" class="back" data-testid="back" onClick={back}><Back /><span>{backLabel}</span></button>}
          </div>
          {center ? <div class="title alt-title" data-testid="title">{center}</div>
            : <div class={`title${title === 'ECHO' ? ' brand' : ''}`} data-testid="title">{title}</div>}
          <div class="side">{trailing}</div>
        </header>
        {children}
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
