import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { CAPTURE_REQUEST_BYTES, type CaptureTurn } from '@echo-brain/organization-api';
import { sameExpect, type Expect } from '../shared/protocol.js';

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
  private active = false;
  private confirming = false;
  constructor(private readonly options: {
    binary: string; directory: string; account(): Expect | null; changed(): void;
    prompt(start: () => void): void; confirm(): Promise<boolean>; message(text: string): void;
    submit(expect: Expect, file: string): Promise<boolean>;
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
    if (!account || this.detecting || this.state !== 'idle' || this.pending) return;
    this.detecting = true;
    execFile(this.options.binary, ['detect'], { timeout: 4000 }, (error, result) => {
      this.detecting = false;
      if (error || !sameExpect(account, this.options.account())) return;
      const active = result.trim() === 'active';
      if (active && !this.active && this.state === 'idle') this.options.prompt(() => {
        if (sameExpect(account, this.options.account())) void this.start();
      });
      this.active = active;
    });
  }

  private set(state: MeetingCapture['state']) { this.state = state; this.options.changed(); }

  async start(): Promise<void> {
    const account = this.options.account();
    if (this.state !== 'idle' || !account || this.pending || this.confirming) return;
    this.confirming = true;
    try { if (!await this.options.confirm() || !sameExpect(account, this.options.account())) return; }
    finally { this.confirming = false; }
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
        ended_at: (this.stoppedAt ?? new Date()).toISOString(), turns: [...turns].sort((a, b) => a.offset_ms - b.offset_ms) };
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
      if (this.cancelledSetup && !turns.length) return;
      if (code !== 0 || problem) {
        this.options.message((problem || 'Meeting capture ended early.') + (existsSync(file) ? ' The saved portion is available to send from the menu bar.' : ''));
      } else if (!turns.length) {
        this.options.message('No speech was transcribed.');
      } else if (sameExpect(account, this.options.account())) {
        try { save(); } catch { this.options.message('The last saved transcript is available in the menu bar.'); return; }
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
    this.set('sending');
    try {
      const file = this.path(account);
      if (!await this.options.submit(account, file)) throw new Error();
      rmSync(file);
      if (sameExpect(account, this.options.account())) this.options.message('Meeting queued for private review.');
    } catch {
      this.options.message('The transcript is saved on this Mac. Retry from the ECHO menu when connected to your account.');
    } finally { this.set('idle'); }
  }
}
