import { createPersonToolConnectionVerbsV1, createPersonToolProjectVerbV1, type PersonToolProviderV1 } from "@echo-brain/organization-api";

export function createJiraPersonToolProviderV1(): PersonToolProviderV1 {
  return Object.freeze({ tool_id: "jira", verbs: Object.freeze({
    ...createPersonToolConnectionVerbsV1("jira", "Jira"), project: createPersonToolProjectVerbV1("jira", "Jira", false),
  }) });
}
