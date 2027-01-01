// ECHO desktop main process: windows, tray, shortcuts and the IPC broker. It
// never reads the session or holds a token; the person host does that.
import { validatePersonMeetingResultV2 } from '@echo-brain/organization-api';
import {
  app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, powerMonitor, protocol, session, shell,
  Tray, utilityProcess, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type UtilityProcess,
} from 'electron';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  changesLogLine, externalUrl, externalSourcePermalink, HOST_TIMEOUT_MS, hostGoneFailure, MAIN_METHODS, MAX_COPY_CHARACTERS, mayChange,
  noticeOf, paramsLimit, sameExpect, plainJsonBytes, remoteDebuggingRequested, rpcLogName, STATUS_METHODS, versionLine,
  type AccountCommand, type AppStatus, type Expect, type EventName, type Events, type FileHandle, type HostMethodName, type HostMethods, type HostNotice, type HostReply, type MainMethods,
  type Notice, type Result, type UpdateState,
} from '../shared/protocol.js';
import { sameFolder } from '../shared/folders.js';
import { MeetingPanel } from './meeting-panel.js';
import { MeetingCapture } from './meeting-capture.js';
import { hideWindow } from './hide.js';
import { reviewFolder } from './folder-review.js';
import { installRefusal, startUpdater, updateCode, updaterSetup, type ClientUpdateModule, type Updater } from './update.js';

const BUILD = __dirname;
const RENDERER_ROOT = join(BUILD, 'renderer');
const ORIGIN = 'app://echo';
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; " +
  "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'";
/** What the renderer may load from its own origin: the page, its code and styles, and the fonts the build copies in. */
const RENDERER_EXTENSIONS = ['.html', '.js', '.css', '.map', '.woff2'];
const frameColor = () => (nativeTheme.shouldUseDarkColors ? '#0B0C0E' : '#EEEEEC');
const DOCUMENT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.pdf', '.docx']);
const DOCUMENT_FILTERS = [{ name: 'Documents', extensions: ['txt', 'md', 'pdf', 'docx'] }];
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
/** What an owner's invitation export holds; the person client checks the rest. */
const INVITATION_FILE = 'person-invitation.json';
const MAX_INVITATION_BYTES = 8 * 1024;
const test = __ECHO_TEST_HOOK__ ? process.env : {} as NodeJS.ProcessEnv;
const smoke = process.argv.includes('--smoke');
// Release builds: no fuse covers remote debugging, so refuse every form of it
// (what Chromium parsed, and any spelling of it in argv) before touching anything.
if (!__ECHO_TEST_HOOK__ && remoteDebuggingRequested(process.argv, name => app.commandLine.hasSwitch(name))) {
  app.exit(1);
}
/** `--smoke` never touches the person's session or data: it gets its own. */
if (smoke) {
  // Chromium writes its preferences while exiting, after smoke cleans up; sweep
  // earlier runs. Only an hour old: another smoke may be running now.
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith('echo-smoke-')) continue;
      const folder = join(tmpdir(), name);
      try {
        if (Date.now() - statSync(folder).mtimeMs > 60 * 60_000) rmSync(folder, { recursive: true, force: true });
      } catch { /* gone, or not ours */ }
    }
  } catch { /* best effort */ }
}
const smokeRoot = smoke ? realpathSync(mkdtempSync(join(tmpdir(), 'echo-smoke-'))) : null;

if (smokeRoot) app.setPath('userData', join(smokeRoot, 'data'));
else if (__ECHO_TEST_HOOK__ && test.ECHO_DESKTOP_USER_DATA) app.setPath('userData', test.ECHO_DESKTOP_USER_DATA);
// Chromium's own data sits beside ECHO's, never among the kit's releases.
else if (app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'ECHO', 'chromium'));
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);

// Dev builds never run on the person's real session: they need a named home.
if (__ECHO_TEST_HOOK__ && !smoke && !test.ECHO_HOME) {
  process.stderr.write('Dev builds need ECHO_HOME. Use `npm start` for fixture data, or set ECHO_HOME to a private folder.\n');
  app.exit(1);
}
if (!smoke && !app.requestSingleInstanceLock()) {
  app.exit(0);
}

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
/** A save or a project change whose outcome is unknown: quitting asks first. */
const documentReviews = process.env.ECHO_DOCUMENT_REVIEWS === '1';

let unresolved: 'note' | 'file' | 'change' | null = null;
const shortcutProblems: string[] = [];
let accountStatus: AppStatus | null = null;
let signingIn = 0;

// ---- diagnostic log: codes only, never content, tokens or paths ------------

function log(line: string): void {
  try {
    const folder = join(app.getPath('userData'), 'logs');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, 'desktop.log');
    if (existsSync(file) && statSync(file).size > 1024 * 1024) renameSync(file, `${file}.1`);
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch { /* logging never breaks the app */ }
}

/** The commit this build was made from, read once: it never changes while the app runs. */
const BUILD_INFO: { source_sha: string; dirty: boolean } | null = (() => {
  try { return JSON.parse(readFileSync(join(BUILD, 'build-info.json'), 'utf8')); } catch { return null; }
})();

// A packaged app ships the person client exactly as packed, beside the host,
// and never takes a code path from the environment.
const HOST_PATH = app.isPackaged ? join(process.resourcesPath, 'host.mjs') : join(BUILD, 'host.mjs');
const clientEntry = app.isPackaged
  ? join(process.resourcesPath, 'person-client', 'package', 'dist', 'composition.js')
  : resolve(BUILD, '..', '..', '..', 'src', 'product', 'person-client', 'dist', 'composition.js');
let host: UtilityProcess | null = null;
let nextId = 1;
const pending = new Map<number, { write: boolean; requestId?: string; resolve: (result: Result<unknown>) => void }>();
/** Exits in the last minute. Three and the supervisor stops. */
let exits: number[] = [];
let hostGaveUp = false;
/** Test builds: the host runs the fixture Authority, whose fake browser stands in for a real one. */
let fixtureHost = false;

