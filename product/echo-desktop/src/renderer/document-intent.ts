import rules from '../../../document-intent.json' with { type: 'json' };

const exclude = new RegExp(rules.exclude, 'i');
const command = new RegExp(rules.command, 'i');
const documentTarget = new RegExp(rules.document, 'i');
const delivery = new RegExp(rules.delivery, 'i');
const quantities = new RegExp(rules.quantities, 'gi');

export function isDelivery(text: string): boolean {
  const input = text.trim();
  return delivery.test(input) && !exclude.test(input) && new Set(input.toLowerCase().match(quantities)).size >= 2;
}

// An exact whole-message Ask proposal already identifies the target. The
// local guard still rules out questions, negations and mixed instructions.
export function wantsDocumentReview(text: string, targetKnown = false): boolean {
  const input = text.trim();
  return isDelivery(input) || (command.test(input) && (targetKnown || documentTarget.test(input)) && !exclude.test(input));
}
