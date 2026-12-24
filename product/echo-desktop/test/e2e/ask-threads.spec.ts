import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

const APOLLO = 'prj_11111111-1111-4111-8111-111111111111';
/** What the fixture's follow-up answers name as their question: a resolver's rewrite, which no one typed. */
const RESOLVED = 'Resolved:';
/** Where this computer keeps the fixture account's timeline, under the app's home. */
const TIMELINE_FOLDER = join('.local', 'share', 'echo-brain', 'person', 'ask-timeline-v1');
const TIMELINE_FILE = join(TIMELINE_FOLDER, `${createHash('sha256').update('https://authority.example mem_22222222-2222-4222-8222-222222222222').digest('hex')}.json`);

/** The Ask requests the person client sent, with what each carried. */
const asks = () => run.calls().filter(call => call.path === '/v7/person/ask').map(call => call.body ?? {});

interface Kept { id: string; text: string; question?: string; thread?: string; continues?: string[]; label?: string; carried?: string[] }

function file(): Kept[] {
  const folder = join(run.home, TIMELINE_FOLDER);
  const [name] = existsSync(folder) ? readdirSync(folder).filter(each => each.endsWith('.json')) : [];
  return name === undefined ? [] : (JSON.parse(readFileSync(join(folder, name), 'utf8')) as { turns: Kept[] }).turns;
}
/** Which thread each question is filed in, by the question that started the thread. */
function filed(): Record<string, string | undefined> {
  const turns = file();
  return Object.fromEntries(turns.map(turn => [turn.text, turns.find(first => first.id === turn.thread)?.text]));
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

/** A picture of the window in each theme, kept only when ECHO_SCREENSHOTS names a folder for them. */
async function picture(page: Page, name: string): Promise<void> {
  const folder = process.env.ECHO_SCREENSHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.mouse.move(1, 1);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(folder, `${name}-${colorScheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: null });
}

test('Ask shows one conversation and nothing that names a thread; its title opens the door, with Find, New question and every conversation, and a row jumps to its conversation at its place', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Who owns billing?');
  await expect(page.getByTestId('title')).toHaveText('Ask');
  await expect(page.getByTestId('door')).toHaveCount(0);
  await expect(page.locator('.msg.you')).toHaveText(['Who owns billing?']);
  await expect(page.getByTestId('answer').locator('.msg.echo')).toHaveCount(1);
  await expect(page.getByTestId('stamp')).toHaveText(/^Today \d{1,2}:\d{2} [AP]M$/u);
  await picture(page, 'ask-conversation');
  await back(page);
  await askAtHome(page, 'When does the pilot start?');
  await expect(page.getByTestId('question')).toHaveText(['When does the pilot start?']);
  await back(page);
  await askInApollo(page, 'Which tests fail?');
  // The list of conversations goes even when empty. A project Ask carries only that project's: Apollo had none, so its list
  // is empty though Home has two.
  expect(asks().map(body => body.threads)).toEqual([[], [], []]);
  expect(asks().map(body => 'previous' in body)).toEqual([false, true, false]);
  expect(asks().map(body => body.labels)).toEqual([true, true, true]);
  expect(asks()[2]).toMatchObject({ question: 'Which tests fail?', project_id: APOLLO });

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
  await expect(dialog.getByRole('list')).toHaveCount(1);
  await expect(door.locator('.name')).toHaveText(['New question', 'Which tests fail?', 'When does the pilot start?', 'Who owns billing?']);
  await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
  await expect(door.getByTestId('door-project')).toHaveCount(0);
  await picture(page, 'ask-door');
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
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await title.click();
  await expect(door.getByTestId('door-find')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
  await expect(page.getByTestId('ask-title')).toHaveCount(0);
  await page.getByTestId('sidebar-ask').click();
  await expect(page.getByTestId('question')).toHaveText(['Which tests fail?']);
  await openDoor(page);
  await rows.nth(0).click();
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('question')).toHaveText(['Which tests fail?']);
  await expect(page.getByTestId('ask-field')).toHaveAttribute('placeholder', 'Ask about Apollo');
  await expect(page.getByTestId('ask-field')).toBeFocused();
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
  await expect(rows.filter({ has: page.getByTestId('door-project') }).locator('.name')).toHaveText(['Which tests fail?']);
  await expect(door.getByTestId('door-project')).toHaveText(['Apollo']);
  await rows.filter({ hasText: 'Which tests fail?' }).click();
  await expect(page.getByTestId('question')).toHaveText(['Which tests fail?']);
  await expect(page.getByTestId('ask-field')).toHaveAttribute('placeholder', 'Ask about Apollo');
  await ask(page, 'and who fixes them?');
  expect(asks().at(-1)).toMatchObject({ question: 'and who fixes them?', project_id: APOLLO, previous: { purpose: 'follow_up', question: 'Which tests fail?' } });
  expect(asks().at(-1)!.threads).toEqual([]);
  await expect.poll(filed).toEqual({ 'Who owns billing?': 'Who owns billing?', 'When does the pilot start?': 'When does the pilot start?',
    'Which tests fail?': 'Which tests fail?', 'and who fixes them?': 'Which tests fail?' });
  await openDoor(page);
  await expect(rows.nth(0).locator('.name')).toHaveText('Which tests fail, and who fixes them');
  await page.keyboard.press('Escape');
  await openDoor(page);
  await rows.filter({ hasText: 'Who owns billing?' }).click();
  await expect(page.locator('.msg.you')).toHaveText(['Who owns billing?', 'When does the pilot start?']);
  await back(page);
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.getByTestId('sidebar-home')).toHaveAttribute('aria-current', 'page');
});

test('"New question", behind the door, keeps the transcript, and the next question is asked with nothing carried and starts a conversation of its own', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'When does the pilot start?');
  const door = await openDoor(page);
  await door.getByTestId('door-new').click();
  await expect(door).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await expect(page.locator('.msg.you')).toHaveText(['When does the pilot start?']);
  await expect(page.getByTestId('ask-field')).toBeFocused();
  await ask(page, 'is the pilot on track?');
  expect(asks().at(-1)).toEqual({ schema_version: 3, question: 'is the pilot on track?', labels: true, places: true, research_clarification: true });
  await expect(page.getByTestId('question')).toHaveText(['is the pilot on track?']);
  await expect.poll(filed).toEqual({ 'When does the pilot start?': 'When does the pilot start?', 'is the pilot on track?': 'is the pilot on track?' });
  await ask(page, 'and who decides?');
  expect(asks().at(-1)).toMatchObject({ previous: { purpose: 'follow_up', question: 'is the pilot on track?' } });
});


test('a named callback goes to the older subject without swapping the visible chat', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Who owns billing?');
  await ask(page, 'When does the pilot start?');
  await ask(page, 'Who approves billing invoices?');
  expect(asks().at(-1)).toMatchObject({ question: 'Who approves billing invoices?', previous: { question: 'Who owns billing?', candidate: true } });
  await expect(page.locator('.msg.you')).toHaveText(['Who owns billing?', 'When does the pilot start?', 'Who approves billing invoices?']);
  for (const note of ['clarify', 'moved-note', 'continues-note', 'placed-undo']) await expect(page.getByTestId(note)).toHaveCount(0);
  await expect.poll(() => file().map(row => row.text)).toEqual(['Who owns billing?', 'When does the pilot start?', 'Who approves billing invoices?']);
});

test('a conversation an answer names as the same thing is linked to the one the question lands in: the turn names it, no turn moves, and they are one conversation from then on', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Who owns billing?');
  await back(page);
  await askAtHome(page, 'Is the ledger closed?');
  await back(page);
  await askAtHome(page, 'When does the pilot start?');
  const question = 'who approves billing invoices, same as ledger?';
  await ask(page, question);
  expect(asks().at(-1)).toMatchObject({ question, previous: { purpose: 'follow_up', question: 'Who owns billing?' } });
  expect(asks().at(-1)!.previous).not.toHaveProperty('earlier');
  await expect.poll(filed).toEqual({ 'Who owns billing?': 'Who owns billing?', 'Is the ledger closed?': 'Is the ledger closed?',
    'When does the pilot start?': 'When does the pilot start?', [question]: 'Who owns billing?' });
  const ledger = file().find(turn => turn.text === 'Is the ledger closed?')!;
  expect(file().find(turn => turn.text === question)!.continues).toEqual([ledger.id]);
  expect(file().filter(turn => turn.text !== question).every(turn => turn.continues === undefined)).toBe(true);
  await expect(page.locator('.msg.you')).toHaveText(['Who owns billing?', 'Is the ledger closed?', 'When does the pilot start?', question]);
  await expect(page.getByTestId('continues-note')).toHaveCount(0);
  await expect(page.getByTestId('toast')).toHaveCount(0);
  const door = await openDoor(page);
  await expect(door.getByTestId('door-row')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await back(page);
  await askAtHome(page, 'an unrelated one: what is for lunch?');
  expect((asks().at(-1)!.threads as { questions: string[] }[]).map(thread => thread.questions)).toEqual([
    ['When does the pilot start?']]);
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

test('quotes the original message in place after restart and answers the delivery question from a current record', async () => {
  run = await launch('ask-threads-checked');
  const words = 'I’ll send Maya the July inventory sheet.  Keep the “pilot” notes attached.';
  const question = 'What exactly did I say I would send Maya?';
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(run.page, words);
  await ask(run.page, question);
  const recalled = () => run.page.getByTestId('recalled-message');
  await expect(recalled()).toBeVisible();
  expect(await recalled().textContent()).toBe(words);
  // The reply is kept on this computer a moment after it shows: wait for its row, recalled message and all.
  const [source] = file();
  await expect.poll(() => file()[1]).toMatchObject({ recalled: [{ turn: source!.id }] });
  const disk = readFileSync(join(run.home, TIMELINE_FILE), 'utf8');
  await run.close();
  run = await launch('ask-threads-checked', { [TIMELINE_FILE]: disk });
  await expect(run.page.getByTestId('sidebar-project')).toHaveCount(2);
  await run.page.getByTestId('sidebar-ask').click();
  expect(await recalled().textContent()).toBe(words);
  await run.page.getByRole('button', { name: 'Earlier message', exact: true }).click();
  await expect(run.page.locator(`[data-turn="${source!.id}"] .msg.you`).first()).toBeFocused();
  await ask(run.page, 'Did I send it?');
  const current = run.page.getByTestId('turn').last();
  await expect(current.getByTestId('recalled-message')).toHaveCount(0);
  await expect(current.getByTestId('answer')).toContainText('The July inventory sheet was sent to Maya.');
  await ask(run.page, 'What did I say I would send Maya, and was it sent?');
  const mixed = run.page.getByTestId('turn').last();
  expect(await mixed.getByTestId('recalled-message').textContent()).toBe(words);
  await expect(mixed.getByTestId('answer')).toContainText('The July inventory sheet was sent to Maya.');
  await back(run.page);
  await run.page.getByTestId('sidebar-ask').click();
  await run.page.getByTestId('turn').last().getByTestId('ask-again').click();
  const refreshed = run.page.getByTestId('turn').last();
  await expect(refreshed.getByTestId('answer')).toContainText('Maya confirmed receipt of the July inventory sheet.');
  expect(await refreshed.getByTestId('recalled-message').textContent()).toBe(words);
  expect(asks().at(-1)).toMatchObject({ question: 'Was the July inventory sheet sent to Maya?', previous: { purpose: 'ask_again' } });
});

test('an older implicit subject asks for clarification and a typed reply after restart completes the original question', async () => {
  const old = '11111111-1111-4111-8111-111111111111';
  const asked = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
  const pilot = 'When does the pilot start?';
  run = await launch('ask-threads', { [TIMELINE_FILE]: JSON.stringify({ schema_version: 1, kind: 'echo-desktop-ask-timeline-v1', turns: [{
    id: old, asked_at: asked, text: pilot, question: pilot, typed: pilot, follows: null, thread: old, carried: [], scope: { kind: 'global' },
    answer: { scope: { kind: 'global' }, sources: [], outcome: 'not_found', parts: [{ question: pilot, status: 'not_found', statements: [] }] },
  }] }) });
  const { page } = run;

  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await page.getByTestId('ask-field').fill('Did it ship?');
  await page.getByTestId('ask-field').press('Enter');
  await expect(page.getByTestId('choice')).toHaveText(['The pilot']);
  const pending = file().at(-1)!;
  expect(pending).not.toHaveProperty('answer');
  expect(asks().at(-1)).toMatchObject({ previous: { candidate: true, question: pilot } });
  // Start a new Electron process with exactly the account file written by the first.
  const disk = readFileSync(join(run.home, TIMELINE_FILE), 'utf8');
  await run.close();
  run = await launch('ask-threads', { [TIMELINE_FILE]: disk });
  const resumed = run.page;
  await expect(resumed.getByTestId('sidebar-project')).toHaveCount(2);
  await resumed.getByTestId('sidebar-ask').click();
  await expect(resumed.getByTestId('pending-turn')).toContainText('Which subject did you mean?');
  expect(asks()).toHaveLength(0);
  await resumed.getByTestId('ask-field').fill('The March pilot.');
  await resumed.getByTestId('ask-field').press('Enter');
  await expect(resumed.getByTestId('clarification-reply')).toHaveText('The March pilot.');
  await expect(resumed.getByTestId('pending-turn')).toHaveCount(0);
  expect(asks().at(-1)!.question).toBe('Did it ship?\nThe March pilot.');
  await expect.poll(() => file().at(-1)).toMatchObject({ id: pending.id, text: 'Did it ship?', clarification: 'The March pilot.', answer: { outcome: 'answered' } });
  expect(file()).toHaveLength(2);
});

test('a label is kept only when every word of it was typed in the conversation: one a model made up is dropped, and the conversation keeps the name it had', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'When does the pilot start?');
  // The fixture labels this one with words no one typed.
  await ask(page, 'mislabel it: who runs the pilot?');
  await expect.poll(() => file().map(turn => turn.label)).toEqual([undefined, undefined]);
  const door = await openDoor(page);
  await expect(door.getByTestId('door-row').locator('.name')).toHaveText(['When does the pilot start?']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-view')).not.toContainText('Invented by the model');
  await ask(page, 'and who pays?');
  await expect.poll(() => file().at(-1)?.label).toBe('When does the pilot start, and who pays');
  await ask(page, 'for how long?');
  expect(asks().at(-1)).toMatchObject({ previous: { label: 'When does the pilot start, and who pays' } });
});

test('a question a model wrote is sent again only while every turn its request carried is still readable, one from a linked conversation included', async () => {
  // In this mode the source check answers, and never finds the follow-up that an answer about what was drafted cites.
  run = await launch('ask-threads-checked');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'What was drafted last week?');
  await (await openDoor(page)).getByTestId('door-new').click();
  await ask(page, 'When does the pilot start?');
  await ask(page, 'and who decided?');
  const rewrite = `${RESOLVED} and who decided? (after "When does the pilot start?")`;
  await ask(page, 'and since when?');
  expect(asks().at(-1)).toMatchObject({ previous: { purpose: 'follow_up', question: rewrite, earlier: [{ question: 'When does the pilot start?' }] } });
  // An answer says the other conversation is the same thing, so its turn links it in. That one turn cites what this
  // person can no longer read, and it is now among the older turns of this conversation that ride on a follow-up.
  const before = asks().length;
  await ask(page, 'and by whom, same as week?');
  await ask(page, 'and why?');
  await ask(page, 'and then?');
  const [linking, first, second] = asks().slice(before) as { question: string; previous: { question: string; earlier: { question: string; statements: unknown[] }[] } }[];
  expect(linking!.previous.earlier.map(each => each.question)).toEqual(['When does the pilot start?', 'and who decided?']);
  expect(first!.previous.question).toBe(`${RESOLVED} and by whom, same as week? (after "${RESOLVED} and since when? (after "${rewrite}")")`);
  expect(first!.previous.earlier.map(each => [each.question, each.statements.length])).toEqual([
    ['What was drafted last week?', 0], ['When does the pilot start?', 1], ['and who decided?', 1], ['and since when?', 1]]);
  expect(second!.previous.question).toBe('and why?');
  expect(JSON.stringify(second)).not.toContain(`${RESOLVED} and why?`);
  expect(JSON.stringify([linking, first, second])).not.toContain('Confirm the trace');
  const drafted = file().find(turn => turn.text === 'What was drafted last week?')!;
  expect(file().find(turn => turn.text === 'and why?')!.carried).toContain(drafted.id);
  expect(filed()['What was drafted last week?']).toBe('What was drafted last week?');
});


test('ambiguous callbacks use the same row and Home never sends project conversation history', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await askInApollo(page, 'Which tests fail?');
  await back(page);
  await askAtHome(page, 'Who owns billing?');
  await ask(page, 'When does the pilot start?');
  await ask(page, 'Is the ledger closed?');
  await page.getByTestId('ask-field').fill('The billing or pilot release?');
  await page.getByTestId('ask-field').press('Enter');
  const choices = page.getByTestId('clarify').getByTestId('choice');
  await expect(choices).toHaveCount(3);
  const row = file().at(-1)!;
  const sent = asks().at(-1)!;
  expect(JSON.stringify(sent)).not.toContain('Which tests fail?');
  await choices.filter({ hasText: 'Who owns billing?' }).click();
  await expect(page.getByTestId('clarify')).toHaveCount(0);
  await expect.poll(() => file().at(-1)).toMatchObject({ id: row.id, answer: { outcome: 'answered' } });
  await expect(page.locator('.msg.you')).toHaveText(['Who owns billing?', 'When does the pilot start?', 'Is the ledger closed?', 'The billing or pilot release?']);
  expect(asks().at(-1)).toMatchObject({ previous: { question: 'Who owns billing?' } });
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

test('Capture opened by its shortcut over the door closes it and keeps its own Escape and the keyboard: a Return then never picks a conversation behind it', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Who owns billing?');
  await ask(page, 'unrelated, what is for lunch?');
  const door = await openDoor(page);
  await door.getByTestId('door-find').fill('billing');
  await expect(door.getByTestId('door-row').locator('.name')).toHaveText(['Who owns billing?']);
  // A Return, then an Escape, as Capture comes up over Ask, as if pressed before Capture takes the keyboard: sent from the
  // find field if it is still there, and from wherever the keyboard is otherwise (the platforms differ in which). The page
  // is watching before main is asked for Capture: main's message can otherwise open it first on a slow runner, and then
  // nothing is ever pressed.
  type Watching = { pressed: Promise<void> };
  await page.evaluate(() => {
    (window as unknown as Watching).pressed = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-testid="compose"]')) return;
        observer.disconnect();
        const target = document.querySelector('[data-testid="door-find"]') ?? document.activeElement ?? document.body;
        for (const key of ['Enter', 'Escape']) target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        resolve();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  // What ⌘⇧E has main send the page.
  await run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.send('event', { name: 'capture.open', payload: {} }); });
  await page.evaluate(() => (window as unknown as Watching).pressed);
  // Neither key was the door's: it closed as Capture came up. The Escape was Capture's, which closed, leaving Ask as it was.
  await expect(page.getByTestId('compose')).toHaveCount(0);
  await expect(page.getByTestId('door')).toHaveCount(0);
  await expect(page.getByTestId('ask-view')).toBeVisible();
  await expect(page.locator('.msg.you').last()).toHaveText('unrelated, what is for lunch?');
});

test('an answer that does not say where a question asked with the conversations belongs is refused and its submission remains available', async () => {
  // This Authority names the question and leaves out its place.
  run = await launch('ask-threads-unplaced');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await page.getByTestId('ask-field').fill('When does the pilot start?');
  await page.getByTestId('ask-field').press('Enter');
  await expect(page.getByTestId('ask-error')).toHaveText('ECHO sent back something this app could not read. Try again, or update the app.');
  await expect(page.getByTestId('turn')).toHaveCount(0);
  expect(asks()).toEqual([{ schema_version: 3, question: 'When does the pilot start?', threads: [], labels: true, places: true, research_clarification: true }]);
  expect(file()).toMatchObject([{ text: 'When does the pilot start?' }]);
  expect(file()[0]).not.toHaveProperty('answer');
});

test('from a person\'s only conversation a new subject starts a second one: the question carries an empty list', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'When does the pilot start?');
  // The first question ever is one to be placed too: its list is empty.
  expect(asks()[0]).toEqual({ schema_version: 3, question: 'When does the pilot start?', threads: [], labels: true, places: true, research_clarification: true });
  await ask(page, 'who decided that?');
  expect(asks()[1]).toMatchObject({ previous: { purpose: 'follow_up', question: 'When does the pilot start?' }, threads: [] });
  await expect(page.getByTestId('question')).toHaveText(['When does the pilot start?', 'who decided that?']);
  // The list still goes, empty, so the answer can say the subject is new.
  await ask(page, 'an unrelated one: what is for lunch?');
  expect(asks()[2]).toMatchObject({ question: 'an unrelated one: what is for lunch?', previous: { purpose: 'follow_up' }, threads: [] });
  await expect(page.locator('.msg.you').last()).toHaveText('an unrelated one: what is for lunch?');
  await expect(page.getByTestId('placed-undo')).toHaveCount(0);
  await expect(page.locator('.note:not(.stamp)')).toHaveCount(0);
  await expect.poll(filed).toEqual({ 'When does the pilot start?': 'When does the pilot start?', 'who decided that?': 'When does the pilot start?',
    'an unrelated one: what is for lunch?': 'an unrelated one: what is for lunch?' });
  const door = await openDoor(page);
  await expect(door.getByTestId('door-row').locator('.name')).toHaveText(['an unrelated one: what is for lunch?', 'When does the pilot start, who decided that']);
});

test('selecting an earlier message anchors the next question in that same chat', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'March pilot?');
  await ask(page, 'June billing release?');
  await page.getByRole('button', { name: 'Follow up on: March pilot?' }).click();
  await ask(page, 'Did it ship?');
  const sent = asks().at(-1)!;
  expect(sent.previous).toMatchObject({ question: 'March pilot?' });
  expect(sent.previous).not.toHaveProperty('candidate');
  expect(sent).not.toHaveProperty('threads');
  await expect(page.locator('.msg.you')).toHaveText(['March pilot?', 'June billing release?', 'Did it ship?']);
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