function startHost(restarted = false): void {
  const home = smokeRoot ? join(smokeRoot, 'home') : homedir();
  if (smokeRoot) mkdirSync(home, { recursive: true, mode: 0o700 });
  const env: Record<string, string> = { ECHO_PERSON_CLIENT_ENTRY: clientEntry, ECHO_HOME: home };
  for (const name of ['HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LOCALAPPDATA', 'XDG_DATA_HOME',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'LANG']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  // The fixture Authority writes a synthetic session: only ever into a home
  // the test named, never the person's own.
  if (__ECHO_TEST_HOOK__ && !smokeRoot && test.ECHO_HOME && !sameFolder(test.ECHO_HOME, homedir())) {
    env.ECHO_HOME = test.ECHO_HOME;
    for (const name of ['ECHO_DESKTOP_TEST_FIXTURES', 'ECHO_DESKTOP_TEST_MODE']) if (test[name]) env[name] = test[name]!;
    fixtureHost = Boolean(env.ECHO_DESKTOP_TEST_FIXTURES);
  }
  // Dev builds reach the local Authority, whose certificate is the kit's own.
  if (__ECHO_TEST_HOOK__ && test.NODE_EXTRA_CA_CERTS) env.NODE_EXTRA_CA_CERTS = test.NODE_EXTRA_CA_CERTS;
  const child = utilityProcess.fork(HOST_PATH, [], { serviceName: 'ECHO person host', env, stdio: 'pipe' });
  if (__ECHO_TEST_HOOK__) {
    // Dev and test builds only: the host's own diagnostics, never shown in the UI.
    child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[host] ${chunk}`));
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[host] ${chunk}`));
  }
  child.on('message', (message: HostReply | HostNotice) => {
    if ('notice' in message) return onHostNotice(message);
    const call = pending.get(message.id);
    pending.delete(message.id);
    call?.resolve(message.result);
  });
  child.on('exit', code => {
    if (host === child) host = null;
    log(`host exit ${code}`);
    for (const [id, call] of pending) {
      pending.delete(id);
      // A write the host was holding may already have reached the Authority.
      call.resolve({ ok: false, failure: hostGoneFailure('host_restarted', call.write, call.requestId, true) });
    }
    if (quitting) return;
    const now = Date.now();
    exits = [...exits.filter(at => now - at < 60_000), now];
    if (exits.length >= 3) {
      hostGaveUp = true;
      log('host gave-up');
      send('host.failed', {});
      return;
    }
    setTimeout(() => startHost(true), 500 * 2 ** (exits.length - 1));
  });
  host = child;
  if (restarted) send('host.restarted', {});
}

function callHost(method: HostMethodName | 'host.drain', params: unknown): Promise<Result<unknown>> {
  const requestId = (params as { request_id?: unknown } | null)?.request_id;
  const write = mayChange(method, params);
  // No host took it, so nothing left the machine: a write says so, and Invite
  // removes the empty folder it made, so trying again can use the same name.
  if (!host) return Promise.resolve({ ok: false, failure: hostGoneFailure(hostGaveUp ? 'host_failed' : 'host_restarted', write, requestId, false) });
  const id = nextId++;
  return new Promise(resolveReply => {
    pending.set(id, { write, resolve: resolveReply, ...(typeof requestId === 'string' ? { requestId } : {}) });
    host!.postMessage({ id, method, params });
  });
}

function onHostNotice(message: HostNotice): void {
  if (message.notice === 'signin.phase') {
    send('signin.phase', message.payload as Events['signin.phase']);
  } else if (message.notice === 'ask.progress') {
    send('ask.progress', message.payload as Events['ask.progress']);
  } else if (message.notice === 'open-external') {
    // The fixture Authority brings its own browser: tests never open a real one.
    // Only a host that runs it: any other host's sign-in needs this browser.
    if (__ECHO_TEST_HOOK__ && fixtureHost) return;
    const url = externalUrl((message.payload as { url?: unknown }).url);
    if (url) void shell.openExternal(url);
  }
}

// ---- file handles (the renderer never sees a path) -------------------------

/**
 * A file to send, an invitation to read, where Save original… writes, the
 * folder an invitation is to be saved in, or an invitation saved there.
 */
type HandleKind = 'document' | 'invitation' | 'save' | 'invitation-out' | 'invitation-saved';
const handles = new Map<string, { path: string; kind: HandleKind; expires: number }>();

function issueHandle(path: string, kind: HandleKind, size?: number): FileHandle {
  const handle = randomUUID();
  // A file to send may wait its turn a long time: in a draft, or behind New project's other files.
  handles.set(handle, { path, kind, expires: kind === 'document' ? Infinity : Date.now() + 10 * 60_000 });
  return { handle, name: basename(path), ...(size === undefined ? {} : { size }) };
}

function vetDocument(path: string): FileHandle | null {
  if (path === '' || !isAbsolute(path) || !DOCUMENT_EXTENSIONS.has(extname(path).toLowerCase())) return null;
  let stats;
  try { stats = lstatSync(path); } catch { return null; }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size === 0 || stats.size > MAX_DOCUMENT_BYTES) return null;
  return issueHandle(path, 'document', stats.size);
}

/** The folder the owner sent, or the file in it. Never a link. */
function vetInvitation(chosen: string): FileHandle | null {
  if (!isAbsolute(chosen)) return null;
  try {
    const path = lstatSync(chosen).isDirectory() ? join(chosen, INVITATION_FILE) : chosen;
    const stats = lstatSync(path);
    if (!stats.isFile() || stats.size === 0 || stats.size > MAX_INVITATION_BYTES || extname(path).toLowerCase() !== '.json') return null;
    return issueHandle(path, 'invitation');
  } catch {
    return null;
  }
}

/**
 * A file to send stays valid while ECHO runs (Try again after an unknown
 * outcome resends the client's own copy, not the file); any other handle for
 * 10 minutes. It names one kind of file.
 */
function resolveHandle(handle: unknown, kind: HandleKind): string | null {
  if (typeof handle !== 'string') return null;
  const entry = handles.get(handle);
  if (!entry || entry.kind !== kind) return null;
  if (entry.expires <= Date.now()) { handles.delete(handle); return null; }
  return entry.path;
}

const hostMethods = new Set<string>(Object.keys(HOST_TIMEOUT_MS));
const mainMethods = new Set<string>(MAIN_METHODS);

