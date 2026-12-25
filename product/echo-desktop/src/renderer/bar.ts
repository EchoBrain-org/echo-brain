import type { AskScope } from '../shared/protocol.js';
import type { Suggestion } from './timeline.js';

/** The rows that fit above the bar. */
export const MAX_SUGGESTIONS = 3;

export function decidedIn(meeting: string): string {
  return `What did we decide in ${meeting.trim()}?`;
}

export function weekQuestion(scope: AskScope, project: string | null): string {
  if (scope.kind === 'project') return `What changed in ${project ?? 'this project'} this week?`;
  return 'What did we decide this week?';
}

export function suggestedQuestions(recent: readonly Suggestion[], meetings: readonly string[], week: string): Suggestion[] {
  const seen = new Set<string>();
  const suggestions: Suggestion[] = [];
  const asked: Suggestion[] = meetings.filter(meeting => meeting.trim() !== '').map(meeting => ({ question: decidedIn(meeting) }));
  for (const suggestion of [...recent, ...asked, { question: week }]) {
    const text = suggestion.question.replace(/\s+/gu, ' ').trim();
    const key = text.toLowerCase();
    if (text === '' || seen.has(key)) continue;
    seen.add(key);
    suggestions.push(suggestion.turn === undefined ? { question: text } : { question: text, turn: suggestion.turn });
    if (suggestions.length === MAX_SUGGESTIONS) break;
  }
  return suggestions;
}
