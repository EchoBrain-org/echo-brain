import { expect, it } from 'vitest';
import { nativeCommand, nativeReply, nativeView } from '../src/native-review-v1.js';

const id = '72a12840-137e-46e0-be71-69ee9f476a02';
const receipt = { kind: 'saved', title: 'Delivery', detail: 'Saved and verified on disk', lines: ['Usable · 3'] };
const account = { organization_id: 'org_' + id, membership_id: 'mem_' + id };

it('requires visible evidence for changes and receipts, and refuses approval handles on receipts', () => {
  expect(nativeView(receipt)).toEqual(receipt);
  for (const lines of [undefined, [], ['  ']]) {
    expect(() => nativeView({ ...receipt, lines })).toThrow();
    expect(() => nativeView({ ...receipt, kind: 'draft', id, lines })).toThrow();
  }
  expect(() => nativeView({ ...receipt, id })).toThrow();
  expect(() => nativeView({ ...receipt, kind: 'form', id, fields: [] })).toThrow();
});

it('keeps results and jobs out of waiting replies and rejects extra approval parameters', () => {
  expect(nativeReply({ ...account, status: 'done', view: receipt }).view).toEqual(receipt);
  expect(() => nativeReply({ ...account, status: 'waiting', view: receipt })).toThrow();
  expect(() => nativeReply({ ...account, status: 'work', job: { request_id: id } })).toThrow();
  expect(() => nativeCommand({ action: 'approve', id, values: { counted: '2' } })).toThrow();
});

it('keeps tentative values separate from confirmed fields and never puts them on an approvable draft', () => {
  const fields = [{ key: 'counted', label: 'Counted', value: '', suggestion: '3' }];
  const view = { kind: 'form', id, title: 'Delivery', detail: 'Check counts', fields };
  expect(nativeReply({ ...account, status: 'done', view }).view).toEqual(view);
  expect(() => nativeView({ ...view, kind: 'draft', lines: ['Before and after'] })).toThrow();
  expect(() => nativeView({ ...view, fields: [{ ...fields[0], value: '30' }] })).toThrow();
});
