import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_COUPON_TEMPLATE } from '../src/config/defaults.js';
import { AppDatabase } from '../src/db/database.js';
import { OffersRepository } from '../src/db/offersRepo.js';
import { SettingsRepository } from '../src/db/settingsRepo.js';
import type { FetchLike } from '../src/ml/urlUtils.js';
import { parseOfferMessage } from '../src/parser/offerParser.js';
import { renderCouponTemplate } from '../src/parser/templateRenderer.js';
import { OfferProcessor } from '../src/pipeline/offerProcessor.js';
import { DispatchQueue } from '../src/queue/dispatchQueue.js';
import {
  SHOPEE_OPEN_API_ENDPOINT,
  ShopeeLinkGenerator,
  buildDirectAnRedirLink,
  computeShopeeSignature,
} from '../src/shopee/linkGenerator.js';
import {
  extractShopeeProductIds,
  extractShopeeUrls,
  resolveAndSanitizeShopeeUrl,
  sanitizeShopeeUrl,
} from '../src/shopee/urlUtils.js';

describe('Shopee — urlUtils', () => {
  it('extrai apenas links de ofertas da Shopee e ignora painéis administrativos e outras lojas', () => {
    const text = `
      🔥 Achadinhos de hoje:
      Curto novo: https://s.shopee.com.br/1BNcqmUFBp!
      Curto antigo: https://shope.ee/8pQrStUv)
      Curto br: https://br.shp.ee/AbCd123,
      Produto direto: https://shopee.com.br/Fone-Bluetooth-i.627750190.23798776965.
      Painel afiliado (ignorar): https://affiliate.shopee.com.br/open_api
      Painel vendedor (ignorar): https://seller.shopee.com.br/portal
      Mercado Livre (ignorar aqui): https://meli.la/1AbCdEf
    `;

    expect(extractShopeeUrls(text)).toEqual([
      'https://s.shopee.com.br/1BNcqmUFBp',
      'https://shope.ee/8pQrStUv',
      'https://br.shp.ee/AbCd123',
      'https://shopee.com.br/Fone-Bluetooth-i.627750190.23798776965',
    ]);
  });

  it('extrai shopId e itemId de todos os formatos de produto da Shopee', () => {
    expect(
      extractShopeeProductIds(
        'https://shopee.com.br/product/627750190/23798776965?utm_source=an_18399',
      ),
    ).toEqual({ shopId: '627750190', itemId: '23798776965' });

    expect(
      extractShopeeProductIds(
        'https://shopee.com.br/Teclado-Mecanico-Gamer-i.12345678.9876543210',
      ),
    ).toEqual({ shopId: '12345678', itemId: '9876543210' });

    expect(
      extractShopeeProductIds(
        'https://shopee.com.br/opaanlp/55566677/8889990001?mmp_pid=an_123',
      ),
    ).toEqual({ shopId: '55566677', itemId: '8889990001' });

    expect(
      extractShopeeProductIds('https://shopee.com.br/lojaoficial/44332211/9988776655'),
    ).toEqual({ shopId: '44332211', itemId: '9988776655' });
  });

  it('desencapsula universal-link, an_redir de terceiros e resgata ?next= em parede /buyer/login', async () => {
    const fakeFetch: FetchLike = async (url) => {
      if (url === 'https://s.shopee.com.br/3q5OutroAfiliado') {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              'https://shopee.com.br/universal-link/product/627750190/23798776965?deep_and_deferred=1&utm_source=an_183000&mmp_pid=an_183000',
          },
        });
      }
      throw new Error(`Não deveria fazer segundo hop para: ${url}`);
    };

    const resolved = await resolveAndSanitizeShopeeUrl(
      'https://s.shopee.com.br/3q5OutroAfiliado',
      fakeFetch,
    );

    expect(resolved.canonicalUrl).toBe(
      'https://shopee.com.br/product/627750190/23798776965',
    );
    expect(resolved.shopId).toBe('627750190');
    expect(resolved.itemId).toBe('23798776965');
    expect(resolved.dedupKey).toBe('shopee:627750190:23798776965');

    // Parede /buyer/login?next=...
    const loginWallFetch: FetchLike = async (url) => {
      if (url === 'https://shope.ee/9WallTest') {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              'https://shopee.com.br/buyer/login?next=https%3A%2F%2Fshopee.com.br%2FFone-TWS-i.11223344.5566778899%3Futm_source%3Dan_999',
          },
        });
      }
      return new Response('', { status: 200 });
    };

    const rescued = await resolveAndSanitizeShopeeUrl(
      'https://shope.ee/9WallTest',
      loginWallFetch,
    );
    expect(rescued.canonicalUrl).toBe(
      'https://shopee.com.br/product/11223344/5566778899',
    );
    expect(rescued.dedupKey).toBe('shopee:11223344:5566778899');

    // Limpeza de página especial de cupons
    expect(
      sanitizeShopeeUrl(
        'https://shopee.com.br/m/cupons-diarios?utm_source=an_18399&mmp_pid=an_18399&uls_trackid=abc#section',
      ),
    ).toBe('https://shopee.com.br/m/cupons-diarios');
  });
});

