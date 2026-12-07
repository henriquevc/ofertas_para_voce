import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3333),
  DATA_DIR: z.string().min(1).default('./data'),
  ADMIN_PHONE: z.string().optional().default(''),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  ML_LINKBUILDER_URL: z
    .string()
    .url()
    .default('https://www.mercadolivre.com.br/afiliados/linkbuilder'),
  ML_CREATE_LINK_ENDPOINT: z.string().optional().default(''),
  PLAYWRIGHT_HEADLESS: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().optional().default('gemini-3.5-flash-lite'),
  SHOPEE_AFFILIATE_ID: z.string().optional().default(''),
  SHOPEE_APP_ID: z.string().optional().default(''),
  SHOPEE_SECRET: z.string().optional().default(''),
  SHOPEE_SUB_ID: z.string().optional().default(''),
});

const parsed = envSchema.parse(process.env);

export const env = {
  ...parsed,
  DATA_DIR_ABS: path.resolve(parsed.DATA_DIR),
  ADMIN_PHONE_DIGITS: parsed.ADMIN_PHONE.replace(/\D/g, ''),
};

export type AppEnv = typeof env;
