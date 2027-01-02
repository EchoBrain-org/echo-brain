import { expect, it } from 'vitest';
import { wantsDocumentReview } from '../../src/renderer/document-intent.js';

it.each([
  'Slip 701CP03R 210 listed for counted 30 damaged',
  'Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged',
  'Please update the inventory tracker with four rollers.',
  'Record 92 rollers in Inventory.csv',
  'Edit handbook.md to move the review to Thursday',
  '  log today’s delivery in the receiving log ',
])('recognizes a private document instruction %s', text => expect(wantsDocumentReview(text)).toBe(true));

it.each([
  'Who changed the file?', 'Slip 701, listed 4, counted 3?', 'Slip 701 to be counted tomorrow',
  'Remind me to update Inventory.csv', 'Do not edit the log', 'Record a voice memo',
  'We counted 30 damaged rolls', 'Update the team on progress', 'Slip 701 listed, listed',
  'Update Inventory.csv and ask Pat to order more', 'Update me on the inventory',
  'Update the tracker if Pat agrees', 'Slip 701 counted 3 damaged 0 and notify Pat',
  'Don’t update inventory', 'Update the tracker without checking', 'Slip 701. Is this damaged?', 'Draft a private revision.',
])('leaves ordinary or ambiguous text alone %s', text => expect(wantsDocumentReview(text)).toBe(false));

it('keeps the intent guard for whole-message Ask proposals with known targets', () => {
  expect(wantsDocumentReview('Update the onboarding guide')).toBe(false);
  expect(wantsDocumentReview('Update the onboarding guide', true)).toBe(true);
  expect(wantsDocumentReview('Update the tracker?', true)).toBe(false);
  expect(wantsDocumentReview('Update the tracker and ask Pat to review', true)).toBe(false);
});
