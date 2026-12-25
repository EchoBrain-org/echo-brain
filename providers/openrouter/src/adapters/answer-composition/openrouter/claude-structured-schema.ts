import type { StructuredGenerationJsonSchema } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';

const DESCRIPTION_BOUNDS = new Set([
  'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'maxItems', 'uniqueItems',
]);
const SCHEMA_MAPS = new Set(['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas']);
const SCHEMA_ARRAYS = new Set(['anyOf', 'allOf', 'oneOf', 'prefixItems']);
const SCHEMA_VALUES = new Set(['items', 'additionalProperties', 'not', 'contains', 'propertyNames', 'if', 'then', 'else']);

// Claude's strict grammar rejects these size and range bounds, so they move into descriptions; callers still validate.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs
export function claudeStructuredSchema(schema: StructuredGenerationJsonSchema): StructuredGenerationJsonSchema {
  const visit = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const result: Record<string, unknown> = {};
    const bounds: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (DESCRIPTION_BOUNDS.has(key) || (key === 'minItems' && typeof child === 'number' && child > 1)) {
        bounds[key] = child;
      } else if (SCHEMA_MAPS.has(key) && child !== null && typeof child === 'object' && !Array.isArray(child)) {
        result[key] = Object.fromEntries(Object.entries(child).map(([name, entry]) => [name, visit(entry)]));
      } else if (SCHEMA_ARRAYS.has(key) && Array.isArray(child)) {
        result[key] = child.map(visit);
      } else {
        result[key] = SCHEMA_VALUES.has(key) ? visit(child) : child;
      }
    }
    if (result.type === 'object' && result.additionalProperties === undefined) result.additionalProperties = false;
    if (Object.keys(bounds).length > 0) {
      const description = typeof result.description === 'string' ? `${result.description}\n` : '';
      result.description = `${description}Constraints: ${JSON.stringify(bounds)}`;
    }
    return result;
  };
  return visit(schema) as StructuredGenerationJsonSchema;
}

// Claude refuses (HTTP 400) a strict schema with too large a grammar. Measured through OpenRouter, Sonnet 5.5 and 4.6
// took 69 schema positions and refused 70, whatever the bytes, descriptions, enum values, optional fields or $ref sharing.
const CLAUDE_GRAMMAR_MAX_SCHEMA_POSITIONS = 60;

export function claudeGrammarHolds(schema: StructuredGenerationJsonSchema): boolean {
  const positions = (value: unknown): number => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return 0;
    let count = 1;
    for (const [key, child] of Object.entries(value)) {
      if (SCHEMA_MAPS.has(key) && child !== null && typeof child === 'object' && !Array.isArray(child)) {
        for (const entry of Object.values(child)) count += positions(entry);
      } else if (SCHEMA_ARRAYS.has(key) && Array.isArray(child)) {
        for (const entry of child) count += positions(entry);
      } else if (SCHEMA_VALUES.has(key)) count += positions(child);
    }
    return count;
  };
  return positions(schema) <= CLAUDE_GRAMMAR_MAX_SCHEMA_POSITIONS;
}
