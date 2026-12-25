import { writeFile } from 'node:fs/promises';
import { test, expect } from 'playwright/test';

test.beforeEach(({ page }) => page.goto('index.html'));

test('an order shows what you pay', async ({ page }, testInfo) => {
  await page.getByLabel('Boats').fill('2');
  await page.getByRole('button', { name: 'Order' }).click();
  const message = page.getByRole('status');
  await expect(message).toHaveText('Order placed. You pay $8.00.');

  const receipt = testInfo.outputPath('receipt.csv');
  await writeFile(receipt, 'item,count,total\npaper boat,2,8.00\n');
  await testInfo.attach('receipt', { path: receipt, contentType: 'text/csv' });
});

test('an empty order is refused', async ({ page }) => {
  await page.getByLabel('Boats').fill('0');
  await page.getByRole('button', { name: 'Order' }).click();
  await expect(page.getByRole('status')).toHaveText('Choose at least one boat.');
});
