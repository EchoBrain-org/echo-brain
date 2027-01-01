import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureOpenExternal } from './native.js';
import { emit, launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

const NOTE = 'Move the field review to Thursday. Keep Monday training.';
const REVIEW_PATH = '/v1/person/document-reviews';
const PROJECT_NOTICE = 'Project members can read this note. To update a document, start with a note in Only me.';
const SAVE_DESTINATION = 'Approval updates your private uploaded copy in ECHO. The original file on your computer stays unchanged.';

async function openNote(page: Page) {
  await page.getByTestId('sidebar-only-me').click();
  await page.getByTestId('only-me-row').filter({ hasText: NOTE }).click();
}

test('a project note explains how to start a private document update without making a review request', async ({}, info) => {
  run = await launch('document-review', {}, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await page.getByTestId('sidebar-project').filter({ hasText: 'Apollo' }).click();
  await page.getByTestId('feed-row').filter({ hasText: 'Apollo update' }).click();
  const reader = page.getByTestId('reader');
  await expect(reader.getByTestId('reader-text')).toHaveText('We agreed to ship.');
  await expect(reader.getByText(PROJECT_NOTICE)).toBeVisible();
  await expect(reader.getByRole('button', { name: /Update document|Reopen document review/ })).toHaveCount(0);
  await expect(reader.getByTestId('document-review')).toHaveCount(0);
  expect(run.calls().filter(call => call.path === REVIEW_PATH)).toHaveLength(0);
  await page.screenshot({ path: info.outputPath('project-note.png') });
});

test('the project reader follows the note audience', async () => {
  run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  const reader = page.getByTestId('reader');
  const rows = page.getByTestId('feed-row');
  await page.getByTestId('sidebar-project').filter({ hasText: 'Apollo' }).click();
  await rows.filter({ hasText: 'Launch checklist' }).click();
  await expect(reader.getByTestId('reader-meta')).toContainText('Organization');
  await expect(reader.getByText(PROJECT_NOTICE)).toHaveCount(0);
  await expect(reader.getByRole('button', { name: 'Update document' })).toHaveCount(0);
  await reader.getByRole('button', { name: 'Back to Apollo' }).click();
  await rows.filter({ hasText: 'Supplier call notes' }).click();
  await expect(reader.getByTestId('reader-meta')).toContainText('Only me');
  await expect(reader.getByText(PROJECT_NOTICE)).toHaveCount(0);
  await expect(reader.getByRole('button', { name: 'Update document' })).toBeVisible();
  expect(run.calls().filter(call => call.path === REVIEW_PATH)).toHaveLength(0);
});

test('Ask offers a private document handoff and retries the same note when ADMS was offline', async ({}, info) => {
  let available = false;
  const probes: string[] = [];
  const server = createServer((request, response) => {
    probes.push(`${request.method} ${request.url}`);
    response.writeHead(available ? 200 : 503, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
    response.end(JSON.stringify({ kind: 'message', title: 'Inventory', detail: 'Choose a tracker' }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture port');
    run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '1', DRIFT_PORT: String(address.port) });
    const { page } = run;
    const updates = () => run.calls().filter(call => call.path === '/v3/person/updates').map(call => call.body);
    await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
    const instruction = 'Record 92 rollers in Inventory.csv';
    await page.getByTestId('ask-field').fill(instruction + ' and ask Pat to order eight more.');
    await page.getByTestId('ask-field').press('Enter');
    const card = page.getByTestId('ask-document');
    await expect(card).toContainText(instruction);
    await expect(card).not.toContainText('Pat');
    await expect(page.getByTestId('ask-follow-up-title')).toHaveText('Order eight more rollers');
    await expect(page.getByTestId('answer-empty')).toHaveCount(0);
    expect(probes).toEqual([]);
    expect(updates()).toEqual([]);
    await page.screenshot({ path: info.outputPath('handoff.png') });
    const open = card.getByRole('button', { name: 'Preview changes' });
    writeFileSync(join(run.home, 'disable-adms'), 'yes');
    await open.click();
    await expect(card.getByRole('alert')).toContainText('ADMS is unavailable');
    expect(updates()).toEqual([]);
    expect(probes).toEqual([]);
    unlinkSync(join(run.home, 'disable-adms'));
    await open.click();
    const native = page.getByTestId('connected-review');
    await expect(native.getByRole('alert')).toContainText('Review unavailable');
    expect(updates()).toMatchObject([{ text: instruction, audience: { kind: 'only_me' }, association_project_ids: [] }]);
    available = true;
    await native.getByRole('button', { name: 'Check review' }).click();
    await expect(native).toContainText('Choose a tracker');
    expect(updates()).toHaveLength(1);
    expect(probes).toEqual(['GET /review', 'GET /review', 'POST /echo/review']);
    expect(run.calls().filter(call => call.path === REVIEW_PATH)).toHaveLength(0);
  } finally {
    server.close();
  }
});

test('connected review stays native, corrects the draft, verifies the save and keeps uploaded review separate', async ({}, info) => {
  const probes: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const revision = '79fee546-e2de-4eca-9502-9b2968d76eb0';
  const updated = 'e4ae0489-30f1-498b-99fd-24d94758a035';
  let saved = false;
  const server = createServer(async (request, response) => {
    probes.push(`${request.method} ${request.url}`);
    if (request.method === 'GET') {
      response.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
      response.end();
      return;
    }
    let data = '';
    for await (const chunk of request) data += String(chunk);
    const body = JSON.parse(data);
    bodies.push(body);
    if (body.action === 'approve' && body.id === updated) saved = true;
    response.end(JSON.stringify(saved ? { kind: 'saved', title: 'Delivery', detail: 'Saved and verified on disk', lines: ['Usable · 3'] }
      : { kind: 'draft', title: 'Inventory', id: body.action === 'correct' ? updated : revision,
        detail: 'Record delivery', fields: [{ key: 'counted', label: 'Counted', value: body.values?.counted ?? '2' }],
        lines: ['Usable · 0 → ' + (body.values?.counted ?? '2')] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture port');
    const port = String(address.port);
    run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '1', DRIFT_PORT: port });
    const { page, app } = run;
    const review = page.getByTestId('document-review');
    const opened = await captureOpenExternal(app);
    const calls = () => run.calls().filter(call => call.path === REVIEW_PATH).map(call => call.body);
    await openNote(page);
    await page.getByRole('button', { name: 'Update document' }).click();
    await expect(review).toContainText('Review a change to an original file');
    await expect(review).toContainText('private Markdown copy already uploaded to ECHO');
    const connected = review.getByRole('button', { name: 'Connected folder' });
    const upload = review.getByRole('button', { name: 'ECHO upload' });
    await expect(connected).toBeVisible();
    await expect(upload).toBeVisible();
    expect(probes).toHaveLength(0);
    expect(calls()).toHaveLength(0);
    await page.screenshot({ path: info.outputPath('00-destination.png') });

    await connected.click();
    const native = page.getByTestId('connected-review');
    await expect(native).toContainText('Usable · 0 → 2');
    expect(await opened()).toEqual([]);
    expect(probes).toEqual(['GET /review', 'POST /echo/review']);
    const ref = 'note:ctx_' + createHash('sha256').update(NOTE).digest('hex');
    const account = createHash('sha256').update('https://authority.example\nmem_22222222-2222-4222-8222-222222222222').digest('hex');
    expect(bodies).toEqual([{ action: 'open', ref, account }]);
    await native.getByRole('button', { name: 'Edit change' }).click();
    await native.getByLabel('Counted').fill('3');
    await native.getByRole('button', { name: 'Preview changes' }).click();
    await expect(native).toContainText('Usable · 0 → 3');
    await page.screenshot({ path: info.outputPath('02-connected-folder.png') });
    await native.getByRole('button', { name: 'Approve & save' }).click();
    await expect(native).toContainText('Saved and verified on disk');
    expect(bodies[2]).toEqual({ action: 'approve', id: updated, ref, account });
    expect(calls()).toHaveLength(0);
    await native.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'Update document' }).click();
    await upload.click();
    await expect(review.getByRole('combobox', { name: 'Private Markdown file' })).toBeVisible();
    expect(calls().map(call => call?.op)).toEqual(['open']);
    await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
    await review.getByRole('button', { name: 'Prepare draft' }).click();
    await review.getByRole('button', { name: 'Approve & save' }).click();
    await expect(connected).toHaveCount(0);
    await review.getByRole('button', { name: 'Check save' }).click();
    await expect(review.getByRole('button', { name: 'Undo' })).toBeVisible();
    await review.getByRole('button', { name: 'Done' }).click();
    const receiptCalls = calls();
    await page.getByRole('button', { name: 'Update document' }).click();
    await connected.click();
    await expect(native).toContainText('Saved and verified on disk');
    expect(bodies.filter(b => b.action === 'approve')).toHaveLength(1);
    expect(await opened()).toEqual([]);
    await native.getByRole('button', { name: 'Done' }).click();
    expect(calls()).toEqual(receiptCalls);
    await page.getByRole('button', { name: 'Reopen document review' }).click();
    await review.getByRole('button', { name: 'Undo' }).click();
    await review.getByRole('button', { name: 'Restore previous version' }).click();
    await expect(review.getByRole('heading')).toHaveText('Restored version 3');
    expect(calls().some(call => call?.op === 'discard')).toBe(false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('an organization can disable ADMS while keeping private ECHO uploads available', async () => {
  run = await launch('document-review', { 'phone-note': NOTE, 'disable-adms': 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  const review = page.getByTestId('document-review');
  await expect(review.getByRole('button', { name: 'ECHO upload' })).toBeVisible();
  await expect(review).not.toContainText('ADMS');
  await expect(review.getByRole('button', { name: 'Connected folder' })).toHaveCount(0);
  await review.getByRole('button', { name: 'ECHO upload' }).click();
  await expect(review.getByRole('button', { name: 'Prepare draft' })).toBeVisible();
  expect(run.calls().some(call => call.path === '/v1/person/integrations')).toBe(true);
});

test('reviews an explicit private target, corrects one line and verifies an interrupted save', async ({}, info) => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '1' });
  let { page } = run;
  let review = page.getByTestId('document-review');
  const calls = () => run.calls().filter(call => call.path === REVIEW_PATH).map(call => call.body);

  await expect(page.getByTestId('home-clear')).toHaveText('Nothing needs you');
  await expect(page.getByTestId('home')).not.toContainText(NOTE);
  expect(run.calls().filter(call => call.path === '/v1/person/list')).toHaveLength(0);
  await openNote(page);
  await expect(page.getByTestId('reader-text')).toHaveText(NOTE);
  await expect(page.getByText(PROJECT_NOTICE)).toHaveCount(0);
  await page.getByRole('button', { name: 'Update document' }).click();
  await expect(review.getByRole('button', { name: 'Connected folder' })).toBeVisible();
  expect(calls()).toHaveLength(0);
  await page.screenshot({ path: info.outputPath('00-destination.png') });
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const prepare = review.getByRole('button', { name: 'Prepare draft' });
  await expect(prepare).toBeDisabled();
  await expect(review).toContainText('this note and the full selected file to its hosted model');
  await expect(review.getByText(SAVE_DESTINATION, { exact: false })).toBeVisible();
  const files = review.getByRole('combobox', { name: 'Private Markdown file' });
  const schedules = files.getByRole('option', { name: /field-schedule.md/ });
  await expect(schedules).toHaveText(['Field schedule · field-schedule.md · v1 · 11111111']);
  const selected = 'doc_' + '1'.repeat(64);
  await files.selectOption(selected);
  const more = review.getByRole('button', { name: 'Load more files' });
  await more.click();
  await expect(schedules).toHaveCount(2);
  await expect(files.getByRole('option', { name: /notes.md/ })).toHaveCount(1);
  await expect(files).toHaveValue(selected);
  await expect(more).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('01-choose-target.png') });
  await prepare.click();
  const change = review.getByTestId('review-change');
  await expect(change).toContainText('Review: Wednesday');
  await expect(change).toContainText('Review: Thursday');
  await expect(review).toContainText('Training: Monday');
  await expect(review.getByText(SAVE_DESTINATION, { exact: false })).toBeVisible();
  await review.getByRole('button', { name: 'Edit change' }).click();
  await review.getByRole('textbox', { name: 'Replacement at line 3' }).fill('Review: Friday');
  await review.getByRole('button', { name: 'Apply correction' }).click();
  await expect(change).toContainText('Review: Friday');
  await page.screenshot({ path: info.outputPath('02-exact-change.png') });

  const listsBeforeRestart = run.calls().filter(call => call.path === '/v1/person/list').length;
  run = await run.restart();
  page = run.page;
  review = page.getByTestId('document-review');
  const draft = page.getByTestId('needs').getByTestId('document-review-link');
  await expect(draft).toHaveText('ReviewResume document draft');
  await expect(page.getByTestId('sidebar-badge')).toHaveText('1');
  await expect(page.getByTestId('needs-head')).toHaveText('Needs you1');
  await expect(page.getByTestId('home')).not.toContainText(NOTE);
  expect(run.calls().filter(call => call.path === '/v1/person/list')).toHaveLength(listsBeforeRestart);
  await page.screenshot({ path: info.outputPath('00-document-review-on-home.png') });
  await draft.click();
  await expect(review.getByTestId('review-change')).toContainText('Review: Friday');
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  run = await run.restart();
  page = run.page;
  review = page.getByTestId('document-review');
  const pending = page.getByTestId('needs').getByTestId('document-review-link');
  await expect(pending).toHaveText('VerifyCheck last document change');
  await expect(page.getByTestId('sidebar-badge')).toHaveText('1');
  expect(run.calls().filter(call => call.path === '/v1/person/list')).toHaveLength(listsBeforeRestart);
  await expect(page.getByTestId('home')).not.toContainText(NOTE);
  await pending.click();
  await review.getByRole('button', { name: 'Check save' }).click();
  await expect(review.getByRole('heading')).toHaveText('Saved version 2');
  await expect(page.getByTestId('sidebar-badge')).toHaveCount(0);
  await review.getByText('Read verified Markdown').click();
  const expected = '# Field schedule\nTraining: Monday\nReview: Friday\nKeep the visitor log.\n';
  expect(await review.locator('pre').textContent()).toBe(expected.replaceAll('\n', '\r\n'));
  await page.screenshot({ path: info.outputPath('03-verified.png') });
  await expect(review).toContainText('Starting another update ends Undo for this one.');
  const approvals = calls().filter(call => call?.op === 'approve');
  expect(approvals).toHaveLength(1);
  expect(approvals[0]?.token).not.toBe(calls().find(call => call?.op === 'correct')?.token);
  expect(calls().filter(call => call?.op === 'prepare')).toHaveLength(1);
  expect(run.calls().filter(call => call.path === REVIEW_PATH).every(call => call.query === '')).toBe(true);

  await review.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Reopen document review' }).click();
  await expect(review).toContainText('Current version');
  await review.getByRole('button', { name: 'Undo' }).click();
  writeFileSync(join(run.home, 'superseded'), '');
  await review.getByRole('button', { name: 'Restore previous version' }).click();
  await expect(review.getByRole('alert')).toContainText('changed meanwhile');
  await review.getByRole('button', { name: 'Check review' }).click();
  await expect(review).toContainText('A newer version is current');
  await expect(review.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  unlinkSync(join(run.home, 'superseded'));
  await review.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Reopen document review' }).click();
  await review.getByRole('button', { name: 'Undo' }).click();
  await review.getByRole('button', { name: 'Restore previous version' }).click();
  await expect(review.getByRole('heading')).toHaveText('Restored version 3');
  await review.getByText('Read verified Markdown').click();
  expect(await review.locator('pre').textContent()).toBe(expected.replace('Friday', 'Wednesday').replaceAll('\n', '\r\n'));
  await page.getByRole('button', { name: 'Back to Home' }).click();
  await expect(page.getByTestId('home-clear')).toHaveText('Nothing needs you');
  await expect(page.getByTestId('document-review-link')).toHaveCount(0);
  await expect(page.getByTestId('sidebar-badge')).toHaveCount(0);
  await expect(page.getByTestId('home')).not.toContainText(NOTE);
});

test('opens each numbered document action by its accessible name without revealing note titles', async () => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  const otherNote = 'Pricing decision from Tuesday sync';
  const review = page.getByTestId('document-review');
  const openUpload = async () => {
    await page.getByRole('button', { name: 'Update document' }).click();
    await page.getByRole('button', { name: 'ECHO upload' }).click();
  };
  await openNote(page);
  await openUpload();
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await expect(review.getByTestId('review-change')).toBeVisible();
  const back = page.getByRole('button', { name: 'Back to Only me' });
  await back.click();
  await page.getByTestId('only-me-row').filter({ hasText: otherNote }).click();
  await openUpload();
  await expect(review.getByTestId('review-change')).toBeVisible();
  await back.click();
  await page.getByTestId('sidebar-home').click();
  await expect(page.getByTestId('needs-head')).toHaveText('Needs you2');
  await page.getByTestId('need-category').filter({ hasText: 'Review' }).click();
  const first = page.getByRole('button', { name: 'Review Resume document draft 1', exact: true });
  const second = page.getByRole('button', { name: 'Review Resume document draft 2', exact: true });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await expect(page.getByTestId('home')).not.toContainText(NOTE);
  await expect(page.getByTestId('home')).not.toContainText(otherNote);
  await second.click();
  await expect(page.getByTestId('reader').locator('h1')).toHaveText(otherNote);
  await page.getByRole('button', { name: 'Back to Home' }).click();
  await first.click();
  await expect(page.getByTestId('reader').locator('h1')).toHaveText(NOTE);
});

test('a definite refusal keeps the draft editable without retrying the save', async () => {
  run = await launch('document-review', { 'phone-note': NOTE, full: 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Check save' })).toHaveCount(0);
  await expect(page.getByTestId('sidebar-badge')).toHaveText('1');
  await review.getByRole('button', { name: 'Discard draft' }).click();
  await expect(review.getByRole('combobox')).toBeVisible();
  await expect(page.getByTestId('sidebar-badge')).toHaveCount(0);
  expect(run.calls().filter(call => call.path === REVIEW_PATH && call.body?.op === 'approve')).toHaveLength(1);
});

test('a save that never left returns to the editable draft after one check', async () => {
  run = await launch('document-review', { 'phone-note': NOTE, unsent: 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  await review.getByRole('button', { name: 'Check save' }).click();
  await expect(review.getByRole('button', { name: 'Edit change' })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Discard draft' })).toBeVisible();
  expect(run.calls().filter(call => call.path === REVIEW_PATH && call.body?.op === 'approve')).toHaveLength(1);
  unlinkSync(join(run.home, 'unsent'));
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await review.getByRole('button', { name: 'Check save' }).click();
  await expect(review.getByRole('heading')).toHaveText('Saved version 2');
});

test('a draft that arrives after its note was left waits on Home', async () => {
  run = await launch('document-review', { 'phone-note': NOTE, 'slow-prepare': 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await page.getByRole('button', { name: 'Back to Only me' }).click();
  await page.getByTestId('sidebar-home').click();
  const link = page.getByTestId('needs').getByTestId('document-review-link');
  await expect(link).toHaveText('ReviewResume document draft');
  await expect(page.getByTestId('sidebar-badge')).toHaveText('1');
  await link.click();
  await expect(review.getByTestId('review-change')).toContainText('Review: Thursday');
});

test('reviews several changed places, edits them and saves added and removed lines together', async ({}, info) => {
  run = await launch('document-review', { 'phone-note': NOTE, several: 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  const changes = review.getByTestId('review-change');
  await expect(changes).toHaveCount(3);
  await expect(changes.nth(0)).toHaveText('+Bring badges');
  await expect(changes.nth(1)).toHaveText('− 3Review: Wednesday+Review: Thursday+Room: 4');
  await expect(changes.nth(2)).toHaveText('+Sign out.');
  await page.screenshot({ path: info.outputPath('01-several-changes.png') });
  await review.getByRole('button', { name: 'Edit change' }).click();
  await review.getByRole('textbox', { name: 'Replacement at line 2' }).fill('Bring badges\nBring water');
  await review.getByRole('textbox', { name: 'Replacement at line 3' }).fill('');
  await review.getByRole('textbox', { name: 'Replacement at line 5' }).fill('');
  await page.screenshot({ path: info.outputPath('02-editing-changes.png') });
  await review.getByRole('button', { name: 'Apply correction' }).click();
  await expect(changes).toHaveCount(2);
  await expect(changes.nth(0)).toHaveText('+Bring badges+Bring water');
  await expect(changes.nth(1)).toHaveText('− 3Review: Wednesday');
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await review.getByRole('button', { name: 'Check save' }).click();
  await review.getByText('Read verified Markdown').click();
  expect(await review.locator('pre').textContent())
    .toBe('# Field schedule\r\nBring badges\r\nBring water\r\nTraining: Monday\r\nKeep the visitor log.\r\n');
});

test('keeps a proposed blank line when reverting another change', async () => {
  const draft = {
    kind: 'draft', token: crypto.randomUUID(),
    document: { filename: 'field-schedule.md', title: 'Field schedule', document_id: 'doc_' + '1'.repeat(64), version: 1 },
    original: '# Field schedule\r\nTraining: Monday\r\nReview: Wednesday\r\nKeep the visitor log.\r\n',
    changes: [
      { line: 2, before: [], after: [''] },
      { line: 3, before: ['Review: Wednesday'], after: ['Review: Thursday'] },
    ],
  };
  run = await launch('document-review', {
    'phone-note': NOTE, 'fixture-document-review.json': JSON.stringify({ draft }),
  }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('button', { name: 'Edit changes' }).click();
  const apply = review.getByRole('button', { name: 'Apply correction' });
  await expect(apply).toBeDisabled();
  await review.getByRole('textbox', { name: 'Replacement at line 3' }).fill('Review: Wednesday');
  await expect(apply).toBeEnabled();
  await apply.click();
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await review.getByRole('button', { name: 'Check save' }).click();
  await review.getByText('Read verified Markdown').click();
  expect(await review.locator('pre').textContent())
    .toBe('# Field schedule\r\n\r\nTraining: Monday\r\nReview: Wednesday\r\nKeep the visitor log.\r\n');
});

test('the privacy cover keeps an unsent correction only for the open note', async () => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page, app } = run;
  await openNote(page);
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  const edit = review.getByRole('button', { name: 'Edit change' });
  const replacement = review.getByRole('textbox', { name: 'Replacement at line 3' });
  await edit.click();
  await replacement.fill('Review: Friday');
  await emit(app, 'echo-test:conceal');
  await expect(page.getByTestId('concealed')).toBeVisible();
  await expect(review).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Review: Friday');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Review: Friday');
  await emit(app, 'echo-test:resume');
  await expect(replacement).toHaveValue('Review: Friday');
  await review.getByRole('button', { name: 'Cancel edit' }).click();
  await edit.click();
  await expect(replacement).toHaveValue('Review: Thursday');
  await replacement.fill('Review: Saturday');
  await page.getByRole('button', { name: 'Back to Only me' }).click();
  await page.getByTestId('sidebar-home').click();
  await page.getByTestId('document-review-link').click();
  await expect(edit).toBeVisible();
  await expect(replacement).toHaveCount(0);
});

test('Only me opens the current Markdown file after a checked save and undo, and the note can start another update', async () => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await page.getByTestId('sidebar-only-me').click();
  const rows = page.getByTestId('only-me-row');
  const note = rows.filter({ hasText: NOTE });
  const file = rows.filter({ hasText: 'Field schedule' });
  const back = page.getByRole('button', { name: 'Back to Only me' });
  const review = page.getByTestId('document-review');
  await file.click();
  await expect(page.getByTestId('reader-text')).toContainText('Review: Wednesday');
  await expect(page.getByTestId('reader-meta')).toContainText('11111111');
  await back.click();
  await note.click();
  await page.getByRole('button', { name: 'Update document' }).click();
  await page.getByRole('button', { name: 'ECHO upload' }).click();
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await review.getByRole('button', { name: 'Check save' }).click();
  await expect(review.getByRole('heading')).toHaveText('Saved version 2');
  await back.click();
  await file.click();
  await expect(page.getByTestId('reader-text')).toContainText('Review: Thursday');
  await expect(page.getByTestId('reader-meta')).toContainText('22222222');
  await back.click();
  await note.click();
  await review.getByRole('button', { name: 'Undo' }).click();
  await review.getByRole('button', { name: 'Restore previous version' }).click();
  await expect(review.getByRole('heading')).toHaveText('Restored version 3');
  await back.click();
  await file.click();
  await expect(page.getByTestId('reader-text')).toContainText('Review: Wednesday');
  await expect(page.getByTestId('reader-meta')).toContainText('33333333');
  await back.click();
  await note.click();
  await review.getByRole('button', { name: 'Start another update' }).click();
  await expect(review.getByRole('combobox')).toBeVisible();
  await review.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Update document' })).toBeVisible();
});

test('keeps document review off by default', async () => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '0' });
  const { page } = run;
  await page.getByTestId('sidebar-only-me').click();
  await page.getByTestId('only-me-row').filter({ hasText: NOTE }).click();
  await expect(page.getByTestId('reader-text')).toHaveText(NOTE);
  await expect(run.page.getByRole('button', { name: 'Update document' })).toHaveCount(0);
  await page.getByTestId('sidebar-project').filter({ hasText: 'Apollo' }).click();
  await page.getByTestId('feed-row').filter({ hasText: 'Apollo update' }).click();
  await expect(page.getByTestId('reader-text')).toHaveText('We agreed to ship.');
  await expect(page.getByText(PROJECT_NOTICE)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Update document' })).toHaveCount(0);
  expect(run.calls().filter(call => call.path === REVIEW_PATH)).toHaveLength(0);
});

test('Field jobs use the private note boundary and return verified results to the signed-in account', async () => {
  const revision = '79fee546-e2de-4eca-9502-9b2968d76eb0';
  const actions: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
      res.end();
      return;
    }
    let data = '';
    for await (const chunk of req) data += String(chunk);
    const command = JSON.parse(data);
    actions.push(command.action);
    res.end(JSON.stringify(command.action === 'approve' && command.id === revision
      ? { kind: 'saved', title: 'Delivery', detail: 'Verified', lines: ['Usable · 3'] }
      : { kind: 'draft', title: 'Delivery', detail: 'Check count', lines: ['Usable · 0 → 3'], id: revision }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture port');
    const context_id = 'ctx_' + createHash('sha256').update(NOTE).digest('hex');
    const job = (request_id: string, command: object) => JSON.stringify({ request_id, context_id, command });
    const first = 'c9f36fa2-cc87-4036-9e3a-ad29af802c0a';
    const second = 'b434e82a-2955-4317-90e5-5ceb78d18ebd';
    run = await launch('document-review', { 'phone-note': NOTE, 'field-inbox.json': job(first, { action: 'open' }) },
      { ECHO_DOCUMENT_REVIEWS: '1', ECHO_FIELD_REVIEWS: '1', DRIFT_PORT: String(address.port) });
    const replies = () => run.calls().filter(c => c.path === '/v1/person/native-reviews' && c.body?.op === 'complete').map(c => c.body);
    await expect.poll(replies, { timeout: 13000 }).toMatchObject([{ request_id: first, view: { kind: 'draft', id: revision } }]);
    expect(actions).toEqual(['open']);
    writeFileSync(join(run.home, 'field-inbox.json'), job(second, { action: 'approve', id: revision }));
    await expect.poll(() => replies()[1], { timeout: 13000 }).toMatchObject({ request_id: second, view: { kind: 'saved' } });
    expect(actions).toEqual(['open', 'approve']);
  } finally {
    server.close();
  }
});

test('a fresh single-purpose Ask opens the native proposal with no intermediate tap', async () => {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    calls.push(request.method + ' ' + request.url);
    response.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
    response.end(JSON.stringify({ kind: 'draft', title: 'Inventory', detail: 'Record 92 rollers',
      id: '79fee546-e2de-4eca-9502-9b2968d76eb0', lines: ['Count · 0 → 92'] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture port');
    run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '1', DRIFT_PORT: String(address.port) });
    const { page } = run;
    await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
    await page.getByTestId('ask-field').fill('Record 92 rollers in Inventory.csv');
    await page.getByTestId('ask-field').press('Enter');
    const review = page.getByTestId('connected-review');
    await expect(review).toContainText('Count · 0 → 92');
    await expect(review.getByRole('button', { name: 'Approve & save' })).toBeVisible();
    expect(calls).toEqual(['GET /review', 'POST /echo/review']);
    expect(run.calls().filter(c => c.path === '/v3/person/updates')).toHaveLength(1);
  } finally { server.close(); }
});
