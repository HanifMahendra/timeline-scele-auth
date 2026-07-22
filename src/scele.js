import { chromium } from 'playwright';

const SCELE_LOGIN_URL = 'https://scele.cs.ui.ac.id/login/index.php';

export async function loginToScele(username, password, { signal } = {}) {
  if (signal?.aborted) throw new Error('LOGIN_ABORTED');
  const browser = await chromium.launch({
    headless: true,
  });
  const abort = () => browser.close().catch(() => undefined);
  signal?.addEventListener('abort', abort, { once: true });

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(SCELE_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.fill('input[name="username"]', username);
    await page.fill('input[name="password"]', password);

    // Klik submit lalu tunggu navigasi — jangan race antara click dan waitForLoadState
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
      page.click('#loginbtn, button[type="submit"], input[type="submit"]'),
    ]);

    // Tunggu sebentar agar redirect akhir selesai
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);

    const currentUrl = page.url();
    const stillOnLogin = currentUrl.includes('/login/');

    if (stillOnLogin) {
      // Cek apakah ada pesan error eksplisit dari SCELE
      const errorText = await page
        .locator('#loginerrormessage, .loginerrors, .alert-danger')
        .first()
        .textContent({ timeout: 2000 })
        .catch(() => null);

      const reason = errorText?.trim() || 'Username/password SCELE tidak valid atau login ditolak.';
      throw new Error(reason);
    }

    return await context.storageState();
  } finally {
    signal?.removeEventListener('abort', abort);
    await browser.close();
  }
}
