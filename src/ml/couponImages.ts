import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../utils/logger.js';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const DEFAULT_ML_COUPON_IMAGES_DIR = path.resolve(
  process.cwd(),
  'assets',
  'ml-coupons',
);

let nextImageIndex = -1;

/**
 * Lista todas as imagens válidas disponíveis na pasta de banners de cupom do Mercado Livre.
 */
export function listMlCouponImageFiles(
  dir: string = DEFAULT_ML_COUPON_IMAGES_DIR,
): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  try {
    return fs
      .readdirSync(dir)
      .filter((file) => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()))
      .sort()
      .map((file) => path.join(dir, file));
  } catch (err) {
    logger.warn('ml:couponImages', 'Erro ao listar imagens de cupom do ML', {
      dir,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Retorna o Buffer da próxima imagem do Mercado Livre para anúncios de cupom,
 * rotacionando sequencialmente entre todas as imagens da pasta `assets/ml-coupons/`
 * para variar a foto a cada envio sem repetir a anterior.
 */
export function getNextMlCouponImage(
  dir: string = DEFAULT_ML_COUPON_IMAGES_DIR,
): { buffer: Buffer; filename: string } | null {
  const files = listMlCouponImageFiles(dir);
  if (files.length === 0) {
    return null;
  }

  if (nextImageIndex < 0) {
    nextImageIndex = Math.floor(Math.random() * files.length);
  }

  const chosenPath = files[nextImageIndex % files.length];
  nextImageIndex = (nextImageIndex + 1) % files.length;

  try {
    const buffer = fs.readFileSync(chosenPath);
    return {
      buffer,
      filename: path.basename(chosenPath),
    };
  } catch (err) {
    logger.warn('ml:couponImages', 'Erro ao ler imagem de cupom do ML', {
      chosenPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function resetMlCouponImageRotation(): void {
  nextImageIndex = -1;
}
