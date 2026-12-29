import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { devices, expect, test, type Page } from '@playwright/test';

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
};

async function newSession(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'New session' }).click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]{36}$/);
}

async function goLive(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Go live' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Go live' }).click();
  await expect(dialog.getByText(/^Live · 0 watching/)).toBeVisible();
  return dialog.getByRole('textbox', { name: "Viewers' link" }).inputValue();
}

/**
 * A connection to the app that can really be cut: Playwright's offline mode leaves streams that
 * are already open alone.
 */
async function cuttableNetwork(target: string) {
  const sockets = new Set<Socket>();
  let up = true;
  const server = createServer((client) => {
    if (!up) return void client.destroy();
    const app = connect(Number(new URL(target).port), 'localhost');
    for (const [from, to] of [
      [client, app],
      [app, client],
    ]) {
      sockets.add(from);
      from.pipe(to);
      from.on('error', () => {});
      from.on('close', () => {
        sockets.delete(from);
        to.destroy();
      });
    }
  });
  await new Promise<void>((r) => server.listen(0, r));
  const cut = () => {
    up = false;
    sockets.forEach((s) => s.destroy());
  };
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    cut,
    restore: () => void (up = true),
    close: () => {
      cut();
      server.close();
    },
  };
}

const doneTexts = (page: Page) =>
  page
    .locator('[data-status="done"] [data-role="translation"]')
    .evaluateAll((els) => els.map((e) => e.textContent));

test('a viewer follows the host, through dropped connections, until sharing stops', async ({
  page: host,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const hostErrors = errorsOf(host);
  await newSession(host);
  const link = await goLive(host);
  expect(link).toMatch(/\/live\/[\w-]{22}$/);
  await expect(host.getByRole('img', { name: /QR code/ })).toBeVisible();
  await host.screenshot({ path: 'test-results/live-dialog.png' });
  // The button moves to another row on wide screens; an open dialog must survive that.
  const phone = host.viewportSize()!;
  await host.setViewportSize({ width: 1280, height: 800 });
  await expect(host.getByRole('button', { name: 'Stop sharing' })).toBeVisible();
  await host.setViewportSize(phone);
  await host.getByRole('button', { name: 'Done' }).click();

  // A separate browser profile: no microphone permission, no passcode, nothing stored.
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL });
  const viewer = await context.newPage();
  const viewerErrors = errorsOf(viewer);
  const network = await cuttableNetwork(baseURL!);
  await viewer.goto(network.url + new URL(link).pathname);
  await expect(viewer.getByText('Waiting for the host')).toBeVisible();
  await viewer.screenshot({ path: 'test-results/live-waiting.png' });

  await host.getByRole('button', { name: 'Start listening' }).click();
  await expect(viewer.getByText('LIVE', { exact: true })).toBeVisible({ timeout: 30_000 });
  const lines = viewer.locator('[data-status="done"]');
  await expect(lines.first()).toBeVisible({ timeout: 45_000 });
  await expect(lines.first().locator('[data-role="source"]')).toHaveText(/[가-힣]/);
  await expect(host.getByRole('button', { name: /^Live, 1 watching/ })).toBeVisible({
    timeout: 15_000,
  });
  // Read-only: nothing to record with, no settings.
  await expect(viewer.getByRole('button', { name: /listening|Pause|Stop|More/ })).toHaveCount(0);
  await viewer.screenshot({ path: 'test-results/live-viewer.png' });

  // The host corrects a line: viewers see it, but have no way to edit.
  const hostLine = host.locator('[data-seq="0"]');
  await hostLine.click();
  await hostLine.getByRole('button', { name: 'Edit' }).click();
  await host.getByRole('textbox', { name: /^What was said/ }).fill('지민 님, 안녕하세요.');
  await host.getByRole('button', { name: 'Save' }).click();
  await expect(viewer.locator('[data-seq="0"] [data-role="source"]')).toHaveText(
    '지민 님, 안녕하세요.',
  );
  await viewer.locator('[data-seq="0"]').click();
  await expect(viewer.getByRole('button', { name: 'Copy' })).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Edit' })).toHaveCount(0);

  // The viewer's own language filter leaves the host's page alone.
  await viewer.getByTestId('view-filter').selectOption('en');
  await expect(lines.first().locator('[data-role="source"]')).toHaveCount(0);
  await expect(host.locator('[data-status="done"] [data-role="source"]').first()).toBeVisible();
  await viewer.getByTestId('view-filter').selectOption('all');

  // The host loses the relay: recording goes on, and viewers get what they missed.
  await host.route('**/api/broadcast', (route) => route.abort());
  const seen = await lines.count();
  await expect
    .poll(() => host.locator('[data-status="done"]').count(), { timeout: 45_000 })
    .toBeGreaterThan(seen);
  await expect(host.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(host.getByText(/Viewers are behind/)).toBeVisible({ timeout: 15_000 });
  await host.screenshot({ path: 'test-results/live-host-behind.png' });
  await host.unroute('**/api/broadcast');
  await expect.poll(() => lines.count(), { timeout: 30_000 }).toBeGreaterThan(seen);

  // The viewer's connection drops: what is on screen stays, and they catch up afterwards.
  network.cut();
  await expect(viewer.getByText(/Connection lost/)).toBeVisible();
  const kept = await lines.count();
  expect(kept).toBeGreaterThan(0);
  await viewer.screenshot({ path: 'test-results/live-viewer-offline.png' });
  await expect
    .poll(() => host.locator('[data-status="done"]').count(), { timeout: 45_000 })
    .toBeGreaterThan(kept);
  network.restore();
  await expect(viewer.getByText(/Connection lost/)).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(() => lines.count()).toBeGreaterThan(kept);

  await host.getByRole('button', { name: 'Pause' }).click();
  await expect(viewer.getByText('Paused', { exact: true })).toBeVisible();
  await host.getByRole('button', { name: 'Stop' }).click();
  await expect(viewer.getByText(/The session has ended\. You can read it until/)).toBeVisible();
  await expect(
    host.locator('[data-status="transcribing"], [data-status="translating"]'),
  ).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(() => doneTexts(viewer)).toEqual(await doneTexts(host));

  // The summary appears for viewers only once it is shared.
  await host.getByRole('tab', { name: 'Summary' }).click();
  await host.getByRole('button', { name: 'Generate summary' }).click();
  await expect(host.getByText("Viewers can't see the summary yet.")).toBeVisible();
  await expect(viewer.getByRole('tab', { name: 'Summary' })).toHaveCount(0);
  await host.screenshot({ path: 'test-results/live-share-summary.png' });
  await host.getByRole('button', { name: 'Share summary' }).click();
  await viewer.getByRole('tab', { name: 'Summary' }).click();
  await expect(
    viewer.getByTestId('shared-summary').getByRole('heading', { name: 'Overview' }),
  ).toBeVisible();
  await viewer.screenshot({ path: 'test-results/live-viewer-summary.png' });

  // A host reload stays on the same link.
  await host.reload();
  await host.getByRole('button', { name: /^Live, 1 watching/ }).click({ timeout: 20_000 });
  await expect(host.getByRole('textbox', { name: "Viewers' link" })).toHaveValue(link);

  await host.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(viewer.getByText('This live session is over')).toBeVisible();
  await expect(viewer.locator('[data-status="done"]')).toHaveCount(0);
  await viewer.reload();
  await expect(viewer.getByText('This live session is over')).toBeVisible();
  await viewer.screenshot({ path: 'test-results/live-over.png' });

  const expected =
    /favicon|ERR_FAILED|ERR_(CONNECTION_\w+|SOCKET_NOT_CONNECTED|EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING)|410 \(Gone\)/;
  expect(hostErrors.filter((e) => !expected.test(e))).toEqual([]);
  expect(viewerErrors.filter((e) => !expected.test(e))).toEqual([]);
  await context.close();
  network.close();
});

