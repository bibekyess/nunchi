import { devices, expect, test, type Page } from '@playwright/test';

// The models need a real GPU and a download, so this covers the switch and what must not happen:
// nothing goes to a server, and nothing is downloaded without a click.
const { userAgent, viewport, deviceScaleFactor, isMobile, hasTouch } = devices['Desktop Chrome'];
const DESKTOP = { userAgent, viewport, deviceScaleFactor, isMobile, hasTouch };

const processingDialog = (page: Page) => page.getByRole('dialog', { name: 'Processing' });

test('phones have no on-device switch', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Processing' }).click();
  const dialog = processingDialog(page);
  await expect(dialog.getByRole('radiogroup', { name: 'Speech to text' })).toBeVisible();
  await expect(dialog.getByRole('switch', { name: 'On-device' })).toHaveCount(0);
});

test.describe('on a computer', () => {
  test.use(DESKTOP);

  test('processing has the on-device switch, off at first', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Processing' }).click();
    const onDevice = processingDialog(page).getByRole('switch', { name: 'On-device' });
    await expect(onDevice).toBeVisible();
    await expect(onDevice).not.toBeChecked();
  });

  test('switched on, nothing leaves the browser; switched off, the old choice is back', async ({
    page,
  }) => {
    const mock = `http://localhost:${process.env.E2E_MOCK_PORT ?? '8788'}/v1`;
    await page.addInitScript((baseUrl) => {
      const endpoint = { baseUrl, model: 'my-model' };
      localStorage.setItem('nunchi.onDevice', '{"on":true,"captions":"nano"}');
      localStorage.setItem(
        'nunchi.engines',
        JSON.stringify({
          choice: { speech: 'endpoint', translate: 'endpoint', summary: 'server' },
          endpoints: { speech: endpoint, translate: endpoint },
        }),
      );
    }, mock);
    const sent: string[] = [];
    page.on('request', (r) => {
      const { hostname, pathname } = new URL(r.url());
      if (
        pathname.startsWith('/api/') ||
        /huggingface|hf\.co/.test(hostname) ||
        r.url().startsWith(mock)
      ) {
        sent.push(r.url());
      }
    });

    await page.goto('/');
    await expect(page.getByRole('status').getByText('Models not downloaded')).toBeVisible();
    const dialog = processingDialog(page);
    await page.getByRole('button', { name: 'Processing' }).click();
    await expect(dialog.getByRole('switch', { name: 'On-device' })).toBeChecked();
    await expect(dialog.getByText('Downloads 1.4 GB once, when you save.')).toBeVisible();
    await expect(dialog.getByRole('radiogroup', { name: 'Speech to text' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: 'New session' }).click();
    const banner = page.getByRole('button', { name: 'Download 1.4 GB' });
    await expect(banner).toBeVisible();
    await page.getByRole('button', { name: 'Start listening' }).click();
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 30_000 });
    // A line that was really spoken fails here instead of going to a server.
    await expect(page.locator('[data-status="error"]').first()).toBeVisible({ timeout: 45_000 });
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('button', { name: 'Start listening' })).toBeVisible();
    expect(sent).toEqual([]);

    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Processing' }).click();
    await dialog.getByRole('switch', { name: 'On-device' }).click();
    const picked = (task: string, engine: string) =>
      dialog
        .getByRole('radiogroup', { name: task })
        .getByRole('radio', { name: engine, exact: true });
    await expect(picked('Speech to text', 'Custom')).toBeChecked();
    await expect(picked('Translation', 'Custom')).toBeChecked();
    await expect(picked('Summary', 'Server')).toBeChecked();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(banner).toBeHidden();
  });
});
