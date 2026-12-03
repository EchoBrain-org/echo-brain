import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { CAPTURE_REQUEST_BYTES, type CaptureTurn, type PersonMeetingResultsV2 } from '@echo-brain/organization-api';
import { sameExpect, type Expect, type Result } from '../shared/protocol.js';

const problems: Record<string, string> = {
  microphone: 'Allow microphone access in System Settings, then try again.',
  systemAudio: 'Allow Screen & System Audio Recording in System Settings, then reopen ECHO.',
  language: 'On-device transcription is unavailable for this Mac or its current language.',
  audioFormat: 'The audio input changed or could not be read.',
};

export class MeetingCapture {
  state: 'idle' | 'starting' | 'recording' | 'finishing' | 'sending' = 'idle';
  private child?: ChildProcessWithoutNullStreams;
  private stoppedAt?: Date;
  private cancelledSetup = false;
  private detecting = false;
  private detectedApp: string | null = null;
  private idleSamples = 0;
  startedAt: number | null = null;
  constructor(private readonly options: {
    binary: string; directory: string; account(): Expect | null; changed(): void;
    callChanged(app: string | null): void; message(title: string, text: string, contextId?: string): void;
    submit(expect: Expect, file: string): Promise<Result<PersonMeetingResultsV2['submit']>>;
  }) {}

  private path(account: Expect) {
    const key = createHash('sha256').update(JSON.stringify([account.authority, account.membership_id])).digest('hex');
    return join(this.options.directory, key + '.json');
  }

  get pending(): boolean {
    const account = this.options.account();
    return !!account && existsSync(this.path(account));
  }

  detect(): void {
    const account = this.options.account();
    if (!account || this.detecting) return;
    this.detecting = true;
    execFile(this.options.binary, ['detect'], { timeout: 4000 }, (error, result) => {
      this.detecting = false;
      const app = result.trim();
      if (error || !app || app === 'unknown' || !sameExpect(account, this.options.account())) return;
      if (app === 'idle') {
        // Two polls tolerate brief device changes. A released mic only suggests ending the meeting.
        if (!this.detectedApp || ++this.idleSamples < 2) return;
        this.detectedApp = null;
      } else {
        this.idleSamples = 0;
        if (this.detectedApp === app) return;
        this.detectedApp = app;
      }
      this.options.callChanged(this.detectedApp);
    });
  }

  get callingApp(): string | null { return this.detectedApp; }
  resetDetection(): void { this.detectedApp = null; this.idleSamples = 0; }
  private set(state: MeetingCapture['state']) { this.state = state; this.options.changed(); }

