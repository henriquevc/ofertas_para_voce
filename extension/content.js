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
    const andesNodes = Array.from(el.querySelectorAll('.andes-money-amount')).filter(
      (n) => !n.closest('s, del, .andes-money-amount--previous'),
    );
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

  function findSummaryContainer() {
    const known = document.querySelector('[class*="summary"], aside');
    if (known && !known.closest('#opv-coupon-widget')) return known;

    const headings = document.querySelectorAll('h1, h2, h3, h4, span, div');
    for (const el of headings) {
      if (el.closest('#opv-coupon-widget')) continue;
      const txt = (el.innerText || '').trim();
      if (/^resumo da compra$/i.test(txt)) {
        return el.closest('section, aside, article, div')?.parentElement || el.parentElement;
      }
    }
    return null;
  }

  function readCartTotal() {
    const prioritySelectors = [
      '[data-testid="summary-total"]',
      '.summary-row--total',
      '[class*="summary"] [class*="total"]',
    ];

    for (const sel of prioritySelectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (node.closest('#opv-coupon-widget')) continue;
        const val = parseMoneyFromElement(node);
        if (val !== null && val > 0) return val;
      }
    }

    // Busca a linha específica de "Total" dentro do Resumo da compra (ignora "Você economizou")
    const summary = findSummaryContainer();
    if (summary) {
      const rows = summary.querySelectorAll('div, li, tr, p');
      for (const row of rows) {
        if (row.closest('#opv-coupon-widget')) continue;
        const txt = (row.innerText || '').trim();
        if (
          /^total\b/i.test(txt) &&
          txt.length < 90 &&
          !/economizou/i.test(txt) &&
          /R\$/i.test(txt)
        ) {
          const val = parseMoneyFromElement(row);
          if (val !== null && val > 0) return val;
        }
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

  function isInsideNavChrome(el) {
    if (!el) return true;
    return Boolean(
      el.closest('#opv-coupon-widget, header, nav, footer, .nav-header, .nav-menu, .nav-bounds'),
    );
  }

  /**
   * Varre o DOM principal, Shadow Roots abertos e iframes same-origin.
   */
  function queryAllDeep(root, selector, acc = []) {
    if (!root || !root.querySelectorAll) return acc;
    let list;
    try {
      list = root.querySelectorAll(selector);
    } catch {
      return acc;
    }
    for (const el of list) {
      acc.push(el);
    }

    const allNodes = root.querySelectorAll('*');
    for (const el of allNodes) {
      if (el.id === 'opv-coupon-widget') continue;
      if (el.shadowRoot) {
        queryAllDeep(el.shadowRoot, selector, acc);
      }
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            queryAllDeep(el.contentDocument, selector, acc);
          }
        } catch {
          // iframe cross-origin — tratado via postMessage (coupon-frame.js)
        }
      }
    }
    return acc;
  }

  function findCouponModal() {
    const dialogs = queryAllDeep(
      document,
      '[role="dialog"], .andes-modal, .andes-modal__content, [class*="modal"], [class*="coupon"]',
    );
    for (const d of dialogs) {
      if (isInsideNavChrome(d)) continue;
      if (!isVisible(d)) continue;
      const txt = (d.innerText || '').trim();
      if (/inserir c[oó]digo do cupom|insira seu c[oó]digo|cupons/i.test(txt)) {
        return d;
      }
    }
    return null;
  }

  function findApplyButton(container) {
    const scope = container || document;
    const buttons = queryAllDeep(scope, 'button, [role="button"]');
    for (const btn of buttons) {
      if (isInsideNavChrome(btn)) continue;
      if (!isVisible(btn)) continue;
      const txt = (btn.innerText || btn.textContent || '').trim();
      if (/^(inserir|aplicar|adicionar|validar)$/i.test(txt)) {
        return btn;
      }
    }
    return null;
  }

  function findCouponInput(root) {
    const scope = root || document;

    // 1. Estratégia mais confiável: ancora pelo botão "Inserir" visível e pega o input ao lado
    const applyBtn = findApplyButton(scope);
    if (applyBtn) {
      let parent = applyBtn.parentElement;
      for (let depth = 0; depth < 6 && parent; depth += 1) {
        const nearbyInputs = queryAllDeep(
          parent,
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
        ).filter((inp) => !isInsideNavChrome(inp) && isVisible(inp));
        if (nearbyInputs.length > 0) {
          return nearbyInputs[0];
        }
        parent = parent.parentElement;
      }
    }

    // 2. Fallback por placeholder / name / id / aria-label / label associado
    const inputs = queryAllDeep(
      scope,
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
    );
    for (const inp of inputs) {
      if (isInsideNavChrome(inp)) continue;
      if (!isVisible(inp)) continue;
      const doc = inp.ownerDocument || document;
      const labelEl = inp.id ? doc.querySelector(`label[for="${CSS.escape(inp.id)}"]`) : null;
      const parentText = inp.closest('.andes-form-control, form')?.innerText || '';
      const meta = [
        inp.placeholder || '',
        inp.name || '',
        inp.id || '',
        inp.getAttribute('aria-label') || '',
        labelEl ? labelEl.innerText : '',
        parentText.slice(0, 120),
      ]
        .join(' ')
        .toLowerCase();
      if (/insira seu c[oó]digo|cupom|c[oó]digo|coupon|desconto/.test(meta)) {
        return inp;
      }
    }

    return null;
  }

  function pingCrossOriginCouponFrame(timeoutMs = 500) {
    return new Promise((resolve) => {
      const frames = Array.from(document.querySelectorAll('iframe'));
      if (frames.length === 0) {
        resolve(null);
        return;
      }
      const requestId = 'ping_' + Math.random().toString(36).slice(2);
      let settled = false;

      const onMessage = (event) => {
        if (
          event.data &&
          event.data.type === 'OPV_PONG_COUPON_FRAME' &&
          event.data.requestId === requestId
        ) {
          settled = true;
          window.removeEventListener('message', onMessage);
          resolve(event.source);
        }
      };

      window.addEventListener('message', onMessage);
      for (const frame of frames) {
        try {
          frame.contentWindow?.postMessage(
            { type: 'OPV_PING_COUPON_FRAME', requestId },
            '*',
          );
        } catch {
          // ignora
        }
      }

      setTimeout(() => {
        if (!settled) {
          window.removeEventListener('message', onMessage);
          resolve(null);
        }
      }, timeoutMs);
    });
  }

  function applyCouponInRemoteFrame(frameWindow, code, timeoutMs = 10000) {
    return new Promise((resolve) => {
      const requestId = 'apply_' + Math.random().toString(36).slice(2);
      let settled = false;

      const onMessage = (event) => {
        if (
          event.data &&
          event.data.type === 'OPV_APPLY_COUPON_RESULT' &&
          event.data.requestId === requestId
        ) {
          settled = true;
          window.removeEventListener('message', onMessage);
          resolve(event.data);
        }
      };

      window.addEventListener('message', onMessage);
      frameWindow.postMessage(
        { type: 'OPV_APPLY_COUPON_IN_FRAME', requestId, code },
        '*',
      );

      setTimeout(() => {
        if (!settled) {
          window.removeEventListener('message', onMessage);
          resolve({ found: true, clicked: false, feedback: 'Tempo esgotado no modal' });
        }
      }, timeoutMs);
    });
  }

  function isNavigationalCouponLink(el) {
    if (!el || el.tagName !== 'A') return false;
    const href = (el.getAttribute('href') || '').trim();
    if (!href || href === '#' || href.startsWith('javascript:')) return false;
    return /^https?:\/\/|^\//i.test(href);
  }

  function findOpenCouponTrigger() {
    const exactPattern =
      /inserir c[oó]digo do cupom|inserir cupom|tenho um cupom|usar cupom|adicionar cupom|^cupons\s*\(|^cupons$/i;

    const searchScopes = [
      findSummaryContainer(),
      document.querySelector('[class*="summary"], aside, main'),
      document.body,
    ].filter(Boolean);

    for (const scope of searchScopes) {
      const candidates = scope.querySelectorAll('button, a, [role="button"], span');
      for (const el of candidates) {
        if (isInsideNavChrome(el)) continue;
        if (!isVisible(el)) continue;
        if (isNavigationalCouponLink(el)) continue;

        const txt = (el.innerText || el.textContent || '').trim();
        if (txt.length > 60) continue;

        if (exactPattern.test(txt)) {
          const clickable = el.closest('button, [role="button"], a') || el;
          if (!isNavigationalCouponLink(clickable)) {
            return clickable;
          }
        }
      }
    }

    return null;
  }

  async function ensureCouponModalOpen() {
    let modal = findCouponModal();
    let input = findCouponInput(modal || document);
    if (input) {
      return {
        mode: 'local',
        modal: modal || input.closest('form, [role="dialog"], div') || document,
        input,
      };
    }

    let remoteFrame = await pingCrossOriginCouponFrame(350);
    if (remoteFrame) {
      return { mode: 'frame', frameWindow: remoteFrame };
    }

    const trigger = findOpenCouponTrigger();
    if (!trigger) return null;

    trigger.scrollIntoView({ behavior: 'instant', block: 'center' });
    trigger.click();

    for (let attempt = 0; attempt < 35; attempt += 1) {
      await sleep(220);
      modal = findCouponModal();
      input = findCouponInput(modal || document);
      if (input) {
        return {
          mode: 'local',
          modal: modal || input.closest('form, [role="dialog"], div') || document,
          input,
        };
      }
      if (attempt % 3 === 2) {
        remoteFrame = await pingCrossOriginCouponFrame(250);
        if (remoteFrame) {
          return { mode: 'frame', frameWindow: remoteFrame };
        }
      }
    }
    return null;
  }

  function setNativeInputValue(input, value) {
    input.focus();
    const win = input.ownerDocument?.defaultView || window;
    const proto = Object.getPrototypeOf(input);
    const descriptor =
      Object.getOwnPropertyDescriptor(proto, 'value') ||
      Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(
      new win.InputEvent('input', {
        bubbles: true,
        cancelable: true,
        data: value,
        inputType: value ? 'insertText' : 'deleteContentBackward',
      }),
    );
    input.dispatchEvent(new win.Event('change', { bubbles: true }));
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
      .filter(
        (l) =>
          l.length > 0 &&
          !/voc[eê] n[aã]o tem cupons dispon[ií]veis|voc[eê] pode acumular|se voc[eê] tiver um c[oó]digo/i.test(
            l,
          ),
      );

    const relevant = lines.find((l) =>
      /n[aã]o|inv[aá]lido|expirado|esgotado|m[ií]nimo|eleg[ií]vel|atingiu|aplicado|usado|indispon[ií]vel/i.test(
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

  async function clearAppliedCouponsInModal(modal) {
    if (!modal) return false;
    let cleared = false;

    const checkedControls = queryAllDeep(
      modal,
      'input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"], [role="switch"][aria-checked="true"]',
    ).filter((el) => !isInsideNavChrome(el) && isVisible(el));

    for (const ctrl of checkedControls) {
      try {
        ctrl.click();
        cleared = true;
        await sleep(350);
      } catch {
        // ignora
      }
    }

    if (!cleared) {
      const removeBtns = queryAllDeep(modal, 'button, a, [role="button"]').filter(
        (el) => !isInsideNavChrome(el) && isVisible(el),
      );
      for (const btn of removeBtns) {
        const txt = (btn.innerText || btn.textContent || '').trim();
        if (/^(remover|excluir|tirar|desmarcar|limpar cupom)$/i.test(txt)) {
          btn.click();
          cleared = true;
          await sleep(450);
          break;
        }
      }
    }

    if (cleared) {
      await sleep(700);
    }
    return cleared;
  }

  function isCodeListedAsApplied(modal, code) {
    if (!modal || !code) return false;
    const upper = code.toUpperCase();
    const checkedBoxes = queryAllDeep(
      modal,
      'input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]',
    );
    for (const box of checkedBoxes) {
      const row = box.closest('li, label, [class*="coupon"], [class*="card"], div');
      if (row && (row.innerText || '').toUpperCase().includes(upper)) {
        return true;
      }
    }
    return false;
  }

  async function testSingleCoupon(code, baselineTotal) {
    const opened = await ensureCouponModalOpen();
    if (!opened) {
      return {
        code,
        applied: false,
        discountAmount: null,
        message: 'Não encontrei o campo de cupom dentro do modal.',
        fatal: true,
      };
    }

    // Se há um cupom anterior ativo no carrinho, tenta desmarcar para testar este isoladamente
    if (opened.mode === 'local') {
      const currentTotal = readCartTotal();
      if (
        baselineTotal !== null &&
        currentTotal !== null &&
        currentTotal < baselineTotal - 0.01
      ) {
        await clearAppliedCouponsInModal(opened.modal);
      }
    }

    const totalBefore = readCartTotal();
    let feedback = '';
    let modalStillOpen = null;

    if (opened.mode === 'frame') {
      const frameRes = await applyCouponInRemoteFrame(opened.frameWindow, code);
      if (!frameRes.found) {
        return {
          code,
          applied: false,
          discountAmount: null,
          message: frameRes.feedback || 'Campo de cupom não encontrado no iframe.',
          fatal: true,
        };
      }
      feedback = frameRes.feedback || '';
      modalStillOpen = await pingCrossOriginCouponFrame(200);
    } else {
      // Re-localiza input caso o desmarcar tenha re-renderizado o modal
      const activeModal = findCouponModal() || opened.modal;
      const activeInput = findCouponInput(activeModal) || opened.input;

      setNativeInputValue(activeInput, '');
      await sleep(120);
      setNativeInputValue(activeInput, code);

      let applyBtn = null;
      for (let wait = 0; wait < 8; wait += 1) {
        await sleep(150);
        applyBtn = findApplyButton(activeModal) || findApplyButton(document);
        if (
          applyBtn &&
          !applyBtn.disabled &&
          applyBtn.getAttribute('aria-disabled') !== 'true'
        ) {
          break;
        }
      }

      if (!applyBtn) {
        return {
          code,
          applied: false,
          discountAmount: null,
          message: 'Botão "Inserir" não encontrado.',
        };
      }

      if (applyBtn.disabled || applyBtn.getAttribute('aria-disabled') === 'true') {
        return {
          code,
          applied: false,
          discountAmount: null,
          message: 'Botão "Inserir" permaneceu desabilitado',
        };
      }

      applyBtn.click();
      await waitForApplyResolution(activeModal);

      modalStillOpen = findCouponModal();
      feedback = readModalFeedback(modalStillOpen || activeModal);
    }

    const newTotal = readCartTotal();

    const droppedFromBefore =
      totalBefore !== null && newTotal !== null && newTotal < totalBefore - 0.01;
    const changedFromBefore =
      totalBefore !== null && newTotal !== null && Math.abs(newTotal - totalBefore) > 0.01;
    const droppedBelowBaseline =
      baselineTotal !== null && newTotal !== null && newTotal < baselineTotal - 0.01;

    const looksNegative =
      /n[aã]o|inv[aá]lido|expirado|esgotado|m[ií]nimo|eleg[ií]vel|atingiu|usado|indispon[ií]vel|você não tem/i.test(
        feedback,
      );

    const codeListedActive =
      opened.mode === 'local' &&
      isCodeListedAsApplied(modalStillOpen || opened.modal, code);

    const applied =
      !looksNegative &&
      (droppedFromBefore ||
        (changedFromBefore && droppedBelowBaseline) ||
        (codeListedActive && droppedBelowBaseline));

    const discountAmount =
      applied && baselineTotal !== null && newTotal !== null && newTotal < baselineTotal - 0.01
        ? Number((baselineTotal - newTotal).toFixed(2))
        : null;

    let message = 'Sem efeito';
    if (applied) {
      message = discountAmount
        ? 'Economizou ' + formatBRL(discountAmount)
        : 'Cupom aplicado!';
    } else if (feedback && !/voc[eê] n[aã]o tem cupons dispon[ií]veis/i.test(feedback)) {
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

  function isPermanentlyDeadFeedback(message) {
    if (!message) return false;
    return (
      /n[aã]o est[aá] mais dispon[ií]vel|confira se o cupom est[aá] correto|n[aã]o existe|expirou|expirado|esgotado|esgotaram|inv[aá]lido|acabou|n[aã]o encontrado/i.test(
        message,
      ) &&
      !/produtos selecionados|n[aã]o se aplica a voc[eê]|valor m[ií]nimo|compra m[ií]nima/i.test(
        message,
      )
    );
  }

  function appendLog(result) {
    logEl.hidden = false;
    const li = document.createElement('li');
    li.className = 'opv-log-item ' + (result.applied ? 'opv-ok' : 'opv-fail');
    const mark = result.applied ? '✓' : '✗';
    const removedTag = result.removed ? ' • removido' : '';
    li.innerHTML =
      '<span>' +
      mark +
      '</span><span><strong>' +
      result.code +
      '</strong> (' +
      result.message +
      removedTag +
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
    const removedCodes = new Set();
    const listToTest = coupons.slice();
    const totalCount = listToTest.length;

    for (let i = 0; i < totalCount; i += 1) {
      if (cancelRequested) break;

      const item = listToTest[i];
      const pct = Math.round(((i + 0.5) / totalCount) * 100);
      progressFill.style.width = pct + '%';
      statusText.textContent =
        'Testando ' + (i + 1) + ' de ' + totalCount + ': ' + item.code + '...';

      const res = await testSingleCoupon(item.code, baselineTotal);

      if (!res.applied && !res.fatal && isPermanentlyDeadFeedback(res.message)) {
        res.removed = true;
        removedCodes.add(item.code);
        chrome.runtime.sendMessage({
          type: 'INVALIDATE_COUPON',
          code: item.code,
          reason: res.message,
        });
      }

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

    if (removedCodes.size > 0) {
      coupons = coupons.filter((c) => !removedCodes.has(c.code));
      countLabel.textContent =
        coupons.length + ' cupons ativos (' + removedCodes.size + ' expirados removidos)';
    }

    // Se encontramos um cupom vencedor, garante que ele fique aplicado no final
    if (bestResult && !cancelRequested) {
      const currentTotal = readCartTotal();
      const needsReapply =
        bestResult.finalTotal === null ||
        currentTotal === null ||
        Math.abs(currentTotal - bestResult.finalTotal) > 0.01;

      if (needsReapply) {
        statusText.textContent = 'Aplicando melhor cupom: ' + bestResult.code + '...';
        await testSingleCoupon(bestResult.code, baselineTotal);
      }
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
