import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const FIXTURE = 'http://127.0.0.1:5180/';

async function axe(page: Page) {
  // Fade-in animations would make axe measure half-transparent text; real users who need it
  // can turn motion off too, and the CSS honours that.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

test('run an audit: live timeline, scored report with evidence, PDF and share', async ({ page }) => {
  await page.goto('/');
  // Each run audits a unique URL so the 10-minute reuse cache doesn't skip the live phase.
  await page.getByLabel('Website address').fill(`${FIXTURE}?run=${Date.now()}`);
  await page.getByRole('button', { name: 'Audit my site' }).click();
  await expect(page).toHaveURL(/\/a\/[0-9a-f-]{36}$/);

  // The agent's steps stream into the timeline.
  const timeline = page.getByRole('complementary', { name: 'Agent activity' });
  await expect(timeline.getByText('Page analysis')).toBeVisible({ timeout: 30_000 });
  await expect(timeline.getByText('Report', { exact: true })).toBeVisible({ timeout: 30_000 });

  // Report: score, summary, the critical noindex issue first, with expandable evidence.
  await expect(page.getByRole('img', { name: /Overall score \d+ out of 100/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What to fix first' })).toBeVisible();
  const first = page.locator('ol > li').first();
  await expect(first).toContainText(/noindex|blocked from search/i);
  await first.getByText(/Evidence/).click();
  await expect(first.locator('code', { hasText: 'seo.noindex' })).toBeVisible();

  // Every category was checked; structured data flags the clinic without LocalBusiness schema.
  await expect(page.getByText('No structured data').first()).toBeVisible();

  // PDF export is a real PDF.
  const pdfHref = await page.getByRole('link', { name: 'PDF report' }).getAttribute('href');
  const pdf = await page.request.get(pdfHref!);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');

  // Reloading shows the finished report straight away (shareable link).
  await page.reload();
  await expect(page.getByRole('heading', { name: 'What to fix first' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test('unsafe targets are refused with a clear message', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Website address').fill('http://169.254.169.254/latest/meta-data/');
  await page.getByRole('button', { name: 'Audit my site' }).click();
  await expect(page.getByRole('alert')).toContainText(/Private and local addresses/);
});

test('landing page is accessible and works on mobile @mobile', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Audit my site' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test('unknown audit ids show a friendly message', async ({ page }) => {
  await page.goto('/a/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText('This audit could not be found.')).toBeVisible();
});
