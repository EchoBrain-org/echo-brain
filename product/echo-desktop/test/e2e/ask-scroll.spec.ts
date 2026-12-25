import { expect, test, type Locator, type Page } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, type Launched } from './launch.js';

let run: Launched;
test.afterEach(async () => { await run?.close(); });

async function ask(page: Page, question: string): Promise<void> {
  await page.getByTestId('ask-field').fill(question);
  await page.getByTestId('ask-field').press('Enter');
  await expect(page.getByTestId('turn').last().getByTestId('question')).toHaveText(question);
  await expect(page.getByTestId('asking')).toHaveCount(0);
}

/** A paragraph's location inside the reading viewport; fractional layout and scroll rounding allow one CSS pixel. */
async function offset(paragraph: Locator): Promise<number> {
  return paragraph.evaluate(element => element.getBoundingClientRect().top - element.closest('.ask')!.getBoundingClientRect().top);
}

/**
 * Lets the Ask view take a resize before the test acts again. The view reads a size change in its ResizeObserver callback,
 * which runs after the frame's animation callbacks; a scroll or click scripted before that callback can be undone by it.
 * A slow CI runner shows this, while a person cannot act inside that one frame.
 */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))));
}

test('a short latest answer stays in view below long history when its inline source opens and closes', async () => {
  run = await launch('ask-scroll');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Long readout');
  await ask(page, 'Another long readout');
  await ask(page, 'Quick status');
  const latest = page.getByTestId('turn').last();
  const view = page.getByTestId('ask-view');
  const bottom = () => view.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);
  await expect.poll(bottom).toBeLessThan(1);
  const bounds = await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
  const widthBefore = await view.evaluate(element => element.clientWidth);
  try {
    for (const width of [bounds.width - 100, bounds.width + 100]) {
      await run.app.evaluate(({ BrowserWindow }, next) => BrowserWindow.getAllWindows()[0]!.setBounds(next), { ...bounds, width });
      await expect.poll(() => view.evaluate(element => element.clientWidth)).toBe(widthBefore + width - bounds.width);
      await expect.poll(bottom).toBeLessThan(1);
      await expect(latest.getByTestId('statement-text')).toBeInViewport();
    }
  } finally {
    await run.app.evaluate(({ BrowserWindow }, original) => BrowserWindow.getAllWindows()[0]!.setBounds(original), bounds);
  }
  await expect.poll(() => view.evaluate(element => element.clientWidth)).toBe(widthBefore);
  await expect.poll(bottom).toBeLessThan(1);
  await settled(page);
  const footer = latest.getByTestId('sources-toggle');
  await footer.click();
  const row = latest.getByTestId('source-row');
  await row.click();
  const detail = latest.getByTestId('source-detail');
  await expect(detail).toBeInViewport();
  await expect(latest.getByTestId('question')).toBeInViewport();
  await expect(latest.getByTestId('statement-text')).toBeInViewport();
  await detail.getByTestId('source-close').click();
  await expect(detail).toHaveCount(0);
  await expect(row).toBeFocused();
  await footer.click();
  await expect.poll(bottom).toBeLessThan(1);
});

test('an older source opens in its own turn and the latest source can replace it', async () => {
  run = await launch('ask-scroll');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Long readout');
  await ask(page, 'Quick status');
  const earlier = page.getByTestId('turn').first();
  const latest = page.getByTestId('turn').last();
  const oldFooter = earlier.getByTestId('sources-toggle');
  await oldFooter.scrollIntoViewIfNeeded();
  await oldFooter.click();
  const earlierRow = earlier.getByTestId('source-row');
  await earlierRow.focus();
  await earlierRow.press('Enter');
  const oldDetail = earlier.getByTestId('source-detail');
  await expect(oldDetail).toBeInViewport();
  await expect(earlierRow).toBeInViewport();
  await expect(latest.getByTestId('source-detail')).toHaveCount(0);
  await oldDetail.getByTestId('source-close').click();
  await expect(earlierRow).toBeFocused();
  await expect(oldDetail).toHaveCount(0);
  await earlierRow.click();
  await expect(oldDetail).toBeVisible();
  const newestFooter = latest.getByTestId('sources-toggle');
  await newestFooter.click();
  await latest.getByTestId('source-row').click();
  const newestDetail = latest.getByTestId('source-detail');
  await expect(newestDetail).toBeInViewport();
  await expect(oldDetail).toHaveCount(0);
  await expect(latest.getByTestId('statement-text')).toBeInViewport();
  await newestDetail.getByTestId('source-close').click();
  await newestFooter.click();
  await expect.poll(() => page.getByTestId('ask-view').evaluate(view => view.scrollHeight - view.scrollTop - view.clientHeight)).toBeLessThan(1);
});

