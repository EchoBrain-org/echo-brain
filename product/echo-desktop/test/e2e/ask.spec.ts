import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, launch, sizeTo, type Launched } from './launch.js';
import { captureOpenExternal } from './native.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

const RECORD = `sha256:${'5'.repeat(64)}`;
const recordReads = () => run.calls().filter(call => call.method === 'GET' && call.path === '/v1/person/records');
const evidenceReads = () => run.calls().filter(call => call.path === '/v2/person/ask/source');

async function askFromHome(page: Page, question: string): Promise<void> {
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await page.getByTestId('ask-field').fill(question);
  await page.getByTestId('ask-field').press('Enter');
}

test('global Ask reads Jira live and opens its ticket inline', async () => {
  run = await launch('ask-ticket');
  const { page, app } = run;
  const question = 'Open one Jira ticket I can access and tell me its title.';
  const permalink = 'https://example.atlassian.net/browse/ECHO-7';
  const opened = await captureOpenExternal(app);
  await askFromHome(page, question);
  await expect(page.getByTestId('answer')).toBeVisible();
  expect(run.calls().filter(call => call.path.endsWith('/person/ask')).map(call => ({ path: call.path, body: call.body })))
    // A typed question is one to be placed among your conversations (ADR-0056): with none yet, the list it carries is
    // empty. The desktop requests labels and accepts clarification from research.
    .toEqual([{ path: '/v7/person/ask', body: { schema_version: 3, question, threads: [], labels: true, places: true, research_clarification: true } }]);
  await expect(page.getByTestId('statement-text')).toHaveText('ECHO-7 is titled Jira launch.');
  await expect(page.getByTestId('citation')).toHaveCount(0);
  await expect(page.getByTestId('statement-private')).toHaveCount(0);
  // No lock in the answer: ECHO reads the ticket with your own access (ADR-0049).
  await expect(page.getByTestId('answer').getByRole('img', { name: /only you/i })).toHaveCount(0);
  // The sources start as the one quiet line under the answer; it opens onto their rows (ADR-0045, ADR-0049).
  const sources = page.getByTestId('sources-toggle');
  await expect(sources).toHaveText(/^1 source$/);
  await expect(sources).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('source-row')).toHaveCount(0);
  await sources.click();
  await expect(sources).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('source-row')).toHaveText('ECHO-7 · Jira launch');
  await expect(page.getByTestId('source-lock')).toHaveCount(0);
  await page.getByTestId('source-row').click();
  const pane = page.getByTestId('source-detail');
  await expect(pane).toContainText('Ticket');
  await expect(pane.getByTestId('open-ticket-source')).toHaveAttribute('title', permalink);
  expect(await opened()).toEqual([]);
  await pane.getByTestId('open-ticket-source').click();
  await expect.poll(opened).toEqual([permalink]);
  expect(evidenceReads()).toHaveLength(0);
  expect(recordReads()).toHaveLength(0);
  // The renderer cannot turn this narrow IPC method into an arbitrary URL opener, nor open a link by a kind no answer has.
  for (const [kind, url] of [['ticket', 'javascript:alert(1)'], ['ticket', 'file:///etc/passwd'], ['ticket', 'http://example.atlassian.net/browse/ECHO-7'],
    ['ticket', `${permalink}?redirect=evil`], ['slack', 'https://acme.slack.com/archives/C01ABCDEF/p1758873600000100']]) {
    expect(await page.evaluate(([kind, permalink]) =>
      (window as unknown as { echo: { rpc(method: string, params: object): Promise<unknown> } })
        .echo.rpc('source.openExternal', { kind, permalink }), [kind, url]))
      .toEqual({ ok: false, failure: { code: 'invalid_request', retryable: false } });
  }
  expect(await opened()).toEqual([permalink]);
});

