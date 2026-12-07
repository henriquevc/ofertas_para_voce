import { describe, expect, it } from 'vitest';
import { extractAffiliateLinkFromPayload } from '../src/ml/linkGenerator.js';
import { buildHighResMlImageCandidates } from '../src/ml/pageEnricher.js';
import { detectPriceMismatch } from '../src/pipeline/offerProcessor.js';
import {
  buildDedupKey,
  extractFeaturedProductFromSocialHtml,
  extractMercadoLivreUrls,
  extractMlbId,
  resolveAndSanitizeMlUrl,
  sanitizeMlUrl,
  type FetchLike,
} from '../src/ml/urlUtils.js';

describe('urlUtils', () => {
  it('extrai apenas links oficiais do Mercado Livre e ignora outras lojas e encurtadores genéricos', () => {
    const text = `
      🔥 Confira essas ofertas:
      Amazon: https://amzn.to/3abc123
      Shopee: https://shope.ee/9xyz
      Magalu: https://www.magazineluiza.com.br/produto/123
      Encurtador genérico: https://bit.ly/3oferta
      Grupo: https://chat.whatsapp.com/AbCdEf
      ML curto: https://mercadolivre.com/sec/1AbCdEf)
      ML produto: https://produto.mercadolivre.com.br/MLB-3456789012-fone-jbl-_JM.
      ML cupons: https://www.mercadolivre.com.br/cupons!
    `;

    const urls = extractMercadoLivreUrls(text);
    expect(urls).toEqual([
      'https://mercadolivre.com/sec/1AbCdEf',
      'https://produto.mercadolivre.com.br/MLB-3456789012-fone-jbl-_JM',
      'https://www.mercadolivre.com.br/cupons',
    ]);
  });

  it('remove parâmetros de rastreamento de afiliado (matt_*, utm_*, tracking_id) e fragmentos', () => {
    const dirty =
      'https://produto.mercadolivre.com.br/MLB-3456789012-smart-tv-_JM?matt_tool=998877&matt_word=afiliado_x&utm_source=whatsapp&utm_campaign=promo&tracking_id=abc123&fbclid=xyz&quantity=1#polycard_client=recommendations';

    const clean = sanitizeMlUrl(dirty);
    expect(clean).toBe(
      'https://produto.mercadolivre.com.br/MLB-3456789012-smart-tv-_JM?quantity=1',
    );
  });

  it('extrai MLB ID de URLs de produto e catálogo', () => {
    expect(
      extractMlbId(
        'https://produto.mercadolivre.com.br/MLB-3456789012-air-fryer-_JM',
      ),
    ).toBe('MLB3456789012');

    expect(
      extractMlbId(
        'https://www.mercadolivre.com.br/smart-tv-samsung/p/MLB27451982?pdp_filters=official_store:123',
      ),
    ).toBe('MLB27451982');

    expect(extractMlbId('https://www.mercadolivre.com.br/ofertas')).toBeNull();
  });

  it('gera chave de deduplicação consistente para produto e páginas especiais', () => {
    expect(
      buildDedupKey(
        'https://produto.mercadolivre.com.br/MLB-3456789012-item-_JM',
        'MLB3456789012',
      ),
    ).toBe('mlb:MLB3456789012');

    expect(
      buildDedupKey('https://www.mercadolivre.com.br/ofertas/', null),
    ).toBe('url:www.mercadolivre.com.br/ofertas');
  });

  it('segue cadeia de redirecionamentos de mercadolivre.com/sec/... até URL canônica limpa', async () => {
    const fakeFetch: FetchLike = async (url) => {
      if (url === 'https://mercadolivre.com/sec/1AbCdEf') {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              'https://www.mercadolivre.com.br/fone-jbl/p/MLB19283746?matt_tool=12345&matt_word=outro_afiliado&utm_medium=social',
          },
        });
      }
      return new Response('<html></html>', { status: 200 });
    };

    const resolved = await resolveAndSanitizeMlUrl(
      'https://mercadolivre.com/sec/1AbCdEf',
      fakeFetch,
    );

    expect(resolved.canonicalUrl).toBe(
      'https://www.mercadolivre.com.br/fone-jbl/p/MLB19283746',
    );
    expect(resolved.mlbId).toBe('MLB19283746');
    expect(resolved.kind).toBe('product');
    expect(resolved.dedupKey).toBe('mlb:MLB19283746');
  });

  it('aceita páginas especiais de ofertas/cupons após redirecionamento', async () => {
    const fakeFetch: FetchLike = async (url) => {
      if (url === 'https://mercadolivre.com/sec/2Cupons') {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              'https://www.mercadolivre.com.br/cupons?matt_tool=555&utm_source=tg',
          },
        });
      }
      return new Response('<html></html>', { status: 200 });
    };

    const resolved = await resolveAndSanitizeMlUrl(
      'https://mercadolivre.com/sec/2Cupons',
      fakeFetch,
    );

    expect(resolved.canonicalUrl).toBe(
      'https://www.mercadolivre.com.br/cupons',
    );
    expect(resolved.mlbId).toBeNull();
    expect(resolved.kind).toBe('special');
    expect(resolved.dedupKey).toBe('url:www.mercadolivre.com.br/cupons');
  });

  it('resolve meli.la -> /social/<perfil> ignorando noscript webdevice/config, categorias /c/ e carrossel de recomendações', async () => {
    const socialHtml = `
      <html>
        <head>
          <noscript><meta http-equiv="refresh" content="0; url=https://www.mercadolivre.com.br/gz/webdevice/config?go=https%3A%2F%2Fwww.mercadolivre.com.br%2Fsocial%2Fperfil&amp;noscript=true"></noscript>
        </head>
        <body>
          <a href="https://www.mercadolivre.com.br/c/livros#c_category_id=MLB1196">Livros</a>
          <a href="https://produto.mercadolivre.com.br/MLB-4094472333-the-perfect-top-insider-_JM?matt_event_ts=123&amp;matt_tool=35882011#polycard_client=recommendations_home_affiliate-profile&amp;c_id=/home/card-featured/element">Produto Principal</a>
          <a href="https://produto.mercadolivre.com.br/MLB-2897417048-outro-produto-_JM#polycard_client=recommendations_home_affiliate_profile_v2p-recommendations">Recomendado</a>
        </body>
      </html>
    `;

    expect(extractFeaturedProductFromSocialHtml(socialHtml)).toContain(
      'MLB-4094472333',
    );

    const fakeFetch: FetchLike = async (url) => {
      if (url === 'https://meli.la/2YxRCsq') {
        return new Response(null, {
          status: 301,
          headers: {
            location:
              'https://www.mercadolivre.com.br/social/minutoreview?matt_word=terceiro&matt_tool=35882011',
          },
        });
      }
      return new Response(socialHtml, { status: 200 });
    };

    const resolved = await resolveAndSanitizeMlUrl(
      'https://meli.la/2YxRCsq',
      fakeFetch,
    );

    expect(resolved.canonicalUrl).toBe(
      'https://produto.mercadolivre.com.br/MLB-4094472333-the-perfect-top-insider-_JM',
    );
    expect(resolved.mlbId).toBe('MLB4094472333');
    expect(resolved.kind).toBe('product');
    expect(resolved.dedupKey).toBe('mlb:MLB4094472333');
  });

  it('extrai short_url meli.la e mercadolivre.com/sec da resposta JSON do createLink', () => {
    const meliLaResponse = JSON.stringify({
      status: 200,
      urls: [
        {
          id: '2JfVkYZ',
          created: true,
          tag: 'meu_perfil',
          short_url: 'https://meli.la/2JfVkYZ',
        },
      ],
    });
    expect(extractAffiliateLinkFromPayload(meliLaResponse)).toBe(
      'https://meli.la/2JfVkYZ',
    );

    const secResponse = JSON.stringify({
      short_url: 'https://mercadolivre.com/sec/1AbCdEf',
    });
    expect(extractAffiliateLinkFromPayload(secResponse)).toBe(
      'https://mercadolivre.com/sec/1AbCdEf',
    );
  });

  it('gera candidatas JPEG em alta resolução (-F.jpg -> -O.jpg) a partir de og:image .webp do ML', () => {
    const candidates = buildHighResMlImageCandidates(
      'https://http2.mlstatic.com/D_NQ_NP_979625-MLB115382118167_072026-P.webp',
    );
    expect(candidates[0]).toBe(
      'https://http2.mlstatic.com/D_NQ_NP_979625-MLB115382118167_072026-F.jpg',
    );
    expect(candidates[1]).toBe(
      'https://http2.mlstatic.com/D_NQ_NP_979625-MLB115382118167_072026-O.jpg',
    );
  });

  it('detecta divergência absurda entre preço da mensagem e anúncio ML (ex: Ryzen R$ 694 vs Bike R$ 6.940)', () => {
    expect(
      detectPriceMismatch(694, 6940, 'Bicicleta Elétrica V9 Max'),
    ).toContain('Divergência');

    // Desconto real com cupom (Ryzen R$ 694 vs ML R$ 1.102) passa normalmente
    expect(
      detectPriceMismatch(694, 1102, 'Processador AMD Ryzen 7 5700X'),
    ).toBeNull();

    // Produto barato com desconto real alto (R$ 55 vs R$ 279) passa normalmente
    expect(
      detectPriceMismatch(55, 279, 'Jogo de Banho Karsten'),
    ).toBeNull();
  });
});
