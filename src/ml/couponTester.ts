import fs from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { logger } from '../utils/logger.js';
import type { MlSessionManager } from './sessionManager.js';

export interface CouponTestItemResult {
  code: string;
  applied: boolean;
  discountAmount: number | null;
  finalTotal: number | null;
  message: string;
}

export interface CouponTestSummary {
  initialTotal: number | null;
  bestCoupon: CouponTestItemResult | null;
  results: CouponTestItemResult[];
}

export type CouponTestEvent =
  | { type: 'queued'; position: number }
  | { type: 'stage'; message: string }
  | { type: 'testing'; code: string; index: number; total: number }
  | { type: 'coupon_result'; result: CouponTestItemResult; index: number; total: number }
  | { type: 'done'; summary: CouponTestSummary }
  | { type: 'error'; message: string };

async function launchHeadlessBrowser(): Promise<Browser> {
  const options = {
    headless: true,
    args: ['--disable-blink-features=AutomationControlled'],
  };
  try {
    return await chromium.launch(options);
  } catch (err) {
    if (process.platform === 'win32') {
      for (const channel of ['msedge', 'chrome'] as const) {
        try {
          return await chromium.launch({ ...options, channel });
        } catch {
          // tenta próximo canal
        }
      }
    }
    throw err;
  }
}

