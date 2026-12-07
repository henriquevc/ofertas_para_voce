import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Cookie } from 'playwright';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export type MlSessionState =
  | 'NEEDS_LOGIN'
  | 'LOGIN_IN_PROGRESS'
  | 'CONNECTED'
  | 'EXPIRED';

export interface MlSessionStatus {
  state: MlSessionState;
  updatedAt: number;
  lastReason?: string;
  cookieCount: number;
  hasAuthCookie: boolean;
}

interface SavedStorageState {
  cookies: Cookie[];
  origins?: Array<{
    origin: string;
    localStorage: Array<{ name: string; value: string }>;
  }>;
}

const AUTH_COOKIE_NAMES = new Set(['ssid', 'orguseridp', 'orgnickp', '_ml_s', 'ftid']);
const EXPIRE_ALERT_COOLDOWN_MS = 10 * 60 * 1000; // 10 min

/**
 * Lança contexto persistente Playwright com fallback para Edge/Chrome instalados no Windows
 * caso o Chromium do Playwright ainda não tenha sido baixado.
 */
export async function launchPersistentMlContext(
  userDataDir: string,
  headless: boolean,
): Promise<BrowserContext> {
  fs.mkdirSync(userDataDir, { recursive: true });

  const commonOptions = {
    headless,
    locale: 'pt-BR',
    viewport: { width: 1280, height: 860 },
    args: ['--disable-blink-features=AutomationControlled'],
  };

  try {
    return await chromium.launchPersistentContext(userDataDir, commonOptions);
  } catch (err) {
    if (process.platform === 'win32') {
      for (const channel of ['msedge', 'chrome'] as const) {
        try {
          logger.info('ml:session', `Usando navegador do sistema (${channel}) como fallback`);
          return await chromium.launchPersistentContext(userDataDir, {
            ...commonOptions,
            channel,
          });
        } catch {
          // tenta próximo canal
        }
      }
    }
    throw err;
  }
}

export class MlSessionManager extends EventEmitter {
  public readonly sessionFilePath: string;
  public readonly profileDirPath: string;

  private status: MlSessionStatus;
  private lastExpiredAlertAt = 0;
  private loginRunning = false;

  constructor(dataDir: string = env.DATA_DIR_ABS) {
    super();
    this.sessionFilePath = path.join(dataDir, 'ml-session.json');
    this.profileDirPath = path.join(dataDir, 'ml-browser-profile');

    const cookies = this.loadCookies();
    const hasAuthCookie = this.detectAuthCookie(cookies);

    this.status = {
      state: cookies.length > 0 && hasAuthCookie ? 'CONNECTED' : 'NEEDS_LOGIN',
      updatedAt: Date.now(),
      cookieCount: cookies.length,
      hasAuthCookie,
      lastReason:
        cookies.length > 0 && hasAuthCookie
          ? 'Sessão carregada do disco'
          : 'Nenhuma sessão autenticada encontrada',
    };
  }

  getStatus(): MlSessionStatus {
    return { ...this.status };
  }

