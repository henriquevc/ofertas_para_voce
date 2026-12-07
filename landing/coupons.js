(function () {
  'use strict';

  const cfg = window.OFERTAS_CONFIG || {};
  const form = document.getElementById('coupon-form');
  const input = document.getElementById('ml-url-input');
  const submitBtn = document.getElementById('coupon-submit');
  const feedbackEl = document.getElementById('coupon-feedback');
  const liveBox = document.getElementById('coupon-live-box');
  const liveStatusText = document.getElementById('live-status-text');
  const liveCounter = document.getElementById('live-counter');
  const liveProgressBar = document.getElementById('live-progress-bar');
  const liveLog = document.getElementById('live-log');
  const resultSection = document.getElementById('coupon-result');
  const resultTitle = document.getElementById('result-title');
  const resultPrice = document.getElementById('result-price');
  const resultLink = document.getElementById('result-product-link');
  const couponsList = document.getElementById('coupons-list');
  const couponsCount = document.getElementById('coupons-count');

  if (!form || !input || !couponsList) return;

  let activeSource = null;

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
    ];
  }

  function appendLogItem(result) {
    const li = document.createElement('li');
    li.className = 'live-log-item ' + (result.applied ? 'is-success' : 'is-fail');

    const icon = document.createElement('span');
    icon.className = 'live-log-mark';
    icon.textContent = result.applied ? '✓' : '✗';

    const text = document.createElement('span');
    text.innerHTML =
      '<strong>' +
      result.code +
      '</strong> — ' +
      (result.message || (result.applied ? 'Funcionou!' : 'Sem efeito'));

    li.appendChild(icon);
    li.appendChild(text);
    liveLog.appendChild(li);
  }

  function renderCouponCards(coupons, targetUrl) {
    couponsList.innerHTML = '';
    const list = coupons && coupons.length > 0 ? coupons : getFallbackCoupons();
    couponsCount.textContent = list.length + (list.length === 1 ? ' cupom' : ' cupons');

    list.forEach(function (item) {
      const card = document.createElement('article');
      card.className = 'coupon-card' + (item.applied ? ' is-winner' : '');

      const codeEl = document.createElement('code');
      codeEl.className = 'coupon-code';
      codeEl.textContent = item.code;

      const descEl = document.createElement('p');
      descEl.className = 'coupon-desc';
      descEl.textContent =
        item.message ||
        item.label ||
        (item.sampleTitle ? 'Visto recentemente em: ' + item.sampleTitle : 'Cupom ativo no Mercado Livre');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'btn btn-sm btn-block ' + (item.applied ? 'btn-whatsapp' : 'btn-accent');
      btn.textContent = item.applied ? 'Copiar Cupom Vencedor e Comprar' : 'Copiar e Abrir';

      btn.addEventListener('click', function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(item.code).catch(function () {});
        }
        const original = btn.textContent;
        btn.textContent = 'Cupom copiado! Abrindo...';
        setTimeout(function () {
          btn.textContent = original;
        }, 2500);

        if (typeof window.gtag === 'function') {
          window.gtag('event', 'ml_coupon_copy_click', {
            coupon_code: item.code,
            applied: Boolean(item.applied),
          });
        }
        if (typeof window.fbq === 'function') {
          window.fbq('trackCustom', 'MlCouponCopy', {
            coupon_code: item.code,
            applied: Boolean(item.applied),
          });
        }

        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      });

      card.appendChild(codeEl);
      card.appendChild(descEl);
      card.appendChild(btn);
      couponsList.appendChild(card);
    });
  }

  function resetButton() {
    submitBtn.disabled = false;
    submitBtn.querySelector('span').textContent = 'Testar Cupons Agora';
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    const rawUrl = input.value.trim();

    if (!rawUrl || !/(mercadolivre\.com|mercadolibre\.com|meli\.la)/i.test(rawUrl)) {
      setFeedback('Cole um link válido do Mercado Livre (ex: mercadolivre.com.br/...).', true);
      input.focus();
      return;
    }

    if (activeSource) {
      activeSource.close();
      activeSource = null;
    }

    submitBtn.disabled = true;
    submitBtn.querySelector('span').textContent = 'Testando...';
    liveLog.innerHTML = '';
    liveProgressBar.style.width = '0%';
    liveCounter.textContent = '0/0';
    resultSection.hidden = true;

    // Fallback estático quando couponApiUrl ainda não foi configurado em config.js
    if (!cfg.couponApiUrl) {
      liveBox.hidden = true;
      setFeedback(
        'API de teste automático não configurada em config.js — exibindo cupons ativos para teste manual.',
        false,
      );
      resultTitle.textContent = 'Produto do Mercado Livre';
      resultPrice.textContent = '';
      resultLink.setAttribute('href', rawUrl);
      renderCouponCards(getFallbackCoupons(), rawUrl);
      resultSection.hidden = false;
      resetButton();
      return;
    }

    liveBox.hidden = false;
    liveStatusText.textContent = 'Conectando ao testador automático...';
    setFeedback('', false);

    let affiliateUrl = rawUrl;
    const extraCodes = getFallbackCoupons()
      .map(function (c) {
        return c.code;
      })
      .join(',');

    const baseApi = cfg.couponApiUrl.replace(/\/+$/, '');
    const sseUrl =
      baseApi +
      '/test?url=' +
      encodeURIComponent(rawUrl) +
      (extraCodes ? '&extra=' + encodeURIComponent(extraCodes) : '');

    const es = new EventSource(sseUrl);
    activeSource = es;

    es.addEventListener('queued', function (e) {
      const data = JSON.parse(e.data);
      liveStatusText.textContent =
        'Aguardando na fila (posição ' + data.position + ')...';
    });

    es.addEventListener('stage', function (e) {
      const data = JSON.parse(e.data);
      liveStatusText.textContent = data.message || 'Processando...';
    });

    es.addEventListener('product', function (e) {
      const data = JSON.parse(e.data);
      affiliateUrl = data.affiliateUrl || rawUrl;
      resultTitle.textContent = data.title || 'Produto do Mercado Livre';
      resultPrice.textContent = data.price
        ? 'Preço identificado: ' + formatBRL(data.price)
        : '';
      resultLink.setAttribute('href', affiliateUrl);
      resultSection.hidden = false;
    });

    es.addEventListener('testing', function (e) {
      const data = JSON.parse(e.data);
      liveStatusText.textContent = 'Testando cupom ' + data.code + '...';
      liveCounter.textContent = data.index + '/' + data.total;
      const pct = Math.round(((data.index - 0.5) / data.total) * 100);
      liveProgressBar.style.width = pct + '%';
    });

    es.addEventListener('coupon_result', function (e) {
      const data = JSON.parse(e.data);
      appendLogItem(data.result);
      liveCounter.textContent = data.index + '/' + data.total;
      const pct = Math.round((data.index / data.total) * 100);
      liveProgressBar.style.width = pct + '%';
    });

    es.addEventListener('done', function (e) {
      const data = JSON.parse(e.data);
      const summary = data.summary || {};
      const winners = (summary.results || []).filter(function (r) {
        return r.applied;
      });

      liveProgressBar.style.width = '100%';
      if (summary.bestCoupon) {
        liveStatusText.textContent =
          'Cupom encontrado: ' +
          summary.bestCoupon.code +
          ' (' +
          summary.bestCoupon.message +
          ')';
        setFeedback('Encontramos cupom válido para este produto!', false);
      } else {
        liveStatusText.textContent =
          'Teste concluído — nenhum cupom funcionou neste produto agora.';
        setFeedback(
          'Nenhum cupom ativo aplicou neste item no momento. Entre no grupo para receber os próximos cupons relâmpago!',
          false,
        );
      }

      renderCouponCards(winners.length > 0 ? winners : summary.results || [], affiliateUrl);
      resultSection.hidden = false;
      es.close();
      activeSource = null;
      resetButton();
    });

    es.addEventListener('error', function (e) {
      let msg = 'Não foi possível concluir o teste automático agora.';
      if (e && e.data) {
        try {
          const parsed = JSON.parse(e.data);
          if (parsed.message) msg = parsed.message;
        } catch (_err) {}
      }
      liveStatusText.textContent = msg;
      setFeedback(msg, true);
      es.close();
      activeSource = null;
      resetButton();
    });
  });
})();
