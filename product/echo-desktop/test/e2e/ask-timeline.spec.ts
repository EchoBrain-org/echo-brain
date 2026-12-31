// The Ask timeline (ADR-0047), in the real app with the fixture Authority:
// kept on this computer through navigation, earlier turns folded to lines
// that open as they were, what you can no longer read left out, follow-ups
// carrying readable evidence, and a project's dot with its New rows.
import { expect, test, type Page } from '@playwright/test';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

/** The Ask requests the person client sent to `/v7`, Ask's one route, with what each carried. */
const asks = () => run.calls().filter(call => call.path === '/v7/person/ask').map(call => call.body ?? {});

/** A question from the bar, answered: with Ask open it continues the conversation; from a page it opens Ask. */
async function ask(page: Page, question: string): Promise<void> {
  await page.getByTestId('ask-field').fill(question);
  await page.getByTestId('ask-field').press('Enter');
  // Answered: the newest turn in full is this one, and nothing is on its way.
  await expect(page.getByTestId('turn').last().getByTestId('question')).toHaveText(question);
  await expect(page.getByTestId('asking')).toHaveCount(0);
}

/** Back from Ask to the page it was opened over. */
async function back(page: Page): Promise<void> {
  await page.getByTestId('back').click();
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
}

test('the timeline stays through navigation, on this computer only, Ask shows one thread, and the bar reopens a question at its turn in its thread', async () => {
  run = await launch();
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await expect(page.getByTestId('suggestions')).toHaveCount(0);
  await ask(page, 'What did we agree?');
  // With Ask open the next question continues the thread.
  await ask(page, 'Who approved it?');
  await expect(page.getByTestId('question')).toHaveText(['What did we agree?', 'Who approved it?']);
  await back(page);
  await page.getByTestId('sidebar-project').nth(0).click();
  await expect(page.getByTestId('title')).toHaveText('Apollo');
  await ask(page, 'What is left in Apollo?');
  // One conversation on the page (ADR-0056, ADR-0057): a question asked from a page starts its own, the others are not
  // on it, and nothing names or lists them.
  await expect(page.getByTestId('question')).toHaveText(['What is left in Apollo?']);
  await expect(page.getByTestId('timeline-row')).toHaveCount(0);
  await expect(page.getByTestId('door')).toHaveCount(0);
  // From a page a question carries no earlier turn; typed after an answer, in its thread, it carried the turn before it.
  // Each carried the list of threads it could be placed in, empty here: nothing from outside a project rides on its Ask.
  expect(asks().map(body => 'previous' in body)).toEqual([false, true, false]);
  expect(asks().map(body => body.project_id)).toEqual([undefined, undefined, 'prj_11111111-1111-4111-8111-111111111111']);
  expect(asks().map(body => body.threads)).toEqual([[], [], []]);
  // Kept in one owner-only file for the account, beside the session.
  const folder = join(run.home, '.local', 'share', 'echo-brain', 'person', 'ask-timeline-v1');
  // The answer renders before its atomic save finishes. Wait for the committed file, without a temporary write beside it.
  let files: string[] = [];
  await expect.poll(() => { files = readdirSync(folder); return files; }).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.json$/u)]);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder, files[0]!)).mode & 0o777).toBe(0o600);

  // Home's empty bar suggests every question asked, newest first; one opens its thread at its turn without asking again.
  await back(page);
  await page.getByTestId('sidebar-home').click();
  await page.getByTestId('ask-field').click();
  const suggestions = page.getByTestId('suggestion');
  await expect(suggestions.first()).toHaveText('What is left in Apollo?');
  await expect(page.locator('[data-testid="suggestion"][data-asked="true"]')).toHaveText(['What is left in Apollo?', 'Who approved it?', 'What did we agree?']);
  await page.getByTestId('ask-field').press('ArrowUp');
  await expect(suggestions.last()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('ask-field')).toHaveAttribute('aria-activedescendant', 'ask-suggestion-2');
  await page.getByTestId('ask-field').press('Enter');
  // Its conversation: the latest question in full, and the one chosen as typed, opened on its answer as it was, with
  // no scope line or date under any question.
  await expect(page.getByTestId('question')).toHaveText(['Who approved it?']);
  await expect(page.getByTestId('timeline-question')).toHaveText(['What did we agree?']);
  await expect(page.getByTestId('opened-turn')).toContainText('We agreed to ship Apollo with annual plans first.');
  await expect(page.getByTestId('opened-turn').getByTestId('ask-again')).toBeVisible();
  // Show less folds it to its reply's first message, which opens it again.
  const row = page.getByTestId('timeline-row');
  await expect(row).toHaveCount(0);
  await page.getByTestId('timeline-fold').click();
  await expect(page.getByTestId('opened-turn')).toHaveCount(0);
  await expect(row).toHaveText('We agreed to ship Apollo with annual plans first.');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  expect(asks()).toHaveLength(3);
});

