import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

/** Where this computer keeps the fixture account's timeline, under the app's home. */
const TIMELINE_FOLDER = join('.local', 'share', 'echo-brain', 'person', 'ask-timeline-v1');
const TIMELINE_FILE = join(TIMELINE_FOLDER, `${createHash('sha256').update('https://authority.example mem_22222222-2222-4222-8222-222222222222').digest('hex')}.json`);

/** The Ask requests the person client sent, with what each carried. */
const asks = () => run.calls().filter(call => call.path === '/v7/person/ask').map(call => call.body ?? {});

function file(): { id: string; text: string }[] {
  const folder = join(run.home, TIMELINE_FOLDER);
  const [name] = existsSync(folder) ? readdirSync(folder).filter(each => each.endsWith('.json')) : [];
  return name === undefined ? [] : (JSON.parse(readFileSync(join(folder, name), 'utf8')) as { turns: { id: string; text: string }[] }).turns;
}

/** A question from the bar, answered in the conversation Ask then shows: its turn is the newest in full, and nothing is on its way. */
async function ask(page: Page, question: string): Promise<void> {
  await page.getByTestId('ask-field').fill(question);
  await page.getByTestId('ask-field').press('Enter');
  await expect(page.getByTestId('turn').last().getByTestId('question')).toHaveText(question);
  await expect(page.getByTestId('asking')).toHaveCount(0);
}

async function back(page: Page): Promise<void> {
  await page.getByTestId('back').click();
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
}

async function askAtHome(page: Page, question: string): Promise<void> {
  await page.getByTestId('sidebar-home').click();
  await ask(page, question);
}

async function askInApollo(page: Page, question: string): Promise<void> {
  await page.getByTestId('sidebar-project').nth(0).click();
  await expect(page.getByTestId('title')).toHaveText('Apollo');
  await ask(page, question);
}

async function openDoor(page: Page) {
  await page.getByTestId('ask-title').click();
  const door = page.getByTestId('door');
  await expect(door.getByTestId('door-find')).toBeFocused();
  return door;
}

test('Ask\'s title opens the door, with Find, New question and every conversation; the keyboard and the mouse move through it, a row jumps to its conversation at its place, and Capture closes it', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Who owns billing?');
  await expect(page.getByTestId('title')).toHaveText('Ask');
  await back(page);
  await askAtHome(page, 'When does the pilot start?');
  await back(page);
  await askInApollo(page, 'Which tests fail?');

  const title = page.getByTestId('ask-title');
  const door = page.getByTestId('door');
  const rows = door.getByTestId('door-row');
  await expect(title).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  await expect(title).not.toHaveAttribute('aria-controls');
  await title.click();
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  const dialog = page.getByRole('dialog', { name: 'Conversations' });
  await expect(dialog).toHaveAttribute('id', (await title.getAttribute('aria-controls'))!);
  await expect(dialog.getByRole('searchbox', { name: 'Find a conversation' })).toBeFocused();
  await expect(door.locator('.name')).toHaveText(['New question', 'Which tests fail?', 'When does the pilot start?', 'Who owns billing?']);
  await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
  await door.getByTestId('door-find').fill('PILOT');
  await expect(rows.locator('.name')).toHaveText(['When does the pilot start?']);
  await page.keyboard.press('Escape');
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await expect(page.getByTestId('ask-field')).toBeFocused();
  await title.click();
  await expect(door).toBeVisible();
  await page.getByTestId('ask-field').click();
  await expect(door).toHaveCount(0);
  await page.getByTestId('ask-field').press('ArrowUp');
  await expect(door.getByTestId('door-find')).toBeFocused();
  await expect(door.getByTestId('door-find')).toHaveValue('');
  await door.click({ position: { x: 3, y: 3 } });
  await expect(door).toBeVisible();
  await page.keyboard.press('Escape');
  await openDoor(page);
  await page.keyboard.press('Shift+Tab');
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await openDoor(page);
  // What the Capture shortcut has main send the page.
  await run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.send('event', { name: 'capture.open', payload: {} }); });
  await expect(page.getByTestId('compose')).toBeVisible();
  await expect(door).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('compose')).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
  await page.getByTestId('sidebar-ask').click();
  await openDoor(page);
  await page.keyboard.press('ArrowDown');
  await expect(door.getByTestId('door-new')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('question')).toHaveText(['When does the pilot start?']);
  await expect(page.getByTestId('ask-field')).toHaveAttribute('placeholder', 'Ask ECHO');
  await expect(page.getByTestId('ask-field')).toBeFocused();
  await openDoor(page);
  await expect(door.getByTestId('door-project')).toHaveText(['Apollo']);
  await rows.filter({ hasText: 'Which tests fail?' }).click();
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('question')).toHaveText(['Which tests fail?']);
  await expect(page.getByTestId('ask-field')).toHaveAttribute('placeholder', 'Ask about Apollo');
  await expect(page.getByTestId('ask-field')).toBeFocused();
});

