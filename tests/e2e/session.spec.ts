import { expect, test } from '@playwright/test';

test('live session: speech becomes ordered bilingual blocks', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));

  await page.goto('/');
  await expect(page.getByText('Servers ready')).toBeVisible();
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]{36}$/);

  await page.getByRole('button', { name: 'Start listening' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 30_000 });

  // The fixture is ~11 s of speech followed by silence; VAD should cut at least one clip,
  // and the mock answers with canned Korean that is translated to English.
  const done = page.locator('[data-status="done"]');
  await expect(done.first()).toBeVisible({ timeout: 45_000 });
  await expect(done.first().locator('.source-text')).toHaveText(/[가-힣]/);
  await expect(done.first().locator('.translation-text')).not.toHaveText('');
  await expect(page.locator('.translation-text', { hasText: '<think>' })).toHaveCount(0);

  await page.screenshot({ path: 'test-results/session-listening.png' });

  // Blocks are rendered in speech order.
  const seqs = await page
    .locator('[data-seq]')
    .evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-seq'))));
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

  // View filter is by language: the mock's Korean speech → English translation.
  const first = done.first();
  const filter = page.getByTestId('view-filter');
  await filter.selectOption('en');
  await expect(first.locator('[data-role="source"]')).toHaveCount(0);
  await expect(first.locator('[data-role="translation"]')).toBeVisible();
  await filter.selectOption('ko');
  await expect(first.locator('[data-role="source"]')).toBeVisible();
  await expect(first.locator('[data-role="translation"]')).toHaveCount(0);
  await filter.selectOption('all');
  await expect(first.locator('[data-role="translation"]')).toBeVisible();

  // Text size steps M → L, and the line gets bigger.
  const size = () =>
    first.locator('[data-role="translation"]').evaluate((e) => getComputedStyle(e).fontSize);
  const before = parseFloat(await size());
  await page.getByRole('button', { name: /^Text size: Medium/ }).click();
  await expect(page.locator('[data-size="l"]')).toBeVisible();
  expect(parseFloat(await size())).toBeGreaterThan(before);

  // Side by side needs a wide screen: the toggle is hidden on the phone viewport.
  const sideBySide = page.getByRole('button', { name: 'Side by side' });
  await expect(sideBySide).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await sideBySide.click();
  await expect(page.locator('[data-layout="columns"]')).toBeVisible();
  const [src, tr] = await Promise.all([
    first.locator('[data-role="source"]').boundingBox(),
    first.locator('[data-role="translation"]').boundingBox(),
  ]);
  expect(Math.abs(src!.y - tr!.y)).toBeLessThan(2); // same row
  expect(tr!.x).toBeGreaterThan(src!.x + src!.width - 1); // Korean left, English right
  await page.screenshot({ path: 'test-results/session-columns.png' });
  await sideBySide.click();
  await page.setViewportSize({ width: 412, height: 839 });

  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Resume listening' })).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Start listening' })).toBeVisible();

  await page.screenshot({ path: 'test-results/session.png', fullPage: false });

  // Stop submits the speech in progress; let every line settle before counting what's saved.
  await expect(
    page.locator('[data-status="transcribing"], [data-status="translating"]'),
  ).toHaveCount(0, { timeout: 30_000 });

  // Phase 3: the session is saved on the device and survives a reload.
  const savedSeqs = await done.evaluateAll((els) => els.map((e) => e.getAttribute('data-seq')));
  const firstTranslation = await first.locator('.translation-text').textContent();
  await page.reload();
  await expect(done).toHaveCount(savedSeqs.length, { timeout: 10_000 });
  await expect(done.first().locator('.translation-text')).toHaveText(firstTranslation!);

  // Summary: streamed markdown (GFM task list), saved with the session.
  await page.getByRole('tab', { name: 'Summary' }).click();
  await page.getByRole('button', { name: 'Generate summary' }).click();
  const summary = page.getByTestId('summary');
  await expect(summary.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(summary.getByRole('checkbox')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/summary.png' });

  // Summary options: saved with the session, and sent with the next summary.
  await page.getByRole('button', { name: 'Summary options: Standard' }).click();
  await page.getByText('Brief', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Brief' })).toBeChecked();
  await page.getByLabel(/^Instructions/).fill('List every deadline');
  await page.getByRole('switch', { name: 'Higher quality' }).click();
  await page.screenshot({ path: 'test-results/summary-options.png' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Regenerate to apply them')).toBeVisible();
  await page.screenshot({ path: 'test-results/summary-changed.png' });
  const sent = page.waitForRequest('**/api/summarize');
  await page.getByRole('button', { name: 'Regenerate' }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    style: 'brief',
    instructions: 'List every deadline',
    thinking: true,
  });
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeEnabled({ timeout: 20_000 });
  const chosen = page.getByRole('button', {
    name: 'Summary options: Brief, instructions, higher quality',
  });
  await expect(chosen).toBeVisible();
  await page.reload();
  await page.getByRole('tab', { name: 'Summary' }).click();
  await expect(summary.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(chosen).toBeVisible();
  await page.getByRole('tab', { name: 'Transcript' }).click();
  await expect(done.first()).toBeVisible();

  // Home lists it with its first translated line; rename and delete work.
  await page.getByRole('link', { name: 'Home' }).click();
  const row = page.getByTestId('recent-session');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(firstTranslation!);
  await row.getByRole('button', { name: /^Edit / }).click();
  await page.getByLabel('Title').fill('Weekly sync');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Weekly sync');
  await page.screenshot({ path: 'test-results/home.png' });
  await row.getByRole('button', { name: /^Edit / }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toHaveCount(0);
  expect(consoleErrors.filter((e) => !e.includes('favicon'))).toEqual([]);
});

test('a misheard line can be corrected, while listening and after a reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New session' }).click();
  await page.getByRole('button', { name: 'Start listening' }).click();
  const done = page.locator('[data-status="done"]');
  await expect(done.first()).toBeVisible({ timeout: 45_000 });

  // Touch: tap the line, then Edit. New lines keep arriving meanwhile.
  const line = page.locator('[data-seq="0"]');
  await line.click();
  await line.getByRole('button', { name: 'Edit' }).click();
  const field = page.getByRole('textbox', { name: 'What was said (Korean)' });
  await expect(field).toBeFocused();
  await field.fill('번역 잘 되고 있나요?');
  const seen = await done.count();
  await expect.poll(() => done.count(), { timeout: 45_000 }).toBeGreaterThan(seen);
  await expect(field).toBeInViewport();
  await expect(field).toHaveValue('번역 잘 되고 있나요?');
  await page.screenshot({ path: 'test-results/line-edit.png' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(line.locator('[data-role="source"]')).toHaveText('번역 잘 되고 있나요?');
  await expect(line.locator('[data-role="translation"]')).toHaveText(
    'Is the translation working well?',
  );
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible(); // still listening
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(
    page.locator('[data-status="transcribing"], [data-status="translating"]'),
  ).toHaveCount(0, { timeout: 30_000 });

  await page.getByRole('tab', { name: 'Summary' }).click();
  await page.getByRole('button', { name: 'Generate summary' }).click();
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByText('Transcript changed')).toHaveCount(0);

  await page.reload();
  await expect(line.locator('[data-role="source"]')).toHaveText('번역 잘 되고 있나요?');

  // Keyboard only: arrows between lines, Enter for the actions, Esc to cancel, Enter to save.
  await done.last().focus();
  await page.keyboard.press('ArrowUp');
  await expect(done.last()).not.toBeFocused();
  await line.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(line.getByRole('button', { name: 'Edit' })).toBeFocused();
  await page.keyboard.press('Enter');
  await field.fill('nothing');
  await page.keyboard.press('Escape');
  await expect(line).toBeFocused();
  await expect(line.locator('[data-role="source"]')).toHaveText('번역 잘 되고 있나요?');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await field.fill('안녕하세요, 오늘 회의를 시작하겠습니다.');
  await page.keyboard.press('Enter');
  await expect(line.locator('[data-role="translation"]')).toHaveText(
    "Hello, let's start today's meeting.",
  );

  // The summary says it is behind, also after a reload, until it is regenerated.
  await page.getByRole('tab', { name: 'Summary' }).click();
  await expect(page.getByText('Transcript changed')).toBeVisible();
  await page.screenshot({ path: 'test-results/summary-outdated.png' });
  await page.reload();
  await page.getByRole('tab', { name: 'Summary' }).click();
  await expect(page.getByText('Transcript changed')).toBeVisible();
  await page.getByRole('button', { name: 'Regenerate' }).click();
  await expect(page.getByText('Transcript changed')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByText('Transcript changed')).toHaveCount(0);
});

test('new lines are followed again after leaving an open editor with "Latest"', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New session' }).click();
  await page.setViewportSize({ width: 412, height: 480 }); // a few lines fill it
  await page.getByRole('button', { name: 'Start listening' }).click();
  const line = page.locator('[data-seq="0"]');
  await expect(line).toBeVisible({ timeout: 45_000 });
  await line.click();
  await line.getByRole('button', { name: 'Edit' }).click();
  const field = page.getByRole('textbox', { name: /^What was said/ });

  // The editor holds its place while lines arrive below it.
  const latest = page.getByRole('button', { name: 'Jump to latest' });
  await expect(latest).toBeVisible({ timeout: 45_000 });
  await expect(field).toBeInViewport();

  await latest.click();
  await expect(latest).toBeHidden();
  const done = page.locator('[data-status="done"]');
  const before = await done.count();
  await expect.poll(() => done.count(), { timeout: 45_000 }).toBeGreaterThan(before + 1);
  await expect(done.last()).toBeInViewport();
  await expect(latest).toBeHidden();
});

test('the empty-state microphone starts listening too', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Servers ready')).toBeVisible();
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]{36}$/);

  // Hidden from assistive tech, so only one "Start listening" button is ever announced.
  await expect(page.getByRole('button', { name: 'Start listening' })).toHaveCount(1);
  await page.getByTestId('empty-state-mic').click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
});

test('language menu: switch to English → Nepali', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Servers ready')).toBeVisible();
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]{36}$/);

  const trigger = page.getByTestId('language-menu');
  await expect(trigger).toHaveAccessibleName(/한국어 ⇄ English/);
  await trigger.click();
  const menu = page.getByRole('menu', { name: 'Translation direction' });
  await expect(menu.getByRole('menuitemradio', { checked: true })).toContainText(
    'Detects who is speaking',
  );
  await page.screenshot({ path: 'test-results/language-menu.png' });

  await expect(menu.getByRole('menuitemradio', { name: /Nepali to English/ })).toHaveCount(0);
  await menu.getByRole('menuitemradio', { name: /English to Nepali/ }).click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAccessibleName(/English → नेपाली/);

  // The view filter now offers this session's languages only.
  const options = page.getByTestId('view-filter').locator('option');
  await expect(options).toHaveText(['All languages', 'English', 'नेपाली']);
  await page.screenshot({ path: 'test-results/language-menu-nepali.png' });
});