describe('Shopee — LinkGenerator (Open API + Fallback an_redir)', () => {
  it('assina requisição com SHA-256 e gera shortLink via Open API GraphQL', async () => {
    let capturedAuth = '';
    let capturedBody = '';

    const fakeFetch: FetchLike = async (url, init) => {
      expect(url).toBe(SHOPEE_OPEN_API_ENDPOINT);
      const headers = init?.headers as Record<string, string>;
      capturedAuth = headers.Authorization;
      capturedBody = String(init?.body || '');

      return new Response(
        JSON.stringify({
          data: {
            generateShortLink: {
              shortLink: 'https://s.shopee.com.br/MeuLinkCurto777',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const generator = new ShopeeLinkGenerator(fakeFetch);
    const out = await generator.generateAffiliateLinkDetailed(
      'https://shopee.com.br/product/627750190/23798776965',
      {
        shopeeAppId: '183001122',
        shopeeSecret: 'segredo_super_secreto',
        shopeeSubId: 'whatsapp_vip',
      },
    );

    expect(out.method).toBe('OPEN_API');
    expect(out.affiliateUrl).toBe('https://s.shopee.com.br/MeuLinkCurto777');
    expect(capturedBody).toContain('generateShortLink');
    expect(capturedBody).toContain('whatsapp_vip');

    const match = capturedAuth.match(
      /^SHA256 Credential=183001122,Timestamp=(\d+),Signature=([a-f0-9]{64})$/,
    );
    expect(match).not.toBeNull();
    const ts = Number(match![1]);
    const expectedSig = computeShopeeSignature(
      '183001122',
      ts,
      capturedBody,
      'segredo_super_secreto',
    );
    expect(match![2]).toBe(expectedSig);
    expect(expectedSig).toBe(
      createHash('sha256')
        .update(`183001122${ts}${capturedBody}segredo_super_secreto`, 'utf8')
        .digest('hex'),
    );
  });

  it('usa an_redir direto quando só há ID de Afiliado ou como fallback automático se a Open API falhar', async () => {
    const failingApiFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({ errors: [{ message: 'Open API pending approval' }] }),
        { status: 200 },
      );

    const generator = new ShopeeLinkGenerator(failingApiFetch);

    // 1. Sem Open API, apenas Affiliate ID
    const direct = await generator.generateAffiliateLinkDetailed(
      'https://shopee.com.br/product/100/200',
      {
        shopeeAffiliateId: '183555777',
        shopeeSubId: 'grupo_promo',
      },
    );
    expect(direct.method).toBe('DIRECT_ID');
    expect(direct.affiliateUrl).toBe(
      buildDirectAnRedirLink(
        'https://shopee.com.br/product/100/200',
        '183555777',
        'grupo_promo',
      ),
    );
    expect(direct.affiliateUrl).toContain('affiliate_id=183555777');
    expect(direct.affiliateUrl).toContain('sub_id=grupo_promo');

    // 2. Com Open API falhando + Affiliate ID preenchido -> fallback transparente
    const fallback = await generator.generateAffiliateLinkDetailed(
      'https://shopee.com.br/product/100/200',
      {
        shopeeAppId: 'app_pendente',
        shopeeSecret: 'secret_pendente',
        shopeeAffiliateId: '183555777',
      },
    );
    expect(fallback.method).toBe('DIRECT_ID_FALLBACK');
    expect(fallback.affiliateUrl).toContain('s.shopee.com.br/an_redir');
    expect(fallback.affiliateUrl).toContain('affiliate_id=183555777');
  });
});

describe('Shopee — Parser, Templates e Pipeline Completo', () => {
  let database: AppDatabase;
  let offersRepo: OffersRepository;
  let settingsRepo: SettingsRepository;
  let queue: DispatchQueue;

  beforeEach(() => {
    database = new AppDatabase(':memory:');
    offersRepo = new OffersRepository(database);
    settingsRepo = new SettingsRepository(database);
    settingsRepo.update({
      sourceGroups: ['grupo-shopee@g.us'],
      destinationGroup: 'meu-grupo@g.us',
      minDelayMs: 1000,
      maxDelayMs: 1000,
      shopeeEnabled: true,
      shopeeAffiliateId: '183999888',
      shopeeSubId: 'zap',
    });
    queue = new DispatchQueue(settingsRepo);
  });

  afterEach(() => {
    queue.pause();
    database.close();
  });

  it('reconhece cupom novo da Shopee e adapta cabeçalho para NA SHOPEE sem afetar cupons do ML', () => {
    const msg = `
🔥 CUPOM SHOPEE LIBERADO!
R$ 20 OFF em compras acima de R$ 100
🎟️ Cupom: PROMO20
Ative aqui: https://s.shopee.com.br/CupomLink1
    `;

    const parsed = parseOfferMessage(msg);
    expect(parsed.isCouponAnnouncement).toBe(true);
    expect(parsed.coupon).toBe('PROMO20');
    expect(parsed.title).toBe('Cupom Shopee: PROMO20');

    const renderedShopee = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      ...parsed,
      link: 'https://s.shopee.com.br/MeuCupom',
      store: 'shopee',
    });
    expect(renderedShopee).toContain('CUPOM NOVO NA SHOPEE!');
    expect(renderedShopee).not.toContain('MERCADO LIVRE');

    // Garante que cupom do Mercado Livre permanece intacto
    const renderedMl = renderCouponTemplate(DEFAULT_COUPON_TEMPLATE, {
      title: 'Cupom Mercado Livre: MELI10',
      originalPrice: null,
      currentPrice: null,
      installments: null,
      coupon: 'MELI10',
      notes: null,
      isCouponAnnouncement: true,
      couponDiscount: '10% OFF',
      link: 'https://meli.la/CupomMl',
    });
    expect(renderedMl).toContain('CUPOM NOVO NO MERCADO LIVRE!');
  });

  it('processa oferta Shopee de grupo fonte, usa foto da mensagem como fallback e respeita deduplicação + queda de preço', async () => {
    const groupPhotoBuffer = Buffer.alloc(2048, 7);
    const sendOffer = vi.fn().mockResolvedValue(undefined);
    const downloadImage = vi.fn().mockResolvedValue(groupPhotoBuffer);

    const shopeeFetch: FetchLike = async (url) => {
      if (url === 'https://s.shopee.com.br/LinkGrupo1') {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              'https://shopee.com.br/Mini-Liquidificador-Portatil-i.445566.77889900?utm_source=an_outro',
          },
        });
      }
      return new Response('<html><title>Shopee Brasil</title></html>', {
        status: 200,
      });
    };

    const shopeeGen = new ShopeeLinkGenerator(shopeeFetch);
    // Simula Shopee bloqueando HTML anônimo (sem foto limpa disponível)
    vi.spyOn(shopeeGen, 'enrichProduct').mockResolvedValue({
      fromOpenApi: false,
    });

    const processor = new OfferProcessor({
      settingsRepo,
      offersRepo,
      linkGenerator: { generateAffiliateLink: vi.fn() } as never,
      shopeeGenerator: shopeeGen,
      shopeeFetch,
      whatsapp: {
        getGroupName: () => 'Achadinhos Shopee',
        downloadImage,
        sendOffer,
      } as never,
      queue,
    });

    // 1ª mensagem: R$ 49,90 -> deve converter, baixar foto do grupo e enfileirar
    await processor.processIncomingMessage({
      id: 'msg-1',
      remoteJid: 'grupo-shopee@g.us',
      senderJid: '551199999999@s.whatsapp.net',
      isGroup: true,
      fromMe: false,
      text: '🔥 Mini Liquidificador Portátil USB\nDe ~R$ 89,90~ por R$ 49,90\nFrete grátis com moedas\nhttps://s.shopee.com.br/LinkGrupo1',
      hasImage: true,
      raw: {} as never,
    });

    await vi.waitFor(() => {
      expect(sendOffer).toHaveBeenCalledTimes(1);
    }, { timeout: 3000 });

    expect(downloadImage).toHaveBeenCalledTimes(1);
    const [destJid, sentText, mediaOpts] = sendOffer.mock.calls[0];
    expect(destJid).toBe('meu-grupo@g.us');
    expect(sentText).toContain('Mini Liquidificador Portátil USB');
    expect(sentText).toContain('49,90');
    expect(sentText).toContain('Com Moedas');
    expect(sentText).toContain('affiliate_id=183999888');
    expect(mediaOpts.buffer).toBe(groupPhotoBuffer);

    // 2ª mensagem igual (mesmo preço R$ 49,90) -> deve bloquear como DUPLICATE
    await processor.processIncomingMessage({
      id: 'msg-2',
      remoteJid: 'grupo-shopee@g.us',
      senderJid: '551199999999@s.whatsapp.net',
      isGroup: true,
      fromMe: false,
      text: '🔥 Mini Liquidificador Portátil USB\nPor R$ 49,90\nhttps://shopee.com.br/product/445566/77889900',
      hasImage: false,
      raw: {} as never,
    });

    const afterDup = offersRepo.listRecent(10);
    expect(afterDup[0].status).toBe('DUPLICATE');
    expect(sendOffer).toHaveBeenCalledTimes(1);

    // 3ª mensagem com queda de preço (R$ 34,90) -> deve liberar automaticamente!
    await processor.processIncomingMessage({
      id: 'msg-3',
      remoteJid: 'grupo-shopee@g.us',
      senderJid: '551199999999@s.whatsapp.net',
      isGroup: true,
      fromMe: false,
      text: '🚨 BAIXOU! Mini Liquidificador Portátil USB\nPor R$ 34,90\nhttps://shopee.com.br/product/445566/77889900',
      hasImage: false,
      raw: {} as never,
    });

    await vi.waitFor(() => {
      expect(sendOffer).toHaveBeenCalledTimes(2);
    }, { timeout: 3000 });
  });
});