test('an earlier turn opens from its reply\'s first message, with what you can no longer read left out', async () => {
  run = await launch('ask-timeline-unreadable');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'What is open on THERM?');
  await ask(page, 'and who has it?');
  await back(page);
  // The sidebar's Ask opens the conversation again: its latest turn in full, the one before short, as typed with its
  // reply's first message.
  await page.getByTestId('sidebar-ask').click();
  await expect(page.getByTestId('question')).toHaveText(['and who has it?']);
  await expect(page.getByTestId('timeline-question')).toHaveText(['What is open on THERM?']);
  // Opening the conversation checked its turns' sources in one read: the follow-up is no longer yours.
  const row = page.getByTestId('timeline-row');
  await expect(row).toHaveText('THERM-482, Sensor drift, is open.');
  await row.click();
  const opened = page.getByTestId('opened-turn');
  await expect(opened.getByTestId('statement-text')).toHaveText(['THERM-482, Sensor drift, is open.', 'The DVT plan moved the retest to Oct 30.']);
  await expect(opened).not.toContainText('Confirm the trace');
  await expect(opened.getByTestId('sources-toggle')).toHaveText(/^2 sources$/u);
  await expect(opened.getByTestId('citation')).toHaveCount(0);
  await opened.getByTestId('sources-toggle').click();
  await expect(opened.getByTestId('source-row')).toHaveText(['THERM-482 · Sensor drift', 'DVT plan']);
  await expect(opened.getByText('Confirm the trace', { exact: false })).toHaveCount(0);
  // The checks say what you can read, and nothing of a ticket: no label, and no marker.
  const checks = run.calls().filter(call => call.path === '/v1/person/ask/check');
  expect(checks.length).toBeGreaterThan(0);
  expect(JSON.stringify(checks.map(call => call.body))).not.toContain('Sensor drift');
  expect(JSON.stringify(checks.map(call => call.body))).not.toContain('"marker"');
  await ask(page, 'who owns it?');
  await expect(page.getByTestId('turn').last().getByTestId('statement-text')).toHaveText(['Dev owns THERM-482, since Oct 21.']);
  const followUp = asks().at(-1)!;
  expect(followUp).toMatchObject({ question: 'who owns it?', previous: { purpose: 'follow_up', question: 'What is open on THERM?' } });
  expect(JSON.stringify(followUp.previous)).not.toContain('Confirm the trace');
});

test('a project with something new from someone else has a dot until you open it, and its new row says New for that visit', async () => {
  run = await launch('project-activity');
  const { page, app } = run;
  const apollo = page.getByTestId('sidebar-project').nth(0);
  await expect(apollo).toHaveText(/Apollo$/u);
  // Seen for the first time: no dot.
  await expect.poll(() => run.calls().filter(call => call.path === '/v1/person/project-activity').length).toBeGreaterThan(0);
  await expect(page.getByTestId('project-news')).toHaveCount(0);
  // Mina adds a note to Apollo; the next check reads it.
  writeFileSync(join(run.home, 'activity-arrived'), '');
  await emit(app, 'echo-test:wake');
  await expect(apollo.getByTestId('project-news')).toHaveCount(1);
  await expect(page.getByTestId('sidebar-project').nth(1).getByTestId('project-news')).toHaveCount(0);
  await apollo.click();
  await expect(page.getByTestId('title')).toHaveText('Apollo');
  await expect(page.getByTestId('project-news')).toHaveCount(0);
  const fresh = page.getByTestId('feed-row').filter({ hasText: 'Launch checklist v2' });
  await expect(fresh.getByTestId('item-new')).toHaveText('New');
  await expect(page.getByTestId('item-new')).toHaveCount(1);
  // The next visit: nothing new since.
  await page.getByTestId('sidebar-home').click();
  await apollo.click();
  await expect(page.getByTestId('feed-row').filter({ hasText: 'Launch checklist v2' })).toHaveCount(1);
  await expect(page.getByTestId('item-new')).toHaveCount(0);
});


