// Draws src/icon.svg in the sizes phones and browsers ask for:  npm run icons
// Run it after changing the drawing and commit the pictures; the build only copies them. (Drawing them in
// the build would make its output depend on the Chrome version installed.)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');
const svg = fs.readFileSync(path.join(src, 'icon.svg'));
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
try {
  for (const size of [180, 192, 512]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent('<body style="margin:0"><img style="display:block" width="' + size + '" height="' + size + '" src="data:image/svg+xml;base64,' + svg.toString('base64') + '">');
    await page.locator('img').evaluate((img) => img.decode());
    const file = path.join(src, 'icon-' + size + '.png');
    await page.screenshot({ path: file });
    console.log(path.basename(file), (fs.statSync(file).size / 1024).toFixed(1) + ' KB');
    await page.close();
  }
} finally {
  await browser.close();
}
