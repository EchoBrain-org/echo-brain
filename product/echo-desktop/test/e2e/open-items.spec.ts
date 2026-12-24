import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { approveFromHome, clickNotice, emit, launch, notices, type Launched } from './launch.js';

let app: Launched;
test.afterEach(async () => { await app?.close(); });
/** The change check's reads of the follow-ups Ari is involved in: open ones, and those closed since. */
const notificationScan = (body: Record<string, unknown>) => body.operation === 'items' && (body.scope === 'involved' || body.scope === 'mine') && body.read === 'rows'
  && ((body.states as string[] | undefined)?.join() === 'open' || body.changed_since !== undefined);
/** Foreground runs requests; notification discovery is checked independently. */
const requests = (operation: string) => app.calls().filter(call => call.path === '/v1/person/runs' && call.body?.operation === operation && !notificationScan(call.body)).map(call => call.body!);

const ofState = (list: Locator, status: 'unsent' | 'open' | 'done' | 'not_relevant') => list.locator(`[data-testid="follow-up-row"][data-state="${status}"]`);
const fold = (list: Locator, status: 'Done' | 'Dismissed') => list.getByRole('region', { name: status, exact: true });
const row = (scope: Locator, text: string) => scope.getByTestId('follow-up-row').filter({ hasText: text });
const rowOf = (rows: Locator, text: string) => rows.filter({ hasText: text });

async function pickOwner(page: Page, name: string, query?: string) {
  const picker = page.getByTestId('owner-picker');
  if (query !== undefined) await picker.getByRole('searchbox', { name: 'Find a person' }).fill(query);
  await picker.getByRole('option', { name, exact: true }).click();
}

