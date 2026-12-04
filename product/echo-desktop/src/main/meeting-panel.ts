import { BrowserWindow, ipcMain, nativeTheme, screen } from 'electron';
import { join } from 'node:path';
import { sameExpect, type Expect } from '../shared/protocol.js';
import type { MeetingCapture } from './meeting-capture.js';

export interface MeetingPanelView {
  state: MeetingCapture['state'] | 'result';
  app: string | null;
  startedAt: number | null;
  compact: boolean;
  callEnded: boolean;
  pending: boolean;
  result: { title: string; detail: string; contextId?: string } | null;
}

const page = 'app://echo/meeting.html';

/** An independent panel can appear over a full-screen call while its app keeps keyboard focus. */
export class MeetingPanel {
  private window: BrowserWindow | null = null;
  private owner: Expect | null = null;
  private app: string | null = null;
  private compact = false;
  private callEnded = false;
  private result: MeetingPanelView['result'] = null;
  private detected = false;
  private ready = false;

  constructor(private readonly recorder: MeetingCapture, private readonly account: () => Expect | null,
    private readonly build: string, private readonly hidden: boolean,
    private readonly openSummary: (owner: Expect, contextId: string, draft: boolean) => void) {
    ipcMain.on('meeting-control', (event, action: unknown) => {
      const contents = this.window?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame || contents.getURL() !== page ||
          !sameExpect(this.owner, this.account())) return;
      if (action === 'ready') { this.ready = true; this.update(); return; }
      const state = this.recorder.state;
      if (action === 'start' && state === 'idle' && !this.result && !this.recorder.pending) this.recorder.start();
      if (action === 'end' && state === 'recording') this.recorder.stop();
      if (action === 'cancel' && state === 'starting') { this.recorder.stop(); this.close(); }
      if (action === 'dismiss' && (state === 'idle' || state === 'sending')) this.close();
      if ((action === 'draft' || action === 'open') && state === 'idle' && this.owner && this.result?.contextId) {
        this.openSummary(this.owner, this.result.contextId, action === 'draft');
        this.close();
      }
      if (action === 'retry' && state === 'idle' && this.recorder.pending) { this.result = null; void this.recorder.retry(); }
      if ((action === 'collapse' || action === 'expand') && state === 'recording') {
        this.compact = action === 'collapse';
        this.update();
      }
    });
  }

  callChanged(app: string | null): void {
    if (this.recorder.state === 'recording' || this.recorder.state === 'starting') {
      // A manual room meeting has no calling app. Only suggest ending after observing a call.
      if (!this.app && app) this.app = app;
      this.callEnded = !!this.app && !app;
      if (this.callEnded) this.compact = false;
      this.update();
    } else if (this.recorder.state === 'idle' && !this.recorder.pending) {
      if (app) this.open(app);
      else if (this.detected && !this.result) this.close();
    }
  }

  open(app: string | null = null): void {
    const account = this.account();
    if (!account) return;
    if (this.recorder.state === 'idle') {
      this.app = app ?? this.recorder.callingApp;
      this.detected = app !== null;
      this.result = this.recorder.pending ? { title: 'Transcript saved', detail: 'Send the saved transcript to create your private meeting summary.' } : null;
      this.callEnded = false;
    }
    this.compact = false;
    this.owner = account;
    if (!this.window) {
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const width = 320, height = 192;
      this.ready = false;
      const win = new BrowserWindow({
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#131417' : '#FBFBFA',
        x: workArea.x + workArea.width - width - 14, y: workArea.y + 14,
        width, height, show: false, frame: false, roundedCorners: true, resizable: false, minimizable: false,
        maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, acceptFirstMouse: true,
        title: 'ECHO meeting controls', ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
        webPreferences: { preload: join(this.build, 'meeting-panel.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: __ECHO_TEST_HOOK__ },
      });
      this.window = win;
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', event => event.preventDefault());
      win.once('ready-to-show', () => { if (!this.hidden && this.window === win) win.showInactive(); });
      win.once('closed', () => { if (this.window === win) this.window = null; });
      void win.loadURL(page);
    }
    this.update();
  }

  finished(title: string, detail: string, contextId?: string): void {
    if (!this.window || !sameExpect(this.owner, this.account())) return;
    this.result = { title, detail, ...(contextId ? { contextId } : {}) };
    this.compact = false;
    this.update();
  }

  update(): void {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const { state, pending, startedAt } = this.recorder;
    const result = this.result;
    const compact = this.compact && state === 'recording' && !result;
    const view: MeetingPanelView = { state: result && state === 'idle' ? 'result' : state, app: this.app, pending,
      startedAt, compact, callEnded: this.callEnded, result };
    const width = compact ? 72 : result?.contextId ? 360 : 320;
    const height = compact ? 70 : result?.contextId ? 340 : view.state === 'recording' && !this.callEnded ? 144 : 192;
    const bounds = win.getBounds();
    if (bounds.width !== width || bounds.height !== height) {
      const area = screen.getDisplayMatching(bounds).workArea;
      win.setBounds({ x: Math.max(area.x, Math.min(bounds.x + bounds.width, area.x + area.width) - width),
        y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)), width, height });
    }
    if (this.ready) win.webContents.send('meeting-view', view);
  }

  close(): void {
    this.window?.destroy();
    this.window = null;
    this.owner = null;
    this.result = null;
    this.compact = false;
  }
}