test('a first-question research choice is regenerated after restart and finishes the same timeline row', async () => {
  run = await launch('ask-threads');
  const question = 'Who owns the launch?';
  const labels = ['Pilot launch', 'Partner launch'];
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  await run.page.getByTestId('ask-field').fill(question);
  await run.page.getByTestId('ask-field').press('Enter');
  await expect(run.page.getByTestId('choice')).toHaveText(labels);
  expect(asks()).toEqual([expect.objectContaining({ question, research_clarification: true })]);
  const pending = file()[0]!;
  const disk = readFileSync(join(run.home, TIMELINE_FILE), 'utf8');
  expect(disk).not.toContain('Partner');
  await run.close();
  run = await launch('ask-threads', { [TIMELINE_FILE]: disk });
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await page.getByTestId('sidebar-ask').click();
  await expect(page.getByTestId('pending-turn')).toContainText('Which subject did you mean?');
  await expect(page.getByTestId('choice')).toHaveCount(0);
  await page.getByTestId('resume-turn').click();
  await expect(page.getByTestId('choice')).toHaveText(labels);
  await page.getByRole('button', { name: 'Partner launch', exact: true }).click();
  await expect(page.getByTestId('turn').getByTestId('question')).toHaveText(question);
  expect(asks().map(call => call.question)).toEqual([question, question]);
  expect(asks()[0]).not.toHaveProperty('research_subjects');
  expect(asks()[1]!.research_subjects).toEqual([{ label: 'Partner launch', citation: expect.objectContaining({ kind: 'ticket', ticket_id: '10002' }) }]);
  await expect.poll(() => file()).toEqual([expect.objectContaining({ id: pending.id, text: question, question, typed: question, answer: expect.objectContaining({ reply: expect.objectContaining({ outcome: 'answered' }), subject_citations: [expect.objectContaining({ ticket_id: '10002' })] }) })]);
  const completed = readFileSync(join(run.home, TIMELINE_FILE), 'utf8');
  await run.close();
  run = await launch('ask-threads-checked', { [TIMELINE_FILE]: completed });
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  await run.page.getByTestId('sidebar-ask').click();
  await expect(run.page.getByTestId('answer')).toBeVisible();
  expect(run.calls().filter(call => call.path === '/v1/person/ask/check').flatMap(call => call.body?.items ?? []))
    .toContainEqual(expect.objectContaining({ citation: expect.objectContaining({ ticket_id: '10002' }) }));
});

test('the door stays shut while a question is on its way, and opens after with nothing left to find', async () => {
  // This Authority holds each answer until the test lets it go.
  run = await launch('ask-progress');
  const { page } = run;
  const release = join(run.home, 'release-ask');
  writeFileSync(release, '');
  await ask(page, 'When does the pilot start?');
  await back(page);
  rmSync(release);
  await page.getByTestId('ask-field').fill('Who owns billing?');
  await page.getByTestId('ask-field').press('Enter');
  await expect(page.getByTestId('asking')).toBeVisible();
  await page.getByTestId('ask-title').click();
  await page.getByTestId('ask-field').press('ArrowUp');
  await expect(page.getByTestId('door')).toHaveCount(0);
  writeFileSync(release, '');
  await expect(page.getByTestId('asking')).toHaveCount(0);
  const door = await openDoor(page);
  await expect(door.getByTestId('door-find')).toHaveValue('');
  await expect(door.getByTestId('door-row')).toHaveCount(1);
});

test('quitting during research keeps the submission and resuming it fills the original row', async () => {
  run = await launch('ask-progress');
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  await run.page.getByTestId('ask-field').fill('What changed?');
  await run.page.getByTestId('ask-field').press('Enter');
  await expect(run.page.getByTestId('asking')).toBeVisible();
  // The UI can acknowledge a click while the host is saving. The research request must follow the durable write.
  await expect.poll(() => asks().length).toBe(1);
  const first = file()[0]!;
  expect(first).not.toHaveProperty('answer');
  const disk = readFileSync(join(run.home, TIMELINE_FILE), 'utf8');
  await run.close();
  run = await launch('ask-progress', { [TIMELINE_FILE]: disk, 'release-ask': '' });
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  await run.page.getByTestId('sidebar-ask').click();
  await expect(run.page.getByTestId('pending-turn')).toContainText('This question was interrupted.');
  expect(asks()).toHaveLength(0);
  await run.page.getByTestId('resume-turn').click();
  await expect(run.page.getByTestId('turn')).toHaveCount(1);
  await expect.poll(() => file()[0]).toMatchObject({ id: first.id, text: first.text, answer: { outcome: 'answered' } });
  await ask(run.page, 'What changed?');
  await expect.poll(() => file()[1]).toMatchObject({ text: 'What changed?', answer: { outcome: 'answered' } });
  expect(file()).toHaveLength(2);
  expect(file()[1]!.id).not.toBe(first.id);
  await expect(run.page.locator('.msg.you')).toHaveText(['What changed?', 'What changed?']);
});
