import { expect, test } from '@playwright/test';

// The models need a real GPU and a 1.4 GB download, so this only covers what CI can: the page
// opens cleanly and fetches no model code or files until asked.
test('the on-device lab does nothing until the models are loaded', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const modelRequests: string[] = [];
  page.on('request', (r) => {
    if (/huggingface|\/ort\/|\.wasm/.test(r.url())) modelRequests.push(r.url());
  });

  await page.goto('/lab/omni');
  await expect(page.getByRole('heading', { name: 'On-device lab' })).toBeVisible();
  await expect(page.getByRole('status')).not.toHaveText(/Checking/);
  await expect(page.getByRole('button', { name: 'Listen to the microphone' })).toBeDisabled();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  expect(modelRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test('nothing links to the on-device lab', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('a[href*="/lab"]')).toHaveCount(0);
});
