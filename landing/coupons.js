(function () {
  'use strict';

  const cfg = window.OFERTAS_CONFIG || {};
  const form = document.getElementById('coupon-form');
  const input = document.getElementById('ml-url-input');
  const submitBtn = document.getElementById('coupon-submit');
  const feedbackEl = document.getElementById('coupon-feedback');
  const productCard = document.getElementById('result-product-card');
  const resultTitle = document.getElementById('result-title');
  const resultPrice = document.getElementById('result-price');
  const resultLink = document.getElementById('result-product-link');
  const couponsList = document.getElementById('coupons-list');
  const couponsCount = document.getElementById('coupons-count');
  const extDownloadBtn = document.getElementById('ext-download-btn');

  if (!form || !input || !couponsList) return;

  let currentTargetUrl = 'https://www.mercadolivre.com.br/';
  let currentCoupons = [];

  if (extDownloadBtn && cfg.chromeExtensionUrl && cfg.chromeExtensionUrl !== '#instalar-extensao') {
    extDownloadBtn.setAttribute('href', cfg.chromeExtensionUrl);
    extDownloadBtn.setAttribute('target', '_blank');
    extDownloadBtn.setAttribute('rel', 'noopener noreferrer');
  } else if (extDownloadBtn) {
    extDownloadBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      setFeedback(
        'Para instalar agora no seu Chrome: abra chrome://extensions, ative "Modo do desenvolvedor" e clique em "Carregar sem compactação" selecionando a pasta extension/.',
        false,
      );
      feedbackEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  function setFeedback(text, isError) {
    feedbackEl.textContent = text || '';
    feedbackEl.classList.toggle('is-error', Boolean(isError));
  }

  function formatBRL(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '';
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function getFallbackCoupons() {
    if (Array.isArray(cfg.fallbackMlCoupons) && cfg.fallbackMlCoupons.length > 0) {
      return cfg.fallbackMlCoupons;
    }
    return [
      { code: 'MELI10', label: '10% OFF em produtos selecionados' },
      { code: 'QUERO15', label: 'R$ 15 OFF acima de R$ 149' },
      { code: 'DESCONTO20', label: 'R$ 20 OFF em categorias selecionadas' },
      { code: 'FRETEGRATIS', label: 'Frete grátis em compras elegíveis' },
    ];
  }

  function isValidCouponCode(code) {
    return /^[A-Z0-9_-]{3,28}$/.test(code) && /[A-Z]/.test(code);
  }

  function mergeCoupons(apiCoupons) {
    const map = new Map();
    const hasApiCoupons = Array.isArray(apiCoupons) && apiCoupons.length > 0;
    const all = hasApiCoupons ? apiCoupons : getFallbackCoupons();
    all.forEach(function (item) {
      if (!item || !item.code) return;
      const code = String(item.code).trim().toUpperCase();
      if (!isValidCouponCode(code) || map.has(code)) return;
      map.set(code, Object.assign({}, item, { code: code }));
    });
    return Array.from(map.values());
  }

  function renderCoupons(coupons, targetUrl) {
    currentCoupons = coupons;
    couponsList.innerHTML = '';
    const list = coupons && coupons.length > 0 ? coupons : getFallbackCoupons();
    couponsCount.textContent = list.length + (list.length === 1 ? ' cupom' : ' cupons');

    list.forEach(function (item) {
      const card = document.createElement('article');
      card.className = 'coupon-card';

      const codeEl = document.createElement('code');
      codeEl.className = 'coupon-code';
      codeEl.textContent = item.code;

      const descEl = document.createElement('p');
      descEl.className = 'coupon-desc';
      descEl.textContent =
        item.label ||
        (item.sampleTitle
          ? 'Capturado recentemente em: ' + item.sampleTitle
          : 'Cupom ativo no Mercado Livre');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-accent btn-sm btn-block';
      btn.textContent = 'Copiar e Abrir no ML';

      btn.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(item.code).catch(function () {});
        }
        btn.textContent = 'Copiado! Abrindo ML...';
        setTimeout(function () {
          btn.textContent = 'Copiar e Abrir no ML';
        }, 2500);

        if (typeof window.gtag === 'function') {
          window.gtag('event', 'ml_coupon_copy_click', { coupon_code: item.code });
        }
        if (typeof window.fbq === 'function') {
          window.fbq('trackCustom', 'MlCouponCopy', { coupon_code: item.code });
        }

        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      });

      card.appendChild(codeEl);
      card.appendChild(descEl);
      card.appendChild(btn);
      couponsList.appendChild(card);
    });
  }

  // Carrega cupons reais do backend assim que a página abre
  async function loadInitialCoupons() {
    if (!cfg.couponApiUrl) {
      renderCoupons(getFallbackCoupons(), currentTargetUrl);
      return;
    }

    try {
      const res = await fetch(cfg.couponApiUrl, { method: 'GET' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const merged = mergeCoupons(data.coupons);
      renderCoupons(merged, currentTargetUrl);
    } catch (_err) {
      renderCoupons(getFallbackCoupons(), currentTargetUrl);
    }
  }

  loadInitialCoupons();

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    const rawUrl = input.value.trim();

    if (!rawUrl || !/(mercadolivre\.com|mercadolibre\.com|meli\.la)/i.test(rawUrl)) {
      setFeedback('Cole um link válido do Mercado Livre (ex: mercadolivre.com.br/... ou meli.la/...).', true);
      input.focus();
      return;
    }

    setFeedback('Gerando seu link oficial e atualizando cupons...', false);
    submitBtn.disabled = true;
    submitBtn.querySelector('span').textContent = 'Gerando...';

    let targetUrl = rawUrl;
    let title = 'Produto do Mercado Livre';
    let priceText = '';
    let coupons = currentCoupons.length > 0 ? currentCoupons : getFallbackCoupons();

    try {
      if (cfg.couponApiUrl) {
        const response = await fetch(cfg.couponApiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: rawUrl }),
        });

        const data = await response.json();
        if (Array.isArray(data.coupons) && data.coupons.length > 0) {
          coupons = mergeCoupons(data.coupons);
        }

        if (response.ok && data.product && data.product.affiliateUrl) {
          targetUrl = data.product.affiliateUrl;
          title = data.product.title || title;
          if (data.product.price) {
            priceText = 'Preço identificado: ' + formatBRL(data.product.price);
          }
          setFeedback(
            'Link oficial gerado! Clique em qualquer cupom abaixo para copiar e aplicar no carrinho.',
            false,
          );
        } else {
          setFeedback(
            data.error || 'Link pronto! Clique em qualquer cupom abaixo para copiar e testar no carrinho.',
            false,
          );
        }
      } else {
        setFeedback(
          'Cupons prontos! Clique em "Copiar e Abrir no ML" para testar no pagamento.',
          false,
        );
      }
    } catch (_err) {
      setFeedback(
        'Cupons prontos! Clique em "Copiar e Abrir no ML" para testar no pagamento.',
        false,
      );
    } finally {
      submitBtn.disabled = false;
      submitBtn.querySelector('span').textContent = 'Buscar Cupons';
    }

    currentTargetUrl = targetUrl;
    resultTitle.textContent = title;
    resultPrice.textContent = priceText;
    resultLink.setAttribute('href', targetUrl);
    productCard.hidden = false;
    renderCoupons(coupons, targetUrl);
    productCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
})();
