import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

test('Back keeps your projects in the sidebar, and showing the window re-reads them once a project changed', async () => {
  run = await launch('many-projects');
  const { page, app } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(13);
  await page.getByTestId('sidebar-project').nth(12).click();
  await page.getByTestId('back').click();
  await expect(page.getByTestId('sidebar-project')).toHaveCount(13);
  // Renamed elsewhere: the change check says your projects moved, and they are read again (to tell a project Ari was
  // added to), which fills the sidebar: what shows is what the Authority has now.
  writeFileSync(join(run.home, 'renamed'), '');
  await emit(app, 'echo-test:shown');
  await expect(page.getByTestId('sidebar-project')).toHaveCount(13);
  await expect(page.getByTestId('sidebar-project').first()).toContainText('Project 1, renamed');
});

test('opening ECHO again while it runs brings the window forward, as Open ECHO does', async () => {
  run = await launch();
  const { page, app } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await expect(page.getByTestId('ask-field')).toBeFocused();
  // Home's reads of its rows: coming forward reads what shows again.
  const homeReads = () => run.calls().filter(call => call.path === '/v1/person/runs' && call.body?.operation === 'home' && call.body.read === 'rows').length;
  await expect.poll(homeReads).toBe(1);
  // What macOS sends when ECHO is opened from Spotlight or Finder while it runs.
  await page.getByTestId('sidebar-project').nth(0).focus();
  await app.evaluate(({ app: electronApp }) => { electronApp.emit('activate', {}, false); });
  await expect.poll(homeReads).toBe(2);
  await expect(page.getByTestId('ask-field')).toBeFocused();
});
