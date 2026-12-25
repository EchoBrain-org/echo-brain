export interface HidableWindow {
  isFullScreen(): boolean;
  isDestroyed(): boolean;
  setFullScreen(flag: boolean): void;
  hide(): void;
  once(event: 'leave-full-screen', listener: () => void): unknown;
}

const leaving = new WeakSet<HidableWindow>();

// macOS keeps a full-screen window in a Space of its own. Hidden there, it leaves that Space black, with nothing in it
// to close or quit, so the window leaves full screen first.
export function hideWindow(window: HidableWindow): void {
  if (!window.isFullScreen()) { window.hide(); return; }
  if (leaving.has(window)) return;
  leaving.add(window);
  window.once('leave-full-screen', () => {
    leaving.delete(window);
    if (!window.isDestroyed()) window.hide();
  });
  window.setFullScreen(false);
}
