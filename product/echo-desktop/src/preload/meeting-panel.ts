import { ipcRenderer } from 'electron';
import type { MeetingPanelView } from '../main/meeting-panel.js';

// This sandboxed window has no application RPC bridge. Only its visible meeting controls send actions.
window.addEventListener('DOMContentLoaded', () => {
  const element = (id: string) => document.getElementById(id)!;
  const card = element('card'), primary = element('primary'), corner = element('corner'), indicator = element('indicator');
  let startedAt: number | null = null;
  function clock() {
    const seconds = Math.max(0, Math.floor((Date.now() - (startedAt ?? Date.now())) / 1000));
    const text = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    element('time').textContent = element('small-time').textContent = text;
  }
  function button(node: HTMLElement, action: string, label: string, glyph = label) {
    node.hidden = !action;
    node.dataset.action = action;
    node.textContent = glyph;
    node.setAttribute('aria-label', label);
    node.title = label;
  }
  for (const node of [corner, primary, element('open')]) node.addEventListener('click', () => {
    if (node.dataset.action) ipcRenderer.send('meeting-control', node.dataset.action);
  });
  indicator.addEventListener('click', () => ipcRenderer.send('meeting-control', 'expand'));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !card.hidden && !corner.hidden) corner.click();
  });
  ipcRenderer.on('meeting-view', (_event, view: MeetingPanelView) => {
    startedAt = view.startedAt;
    clock();
    card.hidden = view.compact;
    indicator.hidden = !view.compact;
    element('source').textContent = view.app ?? '';
    element('time').hidden = view.state !== 'recording';
    let title = '', detail = '', action = '', label = '';
    button(corner, '', '');
    button(element('open'), '', '');
    switch (view.state) {
      case 'idle':
        title = view.app ? 'Meeting detected' : 'Start a meeting';
        detail = 'Let everyone know before you start. ECHO transcribes your microphone and Mac audio.';
        action = 'start'; label = 'Start meeting'; button(corner, 'dismiss', 'Dismiss meeting prompt', '×'); break;
      case 'starting':
        title = 'Preparing transcription';
        detail = 'Allow audio access if macOS asks. First use may download a speech model.';
        action = 'cancel'; label = 'Cancel'; break;
      case 'recording':
        title = view.callEnded ? 'Call ended?' : 'Transcribing';
        detail = view.callEnded ? 'Your call app released the microphone. End the meeting when you’re finished.' : '';
        action = 'end'; label = 'End meeting'; button(corner, 'collapse', 'Collapse meeting controls', '−'); break;
      case 'finishing': title = 'Finishing transcript…'; break;
      case 'sending': title = 'Summarizing…'; button(corner, 'dismiss', 'Close meeting controls', '×'); break;
      case 'result':
        title = view.result!.title; detail = view.result!.detail;
        if (view.result?.contextId) {
          element('source').textContent = 'Only me';
          button(corner, 'dismiss', 'Close summary', '×');
          button(element('open'), 'open', 'Open meeting');
          action = 'draft'; label = 'Draft tasks'; break;
        }
        action = view.pending ? 'retry' : 'dismiss'; label = view.pending ? 'Send transcript' : 'Done';
        if (view.pending) button(corner, 'dismiss', 'Close meeting controls', '×');
        break;
    }
    element('heading').textContent = title;
    element('detail').textContent = detail;
    button(primary, action, label);
  });
  ipcRenderer.send('meeting-control', 'ready');
  window.setInterval(() => { if (startedAt) clock(); }, 1000);
});
