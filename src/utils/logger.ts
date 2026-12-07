import pino from 'pino';
import { EventEmitter } from 'node:events';
import { env } from '../config/env.js';

export interface LogEntry {
  timestamp: number;
  level: 'debug' | 'info' | 'warn' | 'error';
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

const MAX_RECENT_LOGS = 200;

class AppLogger extends EventEmitter {
  private readonly base = pino({
    level: env.LOG_LEVEL,
  });

  private readonly recent: LogEntry[] = [];

  private record(
    level: LogEntry['level'],
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    const entry: LogEntry = {
      timestamp: Date.now(),
      level,
      scope,
      message,
      meta,
    };

    this.recent.push(entry);
    if (this.recent.length > MAX_RECENT_LOGS) {
      this.recent.shift();
    }

    if (meta && Object.keys(meta).length > 0) {
      this.base[level]({ scope, ...meta }, message);
    } else {
      this.base[level]({ scope }, message);
    }

    this.emit('log', entry);
  }

  debug(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.record('debug', scope, message, meta);
  }

  info(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.record('info', scope, message, meta);
  }

  warn(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.record('warn', scope, message, meta);
  }

  error(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.record('error', scope, message, meta);
  }

  getRecent(limit = 100): LogEntry[] {
    return this.recent.slice(-limit).reverse();
  }
}

export const logger = new AppLogger();
