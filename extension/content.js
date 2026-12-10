(function () {
  'use strict';

  if (document.getElementById('opv-coupon-widget')) return;

  const CFG = globalThis.OFERTAS_EXT_CONFIG || {
    groupName: 'Ofertas pra você',
    whatsappGroupUrl: 'https://chat.whatsapp.com/EZ1b05PhDdqDmyfOeUOJaP',
    fallbackCoupons: [],
  };

  let coupons = [];
  let isRunning = false;
  let cancelRequested = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function formatBRL(val) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return '';
    return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  /**
   * Lê valores monetários no formato Andes do Mercado Livre
   * (onde fração e centavos ficam em spans separados).
   */
  function parseMoneyFromElement(el) {
    if (!el) return null;
    const andesNodes = el.querySelectorAll('.andes-money-amount');
    if (andesNodes.length > 0) {
      const target = andesNodes[andesNodes.length - 1];
      const fracEl = target.querySelector('.andes-money-amount__fraction');
      if (fracEl) {
        const frac = (fracEl.textContent || '').replace(/[^\d]/g, '');
        const centsEl = target.querySelector('.andes-money-amount__cents');
        const cents = centsEl
          ? (centsEl.textContent || '').replace(/[^\d]/g, '').padEnd(2, '0').slice(0, 2)
          : '00';
        const num = Number(frac + '.' + cents);
        if (Number.isFinite(num) && num > 0) return num;
      }
    }

    const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ');
    const matches = Array.from(txt.matchAll(/R\$\s*([\d.]+)(?:,(\d{2}))?/g));
    if (matches.length === 0) return null;
    const last = matches[matches.length - 1];
    const normalized = last[1].replace(/\./g, '') + '.' + (last[2] || '00');
    const num = Number(normalized);
    return Number.isFinite(num) ? num : null;
  }

  function readCartTotal() {
    const prioritySelectors = [
      '[data-testid="summary-total"]',
      '.summary-row--total',
      '[class*="summary"] [class*="total"]',
      'aside',
      '[class*="summary"]',
    ];

    for (const sel of prioritySelectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (node.closest('#opv-coupon-widget')) continue;
        const val = parseMoneyFromElement(node);
        if (val !== null && val > 0) return val;
      }
    }
    return null;
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none'
    );
  }

  function findCouponModal() {
    const dialogs = document.querySelectorAll(
      '[role="dialog"], .andes-modal, .andes-modal__content, [class*="coupon-modal"]',
    );
    for (const d of dialogs) {
      if (d.closest('#opv-coupon-widget')) continue;
      if (isVisible(d)) return d;
    }
    return null;
  }

  function findCouponInput(root) {
    const scope = root || document;
    const inputs = scope.querySelectorAll('input');
    for (const inp of inputs) {
      if (inp.closest('#opv-coupon-widget')) continue;
      if (!isVisible(inp)) continue;
      const meta = [
        inp.placeholder || '',
        inp.name || '',
        inp.id || '',
        inp.getAttribute('aria-label') || '',
      ]
        .join(' ')
        .toLowerCase();
      if (/cupom|c[oó]digo|coupon|desconto/.test(meta)) {
        return inp;
      }
    }
    return null;
  }

  function findOpenCouponTrigger() {
    const candidates = document.querySelectorAll('button, a, [role="button"]');
    for (const el of candidates) {
      if (el.closest('#opv-coupon-widget')) continue;
      if (!isVisible(el)) continue;
      const txt = (el.innerText || el.textContent || '').trim();
      if (/inserir c[oó]digo do cupom|inserir cupom|tenho um cupom|^cupons$/i.test(txt)) {
        return el;
      }
    }
    return null;
  }

  async function ensureCouponModalOpen() {
    let modal = findCouponModal();
    let input = findCouponInput(modal || document);
    if (input) return { modal: modal || input.closest('form') || document, input };

    const trigger = findOpenCouponTrigger();
    if (!trigger) return null;

    trigger.click();
    for (let attempt = 0; attempt < 25; attempt += 1) {
      await sleep(200);
      modal = findCouponModal();
      input = findCouponInput(modal || document);
      if (input) {
        return { modal: modal || input.closest('form') || document, input };
      }
    }
    return null;
  }

  function setNativeInputValue(input, value) {
    input.focus();
    const proto = Object.getPrototypeOf(input);
    const descriptor =
      Object.getOwnPropertyDescriptor(proto, 'value') ||
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
  }

  function findApplyButton(container) {
    const scope = container || document;
    const buttons = scope.querySelectorAll('button, [role="button"]');
    for (const btn of buttons) {
      if (btn.closest('#opv-coupon-widget')) continue;
      if (!isVisible(btn)) continue;
      const txt = (btn.innerText || btn.textContent || '').trim();
      if (/^(inserir|aplicar|adicionar|validar)$/i.test(txt)) {
        return btn;
      }
    }
    return null;
  }

  function readModalFeedback(modal) {
    if (!modal || !isVisible(modal)) return '';
    const errNode = modal.querySelector(
      '.andes-form-control__message, [role="alert"], [class*="error"], [class*="helper"]',
    );
    if (errNode && isVisible(errNode)) {
      const txt = (errNode.innerText || errNode.textContent || '').trim();
      if (txt) return txt;
    }

    const lines = (modal.innerText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    const relevant = lines.find((l) =>
      /n[aã]o|inv[aá]lido|expirado|esgotado|m[ií]nimo|eleg[ií]vel|atingiu|aplicado|dispon[ií]vel|usado/i.test(
        l,
      ),
    );
    return relevant || '';
  }

  async function waitForApplyResolution(modal) {
    await sleep(600);
    for (let i = 0; i < 20; i += 1) {
      const spinner =
        modal &&
        modal.querySelector(
          '.andes-progress-indicator-indeterminate, [role="progressbar"], [class*="spinner"], [class*="loading"]',
        );
      const stillLoading = spinner && isVisible(spinner);
      if (!stillLoading && i >= 3) {
        break;
      }
      await sleep(220);
    }
    await sleep(450);
  }

  async function testSingleCoupon(code, baselineTotal) {
    const opened = await ensureCouponModalOpen();
    if (!opened) {
      return {
        code,
        applied: false,
        discountAmount: null,
        message: 'Não encontrei o campo de cupom nesta página.',
        fatal: true,
      };
    }

    const { modal, input } = opened;
    setNativeInputValue(input, '');
    await sleep(120);
    setNativeInputValue(input, code);
    await sleep(220);

    const applyBtn = findApplyButton(modal);
    if (!applyBtn) {
      return {
        code,
        applied: false,
        discountAmount: null,
        message: 'Botão "Inserir" não encontrado.',
      };
    }

    if (applyBtn.disabled) {
      return {
        code,
        applied: false,
        discountAmount: null,
        message: 'Código ignorado pelo campo',
      };
    }

    applyBtn.click();
    await waitForApplyResolution(modal);

    const modalStillOpen = findCouponModal();
    const feedback = readModalFeedback(modalStillOpen);
    const newTotal = readCartTotal();

    const totalDropped =
      baselineTotal !== null && newTotal !== null && newTotal < baselineTotal - 0.01;

    const looksNegative =
      /n[aã]o|inv[aá]lido|expirado|esgotado|m[ií]nimo|eleg[ií]vel|atingiu|usado|indispon[ií]vel|você não tem/i.test(
        feedback,
      );

    const looksPositive =
      /aplicado|desconto|adicionado|economiz/i.test(feedback) && !looksNegative;

    const applied = totalDropped || (!modalStillOpen && !looksNegative && looksPositive) || looksPositive;
    const discountAmount =
      totalDropped && baselineTotal !== null && newTotal !== null
        ? Number((baselineTotal - newTotal).toFixed(2))
        : null;

    let message = 'Sem efeito';
    if (applied) {
      message = discountAmount
        ? 'Economizou ' + formatBRL(discountAmount)
        : 'Cupom aplicado!';
    } else if (feedback && !/você não tem cupons disponíveis/i.test(feedback)) {
      message = feedback.slice(0, 75);
    }

    return {
      code,
      applied,
      discountAmount,
      finalTotal: newTotal,
      message,
    };
  }

  // =========================================================================
  // Construção do Widget Flutuante (Identidade Roxo Profundo + Laranja)
  // =========================================================================
  const widget = document.createElement('aside');
  widget.id = 'opv-coupon-widget';
  widget.innerHTML = `
    <div class="opv-header">
      <div class="opv-brand">
        <span class="opv-brand-badge">%</span>
        <div>
          <div class="opv-brand-title">${CFG.groupName}</div>
          <div class="opv-brand-sub">Testador de Cupons Mercado Livre</div>
        </div>
      </div>
      <button type="button" class="opv-icon-btn" id="opv-toggle-btn" title="Minimizar">—</button>
    </div>
    <div class="opv-body">
      <div class="opv-summary-line">
        <span id="opv-coupon-count-label">Carregando cupons...</span>
        <strong id="opv-cart-total-label"></strong>
      </div>

      <div class="opv-btn-row">
        <button type="button" class="opv-btn-primary" id="opv-start-btn">
          Testar e aplicar melhor cupom
        </button>
        <button type="button" class="opv-btn-stop" id="opv-stop-btn" hidden>
          Parar
        </button>
      </div>

      <div class="opv-progress-wrap" id="opv-progress-wrap" hidden>
        <div class="opv-progress-track">
          <div class="opv-progress-fill" id="opv-progress-fill"></div>
        </div>
        <div class="opv-status-text" id="opv-status-text"></div>
      </div>

      <div class="opv-winner-banner" id="opv-winner-banner" hidden></div>

      <ul class="opv-log" id="opv-log" hidden></ul>

      <div class="opv-footer">
        <a
          class="opv-wa-link"
          href="${CFG.whatsappGroupUrl}"
          target="_blank"
          rel="noopener noreferrer"
        >
          Receber cupons no WhatsApp →
        </a>
        <button type="button" class="opv-refresh-btn" id="opv-refresh-btn">
          Atualizar lista
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(widget);

  const toggleBtn = document.getElementById('opv-toggle-btn');
  const countLabel = document.getElementById('opv-coupon-count-label');
  const totalLabel = document.getElementById('opv-cart-total-label');
  const startBtn = document.getElementById('opv-start-btn');
  const stopBtn = document.getElementById('opv-stop-btn');
  const progressWrap = document.getElementById('opv-progress-wrap');
  const progressFill = document.getElementById('opv-progress-fill');
  const statusText = document.getElementById('opv-status-text');
  const winnerBanner = document.getElementById('opv-winner-banner');
  const logEl = document.getElementById('opv-log');
  const refreshBtn = document.getElementById('opv-refresh-btn');

  toggleBtn.addEventListener('click', () => {
    const minimized = widget.classList.toggle('opv-minimized');
    toggleBtn.textContent = minimized ? '+' : '—';
  });

  function updateCartTotalBadge() {
    const total = readCartTotal();
    totalLabel.textContent = total !== null ? 'Total: ' + formatBRL(total) : '';
  }

  function loadCoupons(forceRefresh) {
    countLabel.textContent = 'Sincronizando cupons...';
    chrome.runtime.sendMessage(
      { type: 'GET_COUPONS', forceRefresh: Boolean(forceRefresh) },
      (res) => {
        if (chrome.runtime.lastError || !res || !Array.isArray(res.coupons)) {
          coupons = CFG.fallbackCoupons || [];
          countLabel.textContent = coupons.length + ' cupons prontos (offline)';
          return;
        }
        coupons = res.coupons;
        countLabel.textContent =
          coupons.length +
          (res.apiConnected ? ' cupons ao vivo do grupo' : ' cupons prontos');
      },
    );
  }

  function appendLog(result) {
    logEl.hidden = false;
    const li = document.createElement('li');
    li.className = 'opv-log-item ' + (result.applied ? 'opv-ok' : 'opv-fail');
    const mark = result.applied ? '✓' : '✗';
    li.innerHTML =
      '<span>' +
      mark +
      '</span><span><strong>' +
      result.code +
      '</strong> (' +
      result.message +
      ')</span>';
    logEl.appendChild(li);
    logEl.scrollTop = logEl.scrollHeight;
  }

  stopBtn.addEventListener('click', () => {
    cancelRequested = true;
    statusText.textContent = 'Interrompendo após o cupom atual...';
  });

  refreshBtn.addEventListener('click', () => {
    loadCoupons(true);
    updateCartTotalBadge();
  });

  startBtn.addEventListener('click', async () => {
    if (isRunning) return;
    if (!coupons.length) {
      loadCoupons(true);
      return;
    }

    isRunning = true;
    cancelRequested = false;
    startBtn.disabled = true;
    startBtn.textContent = 'Testando cupons...';
    stopBtn.hidden = false;
    progressWrap.hidden = false;
    winnerBanner.hidden = true;
    logEl.innerHTML = '';
    logEl.hidden = false;

    const baselineTotal = readCartTotal();
    updateCartTotalBadge();

    let bestResult = null;
    const totalCount = coupons.length;

    for (let i = 0; i < totalCount; i += 1) {
      if (cancelRequested) break;

      const item = coupons[i];
      const pct = Math.round(((i + 0.5) / totalCount) * 100);
      progressFill.style.width = pct + '%';
      statusText.textContent =
        'Testando ' + (i + 1) + ' de ' + totalCount + ': ' + item.code + '...';

      const res = await testSingleCoupon(item.code, baselineTotal);
      appendLog(res);

      if (res.fatal) {
        statusText.textContent = res.message;
        break;
      }

      if (res.applied) {
        if (
          !bestResult ||
          (res.discountAmount ?? 0) > (bestResult.discountAmount ?? 0)
        ) {
          bestResult = res;
        }
      }

      progressFill.style.width = Math.round(((i + 1) / totalCount) * 100) + '%';
      await sleep(350);
    }

    // Se encontramos um cupom vencedor, garante que ele fique aplicado no final
    if (bestResult && !cancelRequested) {
      statusText.textContent = 'Aplicando melhor cupom: ' + bestResult.code + '...';
      await testSingleCoupon(bestResult.code, baselineTotal);
      winnerBanner.hidden = false;
      winnerBanner.textContent =
        'Melhor cupom aplicado: ' +
        bestResult.code +
        (bestResult.discountAmount
          ? ' (-' + formatBRL(bestResult.discountAmount) + ')'
          : '');
      statusText.textContent = 'Concluído! Melhor desconto aplicado.';
    } else if (cancelRequested) {
      statusText.textContent = 'Teste interrompido pelo usuário.';
    } else {
      statusText.textContent =
        'Teste concluído — nenhum cupom funcionou neste carrinho agora.';
    }

    updateCartTotalBadge();
    isRunning = false;
    startBtn.disabled = false;
    startBtn.textContent = 'Testar cupons novamente';
    stopBtn.hidden = true;
  });

  updateCartTotalBadge();
  setInterval(updateCartTotalBadge, 3000);
  loadCoupons(false);
})();