function refused(code = 'invalid_request'): Result<never> {
  return { ok: false, failure: { code, retryable: false } };
}

function trustedSender(event: IpcMainInvokeEvent): boolean {
  return window !== null && event.sender === window.webContents && event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame && event.senderFrame.url.startsWith(`${ORIGIN}/`);
}

async function mainMethod<M extends keyof MainMethods>(method: M, params: MainMethods[M]['params']): Promise<Result<unknown>> {
  switch (method) {
    case 'dialog.openDocument': {
      if (!window) return refused();
      const chosen = await dialog.showOpenDialog(window, {
        properties: ['openFile'], filters: DOCUMENT_FILTERS,
      });
      if (chosen.canceled || chosen.filePaths.length !== 1) return { ok: true, value: null };
      const vetted = vetDocument(chosen.filePaths[0]!);
      return vetted ? { ok: true, value: vetted } : refused('unsupported_file');
    }
    case 'dialog.openDocuments': {
      if (!window) return refused();
      const chosen = await dialog.showOpenDialog(window, {
        properties: ['openFile', 'multiSelections'], filters: DOCUMENT_FILTERS,
      });
      if (chosen.canceled) return { ok: true, value: { files: [], refused: [] } };
      const files: FileHandle[] = [];
      const names: string[] = [];
      for (const path of chosen.filePaths) {
        const vetted = vetDocument(path);
        if (vetted) files.push(vetted); else names.push(basename(path));
      }
      return { ok: true, value: { files, refused: names } };
    }
    case 'dialog.saveInvitation': {
      const { name, reissue } = params as MainMethods['dialog.saveInvitation']['params'];
      if (!window || typeof name !== 'string' || /\p{Cc}/u.test(name) || (reissue !== undefined && typeof reissue !== 'boolean')) {
        return refused();
      }
      // The employee's name only suggests the folder's; it never makes a path.
      const suggested = `ECHO invitation for ${name.replace(/[\\/:]/g, ' ').trim()}`.trim().slice(0, 120);
      const chosen = await dialog.showSaveDialog(window, {
        title: reissue ? 'Save new invitation' : 'Save invitation', defaultPath: suggested, buttonLabel: 'Save',
        message: reissue ? 'The previous invitation stops working once this one is saved.' : 'ECHO saves a private invitation folder here.',
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (chosen.canceled || !chosen.filePath) return { ok: true, value: null };
      if (!isAbsolute(chosen.filePath) || existsSync(chosen.filePath)) return refused('file_exists');
      return { ok: true, value: issueHandle(chosen.filePath, 'invitation-out') };
    }
    case 'invitation.show': {
      const { invitation_handle: handle } = params as MainMethods['invitation.show']['params'];
      const file = resolveHandle(handle, 'invitation-saved');
      if (!file) return refused();
      const shown = existsSync(file) ? file : join(file, '..');
      // Tests never open Finder: they read what would have been shown.
      if (__ECHO_TEST_HOOK__ && test.ECHO_DESKTOP_HIDDEN) (globalThis as TestShown).echoTestShown = shown;
      else shell.showItemInFolder(shown);
      return { ok: true, value: null };
    }
    case 'source.reviewFolder':
      return localReview(params as MainMethods['source.reviewFolder']['params']);
    case 'source.openExternal': {
      const { kind, permalink } = params as MainMethods['source.openExternal']['params'];
      const url = externalSourcePermalink(kind, permalink);
      if (url === null) return refused();
      try { await shell.openExternal(url); } catch { return refused('unavailable'); }
      return { ok: true, value: null };
    }
    case 'clipboard.writeText': {
      const { text } = params as MainMethods['clipboard.writeText']['params'];
      if (typeof text !== 'string' || text === '' || [...text].length > MAX_COPY_CHARACTERS) return refused();
      // Tests never touch the machine's clipboard: they read what would have been copied.
      if (__ECHO_TEST_HOOK__ && test.ECHO_DESKTOP_HIDDEN) (globalThis as TestClipboard).echoTestClipboard = text;
      else clipboard.writeText(text);
      return { ok: true, value: null };
    }
    case 'dialog.openInvitation': {
      if (!window) return refused();
      // macOS chooses the folder or the file in it; elsewhere a dialog is one or the other.
      const chosen = await dialog.showOpenDialog(window, {
        title: 'Choose your ECHO invitation', message: 'Choose the invitation folder your organization owner sent you.',
        properties: process.platform === 'darwin' ? ['openFile', 'openDirectory'] : ['openFile'],
        filters: [{ name: 'ECHO invitation', extensions: ['json'] }],
      });
      if (chosen.canceled || chosen.filePaths.length !== 1) return { ok: true, value: null };
      const vetted = vetInvitation(chosen.filePaths[0]!);
      return vetted ? { ok: true, value: vetted } : refused('unsupported_invitation');
    }
    case 'dialog.saveDocument': {
      const { name } = params as MainMethods['dialog.saveDocument']['params'];
      // The document's own file name, as a suggestion: never a path.
      if (!window || typeof name !== 'string' || name === '' || name.length > 255 || /[\\/\p{Cc}]/u.test(name) || name === '.' || name === '..') {
        return refused();
      }
      const chosen = await dialog.showSaveDialog(window, { defaultPath: name, properties: ['createDirectory', 'showOverwriteConfirmation'] });
      if (chosen.canceled || !chosen.filePath) return { ok: true, value: null };
      // The client never replaces a file: an existing one needs a new name.
      if (!isAbsolute(chosen.filePath) || existsSync(chosen.filePath)) return refused('file_exists');
      return { ok: true, value: issueHandle(chosen.filePath, 'save') };
    }
    case 'app.setUnresolved': {
      const { unresolved: open, file, change } = params as MainMethods['app.setUnresolved']['params'];
      unresolved = open === true ? (file === true ? 'file' : change === true ? 'change' : 'note') : null;
      return { ok: true, value: null };
    }
    case 'app.retryHost':
      if (hostGaveUp && !host) { hostGaveUp = false; exits = []; startHost(true); }
      return { ok: true, value: null };
    case 'menu.account': {
      const { x, y } = params as MainMethods['menu.account']['params'];
      const inside = (value: unknown) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10_000;
      if (!window || !inside(x) || !inside(y)) return refused();
      popupAccountMenu(x, y);
      return { ok: true, value: null };
    }
    case 'update.status':
      return { ok: true, value: updateState };
    case 'update.install': {
      const { release } = params as MainMethods['update.install']['params'];
      const refusal = installRefusal(updateState, release, unresolved !== null);
      if (refusal) return { ok: false, failure: refusal };
      if (__ECHO_TEST_HOOK__) {
        // Test builds never update or quit: they read what would have been installed.
        ((globalThis as TestUpdates).echoTestUpdateInstalls ??= []).push(release);
        setUpdate({ state: 'installing', release });
      } else {
        void updater?.install(release);
      }
      return { ok: true, value: null };
    }
    case 'notice.show': {
      const notice = noticeOf(params);
      if (!notice) return refused();
      showNotice(notice);
      return { ok: true, value: null };
    }
    case 'log.changes': {
      // Codes only: area names from the contract, never a digest or an id.
      const line = changesLogLine(params);
      if (!line) return refused();
      log(line);
      return { ok: true, value: null };
    }
  }
  return refused();
}

ipcMain.handle('rpc', async (event, request: unknown): Promise<Result<unknown>> => {
  const started = Date.now();
  const result = await broker(event, request);
  // Only names from the allowlists reach the log; anything else the page sent is '?'.
  const named = (request as { method?: unknown })?.method;
  const method = typeof named === 'string' && (hostMethods.has(named) || mainMethods.has(named)) ? named : '?';
  if (result.ok && STATUS_METHODS.has(method)) accountChanged(result.value as AppStatus);
  const requestId = (request as { params?: { request_id?: unknown } })?.params?.request_id;
  // A log line the page asked for is its own record: the call that wrote it adds nothing.
  if (method === 'log.changes') return result;
  // A runs call names its operation ("runs.items rows"), so a slow live read can be told from a quick rows one.
  log(`${rpcLogName(method, (request as { params?: unknown })?.params)} ${result.ok ? 'ok' : result.failure.code}` +
    `${typeof requestId === 'string' && /^[0-9a-f-]{36}$/.test(requestId) ? ` ${requestId}` : ''} ${Date.now() - started}ms`);
  return documentReviews && result.ok && STATUS_METHODS.has(method)
    ? { ok: true, value: { ...(result.value as AppStatus), document_reviews: true } }
    : result;
});

// A dropped file's path comes only from the preload, which reads it off a real
// File the person dropped; the page's rpc can never name a path.
ipcMain.handle('drop', (event, path: unknown): Result<FileHandle> => {
  if (!trustedSender(event)) return refused('forbidden');
  const vetted = typeof path === 'string' ? vetDocument(path) : null;
  log(`drop ${vetted ? 'ok' : 'unsupported_file'}`);
  // Dropped from Finder with another app in front: ECHO comes forward with Capture, ready for ⌘↩.
  if (window && !window.isFocused() && !test.ECHO_DESKTOP_HIDDEN) show();
  return vetted ? { ok: true, value: vetted } : refused('unsupported_file');
});

async function broker(event: IpcMainInvokeEvent, request: unknown): Promise<Result<unknown>> {
  if (!trustedSender(event)) return refused('forbidden');
  if (request === null || typeof request !== 'object') return refused();
  const { method, params } = request as { method?: unknown; params?: unknown };
  if (typeof method !== 'string') return refused();
  const value = params ?? {};
  // Plain JSON data only, by its UTF-8 bytes: JSON.stringify writes a Map or a buffer as `{}`.
  if (typeof value !== 'object' || value === null || plainJsonBytes(value, paramsLimit(method)) === null) return refused();
  if (mainMethods.has(method)) return mainMethod(method as keyof MainMethods, value as never);
  if (!hostMethods.has(method) || method === 'capture.submit' || method === 'native.exchange') return refused(); // Only the recorder supplies its private file.
  if (method === 'documents.review' && !documentReviews) return refused('unavailable');
  if (method === 'documents.upload') {
    const { file_handle: fileHandle, ...rest } = value as { file_handle?: unknown };
    const file = resolveHandle(fileHandle, 'document');
    if (!file) return refused('unsupported_file');
    return callHost(method, { ...rest, file });
  }
  if (method === 'documents.save') {
    const { save_handle: saveHandle, ...rest } = value as { save_handle?: unknown };
    const out = resolveHandle(saveHandle, 'save');
    if (!out) return refused();
    handles.delete(saveHandle as string); // one save per choice
    return callHost(method, { ...rest, out });
  }
  if (method === 'signin.invitation') {
    const handle = (value as { invitation_handle?: unknown }).invitation_handle;
    const invitation = resolveHandle(handle, 'invitation');
    if (!invitation) return refused('unsupported_invitation');
    handles.delete(handle as string); // one sign-in per choice
    return whileSigningIn(() => callHost(method, { invitation }));
  }
  if (method === 'signin.begin') return whileSigningIn(() => callHost(method, value));
  if (method === 'employees.invite' || method === 'employees.reissue') return saveInvitation(method, value);
  return callHost(method as HostMethodName, value);
}

/**
 * Invite or Reissue: main makes the private folder where the owner chose, and
 * the client writes the invitation in it. The handle then shows it in Finder.
 */
async function saveInvitation(method: 'employees.invite' | 'employees.reissue', value: object): Promise<Result<unknown>> {
  const { invitation_handle: handle, ...rest } = value as { invitation_handle?: unknown };
  const folder = resolveHandle(handle, 'invitation-out');
  if (!folder) return refused();
  handles.delete(handle as string); // one invitation per choice
  let out: string;
  try {
    // Only this user can open it: the client writes only into a 0700 folder.
    mkdirSync(folder, { mode: 0o700 });
    chmodSync(folder, 0o700);
    out = join(realpathSync(folder), INVITATION_FILE);
  } catch (error) {
    return refused((error as NodeJS.ErrnoException).code === 'EEXIST' ? 'file_exists' : 'invitation_output_invalid');
  }
  const result = await callHost(method, { ...rest, out });
  if (!result.ok && result.failure.mutation_outcome === 'not_submitted') {
    try { rmdirSync(folder); } catch { /* not empty, or already gone */ }
    return result;
  }
  handles.set(handle as string, { path: out, kind: 'invitation-saved', expires: Date.now() + 60 * 60_000 });
  return result;
}

async function whileSigningIn(run: () => Promise<Result<unknown>>): Promise<Result<unknown>> {
  signingIn += 1;
  updateTray();
  try {
    return await run();
  } finally {
    signingIn -= 1;
    updateTray();
  }
}

function send<N extends EventName>(name: N, payload: Events[N]): void {
  window?.webContents.send('event', { name, payload });
}

/**
 * Where the window stands: on screen (shown, not minimized, and on macOS not
 * covered by other windows or on another Space, which macOS reports as hidden
 * and shown), and in front (ECHO the active app on macOS; elsewhere, one of its
 * windows focused). The page covers what it shows while ECHO is not in front,
 * holds its screen reads while the window cannot be seen, and reads again when
 * it comes back: on screen and in front again. Main works it out on every
 * native event and tells the page only when it changes; desktop.log records
 * each change as a code. Test builds never follow the machine: their window is
 * on screen and in front until a test hook says otherwise.
 */
let testState: Events['window.state'] = { onScreen: true, front: true };
/** What the page was last told. It starts as the page assumes: a test window on screen and in front, a real one not yet shown. */
let windowState: Events['window.state'] = test.ECHO_DESKTOP_HIDDEN ? testState : { onScreen: false, front: true };
/** The window's own show and hide events, which on macOS also follow it being covered and uncovered. */
let shownOnScreen = false;
let active = true;

function nativeState(): Events['window.state'] {
  const onScreen = window !== null && !window.isDestroyed() && shownOnScreen && window.isVisible() && !window.isMinimized();
  const front = process.platform === 'darwin' ? active : BrowserWindow.getFocusedWindow() !== null;
  return { onScreen, front };
}

function updateWindowState(next: Events['window.state'] = test.ECHO_DESKTOP_HIDDEN ? testState : nativeState()): void {
  const was = windowState;
  if (next.onScreen === was.onScreen && next.front === was.front) return;
  windowState = next;
  if (next.front !== was.front) log(next.front ? 'lifecycle resume' : 'lifecycle conceal');
  if (next.onScreen && !was.onScreen) log('lifecycle shown');
  send('window.state', next);
}

function windowShown(): void { shownOnScreen = true; updateWindowState(); }
function windowHidden(): void { shownOnScreen = false; updateWindowState(); }
function windowMoved(): void { updateWindowState(); }
function windowBlurred(): void { setTimeout(() => updateWindowState(), 150); }
function appActive(): void { active = true; updateWindowState(); }
function appInactive(): void { active = false; updateWindowState(); }
function wokeApp(): void { log('lifecycle wake'); updateWindowState(); send('system.woke', {}); }

/**
 * Test builds: the window as a hook puts it. Shown, it comes back as from the tray: off screen, then on screen; another app
 * still in front keeps it covered until echo-test:resume.
 */
function testWindow(next: Partial<Events['window.state']>): void {
  testState = { ...testState, ...next };
  updateWindowState();
}
function testShown(): void {
  testWindow({ onScreen: false });
  testWindow({ onScreen: true });
}

function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    width: 900, height: 680, minWidth: 800, minHeight: 560, show: false,
    title: 'ECHO', backgroundColor: frameColor(),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(BUILD, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, spellcheck: true, backgroundThrottling: false, devTools: __ECHO_TEST_HOOK__,
    },
  });
  created.webContents.on('will-navigate', event => event.preventDefault());
  created.webContents.on('render-process-gone', (_event, details) => {
    log(`renderer gone ${details.reason}`);
    if (!quitting && !created.isDestroyed()) void created.loadURL(`${ORIGIN}/index.html`);
  });
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.on('close', event => {
    if (!quitting) { event.preventDefault(); hideWindow(created); }
  });
  // Quitting closes the window before macOS stops reporting app events.
  created.on('closed', () => { if (window === created) window = null; });
  // Hidden tests drive the window's state with hooks: a hidden test window never follows the machine.
  if (!test.ECHO_DESKTOP_HIDDEN) {
    created.on('show', windowShown);
    created.on('hide', windowHidden);
    created.on('minimize', windowMoved);
    created.on('restore', windowMoved);
    created.on('focus', windowMoved);
    created.on('blur', windowBlurred);
  }
  void created.loadURL(`${ORIGIN}/index.html`);
  return created;
}

