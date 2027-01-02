import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createPersonToolsHttpApplicationV4 } from '../../services/organization-authority/dist/presentation/person-tools-http-application.js';

const desktop = join(import.meta.dirname, '../../product/echo-desktop');
const require = createRequire(join(desktop, 'package.json'));
const { _electron: electron } = require('playwright');
const { ECHO_HOME: home, PROOF_WORKBOOK: workbook, PROOF_DIR: evidence } = process.env;
const [, , device, journey] = process.argv;
const phoneTests = {
  field: 'testPrivateVoiceReviewsAndApprovesOnPhone',
  'field-clarification': 'testMergedVoiceCountsNeedConfirmationThenSeparateApproval',
  'field-adjust': 'testTypedCorrectionUpdatesThePreviewBeforeApproval',
};
const original = readFileSync(workbook);

async function desktopReview(app) {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.getByTestId('sidebar-project').first().waitFor();
  const bar = page.getByTestId('ask-field');
  await bar.fill(process.env.PROOF_NOTE);
  await page.getByText('Preview · Only me', { exact: true }).waitFor();
  await page.screenshot({ path: join(evidence, 'desktop-home.png') });
  await bar.press('Enter');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const review = page.getByTestId('connected-review');
  const shows = text => review.getByText(text, { exact: true }).waitFor();
  await shows('Usable · 0 → 3');
  await review.screenshot({ path: join(evidence, 'desktop-original.png') });
  await shows('Short · 1');
  await click('Increase Damaged');
  await shows('Usable · 0 → 2');
  await shows('Needed · 10 → 8');
  await review.screenshot({ path: join(evidence, 'desktop-preview.png') });
  assert.deepEqual(readFileSync(workbook), original, 'Workbook changed before approval');
  await click('Approve & save');
  await shows('Saved and verified on disk');
  await shows('Usable · 2');
  await shows('Needed · 8');
  await review.screenshot({ path: join(evidence, 'desktop-receipt.png') });
  const saved = readFileSync(workbook);
  assert.notDeepEqual(saved, original);
  await click('Done');
  await page.getByTestId('sidebar-only-me').click();
  await page.getByTestId('only-me-row').filter({ hasText: 'Slip B-02' }).click();
  await click('Update document');
  await click('Connected folder');
  await shows('Already saved');
  assert.equal(await review.getByRole('button', { name: 'Approve & save' }).count(), 0);
  assert.deepEqual(readFileSync(workbook), saved, 'Reopening repeated the write');
}

// Give Field and the Desktop fixture separate sessions on the same real relay.
async function phoneReview() {
  const account = JSON.parse(readFileSync(join(home, 'account.json'), 'utf8'));
  const api = createPersonToolsHttpApplicationV4({
    authenticate: session_family_id => ({ ...account, session_family_id }),
    enabled_integrations: ['adms'], tools: async () => [],
  });
  const route = api.routes.find(item => item.path === '/v1/person/native-reviews');
  assert.equal(route?.method, 'POST');
  const actions = [];
  const server = createServer(async (req, res) => {
    try {
      assert.ok(req.url === '/field' || req.url === '/desktop');
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) body += chunk;
      const { command } = JSON.parse(body);
      if (command) {
        actions.push(command.action);
        assert.deepEqual(readFileSync(workbook), original, 'Workbook changed before approval');
      }
      const reply = await api.accept({ ...route, headers: { authorization: 'Bearer ' + req.url.slice(1) },
        content_type: 'application/json', raw_body: Buffer.from(body) });
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    } catch (error) {
      console.error(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    writeFileSync(join(home, 'field-port'), String(server.address().port));
    const test = spawn('xcodebuild', ['test', '-project', 'EchoField.xcodeproj', '-scheme', 'EchoField',
      '-destination', 'platform=iOS Simulator,id=' + device, '-parallel-testing-enabled', 'NO',
      '-only-testing:FieldUITests/CaptureUITests/' + phoneTests[journey],
      '-resultBundlePath', join(evidence, journey + '.xcresult')],
    { cwd: join(desktop, '../echo-field'), stdio: 'inherit', timeout: 300000 });
    const [code] = await once(test, 'close');
    assert.equal(code, 0, 'Field simulator test failed');
    assert.deepEqual(actions, journey !== 'field' ? ['open', 'correct', 'approve'] : ['open', 'approve']);
  } finally {
    server.close();
  }
}

const app = await electron.launch({ args: [join(desktop, 'build/main.cjs')], executablePath: require('electron'),
  cwd: desktop, env: { ...process.env, ECHO_DESKTOP_TEST_FIXTURES: join(desktop, 'test/fixtures'),
    ECHO_DESKTOP_TEST_MODE: device ? 'document-review' : 'only-me', ECHO_DESKTOP_HIDDEN: '1', ECHO_DOCUMENT_REVIEWS: '1',
    ECHO_FIELD_REVIEWS: device ? '1' : '0' } });
try {
  await app.evaluate(({ shell }) => {
    globalThis.externalCalls = 0;
    shell.openExternal = async () => { globalThis.externalCalls++; };
  });
  if (device) await phoneReview();
  else await desktopReview(app);
  assert.equal(await app.evaluate(() => globalThis.externalCalls), 0, 'Review opened an external application');
} finally {
  await app.close();
}
