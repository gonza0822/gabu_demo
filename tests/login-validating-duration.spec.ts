import { test, expect, type Page } from '@playwright/test';

const USER = process.env.GABU_USER ?? 'I000018';
const PASS = process.env.GABU_PASS ?? 'Piedrabuena01';
const CLIENT = process.env.GABU_CLIENT ?? 'Admagro';
const RUNS = 3;

type TimingMap = Record<string, string>;

type RunResult = {
  uiValidatingMs: number;
  postStatus: number;
  timing: TimingMap;
};

function parseTimingHeader(raw: string | null): TimingMap {
  if (!raw) return {};
  const out: TimingMap = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

async function resetToLogin(page: Page) {
  await page.goto('/');
  await page.evaluate(async () => {
    try {
      await fetch('/api/user?closeSession=true');
    } catch {
      /* noop */
    }
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      /* noop */
    }
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: /Bienvenido/i })).toBeVisible({
    timeout: 30_000,
  });
}

async function selectClient(page: Page, clientName: string) {
  const form = page.locator('form');
  const trigger = form.locator('.filter').first();
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  await trigger.click();

  const option = form.locator('ul.options-list li').filter({ hasText: clientName }).first();
  await expect(option).toBeVisible({ timeout: 15_000 });

  const clientConnect = page.waitForResponse(
    (res) =>
      res.url().includes('/api/user?client=') &&
      res.request().method() === 'GET',
    { timeout: 90_000 }
  );
  await option.click();
  const connectRes = await clientConnect;
  expect(connectRes.ok(), `Conexión a cliente falló: ${connectRes.status()}`).toBeTruthy();

  await expect(form.locator('input').nth(0)).toBeEnabled({ timeout: 30_000 });
}

async function measureValidatingDuration(page: Page): Promise<RunResult> {
  await selectClient(page, CLIENT);

  const form = page.locator('form');
  await form.locator('input').nth(0).fill(USER);
  await form.locator('input').nth(1).fill(PASS);

  const validating = page.getByText('Validando usuario...', { exact: true });
  const loginPost = page.waitForResponse(
    (res) =>
      res.url().includes('/api/user') &&
      res.request().method() === 'POST' &&
      !res.url().includes('client='),
    { timeout: 180_000 }
  );

  await page.getByRole('button', { name: 'Ingresar' }).click();

  await expect(validating).toBeVisible({ timeout: 30_000 });
  const tStart = Date.now();

  const postRes = await loginPost;
  const timing = parseTimingHeader(postRes.headers()['x-login-timing'] ?? null);

  await expect(validating).toBeHidden({ timeout: 180_000 });
  const uiValidatingMs = Date.now() - tStart;

  if (!postRes.ok()) {
    const body = await postRes.text().catch(() => '');
    throw new Error(
      `Login API ${postRes.status()} — no cuenta. timing=${JSON.stringify(timing)} body=${body.slice(0, 200)}`
    );
  }

  await expect(page).toHaveURL(/\/home/, { timeout: 60_000 });
  return {
    uiValidatingMs,
    postStatus: postRes.status(),
    timing,
  };
}

test.describe('Login validating duration', () => {
  test('mide 3 veces con breakdown de etapas', async ({ page }) => {
    test.setTimeout(600_000);
    const results: RunResult[] = [];
    let attempt = 0;

    while (results.length < RUNS && attempt < RUNS + 4) {
      attempt += 1;
      const runNo = results.length + 1;
      console.log(`\n--- Corrida ${runNo}/${RUNS} (intento ${attempt}) ---`);

      await resetToLogin(page);

      try {
        const result = await measureValidatingDuration(page);
        results.push(result);
        console.log(`UI Validando: ${result.uiValidatingMs} ms`);
        console.log(`Server timing header: ${JSON.stringify(result.timing)}`);
        console.log(
          [
            `  admAuthMs=${result.timing.admAuthMs ?? '?'}`,
            `  sqlUsuariosMs=${result.timing.sqlUsuariosMs ?? '?'}`,
            `  sessionMs=${result.timing.sessionMs ?? '?'}`,
            `  totalMs=${result.timing.totalMs ?? '?'}`,
          ].join('\n')
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`Intento fallido: ${msg}`);
      }
    }

    console.log('\n=== RESUMEN BREAKDOWN (3 corridas OK) ===');
    results.forEach((r, idx) => {
      console.log(
        `#${idx + 1}: UI=${r.uiValidatingMs}ms | admAuth=${r.timing.admAuthMs ?? '?'}ms | sql=${r.timing.sqlUsuariosMs ?? '?'}ms | session=${r.timing.sessionMs ?? '?'}ms | apiTotal=${r.timing.totalMs ?? '?'}ms`
      );
    });

    if (results.length > 0) {
      const adm = results.map((r) => Number(r.timing.admAuthMs ?? 0));
      const sql = results.map((r) => Number(r.timing.sqlUsuariosMs ?? 0));
      const ui = results.map((r) => r.uiValidatingMs);
      const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
      console.log(`UI avg=${avg(ui).toFixed(0)}ms min=${Math.min(...ui)} max=${Math.max(...ui)}`);
      console.log(`admAuth avg=${avg(adm).toFixed(0)}ms min=${Math.min(...adm)} max=${Math.max(...adm)}`);
      console.log(`sqlUsuarios avg=${avg(sql).toFixed(0)}ms min=${Math.min(...sql)} max=${Math.max(...sql)}`);

      const bottleneck = avg(adm) >= avg(sql) ? 'ADM.Auth (SQL detrás del login)' : 'SQL usuarios.findMany en GABU';
      console.log(`CUELLO DE BOTELLA PRINCIPAL (por promedio): ${bottleneck}`);
    }

    expect(results, 'Se necesitan 3 mediciones exitosas').toHaveLength(RUNS);
  });
});