test('opening a long answer’s source does not change the width of its prose', async () => {
  run = await launch('ask-scroll');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Long readout');
  const latest = page.getByTestId('turn').last();
  const sentence = latest.getByTestId('statement-text').nth(2);
  const dimensions = () => sentence.evaluate(element => {
    const { width, height } = element.getBoundingClientRect();
    return [width, height];
  });
  const before = await dimensions();
  await latest.getByTestId('sources-toggle').click();
  await latest.getByTestId('source-row').click();
  await expect(latest.getByTestId('source-detail')).toBeInViewport();
  expect(await dimensions()).toEqual(before);
  await latest.getByTestId('source-close').click();
  expect(await dimensions()).toEqual(before);
});

for (const place of ['latest', 'earlier'] as const) {
  test(`window resizing preserves the paragraph being read in the ${place} answer with a source expanded`, async () => {
    run = await launch('ask-scroll');
    const { page } = run;
    await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
    for (let index = 1; index <= 4; index += 1) await ask(page, `Readout ${index}`);
    await page.getByTestId('sidebar-toggle').click();
    await expect(page.locator('.sidebar')).toBeVisible();
    const turn = page.getByTestId('turn').nth(place === 'latest' ? 3 : 1);
    await turn.getByTestId('sources-toggle').click();
    await turn.getByTestId('source-row').click();
    await expect(turn.getByTestId('source-detail')).toBeVisible();
    const paragraph = turn.getByTestId('statement-text').nth(2);
    // Read well inside a long answer, with both earlier and later content offscreen.
    await paragraph.evaluate(element => {
      const view = element.closest('.ask')!;
      view.scrollTop += element.getBoundingClientRect().top - view.getBoundingClientRect().top - 24;
    });
    await expect.poll(async () => Math.abs(await offset(paragraph) - 24)).toBeLessThanOrEqual(1);
    await settled(page);
    const before = await offset(paragraph);
    const remaining = await page.getByTestId('ask-view').evaluate(view => view.scrollHeight - view.scrollTop - view.clientHeight);
    expect(remaining).toBeGreaterThan(0);
    const bounds = await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
    const widthBefore = await page.getByTestId('ask-view').evaluate(view => view.clientWidth);
    try {
      for (const width of [bounds.width - 100, bounds.width + 100]) {
        await run.app.evaluate(({ BrowserWindow }, next) => BrowserWindow.getAllWindows()[0]!.setBounds(next), { ...bounds, width });
        await expect.poll(() => page.getByTestId('ask-view').evaluate(view => view.clientWidth)).toBe(widthBefore + width - bounds.width);
        await expect.poll(async () => Math.abs(await offset(paragraph) - before)).toBeLessThanOrEqual(1);
      }
    } finally {
      await run.app.evaluate(({ BrowserWindow }, original) => BrowserWindow.getAllWindows()[0]!.setBounds(original), bounds);
    }
    await expect.poll(() => page.getByTestId('ask-view').evaluate(view => view.clientWidth)).toBe(widthBefore);
    await expect.poll(async () => Math.abs(await offset(paragraph) - before)).toBeLessThanOrEqual(1);
    await settled(page);
    // A manual scroll must not measure every statement in the accumulated history.
    const measurements = await page.getByTestId('ask-view').evaluate(async view => {
      const measure = Element.prototype.getBoundingClientRect;
      let count = 0;
      Element.prototype.getBoundingClientRect = function () { count += 1; return measure.call(this); };
      try {
        view.scrollTop += 40;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return count;
      } finally { Element.prototype.getBoundingClientRect = measure; }
    });
    expect(measurements).toBeLessThan(await page.getByTestId('statement-text').count() / 2);
    if (place === 'latest') {
      await ask(page, 'Next readout');
      await expect.poll(() => page.getByTestId('ask-view').evaluate(view => view.scrollHeight - view.scrollTop - view.clientHeight)).toBeLessThan(1);
    }
  });
}

