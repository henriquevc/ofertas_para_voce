import { EventEmitter } from 'node:events';
import type { BotSettings } from '../config/defaults.js';
import type { SettingsRepository } from '../db/settingsRepo.js';
import { logger } from '../utils/logger.js';

export type DispatchJobKind = 'group_offer' | 'coupon' | 'custom_search';

export interface DispatchScoreSnapshot {
  baseScore: number;
  groupMentions: number;
  groupBoost: number;
  freshnessBonus: number;
  effectiveScore: number;
  ageMinutes: number;
}

export interface DispatchJob {
  id: string;
  offerId: number;
  description: string;
  kind?: DispatchJobKind;
  dedupKey?: string;
  baseScore?: number;
  enqueuedAt?: number;
  execute: (scoreSnapshot?: DispatchScoreSnapshot) => Promise<void>;
  onError?: (err: Error) => void;
  onExpire?: (ageMs: number, scoreSnapshot?: DispatchScoreSnapshot) => void;
}

interface InternalJob extends DispatchJob {
  kind: DispatchJobKind;
  baseScore: number;
  enqueuedAt: number;
  groupMentions: number;
  attempts: number;
}

const GROUP_MENTION_BOOST = 25;
const MAX_FRESHNESS_BONUS = 15;

function randomBetween(min: number, max: number): number {
  const low = Math.max(0, min);
  const high = Math.max(low, max);
  return Math.floor(low + Math.random() * (high - low + 1));
}

export function computeEffectiveQueueScoreSnapshot(
  job: Pick<InternalJob, 'baseScore' | 'groupMentions' | 'enqueuedAt'>,
  now: number,
  maxAgeMs: number,
): DispatchScoreSnapshot {
  const ageMs = Math.max(0, now - job.enqueuedAt);
  const effectiveWindow = maxAgeMs > 0 ? maxAgeMs : 15 * 60_000;
  const freshnessRatio = Math.max(0, 1 - ageMs / effectiveWindow);
  const freshnessBonus = Math.round(freshnessRatio * MAX_FRESHNESS_BONUS);
  const groupBoost = job.groupMentions * GROUP_MENTION_BOOST;
  return {
    baseScore: job.baseScore,
    groupMentions: job.groupMentions,
    groupBoost,
    freshnessBonus,
    effectiveScore: job.baseScore + groupBoost + freshnessBonus,
    ageMinutes: Math.round(ageMs / 60_000),
  };
}

export function computeEffectiveQueueScore(
  job: Pick<InternalJob, 'baseScore' | 'groupMentions' | 'enqueuedAt'>,
  now: number,
  maxAgeMs: number,
): number {
  return computeEffectiveQueueScoreSnapshot(job, now, maxAgeMs).effectiveScore;
}

