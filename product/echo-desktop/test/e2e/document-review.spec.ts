import { expect, test } from '@playwright/test';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

const NOTE = 'Move the field review to Thursday. Keep Monday training.';
const REVIEW_PATH = '/v1/person/document-reviews';

test('reviews an explicit private target, corrects one line and verifies an interrupted save', async ({}, info) => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '1' });
  let { page } = run;
  let review = page.getByTestId('document-review');
  const calls = () => run.calls().filter(call => call.path === REVIEW_PATH).map(call => call.body);

  const note = page.getByTestId('private-note-link').filter({ hasText: NOTE });
  await expect(note).toBeVisible();
  await page.screenshot({ path: info.outputPath('00-private-note-on-home.png') });
  await note.click();
  await expect(page.getByTestId('reader-text')).toHaveText(NOTE);
  await page.getByRole('button', { name: 'Update document' }).click();
  const prepare = review.getByRole('button', { name: 'Prepare draft' });
  await expect(prepare).toBeDisabled();
  await expect(review).toContainText('this note and the full selected file to its hosted model');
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
  await review.getByRole('button', { name: 'Edit change' }).click();
  await review.getByRole('textbox', { name: 'Replacement at line 3' }).fill('Review: Friday');
  await review.getByRole('button', { name: 'Apply correction' }).click();
  await expect(change).toContainText('Review: Friday');
  await page.screenshot({ path: info.outputPath('02-exact-change.png') });

  run = await run.restart();
  page = run.page;
  review = page.getByTestId('document-review');
  await page.getByTestId('document-review-link').click();
  await expect(review.getByTestId('review-change')).toContainText('Review: Friday');
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  run = await run.restart();
  page = run.page;
  review = page.getByTestId('document-review');
  await page.getByTestId('document-review-link').click();
  await review.getByRole('button', { name: 'Check save' }).click();
  await expect(review.getByRole('heading')).toHaveText('Saved version 2');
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
});

test('a definite refusal keeps the draft editable without retrying the save', async () => {
  run = await launch('document-review', { 'phone-note': NOTE, full: 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await page.getByTestId('private-note-link').filter({ hasText: NOTE }).click();
  await page.getByRole('button', { name: 'Update document' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await review.getByRole('button', { name: 'Approve & save' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(review.getByRole('button', { name: 'Check save' })).toHaveCount(0);
  await review.getByRole('button', { name: 'Discard draft' }).click();
  await expect(review.getByRole('combobox')).toBeVisible();
  expect(run.calls().filter(call => call.path === REVIEW_PATH && call.body?.op === 'approve')).toHaveLength(1);
});

test('a save that never left returns to the editable draft after one check', async () => {
  run = await launch('document-review', { 'phone-note': NOTE, unsent: 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await page.getByTestId('private-note-link').filter({ hasText: NOTE }).click();
  await page.getByRole('button', { name: 'Update document' }).click();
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
  await page.getByTestId('private-note-link').filter({ hasText: NOTE }).click();
  await page.getByRole('button', { name: 'Update document' }).click();
  const review = page.getByTestId('document-review');
  await review.getByRole('combobox').selectOption('doc_' + '1'.repeat(64));
  await review.getByRole('button', { name: 'Prepare draft' }).click();
  await page.getByRole('button', { name: 'Back to Home' }).click();
  const link = page.getByTestId('document-review-link');
  await expect(link).toContainText('Review');
  await link.click();
  await expect(review.getByTestId('review-change')).toContainText('Review: Thursday');
});

test('reviews several changed places, edits them and saves added and removed lines together', async ({}, info) => {
  run = await launch('document-review', { 'phone-note': NOTE, several: 'yes' }, { ECHO_DOCUMENT_REVIEWS: '1' });
  const { page } = run;
  await page.getByTestId('private-note-link').filter({ hasText: NOTE }).click();
  await page.getByRole('button', { name: 'Update document' }).click();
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
  await page.getByTestId('private-note-link').filter({ hasText: NOTE }).click();
  await page.getByRole('button', { name: 'Update document' }).click();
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
  const note = page.getByTestId('private-note-link').filter({ hasText: NOTE });
  await note.click();
  await page.getByRole('button', { name: 'Update document' }).click();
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
  await page.getByRole('button', { name: 'Back to Home' }).click();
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
  expect(run.calls().filter(call => call.path === REVIEW_PATH)).toHaveLength(0);
});
