import { test, expect, type Page } from '@playwright/test';

const USER = process.env.GABU_USER ?? 'I000018';
const PASS = process.env.GABU_PASS ?? 'Piedrabuena01';
const CLIENT = process.env.GABU_CLIENT ?? 'Admagro';

type UiPhase = 'login' | 'validating' | 'home' | 'other';

async function detectPhase(page: Page): Promise<UiPhase> {
  const url = page.url();
  if (url.includes('/home')) return 'home';

  const validating = page.getByText('Validando usuario...', { exact: true });
  if (await validating.isVisible().catch(() => false)) return 'validating';

  const welcome = page.getByRole('heading', { name: /Bienvenido/i });
  const ingresar = page.getByRole('button', { name: 'Ingresar' });
  if (
    (await welcome.isVisible().catch(() => false)) ||
    (await ingresar.isVisible().catch(() => false))
  ) {
    return 'login';
  }

  return 'other';
}

async function selectClient(page: Page, clientName: string) {
  const form = page.locator('form');
  const trigger = form.locator('.filter').first();
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  await trigger.click();

  const option = form.locator('ul.options-list li').filter({ hasText: clientName }).first();
  // La lista usa height:0 cuando está cerrada; force por si la animación no terminó
  await option.click({ force: true, timeout: 15_000 });

  // Esperar que el backend conecte y habilite el form
  const userInput = form.locator('input').nth(0);
  await expect(userInput).toBeEnabled({ timeout: 60_000 });
}

test.describe('Login transition', () => {
  test('diagnóstico: flash de login tras Validando usuario', async ({ page }) => {
    const timeline: { t: number; phase: UiPhase; url: string }[] = [];
    const t0 = Date.now();
    let lastPhase: UiPhase | null = null;

    const record = async () => {
      const phase = await detectPhase(page);
      if (phase !== lastPhase) {
        lastPhase = phase;
        timeline.push({ t: Date.now() - t0, phase, url: page.url() });
        console.log(`[timeline +${timeline.at(-1)!.t}ms] ${phase} @ ${page.url()}`);
      }
    };

    await page.goto('/');
    await record();

    await selectClient(page, CLIENT);
    await record();

    const userInput = page.locator('form input').nth(0);
    const passInput = page.locator('form input').nth(1);
    await userInput.fill(USER);
    await passInput.fill(PASS);
    await record();

    await page.getByRole('button', { name: 'Ingresar' }).click();

    // Muestrear la UI durante la transición (hasta llegar a /home o timeout)
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await record();
      if (lastPhase === 'home') break;
      await page.waitForTimeout(100);
    }

    await expect(page).toHaveURL(/\/home/, { timeout: 90_000 });
    await record();

    console.log('\n=== DIAGNÓSTICO LOGIN ===');
    console.log(JSON.stringify(timeline, null, 2));

    const phases = timeline.map((x) => x.phase);
    const validatingIdx = phases.indexOf('validating');
    const loginAfterValidating =
      validatingIdx >= 0 && phases.slice(validatingIdx + 1).includes('login');
    const homeIdx = phases.indexOf('home');

    console.log(`secuencia: ${phases.join(' → ')}`);
    console.log(`flash login después de Validando: ${loginAfterValidating ? 'SÍ' : 'NO'}`);

    expect(phases.includes('validating'), 'Debe mostrar Validando usuario').toBeTruthy();
    expect(phases.includes('home'), 'Debe llegar a /home').toBeTruthy();
    // Tras el fix no debe volver al formulario entre Validando y Home
    expect(
      loginAfterValidating,
      'No debe flashar el login tras Validando usuario'
    ).toBeFalsy();
    expect(homeIdx).toBeGreaterThan(validatingIdx);
  });
});
