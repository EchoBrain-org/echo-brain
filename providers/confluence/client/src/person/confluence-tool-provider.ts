import { createPersonToolConnectionVerbsV1, createPersonToolProjectVerbV1, type PersonToolProviderV1 } from "@echo-brain/organization-api";

export function createConfluencePersonToolProviderV1(): PersonToolProviderV1 {
  return Object.freeze({ tool_id: "confluence", verbs: Object.freeze({
    ...createPersonToolConnectionVerbsV1("confluence", "Confluence"), project: createPersonToolProjectVerbV1("confluence", "Confluence", true),
  }) });
}
