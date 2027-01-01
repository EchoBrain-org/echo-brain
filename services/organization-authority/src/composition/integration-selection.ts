/** The deployable Authority serves one organization. Selection lasts for the process lifetime. */
const integrations = ['jira', 'confluence', 'granola', 'slack', 'adms'] as const;
export type Integration = typeof integrations[number];
export type IntegrationPolicy = Partial<Readonly<Record<Integration, boolean>>>;

export function readIntegrationPolicy(value: string | undefined): IntegrationPolicy {
  if (value === undefined || value === '') return {};
  if (value === 'none') return Object.freeze(Object.fromEntries(integrations.map(id => [id, false])));
  const invalid = () => new Error('ECHO_INTEGRATIONS must be none or a JSON object of integration names and booleans');
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw invalid(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || Object.entries(parsed).some(([id, flag]) => !integrations.some(name => name === id) || typeof flag !== 'boolean')) throw invalid();
  return Object.freeze(parsed);
}

/** A switch cannot supply an Atlassian site or a person's grant. */
export function selectIntegrations(policy: IntegrationPolicy, configured: { jira: boolean; confluence: boolean; adms: boolean }) {
  const selected = {
    jira: configured.jira && policy.jira !== false,
    confluence: configured.confluence && policy.confluence !== false,
    granola: policy.granola !== false,
    slack: policy.slack !== false,
    adms: policy.adms ?? configured.adms,
  };
  // Additional connector definitions can be supplied directly by an embedding host.
  const disabled = new Set<string>(integrations.filter(id => policy[id] === false));
  return Object.freeze({
    ...selected,
    enabled: Object.freeze(integrations.filter(id => selected[id])),
    requiresNango: selected.slack || selected.granola || selected.jira || selected.confluence,
    isDisabled: (id: string) => disabled.has(id),
  });
}