test('notes captured elsewhere light their destination and update an opened feed', async () => {
  run = await launch('capture-activity', {}, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page, app } = run;
  const apollo = page.getByTestId('sidebar-project').first();
  const onlyMe = page.getByTestId('sidebar-only-me');
  const home = page.getByTestId('sidebar-home');
  const projectNews = apollo.getByTestId('project-news');
  const privateNews = onlyMe.getByTestId('only-me-news');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const activityReads = () => run.calls().filter(call => call.path === '/v1/person/project-activity' && call.query.includes('include_own_notes')).length;
  await expect.poll(activityReads).toBeGreaterThan(0);
  await expect(page.getByTestId('project-news')).toHaveCount(0);
  await expect(privateNews).toHaveCount(0);
  await home.focus();
  const pulses = await page.evaluateHandle(() => {
    const starts: string[] = [];
    document.addEventListener('animationstart', event => {
      if (event.target instanceof HTMLElement && event.target.matches('.news-dot')) starts.push(event.target.dataset.testid!);
    });
    return starts;
  });
  const animationStarts = () => pulses.evaluate(starts => [...starts].sort());
  const expected = ['only-me-news', 'project-news'];
  const captures = [
    { title: 'Private capture from the phone', at: new Date().toISOString(), private: true },
    { title: 'Project capture from the phone', at: new Date().toISOString(), private: false },
  ];
  const arrived = () => writeFileSync(join(run.home, 'captures-arrived'), JSON.stringify(captures));
  arrived();
  await emit(app, 'echo-test:wake');
  await expect(projectNews).toBeVisible();
  await expect(privateNews).toBeVisible();
  await expect.poll(animationStarts).toEqual(expected);
  await expect.poll(() => page.locator('.news-dot').evaluateAll(dots => dots.flatMap(dot => dot.getAnimations()).length)).toBe(0);
  await expect(home).toBeFocused();
  await expect(home).toHaveAttribute('aria-current', 'page');

  const reads = activityReads();
  await emit(app, 'echo-test:wake');
  await expect.poll(activityReads).toBeGreaterThan(reads);
  await expect(page.getByTestId('home')).not.toContainText(captures[0]!.title);
  expect(run.calls().filter(call => call.path === '/v1/person/list')).toHaveLength(0);
  const expectSteadyDots = async () => {
    await expect(projectNews).toHaveCSS('animation-name', 'none');
    await expect(privateNews).toHaveCSS('animation-name', 'none');
    expect(await animationStarts()).toEqual(expected);
  };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expectSteadyDots();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expectSteadyDots();
  const toggle = page.getByTestId('sidebar-toggle');
  await toggle.click();
  await expect(onlyMe).toBeHidden();
  await toggle.click();
  await expect(projectNews).toBeVisible();
  await expect(privateNews).toBeVisible();
  await expectSteadyDots();
  await onlyMe.click();
  await expect(page.getByTestId('only-me-row').filter({ hasText: captures[0]!.title })).toBeVisible();
  await expect(privateNews).toHaveCount(0);
  await expect(projectNews).toBeVisible();
  expect(await animationStarts()).toEqual(expected);
  await apollo.click();
  await expect(page.getByTestId('feed-row').filter({ hasText: captures[1]!.title })).toBeVisible();
  await expect(projectNews).toHaveCount(0);
  captures.push({ title: 'Another phone capture', at: new Date().toISOString(), private: false });
  arrived();
  await emit(app, 'echo-test:wake');
  await expect(page.getByTestId('feed-row').filter({ hasText: captures[2]!.title })).toBeVisible();
  await expect(projectNews).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await home.click();
  captures.push(
    { title: 'Another private capture', at: new Date().toISOString(), private: true },
    { title: 'Another project capture', at: new Date().toISOString(), private: false },
  );
  arrived();
  await emit(app, 'echo-test:wake');
  await expect(projectNews).toBeVisible();
  await expect(privateNews).toBeVisible();
  await expectSteadyDots();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expectSteadyDots();
});
