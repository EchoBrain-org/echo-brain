import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, menuLabels } from './launch.js';

async function clickAndClose(panel: Page, name: string): Promise<void> {
  const button = panel.getByRole('button', { name, exact: true });
  await expect(button).toBeVisible();
  await Promise.all([
    panel.waitForEvent('close'),
    button.click().catch((error: Error) => {
      // Electron can destroy this panel before Playwright receives the click acknowledgement.
      if (!error.message.includes('Target page, context or browser has been closed')) throw error;
    }),
  ]);
}

test('a detected call offers Start, keeps End available, and submits only after the person ends it', async ({}, info) => {
  const helper = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
if [ "$1" = detect ]; then cat call-app; exit; fi
touch capture-started
echo '{"state":"recording"}'
read -r stop
echo '{"seconds":1,"speaker":"Call audio","text":"Send the agenda."}'
`;
  const run = await launch('meeting-panel', { 'meeting-helper': helper, 'call-app': 'Zoom' }, { ECHO_DESKTOP_TEST_MEETING: '1' });
  try {
    chmodSync(join(run.home, 'meeting-helper'), 0o700);
    await expect.poll(() => menuLabels(run, 'tray')).toContain('Start meeting…');
    const detect = () => run.app.evaluate(({ app }) => { app.emit('echo-test:detect-meeting'); });
    const opening = run.app.waitForEvent('window');
    await detect();
    const panel = await opening;
    await expect(panel.getByRole('heading', { name: 'Meeting detected' })).toBeVisible();
    await expect(panel.locator('#source')).toHaveText('Zoom');
    expect(existsSync(join(run.home, 'capture-started'))).toBe(false);
    await panel.screenshot({ path: info.outputPath('detected.png') });
    await clickAndClose(panel, 'Dismiss meeting prompt');
    await expect.poll(() => run.app.windows().length).toBe(1);
    await detect();
    // Manual start is available even after dismissing this call's prompt.
    const manual = run.app.waitForEvent('window');
    await run.app.evaluate(() => {
      const tray = (globalThis as { echoTestTrayMenu?: Electron.Menu }).echoTestTrayMenu!;
      tray.items.find(item => item.label === 'Start meeting…')!.click();
    });
    const manualPanel = await manual;
    await expect(manualPanel.getByRole('button', { name: 'Start meeting', exact: true })).toBeVisible();
    await clickAndClose(manualPanel, 'Dismiss meeting prompt');
    await expect.poll(() => run.app.windows().length).toBe(1);
    const nextCall = run.app.waitForEvent('window');
    writeFileSync(join(run.home, 'call-app'), 'FaceTime');
    await detect();
    const active = await nextCall;
    await expect(active.getByRole('heading', { name: 'Meeting detected' })).toBeVisible();
    await expect(active.locator('#source')).toHaveText('FaceTime');
    await active.getByRole('button', { name: 'Start meeting', exact: true }).click();
    await expect(active.getByRole('heading', { name: 'Transcribing' })).toBeVisible();
    await active.screenshot({ path: info.outputPath('transcribing.png') });
    await active.getByRole('button', { name: 'Collapse meeting controls' }).click();
    await expect(active.getByRole('button', { name: 'Expand meeting controls' })).toBeVisible();
    await active.screenshot({ path: info.outputPath('collapsed.png') });
    await active.getByRole('button', { name: 'Expand meeting controls' }).click();
    await active.getByRole('button', { name: 'Collapse meeting controls' }).click();
    writeFileSync(join(run.home, 'call-app'), 'idle');
    await expect(async () => { await detect(); await expect(active.getByRole('heading', { name: 'Call ended?' })).toBeVisible({ timeout: 250 }); }).toPass({ timeout: 4000 });
    const submissions = () => run.calls().filter(call => call.path === '/v1/person/meetings' && call.body?.operation === 'submit');
    expect(submissions()).toHaveLength(0);
    await active.getByRole('button', { name: 'End meeting' }).click();
    await expect(active.getByText('Your ECHO server rejected this transcript.', { exact: false })).toBeVisible();
    expect(submissions()).toHaveLength(1);
    writeFileSync(join(run.home, 'accept-desktop-meetings'), '');
    await active.getByRole('button', { name: 'Send transcript' }).click();
    await expect(active.getByRole('heading', { name: 'Agenda handoff' })).toBeVisible();
    expect(submissions()).toHaveLength(2);
    const [first, retried] = submissions();
    expect(retried?.body).toEqual(first?.body);
    await expect(active.getByText('The agenda is ready.')).toBeVisible();
    const drafts = () => run.calls().filter(call => call.body?.operation === 'draft_tasks');
    expect(drafts()).toHaveLength(0);
    await clickAndClose(active, 'Draft tasks');
    await expect(run.page.getByText('No tasks found', { exact: true })).toBeVisible();
    await run.page.getByTestId('sidebar-only-me').click();
    const saved = run.page.getByTestId('only-me-row').filter({ hasText: 'Agenda handoff' });
    await expect(run.page.getByRole('button', { name: 'No tasks found' })).toBeVisible();
    await saved.getByText('Agenda handoff').click();
    await expect(run.page.getByText('No tasks found', { exact: true })).toBeVisible();
    await expect(run.page.getByLabel('Meeting summary')).toContainText('The agenda is ready.');
    await expect(run.page.getByRole('button', { name: /get brief|view transcript/i })).toHaveCount(0);
    expect(drafts()).toHaveLength(1);
  } finally { await run.close(); }
});

/** A finished transcript this computer still holds for its recorder; the app offers it again when it next loads. */
async function leaveUnsentTranscript(run: Awaited<ReturnType<typeof launch>>): Promise<string> {
  await expect.poll(() => menuLabels(run, 'tray')).toContain('Start meeting…');
  const dir = join(run.userData, 'pending-meetings');
  mkdirSync(dir, { recursive: true });
  const key = createHash('sha256').update(JSON.stringify(['https://authority.example', 'mem_22222222-2222-4222-8222-222222222222'])).digest('hex');
  const saved = join(dir, key + '.json');
  writeFileSync(saved, JSON.stringify({ id: 'capture-00000000-0000-4000-8000-000000000001', title: 'Existing meeting',
    turns: [{ offset_ms: 0, speaker: 'Microphone', text: 'We booked the room.' }], started_at: '2026-11-23T16:00:00.000Z', ended_at: '2026-11-23T16:01:00.000Z' }));
  await run.page.reload();
  return saved;
}

test('a draft that fails can be asked again, and the task it then drafts shows its whole line before Send', async ({}, info) => {
  const run = await launch('meeting-panel', { 'accept-desktop-meetings': '', 'draft-fails-once': '', 'meeting-task': '', 'meeting-task-mine': '' }, { ECHO_DESKTOP_TEST_MEETING: '1' });
  try {
    await leaveUnsentTranscript(run);
    await expect.poll(() => run.app.windows().length).toBe(2);
    const panel = run.app.windows().find(win => win !== run.page)!;
    await panel.getByRole('button', { name: 'Send transcript' }).click();
    await expect(panel.getByRole('heading', { name: 'Agenda handoff' })).toBeVisible();
    await clickAndClose(panel, 'Draft tasks');
    // The read failed. The meeting is not said to have no tasks, and the same button asks again.
    await expect(run.page.getByText('Couldn’t draft tasks. Try again.')).toBeVisible();
    await expect(run.page.getByText('No tasks found', { exact: true })).toHaveCount(0);
    await run.page.getByRole('button', { name: 'Draft tasks' }).click();
    const summary = run.page.getByLabel('Meeting summary');
    await expect(summary.locator('p').nth(1)).toBeVisible();
    await expect(summary).toContainText('send the agenda to the team.');
    const line = run.page.getByTestId('ask-follow-up-title').locator('.follow-up-title');
    await expect(line).toHaveText('Leave a few short videos for the presentation.');
    await expect(run.page.locator('.meeting-task-context')).toHaveText('About 20 seconds per clip was suggested, and recording them by hand is fine.');
    await expect(run.page.getByTestId('ask-follow-up-line')).toContainText('Draft');
    // The context is part of the line, so none of it may be cut off where the owner decides to send it.
    expect(await line.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    // Nor its owner's name: the task is the recorder's own ("You"), and the owner column fits it, never "Y…".
    const owner = run.page.getByTestId('ask-follow-up').locator('.follow-up-owner-name');
    await expect(owner).toBeVisible();
    expect(await owner.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await run.page.screenshot({ path: info.outputPath('task-card.png') });
    expect(run.calls().filter(call => call.body?.operation === 'draft_tasks')).toHaveLength(2);
  } finally { await run.close(); }
});

test('a task asked for on the meeting page lands under its Follow-ups without leaving the page (ADR-0059)', async () => {
  const run = await launch('meeting-panel', { 'accept-desktop-meetings': '', 'meeting-task': '', 'meeting-task-mine': '', 'meeting-ask-task': '' }, { ECHO_DESKTOP_TEST_MEETING: '1' });
  try {
    await leaveUnsentTranscript(run);
    await expect.poll(() => run.app.windows().length).toBe(2);
    const panel = run.app.windows().find(win => win !== run.page)!;
    await panel.getByRole('button', { name: 'Send transcript' }).click();
    await clickAndClose(panel, 'Draft tasks');
    const page = run.page;
    const cards = page.getByTestId('ask-follow-up');
    await expect(cards).toHaveCount(1);
    // The bar names the meeting; what is asked there is asked from it, and the page stays.
    const field = page.getByTestId('ask-field');
    await expect(field).toHaveAttribute('placeholder', 'Ask about Agenda handoff');
    await field.fill('Also send the agenda slides.');
    await field.press('Enter');
    await expect(cards).toHaveCount(2);
    await expect(page.getByTestId('ask-view')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Agenda handoff' })).toBeVisible();
    expect(run.calls().filter(call => call.path === '/v7/person/ask').map(call => call.body?.meeting)).toEqual(['ctx_' + 'e'.repeat(64)]);
    const added = cards.nth(1);
    await expect(added.getByTestId('ask-follow-up-title')).toContainText('Send the agenda slides.');
    await expect(added.getByTestId('ask-follow-up-line')).toContainText('Added by ECHO');
    await added.getByTestId('see-answer').click();
    await expect(page.getByTestId('ask-view')).toBeVisible();
    await page.keyboard.press('Escape');
    const select = page.getByRole('button', { name: 'Select follow-ups' });
    await expect(select).toBeVisible();
    await select.click();
    const list = page.getByTestId('follow-ups');
    await expect(list.getByRole('checkbox')).toHaveCount(2);
    for (const box of await list.getByRole('checkbox').all()) await box.check();
    await list.getByRole('button', { name: 'Dismiss 2', exact: true }).click();
    await expect(list.getByTestId('follow-ups-said')).toHaveText('Dismissed 2');
    await page.getByTestId('back').click();
    await expect(page.getByText('Dismissed · 2', { exact: true })).toBeVisible();
    await expect(page.getByTestId('ask-follow-up-dismiss')).toHaveCount(0);
  } finally { await run.close(); }
});

test('recovers an unsent transcript for its recorder once without submitting or reopening after dismissal', async () => {
  const run = await launch('meeting-panel', {}, { ECHO_DESKTOP_TEST_MEETING: '1' });
  try {
    const saved = await leaveUnsentTranscript(run);
    await expect.poll(() => menuLabels(run, 'tray')).toContain('Saved meeting transcript…');
    await expect.poll(() => run.app.windows().length).toBe(2);
    const panel = run.app.windows().find(win => win !== run.page)!;
    await expect(panel.getByRole('button', { name: 'Send transcript' })).toBeVisible();
    await clickAndClose(panel, 'Close meeting controls');
    await run.page.reload();
    await expect(run.page.getByTestId('sidebar-only-me')).toBeVisible();
    expect(run.app.windows()).toHaveLength(1);
    expect(existsSync(saved)).toBe(true);
    expect(run.calls().filter(call => call.body?.operation === 'submit')).toHaveLength(0);
  } finally { await run.close(); }
});
