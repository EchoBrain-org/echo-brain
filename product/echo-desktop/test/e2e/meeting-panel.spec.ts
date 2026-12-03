import { expect, test } from '@playwright/test';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, menuLabels } from './launch.js';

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
    await panel.getByRole('button', { name: 'Dismiss meeting prompt' }).click();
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
    await manualPanel.getByRole('button', { name: 'Dismiss meeting prompt' }).click();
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
    await active.getByRole('button', { name: 'Draft tasks' }).click();
    await expect(run.page.getByText('No tasks found', { exact: true })).toBeVisible();
    await run.page.getByTestId('sidebar-only-me').click();
    const saved = run.page.getByTestId('only-me-row').filter({ hasText: 'Agenda handoff' });
    await expect(run.page.getByRole('button', { name: 'No tasks found' })).toBeVisible();
    await saved.getByText('Agenda handoff').click();
    await expect(run.page.getByText('No tasks found', { exact: true })).toBeVisible();
    await run.page.getByRole('button', { name: 'Get brief' }).click();
    await expect(run.page.getByLabel('Meeting brief')).toContainText('The agenda is ready.');
    expect(drafts()).toHaveLength(1);
  } finally { await run.close(); }
});
