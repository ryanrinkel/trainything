import { chromium } from 'playwright-core';
import { chromiumPath } from '../../test/ui/harness.mjs';
const exe = chromiumPath();
const browser = await chromium.launch({ executablePath: exe });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto('file://' + process.argv[2]); await page.waitForTimeout(300);
await page.screenshot({ path: process.argv[3], type: 'jpeg', quality: 86 });
await browser.close(); console.log('og written');
