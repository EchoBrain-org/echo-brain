import { describe, expect, it } from 'vitest';
import { validatePersonAnswerRequestV3 } from '../src/index.js';

describe('an Ask asked on a meeting page (ADR-0059)', () => {
  const ask = { schema_version: 3, question: 'Also ask Maya to send the slides.' } as const;
  const meeting = `ctx_${'a'.repeat(64)}`;

  it('names the meeting by the id of its note, beside any other field', () => {
    expect(validatePersonAnswerRequestV3({ ...ask, meeting })).toEqual({ ...ask, meeting });
    const placed = { ...ask, project_id: 'prj_00000000-0000-4000-8000-000000000001', meeting };
    expect(validatePersonAnswerRequestV3(placed)).toEqual(placed);
    expect(validatePersonAnswerRequestV3(ask)).not.toHaveProperty('meeting');
  });

  it('refuses anything that is not a note id', () => {
    for (const value of ['', 'ctx_1', `doc_${'a'.repeat(64)}`, `ctx_${'A'.repeat(64)}`, 7, null]) {
      expect(() => validatePersonAnswerRequestV3({ ...ask, meeting: value }), String(value)).toThrow('Ask request meeting is invalid');
    }
  });
});
