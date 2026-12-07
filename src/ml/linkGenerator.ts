import type { BrowserContext, Page } from 'playwright';
import { USER_AGENT } from '../config/defaults.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import {
  launchPersistentMlContext,
  type MlSessionManager,
} from './sessionManager.js';

export class MlSessionExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MlSessionExpiredError';
  }
}

const AFFILIATE_SHORT_LINK_REGEX =
  /https?:\/\/(?:www\.)?(?:mercadolivre\.com\/sec|meli\.la)\/[A-Za-z0-9_-]+/i;

const DEFAULT_CREATE_LINK_ENDPOINTS = [
  'https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/createLink',
  'https://www.mercadolivre.com.br/l/api/v2/affiliates/createLink',
];

export function extractAffiliateLinkFromPayload(payload: unknown): string | null {
  if (!payload) return null;

  if (typeof payload === 'string') {
    try {
      const parsed = JSON.parse(payload) as unknown;
      const fromJson = extractAffiliateLinkFromPayload(parsed);
      if (fromJson) return fromJson;
    } catch {
      // Não é JSON, segue para regex direta
    }
    const m = payload.match(AFFILIATE_SHORT_LINK_REGEX);
    return m ? m[0] : null;
  }

  if (typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    // Formato oficial do createLink: { status: 200, urls: [{ short_url: "https://meli.la/...", ... }] }
    if (Array.isArray(obj.urls)) {
      for (const item of obj.urls) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          if (typeof rec.short_url === 'string' && AFFILIATE_SHORT_LINK_REGEX.test(rec.short_url)) {
            return rec.short_url;
          }
          if (typeof rec.url === 'string' && AFFILIATE_SHORT_LINK_REGEX.test(rec.url)) {
            return rec.url;
          }
        }
      }
    }
    if (typeof obj.short_url === 'string' && AFFILIATE_SHORT_LINK_REGEX.test(obj.short_url)) {
      return obj.short_url;
    }

    const serialized = JSON.stringify(payload);
    const m = serialized.match(AFFILIATE_SHORT_LINK_REGEX);
    return m ? m[0] : null;
  }

  return null;
}

export class MlLinkGenerator {
  private queue: Promise<unknown> = Promise.resolve();
  private cachedContext: BrowserContext | null = null;
  private cachedPage: Page | null = null;

  constructor(private readonly sessionManager: MlSessionManager) {}

  /**
   * Serializa conversões para evitar corrida na página Playwright ou rate-limit no ML.
   */
  generateAffiliateLink(cleanUrl: string, tag?: string): Promise<string> {
    const task = this.queue.then(() => this.generateInternal(cleanUrl, tag));
    // Mantém a fila viva mesmo se uma tarefa falhar
    this.queue = task.catch(() => {});
    return task;
  }

  private async generateInternal(cleanUrl: string, tag?: string): Promise<string> {
    const status = this.sessionManager.getStatus();
    if (status.state === 'LOGIN_IN_PROGRESS') {
      throw new MlSessionExpiredError('Login do Mercado Livre ainda em andamento.');
    }

    const cookieHeader = this.sessionManager.getCookieHeader();
    if (!cookieHeader) {
      this.sessionManager.markExpired('Sem cookies de sessão do Mercado Livre');
      throw new MlSessionExpiredError(
        'Sessão do Mercado Livre não conectada. Faça login pelo Painel Web.',
      );
    }

    // Camada 1: tentativa rápida via HTTP autenticado
    const httpResult = await this.tryHttpApi(cleanUrl, cookieHeader, tag);
    if (httpResult.status === 'ok' && httpResult.link) {
      this.sessionManager.markConnected('Link gerado via HTTP autenticado');
      return httpResult.link;
    }

    if (httpResult.status === 'expired') {
      // Confirma via fallback Playwright apenas se houver perfil salvo; se também pedir login, expira
      logger.warn('ml:converter', 'Endpoint HTTP retornou não-autorizado; verificando sessão no Link Builder');
    }

    // Camada 2: fallback via Link Builder oficial no perfil persistente do Playwright
    const browserLink = await this.tryPlaywrightLinkBuilder(cleanUrl, tag);
    this.sessionManager.markConnected('Link gerado via Link Builder oficial');
    return browserLink;
  }