export class DispatchQueue extends EventEmitter {
  private readonly items: InternalJob[] = [];
  private processing = false;
  private paused = false;
  private lastDispatchedAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly settingsRepo: SettingsRepository) {
    super();
    this.paused = settingsRepo.getAll().isPaused;
  }

  getStatus(): { pending: number; processing: boolean; paused: boolean } {
    return {
      pending: this.items.length,
      processing: this.processing,
      paused: this.paused,
    };
  }

  getQueuedScores(now = Date.now()): Map<number, DispatchScoreSnapshot> {
    const { maxQueueAgeMinutes } = this.settingsRepo.getAll();
    const maxAgeMs = Math.max(0, maxQueueAgeMinutes) * 60_000;
    const scores = new Map<number, DispatchScoreSnapshot>();

    for (const item of this.items) {
      if (item.kind === 'custom_search') continue;
      scores.set(
        item.offerId,
        computeEffectiveQueueScoreSnapshot(item, now, maxAgeMs),
      );
    }

    return scores;
  }

  enqueue(job: DispatchJob): void {
    const internal: InternalJob = {
      ...job,
      kind: job.kind ?? 'group_offer',
      baseScore: job.baseScore ?? 0,
      enqueuedAt: job.enqueuedAt ?? Date.now(),
      groupMentions: 0,
      attempts: 0,
    };

    this.items.push(internal);
    logger.info('queue', 'Oferta adicionada na fila de disparo', {
      offerId: job.offerId,
      kind: internal.kind,
      score: internal.baseScore,
      pending: this.items.length,
    });
    this.emit('updated', this.getStatus());
    this.scheduleNext();
  }

  /**
   * Quando outro grupo fonte posta o mesmo produto enquanto ele ainda aguarda na fila,
   * incrementa o boost de viralização (+25 pts) fazendo ofertas quentes furarem a fila.
   */
  boostQueuedOffer(dedupKey: string): boolean {
    if (!dedupKey) return false;
    const match = this.items.find(
      (item) => item.dedupKey === dedupKey && item.kind !== 'custom_search',
    );
    if (!match) return false;

    match.groupMentions += 1;
    logger.info('queue', 'Oferta na fila recebeu boost por repetição em outro grupo', {
      offerId: match.offerId,
      dedupKey,
      groupMentions: match.groupMentions,
      baseScore: match.baseScore,
    });
    return true;
  }

  pause(): void {
    this.paused = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.emit('updated', this.getStatus());
  }

  resume(): void {
    this.paused = false;
    this.emit('updated', this.getStatus());
    this.scheduleNext();
  }

  clear(): void {
    this.items.length = 0;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.emit('updated', this.getStatus());
  }

  /**
   * Dispara imediatamente uma oferta que ainda está aguardando na fila,
   * ignorando o delay anti-ban e o estado de pausa.
   * Retorna false se a oferta não estiver mais na fila.
   */
  async dispatchNow(offerId: number): Promise<boolean> {
    const idx = this.items.findIndex(
      (item) => item.offerId === offerId && item.kind !== 'custom_search',
    );
    if (idx === -1) return false;

    const [job] = this.items.splice(idx, 1);
    const { maxQueueAgeMinutes } = this.settingsRepo.getAll();
    const maxAgeMs = Math.max(0, maxQueueAgeMinutes) * 60_000;
    const scoreSnapshot = computeEffectiveQueueScoreSnapshot(
      job,
      Date.now(),
      maxAgeMs,
    );
    this.emit('updated', this.getStatus());

    logger.info('queue', 'Disparo manual imediato solicitado para oferta na fila', {
      offerId: job.offerId,
      kind: job.kind,
      score: scoreSnapshot.effectiveScore,
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const watchdog = setTimeout(() => {
          reject(new Error('Watchdog: envio excedeu 45 segundos sem resposta'));
        }, 45_000);
        job
          .execute(scoreSnapshot)
          .then(() => {
            clearTimeout(watchdog);
            resolve();
          })
          .catch((err) => {
            clearTimeout(watchdog);
            reject(err);
          });
      });
      this.lastDispatchedAt = Date.now();
      this.emit('updated', this.getStatus());
      this.scheduleNext();
      return true;
    } catch (err) {
      this.items.push(job);
      this.emit('updated', this.getStatus());
      this.scheduleNext();
      throw err;
    }
  }

  /**
   * Remove da fila ofertas de grupo/cupom que ultrapassaram o tempo máximo configurado (TTL).
   * Alertas de Busca Customizada (DM) não são descartados por competição da fila de grupo.
   */
  pruneExpiredJobs(now = Date.now()): number {
    const { maxQueueAgeMinutes } = this.settingsRepo.getAll();
    if (!maxQueueAgeMinutes || maxQueueAgeMinutes <= 0) return 0;

    const maxAgeMs = maxQueueAgeMinutes * 60_000;
    let expiredCount = 0;

    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      if (item.kind === 'custom_search') continue;

      const ageMs = now - item.enqueuedAt;
      if (ageMs > maxAgeMs) {
        this.items.splice(i, 1);
        expiredCount += 1;
        const scoreSnapshot = computeEffectiveQueueScoreSnapshot(
          item,
          now,
          maxAgeMs,
        );
        logger.info('queue', 'Oferta descartada por expiração na fila (TTL)', {
          offerId: item.offerId,
          ageMinutes: Math.round(ageMs / 60_000),
          maxQueueAgeMinutes,
          score: scoreSnapshot.effectiveScore,
        });
        try {
          item.onExpire?.(ageMs, scoreSnapshot);
        } catch {
          // ignora erro no callback de expiração
        }
      }
    }

    if (expiredCount > 0) {
      this.emit('updated', this.getStatus());
    }
    return expiredCount;
  }

  /**
   * Seleciona o próximo job da fila respeitando:
   * 1. Prioridade alta: alertas de Busca Customizada (DM) e Cupons Novos;
   * 2. Entre ofertas comuns de grupo: estratégia configurada (SMART, LIFO ou FIFO).
   */
  private pickNextJob(
    strategy: BotSettings['queueStrategy'],
    maxAgeMs: number,
    now: number,
  ): InternalJob | undefined {
    if (this.items.length === 0) return undefined;

    // 1. Alertas de Busca Customizada (DM) têm prioridade imediata
    const csIdx = this.items.findIndex((item) => item.kind === 'custom_search');
    if (csIdx !== -1) {
      return this.items.splice(csIdx, 1)[0];
    }

    // 2. Cupons Novos (expiram em minutos!) têm prioridade sobre produtos comuns
    const couponIdx = this.items.findIndex((item) => item.kind === 'coupon');
    if (couponIdx !== -1) {
      return this.items.splice(couponIdx, 1)[0];
    }

    if (strategy === 'FIFO') {
      return this.items.shift();
    }

    if (strategy === 'LIFO') {
      return this.items.pop();
    }

    // Estratégia SMART: maior score efetivo (desconto + cupom + queda + vendas + boost grupos + frescor)
    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < this.items.length; i += 1) {
      const candidate = this.items[i];
      const score = computeEffectiveQueueScore(candidate, now, maxAgeMs);
      // Em empate exato, prefere a oferta mais recente (enqueuedAt maior)
      if (
        score > bestScore ||
        (score === bestScore && candidate.enqueuedAt > this.items[bestIdx].enqueuedAt)
      ) {
        bestScore = score;
        bestIdx = i;
      }
    }

    return this.items.splice(bestIdx, 1)[0];
  }

  private scheduleNext(): void {
    if (this.paused || this.processing || this.items.length === 0 || this.timer) {
      return;
    }

    const { minDelayMs, maxDelayMs } = this.settingsRepo.getAll();
    const targetDelay =
      this.lastDispatchedAt === 0 ? 1500 : randomBetween(minDelayMs, maxDelayMs);
    const elapsed =
      this.lastDispatchedAt === 0 ? 0 : Date.now() - this.lastDispatchedAt;
    const waitMs = Math.max(0, targetDelay - elapsed);

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.processOne();
    }, waitMs);
  }

  private async processOne(): Promise<void> {
    if (this.paused || this.processing) return;

    const now = Date.now();
    this.pruneExpiredJobs(now);

    const { queueStrategy, maxQueueAgeMinutes } = this.settingsRepo.getAll();
    const maxAgeMs = Math.max(0, maxQueueAgeMinutes) * 60_000;
    const job = this.pickNextJob(queueStrategy, maxAgeMs, now);
    if (!job) return;

    const scoreSnapshot = computeEffectiveQueueScoreSnapshot(job, now, maxAgeMs);

    this.processing = true;
    this.emit('updated', this.getStatus());

    try {
      job.attempts += 1;
      // Watchdog de 45s: impede que qualquer travamento de rede/socket congele a fila inteira
      await new Promise<void>((resolve, reject) => {
        const watchdog = setTimeout(() => {
          reject(new Error('Watchdog: envio excedeu 45 segundos sem resposta'));
        }, 45_000);
        job
          .execute(scoreSnapshot)
          .then(() => {
            clearTimeout(watchdog);
            resolve();
          })
          .catch((err) => {
            clearTimeout(watchdog);
            reject(err);
          });
      });
      this.lastDispatchedAt = Date.now();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (job.attempts < 2) {
        logger.warn('queue', 'Falha transitória ao enviar oferta, reenfileirando', {
          offerId: job.offerId,
          attempt: job.attempts,
          error: error.message,
        });
        this.items.push(job);
      } else {
        logger.error('queue', 'Falha definitiva ao enviar oferta', {
          offerId: job.offerId,
          error: error.message,
        });
        job.onError?.(error);
      }
    } finally {
      this.processing = false;
      this.emit('updated', this.getStatus());
      this.scheduleNext();
    }
  }
}
