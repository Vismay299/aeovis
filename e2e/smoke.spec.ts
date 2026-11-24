import { test, expect } from '@playwright/test';

test('homepage loads', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBeTruthy();
  await expect(page).toHaveTitle(/Perceev/);
});

// The base palette is set on <html> for every visitor, so the chosen accent
// shows in every build and does not depend on a dock pick in localStorage.
test('a fresh visitor gets the Volt accent', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'volt');
  const accent = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--p-accent').trim().toLowerCase()
  );
  expect(accent).toBe('#c8f53a');
});
