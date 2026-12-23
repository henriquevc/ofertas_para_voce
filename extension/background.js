importScripts('config.js');

const DEFAULT_CFG = globalThis.OFERTAS_EXT_CONFIG || {
  groupName: 'Ofertas pra você',
  whatsappGroupUrl: 'https://chat.whatsapp.com/EZ1b05PhDdqDmyfOeUOJaP',
  apiBaseUrl: 'http://localhost:3333/api/public/ml-coupons',
  cacheTtlMs: 5 * 60 * 1000,
  fallbackCoupons: [],
};

const DEAD_COUPON_TTL_MS = 24 * 60 * 60 * 1000;

async function getStoredSettings() {
  const data = await chrome.storage.sync.get(['apiBaseUrl', 'customCoupons']);
  return {
    apiBaseUrl: (data.apiBaseUrl || DEFAULT_CFG.apiBaseUrl || '').trim(),
    customCoupons: Array.isArray(data.customCoupons) ? data.customCoupons : [],
  };
}

async function getDeadCouponsMap() {
  const data = await chrome.storage.local.get(['deadCoupons']);
  const raw = data.deadCoupons && typeof data.deadCoupons === 'object' ? data.deadCoupons : {};
  const now = Date.now();
  const active = {};
  for (const [code, ts] of Object.entries(raw)) {
    if (typeof ts === 'number' && now - ts < DEAD_COUPON_TTL_MS) {
      active[code.toUpperCase()] = ts;
    }
  }
  return active;
}

function isValidCouponCode(code) {
  return /^[A-Z0-9_-]{3,28}$/.test(code) && /[A-Z]/.test(code);
}

function mergeCoupons(apiCoupons, customCoupons, fallbackCoupons, apiConnected, deadMap) {
  const seen = new Map();
  // Só inclui fallbackCoupons se a API estiver offline ou sem cupons
  const includeFallback = !apiConnected || !apiCoupons || apiCoupons.length === 0;
  const ordered = [
    ...(Array.isArray(customCoupons) ? customCoupons : []),
    ...(Array.isArray(apiCoupons) ? apiCoupons : []),
    ...(includeFallback && Array.isArray(fallbackCoupons) ? fallbackCoupons : []),
  ];

  for (const item of ordered) {
    const rawCode = typeof item === 'string' ? item : item && item.code;
    if (!rawCode) continue;
    const code = String(rawCode).trim().toUpperCase();
    if (!isValidCouponCode(code) || seen.has(code)) continue;
    if (deadMap && deadMap[code]) continue;

    seen.set(code, {
      code,
      label:
        typeof item === 'object' && item
          ? item.label || (item.sampleTitle ? 'Visto em: ' + item.sampleTitle : '')
          : 'Cupom manual',
      source: typeof item === 'string' ? 'manual' : item.source || 'api',
    });
  }

  return Array.from(seen.values());
}

async function fetchCoupons(forceRefresh = false) {
  const settings = await getStoredSettings();
  const deadMap = await getDeadCouponsMap();
  const cached = await chrome.storage.local.get(['couponsCache']);
  const cacheEntry = cached.couponsCache;

  if (
    !forceRefresh &&
    cacheEntry &&
    cacheEntry.apiBaseUrl === settings.apiBaseUrl &&
    Date.now() - cacheEntry.updatedAt < (DEFAULT_CFG.cacheTtlMs || 300000)
  ) {
    return {
      ok: true,
      coupons: mergeCoupons(
        cacheEntry.apiCoupons,
        settings.customCoupons,
        DEFAULT_CFG.fallbackCoupons,
        cacheEntry.apiConnected,
        deadMap,
      ),
      apiConnected: cacheEntry.apiConnected,
      updatedAt: cacheEntry.updatedAt,
      apiBaseUrl: settings.apiBaseUrl,
    };
  }

  let apiCoupons = [];
  let apiConnected = false;

  if (settings.apiBaseUrl) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(settings.apiBaseUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json.coupons)) {
          apiCoupons = json.coupons.map((c) => ({
            code: c.code,
            sampleTitle: c.sampleTitle || '',
            source: 'api',
          }));
          apiConnected = true;
        }
      }
    } catch {
      apiConnected = false;
    }
  }

  const updatedAt = Date.now();
  await chrome.storage.local.set({
    couponsCache: {
      apiBaseUrl: settings.apiBaseUrl,
      apiCoupons,
      apiConnected,
      updatedAt,
    },
  });

  return {
    ok: true,
    coupons: mergeCoupons(
      apiCoupons,
      settings.customCoupons,
      DEFAULT_CFG.fallbackCoupons,
      apiConnected,
      deadMap,
    ),
    apiConnected,
    updatedAt,
    apiBaseUrl: settings.apiBaseUrl,
  };
}

async function invalidateCoupon(rawCode, reason) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!isValidCouponCode(code)) return { ok: false };

  const deadMap = await getDeadCouponsMap();
  deadMap[code] = Date.now();

  const cached = await chrome.storage.local.get(['couponsCache']);
  const cacheEntry = cached.couponsCache;
  if (cacheEntry && Array.isArray(cacheEntry.apiCoupons)) {
    cacheEntry.apiCoupons = cacheEntry.apiCoupons.filter(
      (c) => String(c.code || '').toUpperCase() !== code,
    );
  }

  await chrome.storage.local.set({
    deadCoupons: deadMap,
    ...(cacheEntry ? { couponsCache: cacheEntry } : {}),
  });

  // Notifica o backend para remover globalmente da lista pública (extensão + landing page)
  const settings = await getStoredSettings();
  if (settings.apiBaseUrl) {
    const invalidateUrl = settings.apiBaseUrl.replace(/\/+$/, '') + '/invalidate';
    fetch(invalidateUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, reason: String(reason || '') }),
    }).catch(() => {});
  }

  return { ok: true, code };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'GET_COUPONS') {
    fetchCoupons(Boolean(msg.forceRefresh))
      .then(sendResponse)
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Erro ao carregar cupons',
          coupons: DEFAULT_CFG.fallbackCoupons,
        }),
      );
    return true;
  }

  if (msg.type === 'INVALIDATE_COUPON') {
    invalidateCoupon(msg.code, msg.reason)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'GET_SETTINGS') {
    getStoredSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'SAVE_SETTINGS') {
    const apiBaseUrl =
      typeof msg.apiBaseUrl === 'string' ? msg.apiBaseUrl.trim() : DEFAULT_CFG.apiBaseUrl;
    const customCoupons = Array.isArray(msg.customCoupons)
      ? msg.customCoupons
          .map((c) => String(c).trim().toUpperCase())
          .filter(isValidCouponCode)
      : [];

    chrome.storage.sync
      .set({ apiBaseUrl, customCoupons })
      .then(() => fetchCoupons(true))
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});
