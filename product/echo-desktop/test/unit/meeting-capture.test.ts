import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { validateCapturedMeeting } from '@echo-brain/organization-api';
import { MeetingCapture } from '../../src/main/meeting-capture.js';

it('saves both inputs in meeting order and retries the same private transcript only for its original account', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'echo-capture-'));
  const binary = join(directory, 'fixture');
  writeFileSync(binary, `#!/bin/sh
echo '{"state":"recording"}'
echo '{"seconds":2.5,"speaker":"Call audio","text":"Monday works."}'
read -r stop
echo '{"seconds":0.25,"speaker":"Microphone","text":"Let us start Monday."}'
`, { mode: 0o700 });
  const original = { authority: 'https://echo.example', membership_id: 'one' };
  let account = original;
  let connected = false;
  const submit = vi.fn(async (expectAccount, file) => {
    expect(expectAccount).toEqual(original);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const meeting = validateCapturedMeeting(JSON.parse(readFileSync(file, 'utf8')));
    expect(meeting.turns).toEqual([{ offset_ms: 250, speaker: 'Microphone', text: 'Let us start Monday.' },
      { offset_ms: 2500, speaker: 'Call audio', text: 'Monday works.' }]);
    return connected;
  });
  const options = { binary, directory, account: () => account, changed() {}, prompt() {}, confirm: async () => true, message() {}, submit };
  const capture = new MeetingCapture(options);
  try {
    await capture.start();
    await vi.waitFor(() => expect(capture.state).toBe('recording'));
    capture.stop();
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(capture.pending).toBe(true);
    const restarted = new MeetingCapture(options);
    account = { ...original, membership_id: 'two' };
    await restarted.retry();
    expect(restarted.pending).toBe(false);
    expect(submit).toHaveBeenCalledTimes(1);
    account = original;
    connected = true;
    await restarted.retry();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    expect(restarted.pending).toBe(false);
  } finally { capture.stop(); rmSync(directory, { recursive: true, force: true }); }
});
