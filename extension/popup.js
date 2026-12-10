(function () {
  'use strict';

  const cfg = globalThis.OFERTAS_EXT_CONFIG || {};
  const syncStatus = document.getElementById('sync-status');
  const couponsBadge = document.getElementById('coupons-badge');
  const listEl = document.getElementById('popup-coupons');
  const refreshBtn = document.getElementById('refresh-btn');
  const waLink = document.getElementById('wa-group-link');
  const apiInput = document.getElementById('api-url-input');
  const customInput = document.getElementById('custom-coupons-input');
  const saveBtn = document.getElementById('save-settings-btn');
  const settingsFeedback = document.getElementById('settings-feedback');

  if (waLink && cfg.whatsappGroupUrl) {
    waLink.setAttribute('href', cfg.whatsappGroupUrl);
  }

  function renderList(coupons) {
    listEl.innerHTML = '';
    const items = Array.isArray(coupons) ? coupons : [];
    couponsBadge.textContent = String(items.length);

    if (items.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'coupon-row';
      empty.textContent = 'Nenhum cupom carregado no momento.';
      listEl.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'coupon-row';

      const code = document.createElement('code');
      code.textContent = item.code;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-mini';
      btn.textContent = 'Copiar';
      btn.addEventListener('click', () => {
        navigator.clipboard.writeText(item.code).catch(() => {});
        btn.textContent = 'Copiado!';
        setTimeout(() => {
          btn.textContent = 'Copiar';
        }, 1800);
      });

      li.appendChild(code);
      li.appendChild(btn);
      listEl.appendChild(li);
    });
  }

  function loadCoupons(forceRefresh) {
    syncStatus.textContent = 'Sincronizando cupons...';
    chrome.runtime.sendMessage(
      { type: 'GET_COUPONS', forceRefresh: Boolean(forceRefresh) },
      (res) => {
        if (chrome.runtime.lastError || !res) {
          syncStatus.textContent = 'Modo offline (cupons padrão)';
          renderList(cfg.fallbackCoupons || []);
          return;
        }
        syncStatus.textContent = res.apiConnected
          ? 'Conectado ao servidor de cupons'
          : 'Usando lista local (API offline)';
        renderList(res.coupons);
      },
    );
  }

  chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (res) => {
    if (res && res.ok && res.settings) {
      apiInput.value = res.settings.apiBaseUrl || '';
      customInput.value = (res.settings.customCoupons || []).join('\n');
    }
  });

  refreshBtn.addEventListener('click', () => loadCoupons(true));

  saveBtn.addEventListener('click', () => {
    const customCoupons = customInput.value
      .split(/[\n,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    settingsFeedback.textContent = 'Salvando...';
    chrome.runtime.sendMessage(
      {
        type: 'SAVE_SETTINGS',
        apiBaseUrl: apiInput.value.trim(),
        customCoupons,
      },
      (res) => {
        if (res && res.ok) {
          settingsFeedback.textContent = 'Salvo e sincronizado!';
          renderList(res.coupons);
          syncStatus.textContent = res.apiConnected
            ? 'Conectado ao servidor de cupons'
            : 'Salvo (usando lista local/manual)';
        } else {
          settingsFeedback.textContent = 'Erro ao salvar configurações.';
        }
      },
    );
  });

  loadCoupons(false);
})();