test('opening and closing navigation keeps the paragraph being read in a long answer', async () => {
  run = await launch('ask-scroll');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Long readout');
  const paragraph = page.getByTestId('turn').last().getByTestId('statement-text').nth(3);
  await paragraph.evaluate(element => {
    const view = element.closest('.ask')!;
    view.scrollTop += element.getBoundingClientRect().top - view.getBoundingClientRect().top - 24;
  });
  await expect.poll(async () => Math.abs(await offset(paragraph) - 24)).toBeLessThanOrEqual(1);
  await settled(page);
  for (const shown of [true, false]) {
    await page.getByTestId('sidebar-toggle').click();
    await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-pressed', String(shown));
    await expect.poll(async () => Math.abs(await offset(paragraph) - 24)).toBeLessThanOrEqual(1);
  }
});

test('a sentence held by scrolling stays held when a wider window brings the view to the end and the window then narrows', async () => {
  run = await launch('ask-scroll');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await ask(page, 'Long readout');
  await page.getByTestId('sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toBeVisible();
  const view = page.getByTestId('ask-view');
  const bottom = () => view.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);
  await expect.poll(bottom).toBeLessThan(1);
  const bounds = await run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
  const widthBefore = await view.evaluate(element => element.clientWidth);
  const widen = async (by: number) => {
    await run.app.evaluate(({ BrowserWindow }, next) => BrowserWindow.getAllWindows()[0]!.setBounds(next), { ...bounds, width: bounds.width + by });
    await expect.poll(() => view.evaluate(element => element.clientWidth)).toBe(widthBefore + by);
    await settled(page);
  };
  // A reply is at most 816px wide, and wider than that a window re-wraps nothing. The window "as it was" is 40px narrower
  // than it launches: 100px wider than that is still under the limit and re-wraps every line.
  const AS_IT_WAS = -40, WIDER = AS_IT_WAS + 100, NARROWER = -100;
  try {
    // At the end of a window 100px wider, the first sentence that starts in view, and where it reads there.
    await widen(WIDER);
    await expect.poll(bottom).toBeLessThan(1);
    const anchor = await view.evaluate(element => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll('[data-reading-anchor]')].find(item => item.getBoundingClientRect().top >= top)!.getAttribute('data-reading-anchor')!;
    });
    const held = view.locator(`[data-reading-anchor="${anchor}"]`);
    const at = await offset(held);
    await widen(AS_IT_WAS);
    await expect.poll(bottom).toBeLessThan(1);
    // Scrolled to read it there in the window as it was: short of the end by what the wider window takes off below it.
    await held.evaluate((element, top) => {
      const reading = element.closest('.ask')!;
      reading.scrollTop += element.getBoundingClientRect().top - reading.getBoundingClientRect().top - top;
    }, at);
    await expect.poll(async () => Math.abs(await offset(held) - at)).toBeLessThanOrEqual(1);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await bottom()).toBeGreaterThanOrEqual(40);
    // Wider again, the sentence held where it is leaves nothing below the view.
    await widen(WIDER);
    await expect.poll(async () => Math.abs(await offset(held) - at)).toBeLessThanOrEqual(1);
    await expect.poll(bottom).toBeLessThan(1);
    // Narrower than at first, the end would take the sentence out of view: it stays where it is held.
    await widen(NARROWER);
    await expect(held).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => Math.abs(await offset(held) - at)).toBeLessThanOrEqual(1);
  } finally {
    await run.app.evaluate(({ BrowserWindow }, original) => BrowserWindow.getAllWindows()[0]!.setBounds(original), bounds);
  }
});

