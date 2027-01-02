import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { emit, launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

test('Capture previews a confirmed private delivery, and closing preserves its note', async () => {
  const actions: string[] = [];
  let revision = '79fee546-e2de-4eca-9502-9b2968d76eb0';
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
      response.end();
      return;
    }
    let body = '';
    for await (const chunk of request) body += String(chunk);
    actions.push(JSON.parse(body).action);
    response.end(JSON.stringify({ kind: 'draft', title: 'Inventory', detail: 'Record 92 rollers',
      id: revision, fields: [{ key: 'counted', label: 'Counted', value: '92' }], lines: ['Count · 0 → 92'] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture port');
    run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '1', DRIFT_PORT: String(address.port) });
    const { page, app } = run;
    const note = 'Slip 1834\nCounted: 92\nDamaged: 2';
    await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
    await page.getByTestId('write-button').click();
    await page.getByTestId('compose-body').fill(note);
    await expect(page.getByTestId('compose-preview')).toContainText('hosted model');
    await expect(page.getByTestId('compose-send')).toContainText('Preview changes');
    await page.getByTestId('compose-send').click();
    const modal = page.getByRole('dialog', { name: 'Document review' });
    const review = modal.getByTestId('connected-review');
    await expect(review).toContainText('Count · 0 → 92');
    await expect(review.getByRole('button', { name: 'Approve & save' })).toBeVisible();
    await expect(modal).toBeFocused();
    const posts = () => run.calls().filter(c => c.method === 'POST' && c.path === '/v3/person/updates');
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.body).toMatchObject({ text: note, audience: { kind: 'only_me' }, association_project_ids: [] });
    expect(actions).toEqual(['open']);
    await review.getByRole('button', { name: 'Edit change' }).click();
    const count = page.getByLabel('Counted', { exact: true });
    await count.fill('91');
    await emit(app, 'echo-test:conceal');
    await expect(review).toHaveCount(0);
    await expect(count).toHaveCount(0);
    await emit(app, 'echo-test:resume');
    await expect(count).toHaveValue('91', { timeout: 3000 });
    await expect(review.getByRole('button', { name: 'Approve & save' })).toHaveCount(0);
    await expect(modal).toBeFocused();
    await emit(app, 'echo-test:conceal');
    await expect(count).toHaveCount(0);
    revision = '79fee546-e2de-4eca-9502-9b2968d76eb1';
    await emit(app, 'echo-test:resume');
    await expect(review).toContainText('Count · 0 → 92');
    await expect(count).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await expect(page.getByTestId('ask-field')).toBeFocused();
    await page.getByTestId('toast').click();
    await expect(page.getByTestId('only-me-row').filter({ hasText: 'Slip 1834' })).toBeVisible();
    expect(posts()).toHaveLength(1);
    expect(actions.every(action => action === 'open')).toBe(true);

    await page.getByTestId('sidebar-project').filter({ hasText: 'Apollo' }).click();
    await page.getByTestId('write-button').click();
    await page.getByTestId('compose-body').fill('Update inventory with 92 rollers');
    await expect(page.getByTestId('compose-preview')).toHaveCount(0);
    await page.getByTestId('compose-send').click();
    await expect(page.getByTestId('toast')).toHaveText('Saved to Apollo');
    await expect(review).toHaveCount(0);
    expect(posts()).toHaveLength(2);
    expect(posts()[1]!.body?.audience).toMatchObject({ kind: 'project' });
  } finally { server.close(); }
});