function show(): void {
  if (!window) return;
  window.show();
  window.focus();
  if (process.platform === 'darwin') app.focus({ steal: true });
}

function toggle(): void {
  if (window?.isVisible() && window.isFocused()) hideWindow(window);
  else show();
}

/** The window comes forward. Tests never put a window on screen or take focus from other apps: the page hears what show() tells it. */
function bringForward(): void {
  if (test.ECHO_DESKTOP_HIDDEN) testShown(); else show();
}

function capture(): void {
  // The page stays loaded while hidden: ask it to open Capture, then bring it forward.
  send('capture.open', {});
  bringForward();
}

function openOrganization(): void {
  send('organization.open', {});
  bringForward();
}

// ---- notifications (desktop refresh and notifications v1, N6) -------------------

/** Notifications on screen, held so a click still reaches its handler; the oldest are let go past 20. */
const notices = new Set<Notification>();
interface TestNotices { echoTestNotices?: { title: string; body: string; target: Notice['target']; click: () => void }[] }

/**
 * One system notification titled ECHO. A click brings the window forward and
 * the page opens its target: a follow-up's page, Follow-ups, or a project.
 * Where the system has none, nothing shows.
 */
function showNotice({ text, target }: Notice): void {
  const open = () => {
    send('notice.open', { target });
    bringForward();
  };
  // Tests never put a notification on the machine: they read and click what would have shown.
  if (__ECHO_TEST_HOOK__ && test.ECHO_DESKTOP_HIDDEN) {
    ((globalThis as TestNotices).echoTestNotices ??= []).push({ title: 'ECHO', body: text, target, click: open });
    return;
  }
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title: 'ECHO', body: text });
  notice.on('click', () => { notices.delete(notice); open(); });
  notice.on('close', () => { notices.delete(notice); });
  notices.add(notice);
  for (const old of notices) { if (notices.size <= 20) break; notices.delete(old); }
  notice.show();
}

