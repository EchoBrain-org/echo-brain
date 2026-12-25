import { expect, it } from 'vitest';
import { projectSearchTermsV1 } from '../src/adapters/persistence/sqlite/project-context-cursor-v1.js';

it('preserves the existing lexical normalization and unique term semantics', () => {
  expect(projectSearchTermsV1('Cafe\u0301 CAFÉ, plan 123 plan')).toEqual(['café', 'plan', '123']);
});