test('a long source list opens by kind and a row still opens the correct source', async () => {
  run = await launch('ask-inline-many');
  const { page, app } = run;
  const opened = await captureOpenExternal(app);
  await askFromHome(page, 'Which checks have both a ticket and a plan?');
  const answer = page.getByTestId('answer');
  await expect(answer.getByTestId('statement-text')).toHaveCount(11);
  await expect(answer.getByTestId('citation')).toHaveCount(0);
  const footer = page.getByTestId('sources-toggle');
  await expect(footer).toHaveText('22 sources');
  await expect(footer).toHaveAttribute('aria-expanded', 'false');
  await footer.click();
  const tickets = page.getByTestId('source-section').filter({ hasText: /^11 tickets$/iu });
  const pages = page.getByTestId('source-section').filter({ hasText: /^11 pages$/iu });
  await expect(tickets).toHaveAttribute('aria-expanded', 'false');
  await expect(pages).toHaveAttribute('aria-expanded', 'false');
  const rows = page.getByTestId('source-row');
  await expect(rows).toHaveCount(0);

  await pages.click();
  await expect(rows).toHaveCount(11);
  const lastPlan = rows.filter({ hasText: 'Field diagnostics plan' });
  await lastPlan.click();
  const detail = page.getByTestId('source-detail');
  await expect(detail).toHaveCount(1);
  await expect(detail).toContainText('Field diagnostics plan');
  const planLink = 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=40110';
  await expect(detail.getByTestId('open-page-source')).toHaveAttribute('title', planLink);
  await detail.getByTestId('open-page-source').click();
  await expect.poll(opened).toEqual([planLink]);
  await expect(lastPlan).toHaveAttribute('aria-expanded', 'true');
  await detail.getByTestId('source-close').click();
  await expect(lastPlan).toBeFocused();
  await pages.click();
  await expect(rows).toHaveCount(0);
  await tickets.click();
  await expect(rows).toHaveCount(11);
  const chosen = rows.filter({ hasText: 'THERM-110 · Field diagnostics' });
  await chosen.click();
  const permalink = 'https://example.atlassian.net/browse/THERM-110';
  await expect(detail.getByTestId('open-ticket-source')).toHaveAttribute('title', permalink);
  await detail.getByTestId('open-ticket-source').click();
  await expect.poll(opened).toEqual([planLink, permalink]);
  await tickets.click();
  await expect(detail).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  expect(evidenceReads()).toHaveLength(0);
});