  private updateStatus(patch: Partial<MlSessionStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      updatedAt: Date.now(),
    };
    this.emit('status', this.getStatus());
  }

  private detectAuthCookie(cookies: Cookie[]): boolean {
    return cookies.some(
      (c) =>
        AUTH_COOKIE_NAMES.has(c.name.toLowerCase()) ||
        (c.domain.includes('mercadoli') && c.name.toLowerCase().includes('ssid')),
    );
  }

  loadCookies(): Cookie[] {
    if (!fs.existsSync(this.sessionFilePath)) return [];
    try {
      const raw = JSON.parse(
        fs.readFileSync(this.sessionFilePath, 'utf-8'),
      ) as SavedStorageState | Cookie[];

      if (Array.isArray(raw)) return raw;
      if (raw && Array.isArray(raw.cookies)) return raw.cookies;
      return [];
    } catch {
      return [];
    }
  }

  saveStorageState(state: SavedStorageState): void {
    fs.mkdirSync(path.dirname(this.sessionFilePath), { recursive: true });
    fs.writeFileSync(this.sessionFilePath, JSON.stringify(state, null, 2), 'utf-8');
  }

  getCookieHeader(): string {
    const cookies = this.loadCookies().filter((c) =>
      c.domain.toLowerCase().includes('mercadoli'),
    );
    const nowSec = Date.now() / 1000;
    const active = cookies.filter((c) => !c.expires || c.expires <= 0 || c.expires > nowSec);
    return active.map((c) => `${c.name}=${c.value}`).join('; ');
  }

  getCsrfToken(): string | undefined {
    const cookies = this.loadCookies();
    const csrf = cookies.find((c) =>
      ['_csrf', 'csrf_token', 'x-csrf-token'].includes(c.name.toLowerCase()),
    );
    return csrf?.value;
  }

  /**
   * Importa cookies manualmente (JSON de extensões/Playwright ou string "Cookie: a=1; b=2").
   * Útil especialmente para VPS Docker sem interface gráfica.
   */
  importCookies(rawInput: string): MlSessionStatus {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new Error('Nenhum cookie informado.');
    }

    let cookies: Cookie[] = [];

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed) as
        | SavedStorageState
        | Array<Partial<Cookie> & { name: string; value: string }>;

      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.cookies)
          ? parsed.cookies
          : [];

      cookies = list
        .filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string')
        .map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain || '.mercadolivre.com.br',
          path: c.path || '/',
          expires: typeof c.expires === 'number' ? c.expires : -1,
          httpOnly: Boolean(c.httpOnly),
          secure: c.secure ?? true,
          sameSite: (c.sameSite as Cookie['sameSite']) || 'Lax',
        }));
    } else {
      // Formato header "Cookie: a=1; b=2" ou "a=1; b=2"
      const headerValue = trimmed.replace(/^cookie:\s*/i, '');
      const pairs = headerValue.split(';');
      for (const pair of pairs) {
        const idx = pair.indexOf('=');
        if (idx <= 0) continue;
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (!name) continue;
        cookies.push({
          name,
          value,
          domain: '.mercadolivre.com.br',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: true,
          sameSite: 'Lax',
        });
      }
    }

    if (cookies.length === 0) {
      throw new Error('Não foi possível interpretar nenhum cookie válido.');
    }

    this.saveStorageState({ cookies, origins: [] });
    const hasAuthCookie = this.detectAuthCookie(cookies);

    this.updateStatus({
      state: 'CONNECTED',
      cookieCount: cookies.length,
      hasAuthCookie,
      lastReason: hasAuthCookie
        ? `Cookies importados com sucesso (${cookies.length})`
        : `Cookies importados (${cookies.length}), valide com um teste de conversão`,
    });

    logger.info('ml:session', 'Cookies do Mercado Livre importados', {
      cookieCount: cookies.length,
      hasAuthCookie,
    });

    return this.getStatus();
  }

  /**
   * Abre janela visível do navegador para o próprio usuário fazer login no Link Builder
   * e concluir manualmente 2FA ou qualquer verificação do Mercado Livre.
   */
  async launchInteractiveLogin(timeoutMs = 5 * 60 * 1000): Promise<MlSessionStatus> {
    if (this.loginRunning) {
      throw new Error('Já existe uma janela de login do Mercado Livre aberta.');
    }

    this.loginRunning = true;
    this.updateStatus({
      state: 'LOGIN_IN_PROGRESS',
      lastReason: 'Aguardando login manual no navegador...',
    });

    let context: BrowserContext | null = null;

    try {
      context = await launchPersistentMlContext(this.profileDirPath, false);
      const page = context.pages()[0] ?? (await context.newPage());

      await page.goto(env.ML_LINKBUILDER_URL, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      const startedAt = Date.now();
      let authenticated = false;

      while (Date.now() - startedAt < timeoutMs) {
        if (page.isClosed()) {
          break;
        }

        const currentUrl = page.url();
        const cookies = await context.cookies();
        const hasAuth = this.detectAuthCookie(cookies);

        // Considera autenticado quando voltou ao Link Builder (fora das páginas de login/verificação)
        const isOnLinkBuilder =
          /mercadolivre\.com\.br\/afiliados/i.test(currentUrl) &&
          !/login|signin|authorization|verify|challenge|captcha/i.test(currentUrl);

        if (isOnLinkBuilder && hasAuth) {
          // Aguarda mais 2s para garantir todos os cookies/tokens de sessão
          await page.waitForTimeout(2000);
          const state = await context.storageState();
          this.saveStorageState(state as SavedStorageState);
          authenticated = true;

          this.updateStatus({
            state: 'CONNECTED',
            cookieCount: state.cookies.length,
            hasAuthCookie: true,
            lastReason: 'Login concluído com sucesso no Link Builder',
          });

          logger.info('ml:session', 'Sessão do Mercado Livre autenticada via login manual', {
            cookieCount: state.cookies.length,
          });
          break;
        }

        await page.waitForTimeout(1500);
      }

      if (!authenticated) {
        // Ainda assim tenta salvar cookies se o usuário fechou depois de logar
        try {
          if (context) {
            const state = await context.storageState();
            if (this.detectAuthCookie(state.cookies)) {
              this.saveStorageState(state as SavedStorageState);
              this.updateStatus({
                state: 'CONNECTED',
                cookieCount: state.cookies.length,
                hasAuthCookie: true,
                lastReason: 'Sessão capturada ao fechar janela',
              });
              return this.getStatus();
            }
          }
        } catch {
          // ignora se contexto já fechou
        }

        this.updateStatus({
          state: 'NEEDS_LOGIN',
          lastReason: 'Login cancelado ou tempo limite excedido (5 min)',
        });
      }

      return this.getStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('ml:session', 'Erro ao abrir login interativo do ML', { error: msg });
      this.updateStatus({
        state: 'NEEDS_LOGIN',
        lastReason: `Erro ao abrir navegador: ${msg}`,
      });
      throw err;
    } finally {
      this.loginRunning = false;
      if (context) {
        await context.close().catch(() => {});
      }
    }
  }

  markExpired(reason: string): void {
    logger.warn('ml:session', 'Sessão do Mercado Livre marcada como expirada', { reason });
    this.updateStatus({
      state: 'EXPIRED',
      lastReason: reason,
    });

    const now = Date.now();
    if (now - this.lastExpiredAlertAt >= EXPIRE_ALERT_COOLDOWN_MS) {
      this.lastExpiredAlertAt = now;
      this.emit('expired', reason);
    }
  }

  markConnected(reason = 'Sessão válida'): void {
    const cookies = this.loadCookies();
    this.updateStatus({
      state: 'CONNECTED',
      cookieCount: cookies.length,
      hasAuthCookie: this.detectAuthCookie(cookies),
      lastReason: reason,
    });
  }
}