function parseBrlAmount(text: string): number | null {
  const match = text.match(/R\$\s*([\d.]+,\d{2})/);
  if (!match) return null;
  const normalized = match[1].replace(/\./g, '').replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

async function readCartTotal(page: Page): Promise<number | null> {
  const selectors = [
    '[data-testid="summary-total"]',
    '.summary-row--total',
    '.bf-ui-rich-price',
    'text=/Total\\s*R\\$/i',
  ];

  for (const sel of selectors) {
    try {
      const locator = page.locator(sel).last();
      if ((await locator.count()) > 0) {
        const txt = await locator.innerText({ timeout: 1500 });
        const parsed = parseBrlAmount(txt);
        if (parsed !== null) return parsed;
      }
    } catch {
      // ignora seletor ausente
    }
  }

  try {
    const bodyText = await page.locator('aside, [class*="summary"]').first().innerText({
      timeout: 1500,
    });
    const matches = Array.from(bodyText.matchAll(/R\$\s*([\d.]+,\d{2})/g));
    if (matches.length > 0) {
      const last = matches[matches.length - 1][0];
      return parseBrlAmount(last);
    }
  } catch {
    // fallback
  }

  return null;
}

async function openCouponModal(page: Page): Promise<boolean> {
  const triggers = [
    page.getByRole('button', { name: /inserir c[oó]digo do cupom|cupom|cupons/i }).first(),
    page.getByRole('link', { name: /inserir c[oó]digo do cupom|cupom|cupons/i }).first(),
    page.locator('text=/Inserir c[oó]digo do cupom/i').first(),
  ];

  for (const trigger of triggers) {
    try {
      if ((await trigger.count()) > 0 && (await trigger.isVisible())) {
        await trigger.click({ timeout: 4000 });
        await page.waitForTimeout(900);
        return true;
      }
    } catch {
      // tenta próximo
    }
  }
  return false;
}

async function cleanupCartItem(page: Page): Promise<void> {
  try {
    await page.goto('https://www.mercadolivre.com.br/gz/cart', {
      waitUntil: 'domcontentloaded',
      timeout: 15_000,
    });
    await page.waitForTimeout(1000);
    const deleteBtn = page
      .getByRole('button', { name: /excluir|remover/i })
      .first();
    if ((await deleteBtn.count()) > 0 && (await deleteBtn.isVisible())) {
      await deleteBtn.click({ timeout: 3000 });
      await page.waitForTimeout(800);
    }
  } catch {
    // limpeza best-effort
  }
}

/**
 * Executa testes reais de cupons no carrinho do Mercado Livre usando a sessão
 * autenticada em fila serial (1 teste por vez para evitar colisão no carrinho).
 */
export class MlCouponTester {
  private chain: Promise<void> = Promise.resolve();
  private pendingCount = 0;

  constructor(private readonly mlSession: MlSessionManager) {}

  getQueueDepth(): number {
    return this.pendingCount;
  }

  runTest(
    productUrl: string,
    couponCodes: string[],
    onEvent: (event: CouponTestEvent) => void,
  ): Promise<CouponTestSummary> {
    this.pendingCount += 1;
    const position = this.pendingCount;
    if (position > 1) {
      onEvent({ type: 'queued', position });
    }

    const job = this.chain.then(async () => {
      try {
        return await this.executeSingleTest(productUrl, couponCodes, onEvent);
      } finally {
        this.pendingCount = Math.max(0, this.pendingCount - 1);
      }
    });

    this.chain = job.then(
      () => undefined,
      () => undefined,
    );

    return job;
  }

  private async executeSingleTest(
    productUrl: string,
    couponCodes: string[],
    onEvent: (event: CouponTestEvent) => void,
  ): Promise<CouponTestSummary> {
    if (!fs.existsSync(this.mlSession.sessionFilePath)) {
      throw new Error(
        'Sessão do Mercado Livre não conectada no servidor. Conecte pelo Painel Admin primeiro.',
      );
    }

    const uniqueCodes = Array.from(
      new Set(
        couponCodes
          .map((c) => c.trim().toUpperCase())
          .filter((c) => c.length >= 3 && c.length <= 32),
      ),
    ).slice(0, 10);

    if (uniqueCodes.length === 0) {
      throw new Error('Nenhum cupom ativo disponível para testar no momento.');
    }

    let browser: Browser | null = null;
    const results: CouponTestItemResult[] = [];
    let initialTotal: number | null = null;

    try {
      onEvent({ type: 'stage', message: 'Abrindo produto no Mercado Livre...' });
      browser = await launchHeadlessBrowser();
      const context = await browser.newContext({
        storageState: this.mlSession.sessionFilePath,
        locale: 'pt-BR',
        viewport: { width: 1280, height: 860 },
      });

      const page = await context.newPage();
      await page.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForTimeout(1500);

      // Se caiu na página intermediária /social/ de link curto, clica em "Ir para produto"
      if (/\/social\//i.test(page.url())) {
        const goProduct = page
          .locator('a:has-text("Ir para produto"), a:has-text("Ver produto"), a.poly-component__title')
          .first();
        if ((await goProduct.count()) > 0) {
          await goProduct.click({ timeout: 6000 }).catch(() => {});
          await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
          await page.waitForTimeout(1500);
        }
      }

      const currentUrl = page.url();
      if (/login|account-verification|captcha/i.test(currentUrl)) {
        throw new Error(
          'O Mercado Livre solicitou verificação na sessão do servidor. Tente novamente mais tarde.',
        );
      }

      onEvent({ type: 'stage', message: 'Adicionando produto ao carrinho de teste...' });
      const addToCartBtn = page
        .locator(
          'button:has-text("Adicionar ao carrinho"), [data-testid="add-to-cart-button"], button[formaction*="cart"]',
        )
        .first();

      try {
        await addToCartBtn.waitFor({ state: 'visible', timeout: 8000 });
      } catch {
        throw new Error(
          'Este anúncio não possui botão "Adicionar ao carrinho" disponível (pode estar pausado ou exigir seleção de variação).',
        );
      }

      await addToCartBtn.click({ timeout: 8000 });
      await page.waitForTimeout(1800);

      onEvent({ type: 'stage', message: 'Abrindo carrinho para testar os cupons...' });
      await page.goto('https://www.mercadolivre.com.br/gz/cart', {
        waitUntil: 'domcontentloaded',
        timeout: 25_000,
      });
      await page.waitForTimeout(1500);

      if (/login|account-verification|captcha/i.test(page.url())) {
        throw new Error(
          'O Mercado Livre solicitou verificação ao acessar o carrinho.',
        );
      }

      initialTotal = await readCartTotal(page);

      for (let i = 0; i < uniqueCodes.length; i += 1) {
        const code = uniqueCodes[i];
        onEvent({ type: 'testing', code, index: i + 1, total: uniqueCodes.length });

        const modalOpened = await openCouponModal(page);
        if (!modalOpened) {
          const itemRes: CouponTestItemResult = {
            code,
            applied: false,
            discountAmount: null,
            finalTotal: initialTotal,
            message: 'Campo de cupom indisponível no carrinho',
          };
          results.push(itemRes);
          onEvent({
            type: 'coupon_result',
            result: itemRes,
            index: i + 1,
            total: uniqueCodes.length,
          });
          break;
        }

        const couponInput = page
          .locator(
            'input[placeholder*="cupom" i], input[placeholder*="código" i], input[name*="coupon" i]',
          )
          .first();

        if ((await couponInput.count()) === 0) {
          break;
        }

        await couponInput.fill('');
        await couponInput.fill(code);

        const applyBtn = page
          .getByRole('button', { name: /inserir|aplicar/i })
          .first();
        await applyBtn.click({ timeout: 5000 });
        await page.waitForTimeout(1800);

        // Verifica mensagem de erro/sucesso dentro do modal ou queda no total do carrinho
        const modalText = await page
          .locator('[role="dialog"], .andes-modal')
          .first()
          .innerText()
          .catch(() => '');

        const newTotal = await readCartTotal(page);
        const priceDropped =
          initialTotal !== null &&
          newTotal !== null &&
          newTotal < initialTotal - 0.01;

        const appliedByText =
          /cupom aplicado|desconto aplicado|aplicado com sucesso/i.test(modalText) &&
          !/n[aã]o eleg[ií]vel|expirado|inv[aá]lido|n[aã]o existe|esgotado/i.test(modalText);

        const applied = priceDropped || appliedByText;
        const discountAmount =
          priceDropped && initialTotal !== null && newTotal !== null
            ? Number((initialTotal - newTotal).toFixed(2))
            : null;

        let message = applied
          ? discountAmount
            ? `Funcionou! Economia de R$ ${discountAmount.toFixed(2).replace('.', ',')}`
            : 'Cupom aceito para este produto!'
          : 'Sem efeito ou não elegível';

        if (!applied && modalText) {
          const errorLine = modalText
            .split('\n')
            .map((l) => l.trim())
            .find((l) =>
              /n[aã]o|inv[aá]lido|expirado|esgotado|m[ií]nimo|eleg[ií]vel|atingiu/i.test(l),
            );
          if (errorLine) {
            message = errorLine.slice(0, 90);
          }
        }

        const itemRes: CouponTestItemResult = {
          code,
          applied,
          discountAmount,
          finalTotal: applied ? newTotal : initialTotal,
          message,
        };

        results.push(itemRes);
        onEvent({
          type: 'coupon_result',
          result: itemRes,
          index: i + 1,
          total: uniqueCodes.length,
        });

        // Fecha o modal se ainda estiver aberto antes do próximo cupom
        const closeBtn = page
          .locator('[role="dialog"] button[aria-label*="fechar" i], .andes-modal__close-button')
          .first();
        if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
          await closeBtn.click().catch(() => {});
          await page.waitForTimeout(400);
        }
      }

      await cleanupCartItem(page);

      const bestCoupon =
        results
          .filter((r) => r.applied)
          .sort((a, b) => (b.discountAmount ?? 0) - (a.discountAmount ?? 0))[0] ??
        null;

      const summary: CouponTestSummary = {
        initialTotal,
        bestCoupon,
        results,
      };
      onEvent({ type: 'done', summary });
      return summary;
    } catch (err) {
      logger.warn('ml:couponTester', 'Erro durante teste automático de cupons', {
        err: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }
}
