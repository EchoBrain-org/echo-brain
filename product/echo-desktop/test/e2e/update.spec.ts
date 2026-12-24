// Test builds never run the updater: main shows the row a test sets, and records what a click installs.
import { expect, test } from '@playwright/test';
import { launch, setUpdateState, updateInstalls, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

const RELEASE = 'clean-v1-release-b';

test('no row without a new version; New version · Restart installs it and shows Updating', async () => {
  run = await launch();
  const { page } = run;
  const row = page.getByTestId('sidebar-update');
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await expect(row).toHaveCount(0);

  await setUpdateState(run, { state: 'available', release: RELEASE });
  await expect(row).toHaveText('New version · Restart');
  await expect(page.locator('.update-rows + .account-row')).toHaveCount(1);
  await page.reload();
  await expect(row).toHaveText('New version · Restart');
  await row.click();
  await expect.poll(() => updateInstalls(run)).toEqual([RELEASE]);
  await expect(row).toContainText('Updating');
  await expect(row).toHaveAttribute('aria-disabled', 'true');
  await expect(row).toBeFocused();
  await expect(row.locator('.asking')).toBeVisible();

  await setUpdateState(run, { state: 'none' });
  await expect(row).toHaveCount(0);
});

test('the row shows under ECHO could not start, so a release whose host cannot start still installs its fix', async () => {
  run = await launch('host-crash');
  const { page } = run;
  const row = page.getByTestId('sidebar-update');
  await expect(page.getByTestId('start-failed')).toBeVisible({ timeout: 10_000 });
  await expect(row).toHaveCount(0);
  await setUpdateState(run, { state: 'available', release: RELEASE });
  await expect(row).toBeVisible();
  await expect(row).toHaveText('New version · Restart');
  await expect(page.getByTestId('start-retry')).toBeVisible();
  await row.click();
  await expect.poll(() => updateInstalls(run)).toEqual([RELEASE]);
  await expect(page.getByTestId('start-failed')).toBeVisible();
});
