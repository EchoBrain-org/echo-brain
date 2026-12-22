import { expect, test } from '@playwright/test';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, type Launched } from './launch.js';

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
  await expect(review).toContainText('this note and the full selected file (up to 16 KiB)');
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
  await review.getByRole('button', { name: 'Edit one line' }).click();
  await review.getByRole('textbox', { name: 'Replacement line' }).fill('Review: Friday');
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
  const approvals = calls().filter(call => call?.op === 'approve');
  expect(approvals).toHaveLength(2);
  expect(approvals[0]).toEqual(approvals[1]);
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

test('keeps document review off by default', async () => {
  run = await launch('document-review', { 'phone-note': NOTE }, { ECHO_DOCUMENT_REVIEWS: '0' });
  const { page } = run;
  await page.getByTestId('sidebar-only-me').click();
  await page.getByTestId('only-me-row').filter({ hasText: NOTE }).click();
  await expect(page.getByTestId('reader-text')).toHaveText(NOTE);
  await expect(run.page.getByRole('button', { name: 'Update document' })).toHaveCount(0);
  expect(run.calls().filter(call => call.path === REVIEW_PATH)).toHaveLength(0);
});