  start(): void {
    const account = this.options.account();
    if (this.state !== 'idle' || !account || this.pending) return;
    this.startedAt = null;
    const file = this.path(account);
    const id = 'capture-' + randomUUID();
    let start = new Date();
    this.stoppedAt = undefined;
    this.cancelledSetup = false;
    let problem = '';
    const turns: CaptureTurn[] = [];
    this.set('starting');
    const child = spawn(this.options.binary, [], { stdio: 'pipe' });
    this.child = child;
    child.stderr.resume();
    child.stdin.on('error', () => { /* a helper that has already ended reports close */ });
    child.on('error', () => { problem = 'The meeting recorder could not start.'; });
    const save = () => {
      const meeting = { id, title: 'Meeting · ' + start.toLocaleString(), started_at: start.toISOString(),
        ended_at: (this.stoppedAt ?? new Date()).toISOString(), time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone, turns: [...turns].sort((a, b) => a.offset_ms - b.offset_ms) };
      const body = JSON.stringify(meeting);
      if (Buffer.byteLength(JSON.stringify({ schema_version: 2, tool_id: 'desktop', operation: 'submit', project_id: null, retain: true, meeting })) > CAPTURE_REQUEST_BYTES)
        throw new Error('The meeting reached the transcript size limit.');
      mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
      writeFileSync(file + '.tmp', body, { mode: 0o600 });
      renameSync(file + '.tmp', file);
    };
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (problem) return;
      try {
        const event = JSON.parse(line);
        if (event.state === 'recording') {
          start = new Date();
          this.startedAt = start.getTime();
          if (this.state === 'starting') this.set('recording');
        } else if (typeof event.error === 'string') {
          problem = problems[event.error] ?? 'On-device transcription stopped. Check audio permissions and speech model availability.';
        } else if (typeof event.text === 'string' && event.text.trim() && Number.isFinite(event.seconds) && event.seconds >= 0 &&
            (event.speaker === 'Microphone' || event.speaker === 'Call audio')) {
          turns.push({ offset_ms: Math.round(event.seconds * 1000), speaker: event.speaker, text: event.text.replace(/\s+/gu, ' ').trim() });
          save(); // A crash leaves the last finalized words, pinned to the account that started the capture.
        }
      } catch (error) {
        problem = error instanceof Error && error.message === 'The meeting reached the transcript size limit.' ? error.message : 'ECHO could not save the transcript.';
        child.kill();
      }
    });
    child.once('close', code => {
      this.child = undefined;
      this.set('idle');
      if (!sameExpect(account, this.options.account()) || (this.cancelledSetup && !turns.length)) return;
      if (code !== 0 || problem) {
        this.options.message('Transcription interrupted', (problem || 'Meeting capture ended early.') + (existsSync(file) ? ' The transcribed portion is saved on this Mac.' : ''));
      } else if (!turns.length) {
        this.options.message('Meeting ended', 'No speech was transcribed.');
      } else if (sameExpect(account, this.options.account())) {
        try { save(); } catch { this.options.message('Transcript saved', 'The last saved transcript is available to send.'); return; }
        void this.retry();
      }
    });
  }

  stop(): void {
    if (this.state === 'starting') { this.cancelledSetup = true; this.child?.kill(); }
    else if (this.state === 'recording') { this.stoppedAt = new Date(); this.child?.stdin.end('\n'); }
    else return;
    const child = this.child;
    const timeout = setTimeout(() => child?.kill('SIGKILL'), 30_000);
    child?.once('close', () => clearTimeout(timeout));
    this.set('finishing');
  }

  discard(account: Expect): void {
    if (this.state !== 'idle' || !sameExpect(account, this.options.account())) return;
    rmSync(this.path(account), { force: true });
    this.options.changed();
  }

  async retry(): Promise<void> {
    const account = this.options.account();
    if (!account || this.state !== 'idle' || !this.pending) return;
    const notify = (title: string, detail: string, contextId?: string) => {
      if (sameExpect(account, this.options.account())) if (contextId) this.options.message(title, detail, contextId); else this.options.message(title, detail);
    };
    this.set('sending');
    try {
      const file = this.path(account);
      const result = await this.options.submit(account, file);
      if (!result.ok) {
        let detail = 'ECHO could not confirm delivery. Try sending this transcript again.';
        switch (result.failure.code) {
          case 'invalid_request': case 'not_found': case 'tool_unavailable':
            detail = 'Your ECHO server rejected this transcript. Check that it supports desktop meetings.'; break;
          case 'transport_failed':
            detail = 'ECHO could not be reached. Check your connection and send again.'; break;
          case 'signed_out': case 'unauthorized': case 'sign_in_required': case 'reauthentication_required':
            detail = 'Sign back in to the ECHO account that recorded this meeting, then send again.'; break;
        }
        notify('Transcript saved on this Mac', detail);
        return;
      }
      try { rmSync(file); } catch {
        if (result.value.status === 'saved') notify(result.value.title, result.value.summary, result.value.context_id);
        else notify('Transcript received', 'The local copy could not be removed.');
        return;
      }
      if (result.value.status === 'saved') notify(result.value.title, result.value.summary, result.value.context_id);
      else notify('Meeting ended', 'Transcript queued for private review.');
    } catch {
      notify('Transcript saved on this Mac', 'ECHO could not confirm delivery. Try sending this transcript again.');
    } finally { this.set('idle'); }
  }
}
