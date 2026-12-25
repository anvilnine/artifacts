import { test, expect } from 'playwright/test';

test.beforeEach(({ page }) => page.goto('index.html'));

test('three boats cost $12', async ({ page }) => {
  await page.getByLabel('Boats').fill('3');
  await expect(page.locator('#total')).toHaveText('$12.00');
});

test('gift wrap adds $2', async ({ page }) => {
  await page.getByLabel('Gift wrap').check();
  await expect(page.locator('#total')).toHaveText('$6.00');
});

// Fails on purpose. The page gives the discount from six boats.
test('five boats get 10% off', async ({ page }) => {
  await page.getByLabel('Boats').fill('5');
  await expect(page.locator('#total')).toHaveText('$18.00', { timeout: 1000 });
});
