/**
 * Bridge leve que roda apenas dentro de iframes (window !== window.top)
 * caso o modal de Cupons do Mercado Livre seja renderizado em um iframe cross-origin.
 */
(function () {
  'use strict';

  if (window === window.top) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  function queryAllDeep(root, selector, acc = []) {
    if (!root || !root.querySelectorAll) return acc;
    for (const el of root.querySelectorAll(selector)) {
      acc.push(el);
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        queryAllDeep(el.shadowRoot, selector, acc);
      }
    }
    return acc;
  }

  function findInputAndButton() {
    const buttons = queryAllDeep(document, 'button, [role="button"]');
    let applyBtn = null;
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const txt = (btn.innerText || btn.textContent || '').trim();
      if (/^(inserir|aplicar|adicionar|validar)$/i.test(txt)) {
        applyBtn = btn;
        break;
      }
    }

    if (applyBtn) {
      let parent = applyBtn.parentElement;
      for (let depth = 0; depth < 6 && parent; depth += 1) {
        const inputs = queryAllDeep(
          parent,
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
        ).filter(isVisible);
        if (inputs.length > 0) {
          return { container: parent, input: inputs[0], applyBtn };
        }
        parent = parent.parentElement;
      }
    }

    const inputs = queryAllDeep(
      document,
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
    ).filter(isVisible);
    for (const inp of inputs) {
      const meta = [
        inp.placeholder || '',
        inp.name || '',
        inp.id || '',
        inp.getAttribute('aria-label') || '',
      ]
        .join(' ')
        .toLowerCase();
      if (/insira|cupom|c[oó]digo|coupon|code/.test(meta)) {
        return { container: inp.closest('form') || document.body, input: inp, applyBtn };
      }
    }

    return null;
  }

  function setNativeValue(input, value) {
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
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        data: value,
        inputType: value ? 'insertText' : 'deleteContentBackward',
      }),
    );
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function readFeedback() {
    const errNodes = queryAllDeep(
      document,
      '.andes-form-control__message, [role="alert"], [class*="error"], [class*="helper"]',
    ).filter(isVisible);

    for (const node of errNodes) {
      const txt = (node.innerText || node.textContent || '').trim();
      if (
        txt &&
        !/voc[eê] n[aã]o tem cupons dispon[ií]veis|voc[eê] pode acumular/i.test(txt)
      ) {
        return txt;
      }
    }

    const lines = (document.body.innerText || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length > 0 &&
          !/voc[eê] n[aã]o tem cupons dispon[ií]veis|voc[eê] pode acumular|se voc[eê] tiver um c[oó]digo/i.test(
            l,
          ),
      );

    return (
      lines.find((l) =>
        /n[aã]o|inv[aá]lido|expirado|esgotado|m[ií]nimo|eleg[ií]vel|atingiu|aplicado|usado|indispon[ií]vel/i.test(
          l,
        ),
      ) || ''
    );
  }

  window.addEventListener('message', async (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'OPV_PING_COUPON_FRAME') {
      const found = findInputAndButton();
      if (found) {
        event.source?.postMessage(
          { type: 'OPV_PONG_COUPON_FRAME', requestId: msg.requestId },
          '*',
        );
      }
      return;
    }

    if (msg.type === 'OPV_APPLY_COUPON_IN_FRAME') {
      const found = findInputAndButton();
      if (!found) {
        event.source?.postMessage(
          {
            type: 'OPV_APPLY_COUPON_RESULT',
            requestId: msg.requestId,
            found: false,
            feedback: 'Campo de cupom não encontrado no iframe.',
          },
          '*',
        );
        return;
      }

      const { input } = found;
      setNativeValue(input, '');
      await sleep(120);
      setNativeValue(input, msg.code || '');

      let btn = null;
      for (let i = 0; i < 8; i += 1) {
        await sleep(150);
        const refreshed = findInputAndButton();
        btn = refreshed ? refreshed.applyBtn : found.applyBtn;
        if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
          break;
        }
      }

      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
        event.source?.postMessage(
          {
            type: 'OPV_APPLY_COUPON_RESULT',
            requestId: msg.requestId,
            found: true,
            clicked: false,
            feedback: 'Botão Inserir não habilitou para este código.',
          },
          '*',
        );
        return;
      }

      btn.click();
      await sleep(650);

      for (let i = 0; i < 20; i += 1) {
        const spinners = queryAllDeep(
          document,
          '.andes-progress-indicator-indeterminate, [role="progressbar"], [class*="spinner"], [class*="loading"]',
        ).filter(isVisible);
        if (spinners.length === 0 && i >= 3) break;
        await sleep(220);
      }
      await sleep(450);

      event.source?.postMessage(
        {
          type: 'OPV_APPLY_COUPON_RESULT',
          requestId: msg.requestId,
          found: true,
          clicked: true,
          feedback: readFeedback(),
        },
        '*',
      );
    }
  });
})();
