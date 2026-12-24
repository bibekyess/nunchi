import { expect, test, type Page } from '@playwright/test';

async function openProcessing(page: Page) {
  await page.getByRole('button', { name: 'Processing' }).click();
  const dialog = page.getByRole('dialog', { name: 'Processing' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('processing: every task defaults to the server', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Servers ready')).toBeVisible();

  const dialog = await openProcessing(page);
  for (const task of ['Speech to text', 'Translation', 'Summary']) {
    const group = dialog.getByRole('radiogroup', { name: task });
    await expect(group.getByRole('radio', { name: 'Server', exact: true })).toBeChecked();
    await expect(group.getByRole('radio', { name: 'Custom', exact: true })).toBeEnabled();
    await expect(group.getByRole('radio')).toHaveCount(2);
  }
  await expect(dialog.getByText('Ready')).toHaveCount(3);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  // The same dialog is in the session's ⋯ menu.
  await page.getByRole('button', { name: 'New session' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Processing' }).click();
  await expect(page.getByRole('dialog', { name: 'Processing' })).toBeVisible();
});

test('processing: a choice survives a reload', async ({ page }) => {
  await page.goto('/');
  let dialog = await openProcessing(page);
  const summary = dialog.getByRole('radiogroup', { name: 'Summary' });
  await summary.getByRole('radio', { name: 'Custom', exact: true }).click();
  await dialog.getByLabel('Server URL').fill('http://localhost:9/v1');
  await dialog.getByLabel('Model').fill('my-model');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.reload();
  dialog = await openProcessing(page);
  await expect(summary.getByRole('radio', { name: 'Custom', exact: true })).toBeChecked();
  await expect(dialog.getByLabel('Model')).toHaveValue('my-model');

  // Pick the server again and save: that choice is what comes back after a reload.
  await summary.getByRole('radio', { name: 'Server', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.reload();
  await expect(page.getByText('Servers ready')).toBeVisible();
  dialog = await openProcessing(page);
  await expect(
    dialog
      .getByRole('radiogroup', { name: 'Summary' })
      .getByRole('radio', { name: 'Server', exact: true }),
  ).toBeChecked();
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem('nunchi.engines') ?? 'null').choice),
  ).toEqual({ speech: 'server', translate: 'server', summary: 'server' });
});