test('the privacy hint belongs only to a sentence citing ECHO-private evidence', async () => {
  run = await launch('ask-inline-privacy');
  const { page } = run;
  await askFromHome(page, 'What did the team agree about pricing?');
  const statements = page.getByTestId('statement');
  await expect(statements).toHaveCount(4);
  const privateHint = (text: string) => statements.filter({ hasText: text }).getByTestId('statement-private');
  await expect(privateHint('The team agreed')).toHaveCount(0);
  await expect(privateHint('ECHO-7 tracks')).toHaveCount(0);
  await expect(privateHint('My notes suggest')).toHaveText('Only me');
  await expect(privateHint('The launch ticket and my notes')).toHaveText('Only me');
  await expect(page.getByTestId('citation')).toHaveCount(0);
  await page.getByTestId('sources-toggle').click();
  const rows = page.getByTestId('source-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: 'Tuesday sync' }).getByTestId('source-lock')).toHaveCount(0);
  await expect(rows.filter({ hasText: 'ECHO-7' }).getByTestId('source-lock')).toHaveCount(0);
  const note = rows.filter({ hasText: 'Personal launch notes' });
  await expect(note.getByTestId('source-lock')).toHaveCount(1);
  await note.click();
  await expect(statements.filter({ hasText: 'The team agreed' })).not.toHaveClass(/\bon\b/);
  await expect(statements.filter({ hasText: 'ECHO-7 tracks' })).not.toHaveClass(/\bon\b/);
  await expect(statements.filter({ hasText: 'My notes suggest' })).toHaveClass(/\bon\b/);
  await expect(statements.filter({ hasText: 'The launch ticket and my notes' })).toHaveClass(/\bon\b/);
  await expect(page.getByTestId('source-detail').getByTestId('evidence-text')).toHaveText('Ask about monthly plans after launch.');
  await page.getByTestId('copy-answer').click();
  await expect(page.getByTestId('copy-answer')).toHaveText('Copied');
  const copied = await run.app.evaluate(() => (globalThis as { echoTestClipboard?: string }).echoTestClipboard);
  expect(copied).toContain('My notes suggest asking about monthly plans. (Only me)');
  expect(copied).toContain('The launch ticket and my notes both mention pricing. (Only me)');
  expect(copied).not.toContain('ECHO-7 tracks the launch. (Only me)');
});

test('an approved record opens inline: who approved it, who was there, who can read it, and what was approved', async () => {
  run = await launch();
  const { page, app } = run;
  await askFromHome(page, 'What did we agree?');
  await expect(page.getByTestId('answer')).toBeVisible();
  // The record is read once, so its row names the meeting once the sources' line opens.
  const chips = page.getByTestId('source-row');
  await expect(page.getByTestId('sources-toggle')).toHaveText(/^2 sources$/);
  await page.getByTestId('sources-toggle').click();
  await expect(chips).toHaveText(['Tuesday sync', 'Apollo update']);
  expect(recordReads().map(call => call.query)).toEqual([`?record_sha256=${RECORD}`]);
  await expect(page.getByTestId('source-detail')).toHaveCount(0);

  await chips.nth(0).click();
  const pane = page.getByTestId('source-detail');
  const record = pane.getByTestId('record');
  await expect(pane).toContainText('Meeting · Approved record');
  await expect(record.locator('h2')).toHaveText('Tuesday sync');
  await expect(record).toContainText('Record approved byMaya Chen');
  await expect(record).toContainText('ParticipantsMaya Chen, Ari');
  await expect(record).toContainText('VisibilityVisible to project members');
  await expect(record.getByTestId('record-decisions')).toContainText('Ship Apollo with annual plans first.“Annual plans first, monthly after launch.”');
  await expect(record.getByTestId('record-actions')).toContainText('Maya updates the pricing page.');
  await expect(record.getByTestId('record-rationales')).toContainText('Annual plans fund the launch.');
  await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'true');
  expect(recordReads()).toHaveLength(1);

  await chips.nth(1).click();
  await expect(pane.getByTestId('evidence-text')).toHaveText('We agreed to ship.');
  await expect(pane.getByTestId('source-review-state')).toHaveCount(0);
  await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true');

  await pane.getByTestId('source-close').click();
  await expect(pane).toHaveCount(0);
  await expect(chips.nth(1)).toBeFocused();
  await expect(page.getByTestId('sources-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('citation')).toHaveCount(0);
  await chips.nth(1).press('Enter');
  await expect(pane.getByTestId('evidence-text')).toHaveText('We agreed to ship.');
  await expect(chips.nth(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(pane).toHaveCount(1);

  await page.getByTestId('sources-toggle').click();
  await expect(chips).toHaveCount(0);
  await expect(pane).toHaveCount(0);
  await page.getByTestId('sources-toggle').click();
  await expect(pane).toHaveCount(0);
  await chips.nth(1).click();
  await expect(pane.getByTestId('evidence-text')).toHaveText('We agreed to ship.');

  await emit(app, 'echo-test:conceal');
  await expect(page.getByTestId('concealed')).toBeVisible();
  await expect(pane).toHaveCount(0);
  await emit(app, 'echo-test:resume');
  await expect(page.getByTestId('answer')).toBeVisible();
  await expect(pane).toHaveCount(0);
  await expect.poll(() => recordReads().length).toBe(2);
  await expect(chips.nth(0)).toHaveText(/Tuesday sync/);

  // Escape leaves the answer, and its sources with it.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
});

test('a saved imported-note citation opens with a neutral title and refreshes its review badge without changing the citation', async () => {
  run = await launch('ask-imported-meeting');
  const { page } = run;
  const question = 'What do the pilot notes say?';
  await askFromHome(page, question);
  await expect(page.getByTestId('answer')).toBeVisible();
  const folder = join(run.home, '.local', 'share', 'echo-brain', 'person', 'ask-timeline-v1');
  let files: string[] = [];
  await expect.poll(() => { files = existsSync(folder) ? readdirSync(folder) : []; return files; }).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.json$/u)]);
  expect(readFileSync(join(folder, files[0]!), 'utf8')).toContain('Imported meeting (unapproved): Pilot');
  // Open that saved answer from Home; opening a citation uses the current proof, not its saved label.
  await page.keyboard.press('Escape');
  await page.getByTestId('ask-field').click();
  await page.getByTestId('suggestion').filter({ hasText: question }).click();
  await page.getByTestId('sources-toggle').click();
  await page.getByTestId('source-row').click();
  const pane = page.getByTestId('source-detail');
  await expect(pane.locator('h2')).toHaveText('Imported meeting: Pilot');
  await expect(pane.getByTestId('source-review-state')).toHaveText('Not reviewed yet');
  await expect(pane.getByTestId('evidence-text')).toHaveText('The notes propose shipping the pilot.');
  await expect(pane).not.toContainText('(unapproved)');
  await expect(pane.getByTestId('source-error')).toHaveCount(0);
  const originalCitation = evidenceReads()[0]!.body!.citation;
  // The fixture records a completed review elsewhere. Reopening reads it afresh through the real client.
  writeFileSync(join(run.home, 'imported-reviewed'), '');
  await pane.getByTestId('source-close').click();
  await page.getByTestId('source-row').click();
  await expect(pane.getByTestId('source-review-state')).toHaveText('Reviewed');
  await expect(pane.locator('h2')).toHaveText('Imported meeting: Pilot');
  await expect(pane.getByTestId('evidence-text')).toHaveText('The notes propose shipping the pilot.');
  await expect(pane).not.toContainText('(unapproved)');
  expect(evidenceReads().map(call => call.body!.citation)).toEqual([originalCitation, originalCitation]);
});

test('one inline preview keeps review badges with their exact revisions while loading and when reviewed and unreviewed notes are cited together', async () => {
  run = await launch('ask-imported-mixed', { 'hold-imported-newer': '' });
  const { page } = run;
  await askFromHome(page, 'What do the pilot notes say?');
  await page.getByTestId('sources-toggle').click();
  await page.getByTestId('source-row').click();
  const pane = page.getByTestId('source-detail');
  await expect(pane.getByTestId('evidence-text')).toHaveText('The notes propose shipping the pilot.');
  await expect(pane.getByTestId('source-review-state')).toHaveText('Reviewed');
  await expect(pane.getByTestId('source-review-summary')).toHaveCount(0);
  await expect(pane).toContainText('Loading verified evidence…');
  unlinkSync(join(run.home, 'hold-imported-newer'));
  await expect(pane.getByTestId('evidence-text')).toHaveText(['The notes propose shipping the pilot.', 'The updated notes defer the pilot.']);
  await expect(pane.getByTestId('source-review-state')).toHaveText(['Reviewed', 'Not reviewed yet']);
  await expect(pane.getByTestId('source-review-summary')).toHaveCount(0);
  await expect(pane.locator('h2')).toHaveText('Imported meeting: Pilot');
  await expect(pane).not.toContainText('(unapproved)');
  expect(evidenceReads().map(call => (call.body!.citation as { revision_id: string }).revision_id)).toEqual(['rev-1', 'rev-2']);
});

test('Copy answer copies the answer as Markdown and says so, and main takes no more than an answer holds', async () => {
  run = await launch();
  const { page, app } = run;
  const copied = () => app.evaluate(() => (globalThis as { echoTestClipboard?: string }).echoTestClipboard);
  const markdown = 'We agreed to ship Apollo with annual plans first.\n\nSources\n\n1. Tuesday sync\n2. Apollo update';
  await askFromHome(page, 'What did we agree?');
  await expect.poll(() => recordReads().length).toBe(1);
  // On the line under the answer, it shows while the pointer is on the turn (ADR-0049).
  const copy = page.getByTestId('copy-answer');
  await copy.click();
  await expect(copy).toHaveText('Copied');
  expect(await copied()).toBe(markdown);
  await expect(copy).toHaveText('Copy');

  // Copy answer takes one whole answer, as a saved turn holds one (4 Mi characters); the broker refuses more.
  const write = (text: string) => page.evaluate(value =>
    (window as unknown as { echo: { rpc(method: string, params: object): Promise<{ ok: boolean }> } }).echo.rpc('clipboard.writeText', { text: value }),
  text);
  expect(await write('x'.repeat(4 * 1024 * 1024 + 1))).toMatchObject({ ok: false });
  expect((await write('x'.repeat(256 * 1024 + 1))).ok).toBe(true);
  expect((await write(markdown)).ok).toBe(true);
  expect(await copied()).toBe(markdown);
  // Counted in characters: 20,000 that each take two UTF-16 units fit.
  expect((await write('𝄞'.repeat(20_000))).ok).toBe(true);
});

// What each block draws, the numbers each item keeps and how Copy answer writes them are ask-blocks.test's and
// answer.test's; here, that every kind of block reaches the real window through the client and host, and that it never
// scrolls sideways.
test('an answer the writer arranged in blocks draws every block in the window, and the page never scrolls sideways', async () => {
  run = await launch('ask-blocks');
  const { page } = run;
  await askFromHome(page, 'Can THERM start PVT?');
  const answer = page.getByTestId('answer');
  // The statement the answer opens with comes first, as its short answer (ADR-0057); the blocks follow under it, and it is not said twice.
  await expect(answer.locator('.msg.echo').first().getByTestId('statement-text')).toHaveText('Yes, PVT can start: the 72-hour soak passed on Oct 23.');
  await expect(answer.locator('.msg.echo')).toHaveCount(2);
  await expect(answer.getByText('Yes, PVT can start: the 72-hour soak passed on Oct 23.')).toHaveCount(1);
  // ECHO's reply is plain text on the page: no line and no fill around either part of it, nor around its table.
  expect(await answer.locator('.msg.echo, .answer-table').evaluateAll(parts => parts.map(part => {
    const style = getComputedStyle(part);
    return [style.borderTopWidth, style.backgroundColor];
  }))).toEqual([['0px', 'rgba(0, 0, 0, 0)'], ['0px', 'rgba(0, 0, 0, 0)'], ['0px', 'rgba(0, 0, 0, 0)']]);
  await expect(answer.locator('h3.answer-heading')).toHaveText(['Soak test', 'Before PVT', 'Open risk']);
  for (const block of ['.answer-table', '.answer-timeline', '.answer-card', 'ol.answer-steps', '.answer-quote']) await expect(answer.locator(block).first()).toBeVisible();
  // A table keeps its own box.
  expect(await page.evaluate(() => document.querySelector('.ask')!.scrollWidth <= document.querySelector('.ask')!.clientWidth)).toBe(true);
});
test('Ask keeps its reading width with navigation collapsed or shown and sources inline, even in a small window', async () => {
  run = await launch('ask-blocks');
  const { page } = run;
  await askFromHome(page, 'Can THERM start PVT?');
  const blocks = page.getByTestId('answer').locator('.msg.echo').nth(1);
  await expect(blocks).toBeVisible();
  await expect(page.getByTestId('asking')).toHaveCount(0);
  const width = async (selector: string) => (await page.locator(selector).first().boundingBox())!.width;
  await sizeTo(page, 1920, 1080);
  await expect(page.locator('.sidebar')).toHaveCount(0);
  expect(await width('.bar')).toBeCloseTo(864, 0);
  expect(await width('.ask > *')).toBeCloseTo(864, 0);
  expect((await blocks.boundingBox())!.width).toBeCloseTo(816, 0);
  await page.getByTestId('sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toBeVisible();
  expect(await width('.ask > *')).toBeCloseTo(864, 0);
  await page.getByTestId('sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toHaveCount(0);
  await page.getByTestId('sources-toggle').click();
  await page.getByTestId('source-row').first().click();
  const detail = page.getByTestId('source-detail');
  await expect(detail).toBeVisible();
  await expect(page.getByTestId('turn').getByTestId('source-detail')).toHaveCount(1);
  await expect(page.getByTestId('source-pane')).toHaveCount(0);
  const preview = (await detail.boundingBox())!;
  const reply = (await blocks.boundingBox())!;
  expect(reply.width).toBeCloseTo(816, 0);
  expect(preview.y).toBeGreaterThan(reply.y + reply.height);
  expect(preview.x).toBeGreaterThanOrEqual(reply.x);
  expect(preview.x + preview.width).toBeLessThanOrEqual(reply.x + reply.width + 1);
  for (const [wide, tall] of [[900, 680], [800, 560]] as const) {
    await sizeTo(page, wide, tall);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(await page.locator('.ask').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await detail.getByTestId('source-close').click();
});

test('answer prose and structured blocks have selectable text without inline source numbers', async () => {
  run = await launch('ask-blocks');
  const { page } = run;
  await askFromHome(page, 'Can THERM start PVT?');
  const answer = page.getByTestId('answer');
  await expect(answer).toBeVisible();
  await expect(answer.getByTestId('citation')).toHaveCount(0);
  for (const selector of ['.msg.lead .answer-statement', '.answer-paragraph', '.answer-steps li']) {
    const text = answer.locator(selector).first().getByTestId('statement-text');
    await text.scrollIntoViewIfNeeded();
    const bounds = await text.evaluate(element => {
      const range = document.createRange();
      range.setStart(element.firstChild!, 0);
      range.setEnd(element.firstChild!, element.textContent!.indexOf(' '));
      const { left, right, top, height } = range.getBoundingClientRect();
      return { left, right, y: top + height / 2 };
    });
    await page.mouse.move(bounds.left, bounds.y);
    await page.mouse.down();
    await page.mouse.move(bounds.right, bounds.y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => page.evaluate(() => document.getSelection()?.toString().trim())).toBe((await text.textContent())!.split(' ')[0]);
  }
});

test('a long Ask shows one quiet line that names what it looks through while it works, then how many sources and how long', async () => {
  run = await launch('ask-progress');
  const { page } = run;
  await askFromHome(page, 'What did we agree?');
  const asking = page.getByTestId('asking');
  // The first seconds look as Ask always did.
  await expect(asking).toContainText('Thinking…');
  await expect.poll(() => run.calls().filter(call => call.path === '/v7/person/ask').length).toBe(1);

  // Then the line names the step now, and opens onto nothing: a place is named once, and the other places counted.
  await expect(page.getByTestId('ask-stage')).toHaveText('Reading Tuesday sync and 2 more', { timeout: 10_000 });
  await expect(asking.getByRole('button')).toHaveText(['Cancel']);
  // The timer is not read out; a screen reader hears the stage instead.
  await expect(page.getByTestId('ask-timer')).toHaveText(/^\d+s$/);
  await expect(page.getByTestId('ask-timer')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.getByTestId('ask-announcement')).toHaveText('Reading');
  await expect(page.getByTestId('ask-view').locator('[aria-live="off"]')).toHaveCount(1);

  // The answer: the line goes, and the one line under the answer says how many sources and how long it took (ADR-0049).
  writeFileSync(join(run.home, 'release-ask'), '');
  await expect(page.getByTestId('answer')).toBeVisible();
  await expect(asking).toHaveCount(0);
  const foot = page.getByTestId('sources-toggle');
  // Its time is the wait the page timed, never the fixture Authority's 48 s of research.
  await expect(foot).toHaveText(/^2 sources · \d+s$/);
  await expect(foot).not.toHaveText(/48s/);
  await expect(foot).toHaveAttribute('aria-expanded', 'false');

  await foot.click();
  const rows = page.getByTestId('source-row');
  await expect(rows).toHaveText(['Tuesday sync', 'Apollo update']);
  await expect(page.getByTestId('turn-foot')).not.toContainText(/Looked through|Searched|Jira launch/u);
  await rows.nth(0).click();
  const pane = page.getByTestId('source-detail');
  await expect(pane).toContainText('Meeting · Approved record');
  await expect(pane.locator('.record-item.on')).toHaveText([/Ship Apollo with annual plans first\./]);
  await expect(pane.getByTestId('source-open')).toBeVisible();
  await rows.nth(1).click();
  await expect(pane.getByTestId('evidence-text')).toHaveText('We agreed to ship.');
  await pane.getByTestId('source-open').click();
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
  await expect(page.getByTestId('reader-text')).toHaveText('Apollo moves to usage-based pricing tiers from October.');
});

test('Cancel stops a long Ask in the client, so the Authority stops researching and no answer comes', async () => {
  run = await launch('ask-progress');
  const { page } = run;
  await askFromHome(page, 'What did we agree?');
  await expect(page.getByTestId('ask-stage')).toHaveText('Reading Tuesday sync and 2 more', { timeout: 10_000 });
  await page.getByTestId('ask-cancel').click();
  // Asked from Home with nothing before it, Ask closes.
  await expect(page.getByTestId('ask-view')).toHaveCount(0);
  // The host stopped the client's request: the Authority saw it end before answering, and the run ended without an answer.
  await expect.poll(() => existsSync(join(run.home, 'ask-stopped'))).toBe(true);
  expect(readFileSync(join(run.home, 'ask-stopped'), 'utf8')).toBe('What did we agree?');
  const runs = () => readFileSync(join(run.userData, 'logs', 'desktop.log'), 'utf8').match(/ask\.run \S+/g) ?? [];
  await expect.poll(runs).toHaveLength(1);
  expect(runs()).not.toEqual(['ask.run ok']);
});