test('deleting a live session closes its link; an unknown link says so', async ({
  page: host,
  browser,
  baseURL,
}) => {
  await newSession(host);
  const link = await goLive(host);
  await host.getByRole('button', { name: 'Done' }).click();
  await host.getByRole('button', { name: 'Start listening' }).click();
  await expect(host.locator('[data-status="done"]').first()).toBeVisible({ timeout: 60_000 });
  const context = await browser.newContext({ baseURL });
  const viewer = await context.newPage();
  await viewer.goto(link);
  await expect(viewer.locator('[data-status="done"]').first()).toBeVisible();

  await host.getByRole('link', { name: 'Home' }).click();
  await expect(viewer.getByText(/The host is disconnected/)).toBeVisible();
  await host
    .getByTestId('recent-session')
    .getByRole('button', { name: /^Edit / })
    .click();
  await host.getByRole('button', { name: 'Delete' }).click();
  await host.getByRole('button', { name: 'Delete' }).click();
  await expect(viewer.getByText('This live session is over')).toBeVisible();

  await viewer.goto(`/live/${'x'.repeat(22)}`);
  await expect(viewer.getByText('Nothing live here')).toBeVisible();
  await context.close();
});

test('on-device sessions go live only after a second confirmation', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('nunchi.onDevice', JSON.stringify({ on: true, captions: 'nano' })),
  );
  const starts: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/broadcast')) starts.push(r.method());
  });
  await newSession(page);
  await page.getByRole('button', { name: 'Go live' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Go live' }).click();
  await expect(dialog.getByText(/sends the transcript through the nunchi server/)).toBeVisible();
  await page.screenshot({ path: 'test-results/live-device.png' });
  expect(starts).toEqual([]);
  await dialog.getByRole('button', { name: 'Send text and go live' }).click();
  await expect(dialog.getByText(/^Live · /)).toBeVisible();
  await dialog.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(dialog.getByRole('button', { name: 'Go live' })).toBeVisible();
});

test('two tabs of one live session: the one that records publishes', async ({ page, context }) => {
  await newSession(page);
  await page.getByRole('button', { name: 'Start listening' }).click();
  await expect(page.locator('[data-status="done"]').first()).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Go live' }).click();
  const first = page.getByRole('dialog');
  await first.getByRole('button', { name: 'Go live' }).click();
  await expect(first.getByText(/^Live · /)).toBeVisible();

  const second = await context.newPage();
  await second.goto(page.url());
  await second.getByRole('button', { name: /^Live, / }).click();
  const dialog = second.getByRole('dialog');
  await expect(dialog.getByText('Live from another tab')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  await second.getByRole('button', { name: 'Start listening' }).click();
  await expect(first.getByText('Live from another tab')).toBeVisible({ timeout: 30_000 });
  await second.getByRole('button', { name: /^Live, / }).click();
  await expect(dialog.getByText(/^Live · /)).toBeVisible();

  await second.close();
  await expect(first.getByText(/^Live · /)).toBeVisible({ timeout: 15_000 });
  await first.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(first.getByRole('button', { name: 'Go live' })).toBeVisible();
});
