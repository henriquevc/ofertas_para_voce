import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase } from '../src/db/database.js';
import { OffersRepository } from '../src/db/offersRepo.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import { parseMetadataFromHtml } from '../src/ml/pageEnricher.js';
import { OfferProcessor } from '../src/pipeline/offerProcessor.js';
import { DispatchQueue } from '../src/queue/dispatchQueue.js';

describe('Envio Manual (qualquer loja)', () => {
  let database: AppDatabase;
  let offersRepo: OffersRepository;
  let settingsRepo: SettingsRepository;
  let queue: DispatchQueue;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    offersRepo = new OffersRepository(database);
    settingsRepo = new SettingsRepository(database);
    settingsRepo.update({ destinationGroup: 'meu-grupo@g.us' });
    queue = new DispatchQueue(settingsRepo);
  });

  afterEach(() => {
    database.close();
  });

  it('extrai título, imagem e preço via OpenGraph e JSON-LD de qualquer loja', () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Controle DualSense PS5 Branco" />
          <meta property="og:image" content="/images/dualsense.jpg" />
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "Product",
              "name": "Controle DualSense PS5",
              "offers": { "@type": "Offer", "price": "349.90" }
            }
          </script>
        </head>
        <body></body>
      </html>
    `;

    const meta = parseMetadataFromHtml(
      html,
      'https://www.amazon.com.br/dp/B08FC6C75Y',
    );
    expect(meta.title).toBe('Controle DualSense PS5 Branco');
    expect(meta.imageUrl).toBe('https://www.amazon.com.br/images/dualsense.jpg');
    expect(meta.price).toBe(349.9);
  });

  it('envia oferta manual de outra loja (Amazon) sem converter link e registra no histórico', async () => {
    const sendOffer = vi.fn().mockResolvedValue(undefined);
    const generateAffiliateLink = vi.fn();

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: { generateAffiliateLink } as never,
      whatsapp: { sendOffer } as never,
      queue,
    });

    const result = await processor.sendManualOffer({
      url: 'https://www.amazon.com.br/dp/B08FC6C75Y',
      title: 'Controle DualSense PS5',
      originalPrice: 499.9,
      currentPrice: 349.9,
      coupon: 'PLAY20',
      notes: 'A pedido do grupo',
      imageUrl: '',
    });

    expect(result.isMercadoLivre).toBe(false);
    expect(result.convertedToAffiliate).toBe(false);
    expect(result.finalUrl).toBe('https://www.amazon.com.br/dp/B08FC6C75Y');
    expect(generateAffiliateLink).not.toHaveBeenCalled();
    expect(sendOffer).toHaveBeenCalledTimes(1);
    expect(sendOffer.mock.calls[0][0]).toBe('meu-grupo@g.us');
    expect(sendOffer.mock.calls[0][1]).toContain('Controle DualSense PS5');
    expect(sendOffer.mock.calls[0][1]).toContain('PLAY20');
    expect(sendOffer.mock.calls[0][1]).toContain(
      'https://www.amazon.com.br/dp/B08FC6C75Y',
    );

    const recent = offersRepo.listRecent(10);
    expect(recent).toHaveLength(1);
    expect(recent[0].status).toBe('SENT');
    expect(recent[0].source_group_name).toBe('Envio Manual (amazon.com.br)');
  });
});