test('a meeting\'s follow-ups go to their owners from one list, and come back done', async ({}, testInfo) => {
  app = await launch('granola');
  const { page } = app;
  // Before Approve, the review states the deadline of "Confirm the trace" (ADR-0053). October 10, 2026 is behind every
  // day this runs on, so the words are always "Was due".
  await approveFromHome(app.page, false, card => expect(card.getByTestId('card-signal').filter({ hasText: 'Confirm the trace' })).toContainText('Was due Oct 10'));
  // Approve asks for a change check at once, which checks in, so the Authority starts the check, and Home's read after it
  // finds it done. Should that read land before the check-in, the 15 s pace the Authority keeps while a check is queued or
  // running brings the next one.
  const send = page.getByTestId('need-row').filter({ hasText: 'follow-ups to send' });
  await expect(send).toContainText('Launch the pilot next week — 4 follow-ups to send', { timeout: 35_000 });
  await expect(send).toContainText('owners Mina, Rafael');
  expect(requests('start')).toEqual([]);
  await send.click();
  const list = page.getByTestId('follow-ups');
  await expect(list.getByRole('heading', { name: 'Pilot planning' })).toBeVisible();
  // How the list and each row draw (its progress line, its owners, each row's mark, owner and hover) is follow-ups.test's.
  // One list of what is not done yet, longest waiting first (here, as found); every row ticked, as one click sends them all.
  const unsent = ofState(list, 'unsent');
  await expect(unsent).toHaveText([/^ECHO-12 · Pilot launch/, /^Thermostat PRD · Pilot scope/, /^Send the revised quote/, /^Confirm the trace/]);
  // The follow-up made from "Confirm the trace" says the day its review said, in the same words; an action with no
  // deadline says none.
  await expect(rowOf(unsent, 'Confirm the trace').getByTestId('follow-up-row-due')).toHaveText('Was due Oct 10');
  await expect(rowOf(unsent, 'Send the revised quote').getByTestId('follow-up-row-due')).toHaveCount(0);
  for (const name of ['Send the revised quote', 'Confirm the trace', 'ECHO-12 · Pilot launch', 'Thermostat PRD · Pilot scope']) {
    await expect(list.getByRole('checkbox', { name, exact: true })).toBeChecked();
  }
  await expect(list.getByRole('button', { name: 'Send 4', exact: true })).toBeVisible();
  await emit(app.app, 'echo-test:conceal');
  await expect(page.getByTestId('concealed')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('ECHO-12');
  await emit(app.app, 'echo-test:resume');
  await expect(list.getByRole('button', { name: 'Send 4', exact: true })).toBeVisible();

  for (const name of ['Send the revised quote', 'Confirm the trace', 'Thermostat PRD · Pilot scope']) await list.getByRole('checkbox', { name, exact: true }).uncheck();
  await list.getByRole('button', { name: 'Send 1', exact: true }).click();
  const said = list.getByTestId('follow-ups-said');
  await expect(said).toHaveText('Sent to Mina');
  await expect(said).toBeFocused();
  await expect(rowOf(ofState(list, 'open'), 'ECHO-12')).toContainText('Mina');
  await expect(unsent).toHaveCount(3);
  await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(0);
  expect(requests('send').map(body => body.items)).toEqual([[{ item_id: 'itm_00000000-0000-4000-8000-000000000031', include: true }]]);

  await rowOf(unsent, 'Thermostat PRD').getByRole('button', { name: 'Pick owner: Thermostat PRD · Pilot scope' }).click();
  await expect(page.getByTestId('owner-picker').getByRole('option').first()).toHaveAccessibleName('You');
  await pickOwner(page, 'Rafael Moreno', 'Raf');
  await expect(list.getByTestId('follow-ups-said')).toHaveText('Owner changed to Rafael');
  await expect(rowOf(unsent, 'Thermostat PRD')).toContainText('Rafael');
  await expect(rowOf(unsent, 'Thermostat PRD').getByRole('button', { name: /^Owner: Rafael/ })).toBeFocused();
  await list.getByRole('checkbox', { name: 'Confirm the trace', exact: true }).check();
  await list.getByRole('button', { name: 'Send 1', exact: true }).click();
  await expect(list.getByTestId('follow-ups-said')).toHaveText('Sent to Mina');
  const trace = rowOf(ofState(list, 'open'), 'Confirm the trace');
  await trace.getByRole('button', { name: /^Owner: Mina/ }).click();
  await pickOwner(page, 'Rafael Moreno', 'Raf');
  await expect(list.getByTestId('follow-ups-said')).toHaveText('Owner changed to Rafael');
  await expect(trace).toContainText('Rafael');
  expect(requests('assign').map(body => body.item_id)).toEqual(['itm_00000000-0000-4000-8000-000000000032', 'itm_00000000-0000-4000-8000-000000000039']);

  await list.getByRole('checkbox', { name: 'Send the revised quote', exact: true }).check();
  await rowOf(unsent, 'Thermostat PRD').locator('.follow-up-open').click();
  const item = page.getByTestId('follow-up');
  await expect(item.getByRole('heading', { name: 'Thermostat PRD · Pilot scope' })).toBeVisible();
  await expect(item).toContainText('“starts after freeze”');
  await expect(page.getByTestId('title')).toHaveText('Thermostat PRD · Pilot scope');
  await item.getByRole('button', { name: /^from Pilot planning/ }).click();
  await expect(list.getByRole('heading', { name: 'Pilot planning' })).toBeVisible();
  await expect(rowOf(unsent, 'Thermostat PRD').locator('.follow-up-open')).toBeFocused();
  await expect(list.getByRole('checkbox', { name: 'Send the revised quote', exact: true })).toBeChecked();
  await expect(list.getByRole('checkbox', { name: 'Thermostat PRD · Pilot scope', exact: true })).not.toBeChecked();
  await list.getByRole('button', { name: 'Dismiss 1', exact: true }).click();
  await expect(list.getByTestId('follow-ups-said')).toHaveText('Dismissed');
  await expect(fold(list, 'Dismissed').getByRole('button', { name: 'Dismissed · 1' })).toHaveAttribute('aria-expanded', 'true');
  await row(fold(list, 'Dismissed'), 'Send the revised quote').locator('.follow-up-open').click();
  await expect(item.getByRole('heading', { name: 'Send the revised quote' })).toBeVisible();
  await expect(item.getByTestId('follow-up-state')).toHaveText('Dismissed');
  await expect(item).toContainText('Meeting action · from Pilot planning');
  await expect(item.getByText('Why it\'s here')).toHaveCount(0);
  await expect(item.getByTestId('follow-up-history')).toContainText('Dismissed by you');
  await item.getByRole('button', { name: 'Send to Rafael', exact: true }).click();
  await expect(item.getByTestId('follow-up-said')).toHaveText('Sent to Rafael');
  await expect(item.getByTestId('follow-up-state')).toHaveText('Open');
  await expect(item.getByTestId('follow-up-history')).toContainText('Sent to Rafael Moreno by you');
  await expect(item.getByRole('button', { name: 'Mark done', exact: true })).toBeVisible();
  await expect(page.getByTestId('title')).toHaveText('Send the revised quote');
  await page.getByTestId('back').click();
  await expect(rowOf(ofState(list, 'open'), 'Send the revised quote')).toBeVisible();
  await expect(rowOf(ofState(list, 'open'), 'Send the revised quote').locator('.follow-up-open')).toBeFocused();
  await expect(fold(list, 'Dismissed')).toHaveCount(0);
  await expect(page.getByTestId('title')).toHaveText('Pilot planning');
  await page.screenshot({ path: testInfo.outputPath('follow-ups.png') });

  writeFileSync(join(app.home, 'mina-done'), '');
  await page.getByTestId('sidebar-follow-ups').click();
  await expect(page.getByTestId('sidebar-follow-ups')).toHaveAttribute('aria-current', 'page');
  const mine = page.getByTestId('follow-ups');
  await expect(page.getByTestId('title')).toHaveText('Follow-ups');
  await expect(fold(mine, 'Done').getByRole('button', { name: 'Done · 1' })).toHaveAttribute('aria-expanded', 'false');
  await fold(mine, 'Done').getByRole('button', { name: 'Done · 1' }).click();
  await expect(row(fold(mine, 'Done'), 'ECHO-12').locator('.follow-up-state')).toHaveAttribute('data-mark', 'done');
  await row(fold(mine, 'Done'), 'ECHO-12').locator('.follow-up-open').click();
  await expect(item.getByTestId('follow-up-state')).toHaveText('Done');
  const history = item.getByTestId('follow-up-history');
  await expect(history).toContainText('Found');
  await expect(history).toContainText('Sent to Mina Patel by you');
  await expect(history).toContainText('Done by Mina Patel');
  await page.screenshot({ path: testInfo.outputPath('follow-up.png') });
  await item.getByRole('button', { name: 'Reopen', exact: true }).click();
  await expect(item.getByTestId('follow-up-said')).toHaveText('Reopened');
  await expect(item.getByTestId('follow-up-state')).toHaveText('Open');
  await item.getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(item.getByTestId('follow-up-said')).toHaveText('Done · Undo');
  await item.getByTestId('follow-up-said').getByRole('button', { name: 'Undo' }).click();
  await expect(item.getByTestId('follow-up-said')).toHaveText('Reopened');
  await expect(item.getByTestId('follow-up-state')).toHaveText('Open');
  expect(requests('set_state').map(body => body.state)).toEqual(['open', 'open', 'done', 'open']);
  await page.getByTestId('back').click();
  await expect(rowOf(ofState(mine, 'open'), 'ECHO-12')).toBeVisible();
  await expect(page.getByTestId('back')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('needs')).toBeVisible();
});

test('a follow-up sent to you while ECHO runs comes as a notification within one check, and opens its page', async () => {
  app = await launch('granola-owner-later');
  const { page } = app;
  const changes = () => app.calls().filter(call => call.path === '/v1/person/changes').length;
  const scans = () => app.calls().filter(call => call.path === '/v1/person/runs' && call.body && notificationScan(call.body)).map(call => call.body!.scope);
  await expect(page.getByTestId('need-row').filter({ hasText: 'ECHO-12' })).toBeVisible();
  // The first check at sign-in only learns what already involves Ari.
  // Its open follow-ups, and those closed since just before it started.
  await expect.poll(scans).toEqual(['involved', 'involved']);
  expect(await notices(app)).toEqual([]);
  // Mina sends Ari a ticket from a meeting Ari cannot read; the window stays as it is. The next check (a wake's) tells of it.
  const before = changes();
  writeFileSync(join(app.home, 'mina-sends'), '');
  await emit(app.app, 'echo-test:wake');
  await expect.poll(() => notices(app)).toEqual([
    { title: 'ECHO', body: 'Mina handed you Jira ticket', target: { kind: 'item', item_id: 'itm_00000000-0000-4000-8000-000000000042' } },
  ]);
  expect(changes()).toBe(before + 1);
  const updates = page.getByTestId('need-category');
  await expect(updates).toContainText('Update2A Jira ticket you can\'t openand 1 more');
  await updates.click();
  await expect(page.getByTestId('need-row').filter({ hasText: 'order six weeks ahead' })).toBeVisible();
  // The page never starts a run by its id: the host refuses one before it leaves, as it refuses a check's card.
  await expect.poll(() => requests('next').length).toBeGreaterThan(0);
  const ari = { authority: 'https://authority.example', membership_id: 'mem_22222222-2222-4222-8222-222222222222' };
  for (const operation of ['start', 'view']) {
    const reply = await page.evaluate(([request, account]) => (window as unknown as { echo: { rpc(method: string, params: object): Promise<unknown> } })
      .echo.rpc('runs', { expect: account, request }), [{ schema_version: 1, operation, run_id: 'run_00000000-0000-4000-8000-000000000020' }, ari] as const);
    expect(reply).toMatchObject({ ok: false, failure: { code: 'invalid_request' } });
  }
  expect([requests('start'), requests('view')]).toEqual([[], []]);
  await emit(app.app, 'echo-test:conceal');
  await expect(page.getByTestId('concealed')).toBeVisible();
  await clickNotice(app, 0);
  await emit(app.app, 'echo-test:resume');
  const item = page.getByTestId('follow-up');
  await expect(item.getByRole('heading', { name: 'A Jira ticket you can\'t open' })).toBeVisible();
  await expect(item.getByTestId('follow-up-history')).toContainText('Sent to you by Mina Patel');
  await page.getByTestId('back').click();
  await expect(page.getByTestId('needs')).toBeVisible();
  const checked = changes();
  await emit(app.app, 'echo-test:wake');
  await expect.poll(changes).toBeGreaterThan(checked);
  expect(await notices(app)).toHaveLength(1);
});

test('an owner change whose reply was lost shows the item as it is now, and holds nothing', async () => {
  app = await launch('granola-review-assign-lost');
  const { page } = app;
  // ECHO-12 waits on Mina, its owner, so it is not on Ari's Home: Ari sent it, so it is on Ari's Follow-ups page.
  await page.getByTestId('sidebar-follow-ups').click();
  await row(page.getByTestId('follow-ups'), 'ECHO-12').locator('.follow-up-open').click();
  const item = page.getByTestId('follow-up');
  await item.getByRole('button', { name: /^Owner: Mina/ }).click();
  await expect(page.getByTestId('owner-picker').getByRole('searchbox', { name: 'Find a person' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('owner-picker')).toHaveCount(0);
  await expect(item).toBeVisible();
  await expect(item.getByRole('button', { name: /^Owner: Mina/ })).toBeFocused();
  await item.getByRole('button', { name: /^Owner: Mina/ }).click();
  await pickOwner(page, 'Rafael Moreno', 'Raf');
  await expect(item.getByTestId('follow-up-said')).toHaveText('Owner changed to Rafael');
  await expect(item.getByRole('complementary')).toContainText('Rafael');
  await expect(item.getByTestId('follow-up-history')).toContainText('Owner set to Rafael Moreno by you');
  expect(requests('assign')).toHaveLength(1);
  expect(requests('item').map(body => body.item_id).at(-1)).toBe('itm_00000000-0000-4000-8000-000000000031');
});


test('selects and dismisses open follow-ups in bulk, then undoes their dismissal', async () => {
  app = await launch('granola-review-assign-lost');
  const { page } = app;
  await page.getByTestId('sidebar-follow-ups').click();
  const list = page.getByTestId('follow-ups');
  await expect(rowOf(ofState(list, 'open'), 'ECHO-12')).toBeVisible();
  const boxes = list.getByRole('checkbox');
  const count = await boxes.count();
  expect(count).toBeGreaterThan(1);
  await list.getByRole('button', { name: 'Select all shown' }).click();
  await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(count);
  await expect(list.getByRole('button', { name: `Dismiss ${count}`, exact: true })).toBeVisible();
  await expect(list.getByRole('button', { name: /^Send \d+$/u })).toHaveCount(0);
  await list.getByRole('button', { name: 'Clear selection' }).click();
  await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(0);
  expect(requests('set_state')).toHaveLength(0);

  await list.getByRole('button', { name: 'Select all shown' }).click();
  await list.getByRole('button', { name: `Dismiss ${count}`, exact: true }).click();
  const said = list.getByTestId('follow-ups-said');
  await expect(said).toHaveText(`Dismissed ${count} · Reopen ${count}`);
  await expect(boxes).toHaveCount(0);
  await expect(fold(list, 'Dismissed').getByRole('button', { name: `Dismissed · ${count}` })).toBeVisible();
  const dismissed = requests('set_state');
  expect(dismissed).toHaveLength(count);
  expect(dismissed.every(body => body.state === 'not_relevant')).toBe(true);
  for (const body of dismissed) expect(body.expected).toMatchObject({ state: 'open', owner_membership_id: expect.any(String) });
  expect(requests('send')).toHaveLength(0);
  await said.getByRole('button', { name: `Reopen ${count}` }).click();
  await expect(said).toHaveText(`Reopened ${count}`);
  await expect(boxes).toHaveCount(count);
  const reopened = requests('set_state').slice(count);
  expect(reopened.map(body => body.item_id)).toEqual(dismissed.map(body => body.item_id));
  for (const body of reopened) expect(body.expected).toMatchObject({ state: 'not_relevant', state_set_at: expect.any(String) });
});
