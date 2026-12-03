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

// Brand highlights on the landing page read --l-accent, which falls back to
// the accent palette token, so they should be Volt and not the ink colour.
test('landing brand highlights use the accent', async ({ page }) => {
  await page.goto('/');
  const resolved = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--l-accent)';
    document.querySelector('.lp2')?.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  expect(resolved).toBe('rgb(200, 245, 58)');
});
