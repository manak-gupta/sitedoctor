// Product tour screenshots for the README. Needs the stack running (npm run dev:api, dev:worker, dev:web).
//   AUDIT_URL=https://www.python.org npm run screenshots -w @sitedoctor/web
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:5175';
const TARGET = process.env.AUDIT_URL ?? 'https://www.python.org';
const OUT = process.env.OUT_DIR ?? '../../docs/screenshots';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage();

await page.goto(BASE);
await page.getByRole('button', { name: 'Audit my site' }).waitFor();
await page.screenshot({ path: `${OUT}/01-landing.png` });

await page.getByLabel('Website address').fill(TARGET);
await page.getByRole('button', { name: 'Audit my site' }).click();
await page.waitForURL(/\/a\//);
// Mid-audit: wait until a few steps have streamed in.
await page.locator('aside li').nth(3).waitFor({ timeout: 90_000 }).catch(() => {});
await page.screenshot({ path: `${OUT}/02-running.png` });

await page.getByRole('heading', { name: 'What to fix first' }).waitFor({ timeout: 240_000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${OUT}/03-report.png` });
await page.locator('details summary', { hasText: 'Evidence' }).first().click();
await page.screenshot({ path: `${OUT}/04-evidence.png`, fullPage: true });

const auditUrl = page.url();
const dark = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage();
await dark.goto(auditUrl);
await dark.getByRole('heading', { name: 'What to fix first' }).waitFor();
await dark.waitForTimeout(800);
await dark.screenshot({ path: `${OUT}/05-dark.png` });

const mobile = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true })).newPage();
await mobile.goto(auditUrl);
await mobile.getByRole('heading', { name: 'What to fix first' }).waitFor();
await mobile.waitForTimeout(800);
await mobile.screenshot({ path: `${OUT}/06-mobile.png` });

console.log(`Done: ${auditUrl}`);
await browser.close();