function trayImage(): Electron.NativeImage {
  const image = nativeImage.createFromPath(join(BUILD, process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'));
  if (process.platform === 'darwin') image.setTemplateImage(true);
  return image;
}

/** Test builds: a test cannot click a native menu, so it reads and clicks these. */
interface TestMenus { echoTestAccountMenu?: Electron.Menu; echoTestTrayMenu?: Electron.Menu }
interface TestClipboard { echoTestClipboard?: string }
interface TestShown { echoTestShown?: string }

interface TestUpdates { echoTestUpdateInstalls?: string[] }

/** The window does the work: it confirms what cannot be undone, and asks the host. */
function accountCommand(command: AccountCommand, fromTray: boolean): void {
  send('account.command', { command });
  if (fromTray) show();
}

function accountItems(fromTray: boolean): MenuItemConstructorOptions[] {
  const run = (command: AccountCommand) => () => accountCommand(command, fromTray);
  if (signingIn > 0) return [{ label: 'Finish signing in in your browser.', enabled: false }];
  const account = accountStatus?.account ?? null;
  if (account) {
    return [
      { label: `Signed in as ${account.display_name} · ${account.role}`, enabled: false },
      { label: `Organization: ${account.authority}`, enabled: false },
      // Releases share a version: the build tells them apart, as the tray's Build line does.
      { label: versionLine(accountStatus!.client_version, BUILD_INFO), enabled: false },
      { type: 'separator' },
      { label: 'Switch account…', click: run('switch') },
      { label: 'Sign out…', click: run('signout') },
      { label: 'Connected tools…', click: run('tools') },
    ];
  }
  // Signing in is offered only once the host has said no one is signed in.
  if (!accountStatus) return [{ label: 'Account status unavailable', enabled: false }];
  return [
    { label: 'Not signed in', enabled: false },
    { type: 'separator' },
    { label: 'Sign in with Google…', click: run('signin') },
    { label: 'Open invitation…', click: run('invitation') },
  ];
}

function popupAccountMenu(x: number, y: number): void {
  const menu = Menu.buildFromTemplate(accountItems(false));
  if (__ECHO_TEST_HOOK__ && test.ECHO_DESKTOP_HIDDEN) { (globalThis as TestMenus).echoTestAccountMenu = menu; return; }
  menu.popup({ window: window!, x, y });
}

let recorder: MeetingCapture | null = null;
let detection: NodeJS.Timeout | undefined;
let quitAfterMeeting = false;
let meetingPanel: MeetingPanel | null = null;
function setupMeetingCapture(): void {
  const fixture = __ECHO_TEST_HOOK__ && test.ECHO_DESKTOP_HIDDEN && test.ECHO_DESKTOP_TEST_MEETING === '1';
  if (!fixture && (process.platform !== 'darwin' || Number.parseInt(process.getSystemVersion(), 10) < 26 || test.ECHO_DESKTOP_HIDDEN)) return;
  const account = () => accountStatus?.account ?? null;
  recorder = new MeetingCapture({
    binary: fixture ? join(test.ECHO_HOME!, 'meeting-helper') : join(app.isPackaged ? process.resourcesPath : BUILD, 'echo-meeting-capture'),
    directory: join(app.getPath('userData'), 'pending-meetings'),
    account, changed() {
      meetingPanel?.update();
      updateTray();
      if (quitAfterMeeting) setImmediate(() => { if (recorder?.state === 'idle') { quitAfterMeeting = false; app.quit(); } });
    },
    callChanged: app => meetingPanel?.callChanged(app),
    message: (title, detail, contextId) => { if (!quitAfterMeeting) meetingPanel?.finished(title, detail, contextId); },
    submit: async (expect, file) => {
      const result = await callHost('capture.submit', { expect, file });
      log(`capture.submit ${result.ok ? 'ok' : result.failure.code}`);
      return result.ok ? { ok: true, value: validatePersonMeetingResultV2('submit', result.value) } : result;
    },
  });
  meetingPanel = new MeetingPanel(recorder, account, BUILD, Boolean(fixture), (expect, contextId, draft) => {
    bringForward(); send('meeting.open', { expect, contextId, draft });
  });
  if (__ECHO_TEST_HOOK__ && fixture) {
    (app as unknown as NodeJS.EventEmitter).on('echo-test:detect-meeting', () => recorder?.detect());
  } else {
    detection = setInterval(() => recorder?.detect(), 10_000);
    powerMonitor.on('suspend', () => recorder?.stop());
  }
}
let trayShown = '';
let pendingTranscriptOwner: Expect | null = null;
function localReview(params: MainMethods['source.reviewFolder']['params']) {
  return reviewFolder(params, {
    enabled: documentReviews, port: process.env.DRIFT_PORT,
    allowed: async expect => {
      const result = await callHost('account.integrations', { expect });
      return result.ok && (result.value as HostMethods['account.integrations']['result']).enabled.includes('adms');
    },
    account: () => accountStatus?.signed_in && signingIn === 0 ? accountStatus.account : null,
    callHost,
  });
}

// An opted-in Mac makes only outbound connections. The renderer cannot claim
// Field jobs or publish results. A lost approval response is never resubmitted.
const worker = randomUUID();
let checkingField = false;
async function checkField() {
  const account = accountStatus?.account;
  if (!account || checkingField || signingIn || !documentReviews) return;
  const expect = { authority: account.authority, membership_id: account.membership_id };
  checkingField = true;
  try {
    const polled = await callHost('native.exchange', { expect, request: { op: 'poll', worker } });
    if (!polled.ok) return;
    const reply = polled.value as HostMethods['native.exchange']['result'];
    if (reply.status !== 'work' || !reply.job) return;
    const { request_id, context_id, command } = reply.job;
    const result = await localReview({ expect, context_id, command });
    const view = result.ok ? result.value : { kind: 'message', title: 'Check the review',
      detail: 'The Mac could not confirm the outcome. Check the saved result before trying again.' };
    await callHost('native.exchange', { expect, request: { op: 'complete', worker, request_id, view } });
  } finally { checkingField = false; }
}
if (documentReviews && process.env.ECHO_FIELD_REVIEWS === '1') {
  setInterval(() => { void checkField().catch(() => undefined); }, 3000).unref();
}

function accountChanged(next: AppStatus): void {
  const prior = accountStatus?.account;
  if (prior && (!next.account || prior.authority !== next.account.authority || prior.membership_id !== next.account.membership_id)) {
    meetingPanel?.close();
    recorder?.resetDetection();
    recorder?.stop();
  }
  accountStatus = next;
  updateTray();
}

function updateTray(): void {
  tray ??= new Tray(trayImage());
  // Rebuilt only when what it shows changes: status is read every time the window comes forward.
  const pendingOwner = recorder?.pending ? accountStatus?.account ?? null : null;
  const shown = JSON.stringify([accountStatus, signingIn > 0, shortcutProblems, recorder?.state, !!pendingOwner]);
  if (shown === trayShown) return;
  trayShown = shown;
  // Offer a recovered transcript once. A normal End already has its own panel and submission in flight.
  if (pendingOwner && !sameExpect(pendingTranscriptOwner, pendingOwner) && recorder?.state === 'idle') meetingPanel?.open();
  pendingTranscriptOwner = pendingOwner;
  const recording = recorder?.state === 'recording';
  if (process.platform === 'darwin') tray.setTitle(recording ? 'REC' : '');
  tray.setToolTip(recording ? 'ECHO is transcribing' : 'ECHO');
  const menu = Menu.buildFromTemplate([
    { label: 'Open ECHO', accelerator: 'CommandOrControl+E', click: show },
    { label: 'Capture', accelerator: 'CommandOrControl+Shift+E', click: capture },
    ...(recorder && accountStatus?.signed_in ? [{
      label: recorder.state !== 'idle' ? 'Show meeting controls' : recorder.pending ? 'Saved meeting transcript…' : 'Start meeting…',
      click: () => meetingPanel?.open(),
    }] : []),
    ...(recorder?.state === 'idle' && recorder.pending ? [{ label: 'Discard saved meeting transcript…', click: async () => {
      const account = accountStatus?.account;
      if (account && (await dialog.showMessageBox({ message: 'Delete the saved transcript from this Mac?',
        buttons: ['Cancel', 'Delete transcript'], defaultId: 0, cancelId: 0 })).response === 1) { recorder?.discard(account); meetingPanel?.close(); }
    } }] : []),
    ...shortcutProblems.map(problem => ({ label: problem, enabled: false })),
    { label: 'Account', submenu: accountItems(true) },
    ...(accountStatus?.account?.role === 'owner'
      ? [{ label: 'Organization', submenu: [{ label: 'People & invites…', click: openOrganization }] }] : []),
    { type: 'separator' },
    ...(BUILD_INFO ? [{ label: `Build ${BUILD_INFO.source_sha.slice(0, 7)}${BUILD_INFO.dirty ? ' (modified)' : ''}`, enabled: false }] : []),
    { label: 'Quit ECHO', accelerator: 'CommandOrControl+Q', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  if (__ECHO_TEST_HOOK__) (globalThis as TestMenus).echoTestTrayMenu = menu;
}

function registerShortcuts(): void {
  for (const [accelerator, label, run] of [
    ['CommandOrControl+E', process.platform === 'darwin' ? '⌘E' : 'Ctrl+E', toggle],
    ['CommandOrControl+Shift+E', process.platform === 'darwin' ? '⌘⇧E' : 'Ctrl+Shift+E', capture],
  ] as const) {
    if (!globalShortcut.register(accelerator, run) || !globalShortcut.isRegistered(accelerator)) {
      shortcutProblems.push(`${label} is used by another app`);
    }
  }
}

/** macOS needs an Edit menu for copy, paste and undo, even with no menu bar. */
function applicationMenu(): void {
  if (process.platform !== 'darwin') { Menu.setApplicationMenu(null); return; }
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
}

// ---- updates from the signed client feed (ADR-0035) -------------------------

let updateState: UpdateState = { state: 'none' };
let updater: Updater | null = null;

function setUpdate(next: UpdateState): void {
  updateState = next;
  send('update.changed', next);
}

/** Packaged release builds only: the updater comes from the release-bound client, as the host's code does. */
async function startUpdates(): Promise<void> {
  const setup = updaterSetup({
    packaged: app.isPackaged, smoke, test_build: __ECHO_TEST_HOOK__, platform: process.platform, arch: process.arch,
    exec_path: process.execPath, resources_path: process.resourcesPath, app_data: app.getPath('appData'),
  });
  if ('off' in setup) return log(`update off ${setup.off}`);
  try {
    const client = await import(pathToFileURL(join(dirname(clientEntry), 'client-update.js')).href) as ClientUpdateModule;
    updater = startUpdater({
      ...setup, client, pid: process.pid, fetch, state: () => updateState, set: setUpdate, held: () => unresolved !== null,
      quit: () => app.quit(), relaunch: () => app.relaunch(), log,
    });
  } catch (error) {
    log(`update off ${updateCode(error)}`);
    setUpdate({ state: 'off' });
  }
}

app.on('second-instance', show);
app.on('activate', bringForward);

// Tests drive these with echo-test:conceal and echo-test:resume: a hidden test
// window never follows which app the machine has in front.
if (!test.ECHO_DESKTOP_HIDDEN) {
  app.on('did-resign-active', appInactive);
  app.on('did-become-active', appActive);
}
/** The wait for a refresh to finish, while it runs: another Quit joins it. */
let draining: Promise<void> | null = null;
let drained = false;
app.on('before-quit', event => {
  if (recorder && ['starting', 'recording', 'finishing'].includes(recorder.state)) {
    event.preventDefault();
    quitAfterMeeting = true;
    recorder.stop();
    return;
  }
  // Wait here, while the window is open: once it closes the app must exit at
  // once, or a late macOS notice to the closed window throws, and Electron's
  // error box can hold the quit open for good.
  if (draining) { event.preventDefault(); return; }
  if (host && !drained) {
    event.preventDefault();
    const cap = new Promise(resolveCap => setTimeout(resolveCap, 5_000));
    draining = Promise.race([callHost('host.drain', {}), cap]).then(() => {
      draining = null;
      drained = true;
      app.quit();
    });
    return;
  }
  // Asked after the wait: the page stays usable during it and may start a save.
  if (unresolved && !quitting) {
    const choice = dialog.showMessageBoxSync({
      type: 'warning', message: unresolved === 'change' ? 'A project change may not have finished.' : `A ${unresolved} may not have been sent.`,
      detail: 'Check or retry it before quitting, or quit anyway.', buttons: ['Quit Anyway', 'Cancel'], defaultId: 1, cancelId: 1,
    });
    if (choice !== 0) {
      // ECHO stays open: a later Quit waits again, from the start.
      event.preventDefault();
      drained = false;
      // A Restart click's relaunch goes with the quit it asked for.
      updater?.quitCancelled();
      show();
      return;
    }
  }
  quitting = true;
});
// Nothing cancels the quit from here: a Restart click relaunches now, never a later quit.
app.on('will-quit', () => { clearInterval(detection); meetingPanel?.close(); globalShortcut.unregisterAll(); host?.kill(); updater?.willQuit(); });
app.on('window-all-closed', () => { /* stays in the tray */ });

if (__ECHO_TEST_HOOK__) {
  // Playwright cannot press a global shortcut; it emits these instead.
  (app as unknown as NodeJS.EventEmitter).on('echo-test:capture', capture);
  (app as unknown as NodeJS.EventEmitter).on('echo-test:conceal', () => testWindow({ front: false }));
  (app as unknown as NodeJS.EventEmitter).on('echo-test:resume', () => testWindow({ front: true }));
  (app as unknown as NodeJS.EventEmitter).on('echo-test:kill-host', () => { host?.kill(); });
  // What show() tells the page, without putting a window on the test machine's screen; and what hiding it and waking say.
  (app as unknown as NodeJS.EventEmitter).on('echo-test:shown', testShown);
  (app as unknown as NodeJS.EventEmitter).on('echo-test:hidden', () => testWindow({ onScreen: false }));
  (app as unknown as NodeJS.EventEmitter).on('echo-test:wake', wokeApp);
  // The updater never runs in test builds: tests set the row it would show.
  (app as unknown as NodeJS.EventEmitter).on('echo-test:update', (state: UpdateState) => setUpdate(state));
}

/**
 * `--smoke`: prove a packaged build is sound without showing anything. The
 * renderer is locked down, the test hook is absent, concealment follows the
 * system's app focus, the host starts and the person client reports its
 * build identity.
 */
async function runSmoke(): Promise<void> {
  const checks: Record<string, boolean> = {};
  // Load the real page hidden and look from inside it: no Node, only the bridge.
  const probe = createWindow();
  await new Promise<void>(resolveLoad => probe.webContents.once('did-finish-load', () => resolveLoad()));
  const inside = await probe.webContents.executeJavaScript(
    '({ node: typeof require !== "undefined" || typeof process !== "undefined", bridge: typeof window.echo === "object" })',
  ) as { node: boolean; bridge: boolean };
  checks.renderer_has_no_node = !inside.node;
  checks.bridge_present = inside.bridge;
  checks.test_hook_absent = !__ECHO_TEST_HOOK__;
  // ECHO's own handlers, not a count: Electron adds window focus listeners of its own. Coming back (app focus on macOS, the
  // window's focus elsewhere), the window hidden and restored, and the machine waking each reach the page.
  checks.lifecycle_wired = (process.platform !== 'darwin'
    || (app.listeners('did-resign-active').includes(appInactive) && app.listeners('did-become-active').includes(appActive))) &&
    probe.listeners('show').includes(windowShown) && probe.listeners('hide').includes(windowHidden) &&
    probe.listeners('minimize').includes(windowMoved) && probe.listeners('restore').includes(windowMoved) &&
    probe.listeners('focus').includes(windowMoved) && probe.listeners('blur').includes(windowBlurred) &&
    powerMonitor.listeners('resume').includes(wokeApp);
  quitting = true;
  probe.destroy();
  startHost();
  const status = await callHost('app.status', {});
  checks.host_started = status.ok || status.failure.code !== 'host_restarted';
  checks.client_identity = status.ok && typeof (status.value as { client_version?: unknown }).client_version === 'string';
  const passed = Object.values(checks).every(Boolean);
  process.stdout.write(`${JSON.stringify({ smoke: passed ? 'passed' : 'failed', checks, build: BUILD_INFO })}\n`);
  host?.kill();
  try { rmSync(smokeRoot!, { recursive: true, force: true }); } catch { /* temporary */ }
  app.exit(passed ? 0 : 1);
}

void app.whenReady().then(() => {
  if (process.platform === 'darwin') app.dock?.hide();
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  protocol.handle('app', async request => {
    const url = new URL(request.url);
    const target = resolve(RENDERER_ROOT, `.${decodeURIComponent(url.pathname)}`);
    if (url.host !== 'echo' || !target.startsWith(`${RENDERER_ROOT}${sep}`) ||
        !RENDERER_EXTENSIONS.includes(extname(target))) {
      return new Response('Not found', { status: 404 });
    }
    const file = await net.fetch(pathToFileURL(target).href);
    const headers = new Headers(file.headers);
    headers.set('content-security-policy', CSP);
    return new Response(file.body, { status: file.status, headers });
  });
  applicationMenu();
  powerMonitor.on('resume', wokeApp);
  if (smoke) return void runSmoke();
  startHost();
  window = createWindow();
  window.once('ready-to-show', () => { if (!test.ECHO_DESKTOP_HIDDEN) show(); });
  // The page follows the appearance by itself (prefers-color-scheme); the window behind it is told.
  nativeTheme.on('updated', () => { if (window && !window.isDestroyed()) window.setBackgroundColor(frameColor()); });
  // Tests never take the person's own keys.
  if (!test.ECHO_DESKTOP_HIDDEN) registerShortcuts();
  setupMeetingCapture();
  updateTray();
  log('started');
  // Dev and test builds never update; smoke returned above.
  if (!__ECHO_TEST_HOOK__) void startUpdates();
});