for (const answer of ['confirm', 'edit']) {
  test('Home opens one private review and approves the final quantities after ' + answer, async ({}, info) => {
    const note = 'Slip 701CP03R 210 listed for counted 30 damaged';
    const calls: {action: string; id?: string; values?: Record<string, string>}[] = [];
    const first = '798d3d55-f7f5-4efa-8873-12c104a655c0';
    const second = '798d3d55-f7f5-4efa-8873-12c104a655c1';
    const latest = '798d3d55-f7f5-4efa-8873-12c104a655c2';
    const key = 'CP03 / R-210';
    const server = createServer(async (request, response) => {
      if (request.method === 'GET') {
        response.writeHead(200, { 'ADMS-Native-Review': '1', 'ADMS-Review': '1' });
        response.end();
        return;
      }
      let body = '';
      for await (const chunk of request) body += String(chunk);
      const command = JSON.parse(body);
      calls.push(command);
      const title = 'Receiving tracker';
      const values = command.values ?? { slip: '701CP03R', key: '', date: '2027-01-02', listed: '210', counted: '', damaged: '', location: '' };
      const labels: Record<string, string> = { slip: 'Slip ID', key: 'Part key', date: 'Date (YYYY-MM-DD)', listed: 'On slip',
        counted: 'Counted including damaged', damaged: 'Damaged', location: 'Location (optional)' };
      const fields = Object.entries(values).map(([name, value]) => ({ key: name, label: labels[name], value,
        ...(name === 'key' ? { options: [{ value: key, label: key }] } : {}) }));
      if (command.action === 'open') response.end(JSON.stringify({ kind: 'form', id: first, title, detail: 'Confirm part and counts', fields }));
      else if (command.action === 'correct') response.end(JSON.stringify({ kind: 'draft', title, detail: 'Record delivery',
        id: command.id === first ? second : latest, fields, lines: ['Usable · 0 → ' + (3 - Number(values.damaged))] }));
      else response.end(JSON.stringify({ kind: 'saved', title, detail: 'Saved and verified on disk', lines: ['Usable · 2'] }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No fixture port');
      run = await launch('only-me', {}, { ECHO_DOCUMENT_REVIEWS: '1', DRIFT_PORT: String(address.port) });
      const { page } = run;
      await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
      const bar = page.getByTestId('ask-field');
      await bar.fill('Slip 701 listed 4 and counted 3?');
      await expect(page.getByRole('status').filter({ hasText: 'Preview · Only me' })).toHaveCount(0);
      await bar.fill(note);
      await expect(page.getByRole('status').filter({ hasText: 'Preview · Only me' })).toBeVisible();
      await bar.press('Enter');
      const review = page.getByTestId('connected-review');
      const approve = review.getByRole('button', { name: 'Approve & save' });
      await expect(review).toContainText('“counted 30 damaged”');
      await expect(review.locator('strong.suggestion')).toHaveText(['4', '3', '0']);
      await expect(review).toContainText(key);
      await expect(approve).toHaveCount(0);
      await review.screenshot({ path: info.outputPath('speech-check.png') });
      const slip = answer === 'confirm' ? '701' : '710';
      if (answer === 'confirm') {
        await review.getByRole('button', { name: 'Yes, preview' }).click();
      } else {
        await review.getByRole('button', { name: 'Edit details' }).click();
        await expect(approve).toHaveCount(0);
        const id = review.getByLabel('Slip ID');
        await expect(id).toHaveValue('701');
        await expect(review.getByLabel('Counted including damaged')).toHaveValue('3');
        await id.fill(slip);
        expect(calls.map(c => c.action)).toEqual(['open']);
        await id.press('Enter');
      }
      await expect(review).toContainText('Usable · 0 → 3');
      const values = { slip, key, listed: '4', counted: '3', damaged: '0' };
      expect(calls[1]).toMatchObject({ action: 'correct', id: first, values });
      await review.getByRole('button', { name: 'Increase Damaged' }).click();
      await expect(review).toContainText('Usable · 0 → 2');
      expect(calls[2]).toMatchObject({ action: 'correct', id: second, values: { ...values, damaged: '1' } });
      await approve.click();
      await expect(review).toContainText('Saved and verified on disk');
      await expect(approve).toHaveCount(0);
      expect(calls.map(c => c.action)).toEqual(['open', 'correct', 'correct', 'approve']);
      expect(calls[3]!.id).toBe(latest);
      expect(run.calls().filter(c => c.path === '/v3/person/updates').map(c => c.body)).toEqual([
        expect.objectContaining({ text: note, association_project_ids: [], audience: { kind: 'only_me' } }),
      ]);
    } finally { server.close(); }
  });
}