test('a latest source can be read inline while a question is on its way, then the new answer arrives at the end', async () => {
  run = await launch('ask-progress');
  const { page, home } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  const view = page.getByTestId('ask-view');
  const bottom = () => view.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);
  // Answers first, more than the view holds: the fixture holds each answer until the test releases it.
  for (const question of ['What did we agree?', 'Who owns pricing?', 'When is the review?', 'What is still open?', 'Who signed off?', 'What changed?']) {
    await page.getByTestId('ask-field').fill(question);
    await page.getByTestId('ask-field').press('Enter');
    writeFileSync(join(home, 'release-ask'), '');
    await expect(page.getByTestId('turn').last().getByTestId('question')).toHaveText(question);
    await expect(page.getByTestId('asking')).toHaveCount(0);
    rmSync(join(home, 'release-ask'));
  }
  await expect.poll(() => view.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(100);
  await page.getByTestId('ask-field').fill('And the pricing?');
  await page.getByTestId('ask-field').press('Enter');
  await expect(page.getByTestId('asking')).toBeVisible();
  await expect.poll(bottom).toBeLessThan(1);
  const latest = page.getByTestId('turn').last();
  await latest.getByTestId('sources-toggle').click();
  await latest.getByTestId('source-row').filter({ hasText: 'Apollo update' }).click();
  await expect(latest.getByTestId('source-detail').getByTestId('evidence-text')).toHaveText('We agreed to ship.');
  await expect(page.getByTestId('asking')).toBeVisible();
  writeFileSync(join(home, 'release-ask'), '');
  await expect(page.getByTestId('asking')).toHaveCount(0);
  await expect.poll(bottom).toBeLessThan(1);
});

test('resuming an older question keeps its progress and answer in view', async () => {
  run = await launch('ask-progress');
  const { page, home } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  await page.getByTestId('ask-field').fill('What changed?');
  await page.getByTestId('ask-field').press('Enter');
  await page.getByTestId('ask-cancel').click();
  await page.getByTestId('sidebar-ask').click();
  const resume = page.getByTestId('resume-turn');
  await expect(resume).toBeVisible();
  writeFileSync(join(home, 'release-ask'), '');
  for (let i = 1; i <= 5; i++) await ask(page, `Status update ${i}?`);
  await expect(resume).not.toBeInViewport();
  rmSync(join(home, 'release-ask'));
  await resume.click();
  await expect(page.getByTestId('asking')).toBeInViewport();
  writeFileSync(join(home, 'release-ask'), '');
  const answer = page.getByTestId('turn').filter({ has: page.getByText('What changed?', { exact: true }) });
  await expect(answer.getByTestId('statement-text').first()).toBeInViewport();
});

test('a routed answer arrives at the end of the same scrollable history', async () => {
  run = await launch('ask-threads');
  const { page } = run;
  await expect(page.getByTestId('sidebar-project')).toHaveCount(2);
  // The third question returns to billing. All three stay in chronological order on Home.
  await ask(page, 'Who owns billing?');
  await page.getByTestId('back').click();
  await page.getByTestId('sidebar-home').click();
  await ask(page, 'When does the pilot start?');
  await ask(page, 'Long readout on billing invoices');
  await expect(page.locator('.msg.you')).toHaveText(['Who owns billing?', 'When does the pilot start?', 'Long readout on billing invoices']);
  const bottom = () => page.getByTestId('ask-view').evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);
  await expect.poll(bottom).toBeLessThan(1);
});