  private async tryHttpApi(
    cleanUrl: string,
    cookieHeader: string,
    tag?: string,
  ): Promise<{ status: 'ok' | 'expired' | 'unsupported'; link?: string }> {
    const endpoints = env.ML_CREATE_LINK_ENDPOINT
      ? [env.ML_CREATE_LINK_ENDPOINT, ...DEFAULT_CREATE_LINK_ENDPOINTS]
      : DEFAULT_CREATE_LINK_ENDPOINTS;

    const csrfToken = this.sessionManager.getCsrfToken();
    const effectiveTag = tag?.trim() || 'default';
    const bodyPayload = {
      urls: [cleanUrl],
      tag: effectiveTag,
    };

    let sawUnauthorized = false;

    for (const endpoint of endpoints) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              Accept: 'application/json, text/plain, */*',
              'Content-Type': 'application/json',
              Cookie: cookieHeader,
              Origin: 'https://www.mercadolivre.com.br',
              Referer: env.ML_LINKBUILDER_URL,
              'User-Agent': USER_AGENT,
              ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}),
            },
            body: JSON.stringify(bodyPayload),
          });
        } finally {
          clearTimeout(timer);
        }

        if (response.status === 401 || response.status === 403) {
          sawUnauthorized = true;
          continue;
        }

        const text = await response.text();

        if (!response.ok) {
          logger.debug('ml:converter', 'Endpoint HTTP retornou status não-200', {
            endpoint,
            status: response.status,
            body: text.slice(0, 250),
          });
          continue;
        }

        const shortLink = extractAffiliateLinkFromPayload(text);
        if (shortLink) {
          logger.info('ml:converter', 'Link de afiliado gerado via HTTP', {
            endpoint,
            shortLink,
          });
          return { status: 'ok', link: shortLink };
        }
      } catch (err) {
        logger.debug('ml:converter', 'Erro na tentativa HTTP de conversão ML', {
          endpoint,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { status: sawUnauthorized ? 'expired' : 'unsupported' };
  }

  private async ensurePlaywrightPage(): Promise<Page> {
    if (this.cachedPage && !this.cachedPage.isClosed()) {
      return this.cachedPage;
    }

    await this.closeBrowser();

    this.cachedContext = await launchPersistentMlContext(
      this.sessionManager.profileDirPath,
      env.PLAYWRIGHT_HEADLESS,
    );

    // Sincroniza cookies importados (caso o usuário tenha importado via Painel Web)
    const savedCookies = this.sessionManager.loadCookies();
    if (savedCookies.length > 0) {
      await this.cachedContext.addCookies(savedCookies).catch(() => {});
    }

    this.cachedPage =
      this.cachedContext.pages()[0] ?? (await this.cachedContext.newPage());

    return this.cachedPage;
  }

  private async tryPlaywrightLinkBuilder(
    cleanUrl: string,
    tag?: string,
  ): Promise<string> {
    const page = await this.ensurePlaywrightPage();

    try {
      if (!/mercadolivre\.com\.br\/afiliados\/linkbuilder/i.test(page.url())) {
        await page.goto(env.ML_LINKBUILDER_URL, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        });
      }

      await page.waitForTimeout(1200);

      const currentUrl = page.url();
      const bodyText = await page
        .evaluate(() => document.body?.innerText?.slice(0, 1500) || '')
        .catch(() => '');

      // Detecta sessão expirada ou verificação/CAPTCHA — nunca tenta burlar!
      if (
        /login|signin|authorization|verify|challenge|captcha|account-verification/i.test(
          currentUrl,
        ) ||
        /para continuar,?\s*digite|confirme que você não é um robô|recaptcha|verificação de segurança/i.test(
          bodyText,
        )
      ) {
        await this.closeBrowser();
        const reason =
          'Sessão expirada ou verificação exigida pelo Mercado Livre. Renove o login manualmente no Painel Web.';
        this.sessionManager.markExpired(reason);
        throw new MlSessionExpiredError(reason);
      }

      // Escuta respostas de rede enquanto gera o link para capturar o meli.la/... ou mercadolivre.com/sec/... direto
      let capturedFromNetwork: string | null = null;
      const responseListener = async (res: { url: () => string; status: () => number; text: () => Promise<string> }) => {
        try {
          if (res.status() !== 200) return;
          if (!/affiliate|link|short|sec|meli/i.test(res.url())) return;
          const body = await res.text();
          const found = extractAffiliateLinkFromPayload(body);
          if (found) capturedFromNetwork = found;
        } catch {
          // ignora
        }
      };

      page.on('response', responseListener);

      try {
        // Localiza o campo de URL do Link Builder oficial (textarea ou input)
        const inputLocator = page
          .locator(
            'textarea[name*="url" i], input[name*="url" i], textarea[placeholder*="link" i], input[placeholder*="link" i], textarea[placeholder*="cole" i], input[placeholder*="cole" i], textarea, input[type="url"], input[type="text"]',
          )
          .first();

        await inputLocator.waitFor({ state: 'visible', timeout: 10000 });
        await inputLocator.click();
        await inputLocator.fill('');
        await inputLocator.fill(cleanUrl);

        // Opcionalmente seleciona tag/etiqueta se informada e existir seletor na tela
        if (tag) {
          const tagInput = page
            .locator('input[name*="tag" i], input[placeholder*="etiqueta" i]')
            .first();
          if (await tagInput.isVisible().catch(() => false)) {
            await tagInput.fill(tag).catch(() => {});
          }
        }

        // Clica no botão Gerar
        const generateBtn = page
          .locator(
            'button:has-text("Gerar"), button[type="submit"], button:has-text("Criar link")',
          )
          .first();

        await generateBtn.waitFor({ state: 'visible', timeout: 8000 });
        await generateBtn.click();

        // Aguarda o link curto aparecer na resposta de rede ou no DOM (até 12s)
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          if (capturedFromNetwork) {
            return capturedFromNetwork;
          }

          const domLink = await page
            .evaluate(() => {
              const regex =
                /https?:\/\/(?:www\.)?(?:mercadolivre\.com\/sec|meli\.la)\/[A-Za-z0-9_-]+/i;
              // Checa inputs/textareas primeiro
              const fields = Array.from(
                document.querySelectorAll('input, textarea'),
              ) as Array<HTMLInputElement | HTMLTextAreaElement>;
              for (const f of fields) {
                const m = (f.value || '').match(regex);
                if (m) return m[0];
              }
              // Checa links e texto da página
              const mBody = (document.body?.innerText || '').match(regex);
              return mBody ? mBody[0] : null;
            })
            .catch(() => null);

          if (domLink) {
            return domLink;
          }

          await page.waitForTimeout(400);
        }

        throw new Error(
          'Timeout aguardando o Link Builder do Mercado Livre retornar o link curto de afiliado',
        );
      } finally {
        page.off('response', responseListener);
      }
    } catch (err) {
      if (err instanceof MlSessionExpiredError) {
        throw err;
      }
      // Recarrega contexto na próxima tentativa se algo travou
      await this.closeBrowser();
      throw err;
    }
  }

  async closeBrowser(): Promise<void> {
    if (this.cachedPage) {
      await this.cachedPage.close().catch(() => {});
      this.cachedPage = null;
    }
    if (this.cachedContext) {
      await this.cachedContext.close().catch(() => {});
      this.cachedContext = null;
    }
  }
}
