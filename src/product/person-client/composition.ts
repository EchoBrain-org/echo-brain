import { readBoundedFile } from './update-file.js';
import { CAPTURE_REQUEST_BYTES, validateCapturedMeeting, createPersonMeetingProjectVerbV1, createPersonToolConnectionVerbsV1, PersonToolConnectionClientV1, personMeetingCommandV2, validatePersonMeetingRequestV2, type PersonToolProviderV1 } from '@echo-brain/organization-api';
function granolaTool(): PersonToolProviderV1 {
  const connection = createPersonToolConnectionVerbsV1('Granola', host => new PersonToolConnectionClientV1(host, 'Granola', 'granola'));
  return { tool_id: 'granola', verbs: { project: createPersonMeetingProjectVerbV1('granola', 'Granola'), ...connection, setup: connection.connect,
    meetings: { description: 'Browse, import and watch meetings with a versioned JSON request. Reviews go through person reviews.', options: { request: { type: 'string' } }, requires: ['request'],
      async run(context) {
        const request = validatePersonMeetingRequestV2(JSON.parse(String(context.values.request)));
        if (request.tool_id !== 'granola') throw new Error('Meeting request must select Granola');
        context.print({ ok: true, result: await personMeetingCommandV2(context.host, request) });
      },
    },
  } };
}
function desktopMeetingTool(): PersonToolProviderV1 {
  return { tool_id: 'desktop', verbs: { meetings: {
    description: 'Save a private meeting summary, open the transcript, or draft follow-ups.',
    options: { 'meeting-file': { type: 'string' }, request: { type: 'string' } },
    async run(context) {
      if (context.values.request !== undefined) {
        if (context.values['meeting-file'] !== undefined) throw new Error('Choose a meeting file or a request');
        const request = validatePersonMeetingRequestV2(JSON.parse(String(context.values.request)));
        if (request.tool_id !== 'desktop' || request.operation === 'submit') throw new Error('Submit transcripts with --meeting-file');
        context.print({ ok: true, result: await personMeetingCommandV2(context.host, request) });
        return;
      }
      if (typeof context.values['meeting-file'] !== 'string') throw new Error('Choose --meeting-file or --request');
      const bytes = readBoundedFile(String(context.values['meeting-file']), CAPTURE_REQUEST_BYTES);
      const meeting = validateCapturedMeeting(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      const result = await personMeetingCommandV2(context.host, { schema_version: 2, tool_id: 'desktop',
        operation: 'submit', project_id: null, retain: true, meeting });
      if (result.meeting_id !== meeting.id) throw new Error('Unexpected desktop meeting receipt');
      context.print({ ok: true, result });
    },
  } } };
}
import { createConfluencePersonToolProviderV1 } from '@echo-brain/provider-confluence-client/person/confluence-tool-provider';
import { createJiraPersonToolProviderV1 } from '@echo-brain/provider-jira-client/person/jira-tool-provider';
import { createSlackPersonToolProviderV1 } from '@echo-brain/provider-slack-client/person/slack-tool-provider';
import { runPersonClientCli as runCli, type PersonClientCliDependencies } from './commands.js';
import { createSyntheticMeetingToolV1 } from './synthetic-meeting-tool.js';
export { runClientUpdateCli, updateBeforePersonCommand } from './client-update-cli.js';

/** The shipped Person CLI selects its tool providers only at this entrypoint. */
export function runPersonClientCli(argv: readonly string[], dependencies: PersonClientCliDependencies): Promise<number> {
  // A call without dependencies reaches the CLI's own refusal of a missing home.
  return runCli(argv, { ...dependencies, tool_providers: dependencies?.tool_providers ?? [granolaTool(), desktopMeetingTool(), createSyntheticMeetingToolV1(), createSlackPersonToolProviderV1(), createJiraPersonToolProviderV1(), createConfluencePersonToolProviderV1()] });
}
