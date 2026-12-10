const state = {
  whatsapp: null,
  mlSession: null,
  shopee: null,
  queue: null,
  settings: null,
  stats: null,
  customSearchStats: null,
  defaultTemplate: '',
  defaultCouponTemplate: '',
  defaultNonMemberReply: '',
  groups: [],
  selectedSources: new Set(),
  selectedCustomSearchSources: new Set(),
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatBrl(val) {
  if (val === null || val === undefined) return '—';
  return Number(val).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function setPill(el, text, variant) {
  el.textContent = text;
  el.className = `pill pill-${variant}`;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

function renderState(snapshot) {
  if (snapshot.whatsapp) state.whatsapp = snapshot.whatsapp;
  if (snapshot.mlSession) state.mlSession = snapshot.mlSession;
  if (snapshot.shopee) state.shopee = snapshot.shopee;
  if (snapshot.queue) state.queue = snapshot.queue;
  if (snapshot.settings) state.settings = snapshot.settings;
  if (snapshot.stats) state.stats = snapshot.stats;
  if (snapshot.customSearchStats) state.customSearchStats = snapshot.customSearchStats;
  if (snapshot.defaultTemplate) state.defaultTemplate = snapshot.defaultTemplate;
  if (snapshot.defaultCouponTemplate) state.defaultCouponTemplate = snapshot.defaultCouponTemplate;
  if (snapshot.defaultNonMemberReply) state.defaultNonMemberReply = snapshot.defaultNonMemberReply;

  // Pills do cabeçalho
  const wa = state.whatsapp;
  if (wa) {
    const waMap = {
      CONNECTED: ['WhatsApp: Conectado', 'ok'],
      QR_READY: ['WhatsApp: Aguardando QR', 'warn'],
      CONNECTING: ['WhatsApp: Conectando...', 'muted'],
      DISCONNECTED: ['WhatsApp: Desconectado', 'danger'],
    };
    const [label, variant] = waMap[wa.state] || [`WhatsApp: ${wa.state}`, 'muted'];
    setPill($('pill-wa'), label, variant);

    $('wa-state-badge').textContent = wa.state;
    if (wa.state === 'CONNECTED') {
      $('wa-info').textContent = `Conectado como ${wa.name || 'Bot'} (${wa.phoneNumber || 'sem número'})`;
      $('qr-container').classList.add('hidden');
      $('btn-wa-reconnect')?.classList.add('hidden');
      $('btn-wa-logout').textContent = 'Desconectar / Trocar Número';
      $('btn-wa-logout').classList.remove('hidden');
    } else if (wa.state === 'QR_READY' && wa.qrDataUrl) {
      $('wa-info').textContent = 'Escaneie o QR Code abaixo com o WhatsApp do número secundário.';
      const slot = $('qr-image-slot');
      slot.innerHTML = '';
      const img = document.createElement('img');
      img.src = wa.qrDataUrl;
      img.alt = 'QR Code WhatsApp';
      slot.appendChild(img);
      $('qr-container').classList.remove('hidden');
      $('btn-wa-reconnect')?.classList.add('hidden');
      $('btn-wa-logout').classList.add('hidden');
    } else {
      $('wa-info').textContent = wa.lastError || 'Conectando ao WhatsApp...';
      $('qr-image-slot').innerHTML = '';
      $('qr-container').classList.add('hidden');
      if (wa.state === 'DISCONNECTED') {
        $('btn-wa-reconnect')?.classList.remove('hidden');
        $('btn-wa-logout').textContent = 'Resetar Sessão / Novo QR';
        $('btn-wa-logout').classList.remove('hidden');
      } else {
        $('btn-wa-reconnect')?.classList.add('hidden');
        $('btn-wa-logout').classList.add('hidden');
      }
    }
  }

  const ml = state.mlSession;
  if (ml) {
    const mlMap = {
      CONNECTED: ['Mercado Livre: Conectado', 'ok'],
      LOGIN_IN_PROGRESS: ['Mercado Livre: Fazendo Login...', 'warn'],
      EXPIRED: ['Mercado Livre: Expirado', 'danger'],
      NEEDS_LOGIN: ['Mercado Livre: Não Conectado', 'warn'],
    };
    const [label, variant] = mlMap[ml.state] || [`ML: ${ml.state}`, 'muted'];
    setPill($('pill-ml'), label, variant);

    $('ml-state-badge').textContent = ml.state;
    $('ml-info').textContent = `${ml.lastReason || ''} (${ml.cookieCount} cookies salvos)`;
    $('btn-ml-login').disabled = ml.state === 'LOGIN_IN_PROGRESS';

    if (ml.state === 'EXPIRED' || ml.state === 'NEEDS_LOGIN') {
      $('alert-ml-expired').classList.remove('hidden');
      $('alert-ml-reason').textContent =
        ml.lastReason || 'Conecte sua conta de afiliados do Mercado Livre para iniciar as conversões.';
    } else {
      $('alert-ml-expired').classList.add('hidden');
    }
  }

  const sh = state.shopee;
  if (sh) {
    const shMap = {
      OPEN_API: ['Shopee: Open API', 'ok'],
      DIRECT_ID: ['Shopee: ID Direto', 'ok'],
      NOT_CONFIGURED: ['Shopee: Sem Credenciais', 'warn'],
      DISABLED: ['Shopee: Desativada', 'muted'],
    };
    const [shLabel, shVariant] = shMap[sh.mode] || [`Shopee: ${sh.mode}`, 'muted'];
    setPill($('pill-shopee'), shLabel, shVariant);

    const badgeEl = $('shopee-state-badge');
    if (badgeEl) {
      badgeEl.textContent = sh.summary || shLabel;
      badgeEl.className = `badge ${sh.ready ? 'text-green' : sh.enabled ? 'text-yellow' : 'muted'}`;
    }
  }

  if (state.settings) {
    const hasSec = Boolean(state.settings.hasShopeeSecret);
    const hintEl = $('shopee-secret-hint');
    if (hintEl) {
      hintEl.textContent = hasSec
        ? `(configurada: ${state.settings.shopeeSecretMasked || '****'})`
        : '(não configurada)';
    }
  }

  const settings = state.settings;
  if (settings) {
    setPill(
      $('pill-bot'),
      settings.isPaused ? 'Bot: Pausado' : 'Bot: Ativo',
      settings.isPaused ? 'warn' : 'ok',
    );
    $('btn-toggle-pause').textContent = settings.isPaused ? 'Retomar Bot' : 'Pausar Bot';
  }

  if (state.stats) {
    $('stat-sent').textContent = String(state.stats.sent ?? 0);
    $('stat-duplicate').textContent = String(state.stats.duplicate ?? 0);
    $('stat-error').textContent = String((state.stats.error ?? 0) + (state.stats.sessionExpired ?? 0));
  }

  if (state.queue) {
    $('stat-pending').textContent = String(state.queue.pending ?? 0);
  }

  renderCustomSearchSummary();
}

function renderCustomSearchSummary() {
  const cs = state.customSearchStats;
  const s = state.settings;
  if (cs) {
    $('cs-stat-active').textContent = String(cs.activeSearches ?? 0);
    $('cs-stat-sent').textContent = String(cs.sentToday ?? 0);
    $('cs-stat-total').textContent = String(cs.totalMatchesAllTime ?? 0);
  }
  if (s) {
    const hasKey = Boolean(s.hasGeminiApiKey);
    const geminiEl = $('cs-stat-gemini');
    geminiEl.textContent = hasKey ? `${s.geminiModel || 'gemini-3.5-flash-lite'}` : 'Sem API Key';
    geminiEl.className = `metric-value ${hasKey ? 'text-green' : 'text-red'}`;
    geminiEl.style.fontSize = '1.05rem';

    const badge = $('cs-enabled-badge');
    badge.textContent = s.customSearchEnabled ? 'Ativa' : 'Desativada';
    badge.className = `badge ${s.customSearchEnabled ? 'text-green' : 'muted'}`;

    $('cs-gemini-key-hint').textContent = hasKey
      ? `(configurada: ${s.geminiApiKeyMasked || '****'})`
      : '(não configurada)';
  }
}

function hydrateFormsFromSettings(settings) {
  if (!settings) return;
  state.selectedSources = new Set(settings.sourceGroups || []);
  state.selectedCustomSearchSources = new Set(settings.customSearchSourceGroups || []);
  $('input-admin-phone').value = settings.adminPhone || '';
  $('input-template').value = settings.template || state.defaultTemplate;
  $('input-coupon-template').value =
    settings.couponTemplate || state.defaultCouponTemplate;
  $('input-dedup-hours').value = String(settings.dedupHours ?? 24);
  $('input-min-delay').value = String(Math.round((settings.minDelayMs ?? 8000) / 1000));
  $('input-max-delay').value = String(Math.round((settings.maxDelayMs ?? 20000) / 1000));
  $('select-queue-strategy').value = settings.queueStrategy || 'SMART';
  $('input-max-queue-age').value = String(settings.maxQueueAgeMinutes ?? 15);
  $('input-ml-tag').value = settings.mlTag || '';
  $('input-clean-ml-image').checked = settings.preferCleanMlImage !== false;

  // Shopee
  $('shopee-enabled').checked = Boolean(settings.shopeeEnabled);
  $('shopee-affiliate-id').value = settings.shopeeAffiliateId || '';
  $('shopee-app-id').value = settings.shopeeAppId || '';
  $('shopee-sub-id').value = settings.shopeeSubId || '';

  // Busca customizada
  $('cs-enabled').checked = Boolean(settings.customSearchEnabled);
  $('cs-gemini-model').value = settings.geminiModel || 'gemini-3.5-flash-lite';
  $('cs-max-searches').value = String(settings.maxSearchesPerUser ?? 1);
  $('cs-expiration-days').value = String(settings.searchExpirationDays ?? 30);
  $('cs-lookback-min').value = String(settings.recentLookbackMinutes ?? 30);
  $('cs-max-dm-turns').value = String(settings.maxDmTurnsPerDay ?? 15);
  $('cs-max-offers-day').value = String(settings.maxOffersPerUserPerDay ?? 10);
  $('cs-non-member-reply').value =
    settings.nonMemberReplyText || state.defaultNonMemberReply || '';

  renderGroupsList();
  renderCustomSearchSummary();
  void refreshTemplatePreview();
}

function renderGroupsList() {
  const selectDest = $('select-destination');
  const currentDest = state.settings?.destinationGroup || selectDest.value;
  selectDest.innerHTML = '<option value="">-- Selecione o grupo destino --</option>';

  for (const g of state.groups) {
    const opt = document.createElement('option');
    opt.value = g.jid;
    opt.textContent = `${g.subject} (${g.participantsCount} membros)`;
    if (g.jid === currentDest) opt.selected = true;
    selectDest.appendChild(opt);
  }

  const search = ($('search-groups').value || '').toLowerCase();
  const filtered = state.groups.filter((g) =>
    g.subject.toLowerCase().includes(search),
  );

  $('source-count').textContent = String(state.selectedSources.size);
  const container = $('groups-list');

  if (state.groups.length === 0) {
    container.innerHTML =
      '<p class="muted">Nenhum grupo carregado. Conecte o WhatsApp e clique em "Atualizar Lista do WhatsApp".</p>';
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = '<p class="muted">Nenhum grupo corresponde ao filtro.</p>';
    return;
  }

  container.innerHTML = filtered
    .map((g) => {
      const checked = state.selectedSources.has(g.jid) ? 'checked' : '';
      return `
        <label class="group-item">
          <span class="group-item-left">
            <input type="checkbox" data-jid="${escapeHtml(g.jid)}" ${checked} />
            <span>${escapeHtml(g.subject)}</span>
          </span>
          <span class="muted small">${g.participantsCount} membros</span>
        </label>
      `;
    })
    .join('');

  container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const jid = e.target.getAttribute('data-jid');
      if (e.target.checked) state.selectedSources.add(jid);
      else state.selectedSources.delete(jid);
      $('source-count').textContent = String(state.selectedSources.size);
      renderCustomSearchGroupsList();
    });
  });

  renderCustomSearchGroupsList();
}

function renderCustomSearchGroupsList() {
  const search = ($('search-cs-groups').value || '').toLowerCase();
  const filtered = state.groups.filter((g) =>
    g.subject.toLowerCase().includes(search),
  );

  $('cs-source-count').textContent = String(state.selectedCustomSearchSources.size);
  const container = $('cs-groups-list');

  if (state.groups.length === 0) {
    container.innerHTML =
      '<p class="muted">Nenhum grupo carregado. Conecte o WhatsApp e clique em "Atualizar Lista do WhatsApp".</p>';
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = '<p class="muted">Nenhum grupo corresponde ao filtro.</p>';
    return;
  }

  container.innerHTML = filtered
    .map((g) => {
      const alreadyPrimary = state.selectedSources.has(g.jid);
      const checked = state.selectedCustomSearchSources.has(g.jid) ? 'checked' : '';
      const tag = alreadyPrimary
        ? '<span class="muted small"> (já incluído nos Grupos Fonte)</span>'
        : '';
      return `
        <label class="group-item">
          <span class="group-item-left">
            <input type="checkbox" data-cs-jid="${escapeHtml(g.jid)}" ${checked} ${alreadyPrimary ? 'disabled' : ''} />
            <span>${escapeHtml(g.subject)}${tag}</span>
          </span>
          <span class="muted small">${g.participantsCount} membros</span>
        </label>
      `;
    })
    .join('');

  container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const jid = e.target.getAttribute('data-cs-jid');
      if (e.target.checked) state.selectedCustomSearchSources.add(jid);
      else state.selectedCustomSearchSources.delete(jid);
      $('cs-source-count').textContent = String(state.selectedCustomSearchSources.size);
    });
  });
}

async function loadGroups() {
  try {
    $('btn-refresh-groups').disabled = true;
    const data = await api('/api/groups');
    state.groups = data.groups || [];
    renderGroupsList();
  } catch (err) {
    alert(err.message);
  } finally {
    $('btn-refresh-groups').disabled = false;
  }
}

function appendLog(entry) {
  const consoleEl = $('log-console');
  const div = document.createElement('div');
  div.className = `log-line log-${entry.level || 'info'}`;
  const metaStr = entry.meta ? ` ${JSON.stringify(entry.meta)}` : '';
  div.textContent = `[${formatTime(entry.timestamp)}] [${entry.scope}] ${entry.message}${metaStr}`;
  consoleEl.prepend(div);
  while (consoleEl.children.length > 150) {
    consoleEl.lastElementChild.remove();
  }
}

function renderOffersTable(offers) {
  const tbody = $('offers-tbody');
  if (!offers || offers.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="9" class="muted center">Nenhuma oferta registrada ainda.</td></tr>';
    return;
  }

  const badgeColors = {
    SENT: 'text-green',
    QUEUED: 'text-yellow',
    DUPLICATE: 'muted',
    EXPIRED: 'muted',
    SESSION_EXPIRED: 'text-red',
    ERROR: 'text-red',
  };

  tbody.innerHTML = offers
    .map((o) => {
      const statusCls = badgeColors[o.status] || '';
      const linkHtml = o.affiliate_url
        ? `<a href="${escapeHtml(o.affiliate_url)}" target="_blank" rel="noreferrer">${escapeHtml(o.affiliate_url)}</a>`
        : `<span class="muted">${escapeHtml(o.reason || '—')}</span>`;

      const isShopeeOffer =
        /^shopee:|^coupon:shopee:/i.test(o.dedup_key || '') ||
        /shopee\.com\.br|shope\.ee|shp\.ee/i.test(o.original_url || '');
      const isMlOffer =
        !isShopeeOffer &&
        (Boolean(o.mlb_id) ||
          /mercadoli[bv]re\.com|meli\.la/i.test(o.original_url || ''));

      const storeTag = isShopeeOffer
        ? '<span class="store-tag store-tag-shopee">SHOPEE</span> '
        : isMlOffer
          ? '<span class="store-tag store-tag-ml">ML</span> '
          : '';
      const defaultOfferName = isShopeeOffer ? 'Oferta Shopee' : 'Oferta ML';
      const actionHtml =
        o.status === 'QUEUED'
          ? `<button type="button" class="btn btn-primary btn-sm" data-send-offer="${o.id}">Enviar agora</button>`
          : '<span class="muted">—</span>';

      let scoreHtml = '<span class="muted">—</span>';
      if (o.score !== null && o.score !== undefined) {
        const numericScore = Number(o.score);
        const scoreCls =
          numericScore >= 50
            ? 'score-high'
            : numericScore >= 25
              ? 'score-mid'
              : 'score-low';
        const detailsHtml = o.score_details
          ? `<div class="score-details">${escapeHtml(o.score_details)}</div>`
          : '';
        scoreHtml = `<span class="score-badge ${scoreCls}">${numericScore} pts</span>${detailsHtml}`;
      } else if (/^Anúncio de cupom/i.test(o.reason || '')) {
        scoreHtml = '<span class="score-badge score-special">Cupom</span>';
      } else if (/^Envio manual/i.test(o.reason || '')) {
        scoreHtml = '<span class="score-badge score-special">Manual</span>';
      }

      return `
        <tr title="${escapeHtml(o.reason || '')}">
          <td>${formatTime(o.created_at)}</td>
          <td><strong class="${statusCls}">${escapeHtml(o.status)}</strong></td>
          <td class="score-cell" title="${escapeHtml(o.score_details || o.reason || '')}">${scoreHtml}</td>
          <td>${escapeHtml(o.source_group_name || o.source_group_jid)}</td>
          <td>${storeTag}${escapeHtml(o.title || o.mlb_id || defaultOfferName)}</td>
          <td>${formatBrl(o.price)}</td>
          <td>${escapeHtml(o.coupon || '—')}</td>
          <td>${linkHtml}</td>
          <td>${actionHtml}</td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-send-offer]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-send-offer');
      btn.disabled = true;
      btn.textContent = 'Enviando...';
      try {
        await api(`/api/offers/${id}/send`, { method: 'POST' });
        await loadOffers();
      } catch (err) {
        alert(err.message);
        await loadOffers();
      }
    });
  });
}

async function loadOffers() {
  const status = $('filter-offer-status').value;
  const data = await api(`/api/offers?limit=80&status=${encodeURIComponent(status)}`);
  renderOffersTable(data.offers);
}

let previewDebounce = null;
async function refreshTemplatePreview() {
  try {
    const data = await api('/api/template/preview', {
      method: 'POST',
      body: JSON.stringify({
        template: $('input-template').value,
        couponTemplate: $('input-coupon-template').value,
        sampleText: $('input-sample-msg').value,
      }),
    });
    $('template-preview-output').textContent = data.rendered || '';
  } catch {
    // ignora durante digitação rápida
  }
}

function setupTabs() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${target}`).classList.add('active');

      if (target === 'groups' && state.groups.length === 0) {
        void loadGroups();
      }
      if (target === 'custom-search') {
        void loadCustomSearches();
      }
      if (target === 'history') {
        void loadOffers();
      }
    });
  });
}

function formatDateBr(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function renderCustomSearchesTables(data) {
  if (data.stats) {
    state.customSearchStats = data.stats;
    renderCustomSearchSummary();
  }

  const tbody = $('cs-searches-tbody');
  const searches = data.searches || [];
  if (searches.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="8" class="muted center">Nenhuma busca encontrada para este filtro.</td></tr>';
  } else {
    const statusMap = {
      ACTIVE: ['ATIVA', 'text-green'],
      EXPIRED: ['EXPIRADA', 'text-yellow'],
      CANCELLED: ['CANCELADA', 'muted'],
      REPLACED: ['SUBSTITUÍDA', 'muted'],
      DISABLED_BY_ADMIN: ['REMOVIDA', 'text-red'],
    };

    tbody.innerHTML = searches
      .map((s) => {
        const [label, cls] = statusMap[s.status] || [s.status, ''];
        const criteriaParts = [];
        if (s.criteria?.brand) criteriaParts.push(`Marca: ${s.criteria.brand}`);
        if (s.criteria?.attributes?.length) {
          criteriaParts.push(s.criteria.attributes.join(', '));
        }
        if (s.criteria?.maxPrice) {
          criteriaParts.push(`Até ${formatBrl(s.criteria.maxPrice)}`);
        }
        const userLabel = s.user_name
          ? `${escapeHtml(s.user_name)}<br><small class="muted">${escapeHtml(s.user_key)}</small>`
          : escapeHtml(s.user_key);

        const actionHtml =
          s.status === 'ACTIVE'
            ? `<button type="button" class="btn btn-danger-outline btn-sm" data-delete-cs="${s.id}">Remover</button>`
            : '<span class="muted">—</span>';

        return `
          <tr>
            <td>${userLabel}</td>
            <td><strong>${escapeHtml(s.query_label)}</strong></td>
            <td>${s.search_type === 'category' ? 'Categoria' : 'Produto'}</td>
            <td><small>${escapeHtml(criteriaParts.join(' • ') || 'Qualquer')}</small></td>
            <td>${s.match_count ?? 0}</td>
            <td>${formatDateBr(s.expires_at)}</td>
            <td><strong class="${cls}">${label}</strong></td>
            <td>${actionHtml}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-delete-cs]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-delete-cs');
        if (!confirm('Remover/desativar esta busca customizada?')) return;
        try {
          await api(`/api/custom-searches/${id}`, { method: 'DELETE' });
          void loadCustomSearches();
        } catch (err) {
          alert(err.message);
        }
      });
    });
  }

  const delivBody = $('cs-deliveries-tbody');
  const deliveries = data.deliveries || [];
  if (deliveries.length === 0) {
    delivBody.innerHTML =
      '<tr><td colspan="7" class="muted center">Nenhum alerta enviado ainda.</td></tr>';
  } else {
    const delivColors = {
      SENT: 'text-green',
      QUEUED: 'text-yellow',
      ERROR: 'text-red',
    };
    delivBody.innerHTML = deliveries
      .map((d) => {
        const titleCell = d.offer_url
          ? `<a href="${escapeHtml(d.offer_url)}" target="_blank" rel="noreferrer">${escapeHtml(d.offer_title || d.offer_url)}</a>`
          : escapeHtml(d.offer_title || '—');
        return `
          <tr title="${escapeHtml(d.match_reason || d.error_reason || '')}">
            <td>${formatTime(d.created_at)}</td>
            <td><strong class="${delivColors[d.status] || ''}">${escapeHtml(d.status)}</strong></td>
            <td>${escapeHtml(d.user_name || d.user_key)}</td>
            <td>${escapeHtml(d.query_label || `#${d.search_id}`)}</td>
            <td>${titleCell}</td>
            <td>${escapeHtml(d.source_store || '—')}</td>
            <td>${formatBrl(d.offer_price)}</td>
          </tr>
        `;
      })
      .join('');
  }
}

async function loadCustomSearches() {
  try {
    const status = $('filter-cs-status').value;
    const data = await api(
      `/api/custom-searches?status=${encodeURIComponent(status)}`,
    );
    renderCustomSearchesTables(data);
  } catch (err) {
    console.error('Erro ao carregar buscas customizadas:', err);
  }
}

function parsePriceInput(raw) {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return null;
  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  }
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function renderManualPreview() {
  const tpl = state.settings?.template || state.defaultTemplate || '';
  const url = $('manual-url').value.trim() || 'https://loja.exemplo.com.br/produto';
  const title = $('manual-title').value.trim() || 'Título da Oferta';
  const oldPrice = parsePriceInput($('manual-old-price').value);
  const price = parsePriceInput($('manual-price').value);
  const installments = $('manual-installments').value.trim();
  const coupon = $('manual-coupon').value.trim();
  const notes = $('manual-notes').value.trim();
  const imgUrl = $('manual-image-url').value.trim();

  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();

  const isMl = /(?:^|\.)(?:mercadoli[bv]re\.com(?:\.br)?|meli\.la)$/i.test(host);
  const isShopee = /(?:^|\.)(?:shopee\.com\.br|shope\.ee|shp\.ee)$/i.test(host);
  const hasShopeeCreds = Boolean(
    state.settings?.shopeeAffiliateId ||
      (state.settings?.shopeeAppId && state.settings?.hasShopeeSecret),
  );

  const badge = $('manual-store-badge');
  if ($('manual-url').value.trim()) {
    badge.textContent = isMl
      ? 'Mercado Livre (converte afiliado)'
      : isShopee && hasShopeeCreds
        ? 'Shopee (converte afiliado)'
        : isShopee
          ? 'Shopee (configure afiliado no Dashboard)'
          : 'Outra loja (link direto)';
  } else {
    badge.textContent = 'Qualquer loja';
  }

  const precoStr = price !== null ? formatBrl(price) : 'Confira no link';
  const precoAntigoStr = oldPrice !== null ? formatBrl(oldPrice) : '';
  const isCode = /^[A-Z0-9_-]{3,24}$/.test(coupon);

  const previewLink =
    isMl && $('manual-convert-ml').checked
      ? 'https://meli.la/SEU_LINK_CONVERTIDO'
      : isShopee && $('manual-convert-ml').checked && hasShopeeCreds
        ? 'https://s.shopee.com.br/SEU_LINK_CONVERTIDO'
        : url;

  const map = {
    '{{titulo}}': title,
    '{{loja}}': isShopee ? 'Shopee' : isMl ? 'Mercado Livre' : 'Oferta',
    '{{preco}}': precoStr,
    '{{preco_antigo}}': precoAntigoStr,
    '{{preco_antigo_linha}}': precoAntigoStr ? `~De: ${precoAntigoStr}~\n` : '',
    '{{parcelamento}}': installments,
    '{{parcelamento_linha}}': installments ? `💳 ${installments}\n` : '',
    '{{cupom}}': coupon,
    '{{cupom_linha}}': coupon
      ? isCode
        ? `🎟️ *Cupom:* \`${coupon}\`\n`
        : `🎟️ *Cupom:* ${coupon}\n`
      : '',
    '{{observacao}}': notes,
    '{{observacao_linha}}': notes ? `✨ ${notes}\n` : '',
    '{{link}}': previewLink,
  };

  let rendered = tpl;
  for (const [k, v] of Object.entries(map)) {
    rendered = rendered.split(k).join(v);
  }
  rendered = rendered.replace(/\n{3,}/g, '\n\n').trim();
  $('manual-preview-text').textContent = rendered;

  const imgSlot = $('manual-image-preview');
  imgSlot.innerHTML = '';
  if (imgUrl && /^https?:\/\//i.test(imgUrl)) {
    const img = document.createElement('img');
    img.src = imgUrl;
    img.alt = 'Preview da foto do produto';
    img.onerror = () => imgSlot.classList.add('hidden');
    imgSlot.appendChild(img);
    imgSlot.classList.remove('hidden');
  } else {
    imgSlot.classList.add('hidden');
  }
}

function clearManualForm() {
  $('manual-url').value = '';
  $('manual-title').value = '';
  $('manual-old-price').value = '';
  $('manual-price').value = '';
  $('manual-installments').value = '';
  $('manual-coupon').value = '';
  $('manual-notes').value = '';
  $('manual-image-url').value = '';
  $('manual-convert-ml').checked = true;
  renderManualPreview();
}

function setupManualOfferActions() {
  [
    'manual-url',
    'manual-title',
    'manual-old-price',
    'manual-price',
    'manual-installments',
    'manual-coupon',
    'manual-notes',
    'manual-image-url',
    'manual-convert-ml',
  ].forEach((id) => {
    $(id).addEventListener('input', renderManualPreview);
    $(id).addEventListener('change', renderManualPreview);
  });

  $('btn-manual-clear').addEventListener('click', () => {
    clearManualForm();
    $('manual-status-msg').textContent = '';
  });

  $('btn-manual-fetch').addEventListener('click', async () => {
    const url = $('manual-url').value.trim();
    if (!url) {
      alert('Cole o link do produto primeiro.');
      return;
    }

    $('btn-manual-fetch').disabled = true;
    $('manual-status-msg').textContent = 'Buscando título, preço e foto...';

    try {
      const data = await api('/api/manual/fetch', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      const m = data.metadata;
      if (m.title && !$('manual-title').value.trim()) {
        $('manual-title').value = m.title;
      }
      if (m.originalPrice !== null && m.originalPrice !== undefined && !$('manual-old-price').value.trim()) {
        $('manual-old-price').value = Number(m.originalPrice).toFixed(2).replace('.', ',');
      }
      if (m.price !== null && m.price !== undefined && !$('manual-price').value.trim()) {
        $('manual-price').value = Number(m.price).toFixed(2).replace('.', ',');
      }
      if (m.imageUrl && !$('manual-image-url').value.trim()) {
        $('manual-image-url').value = m.imageUrl;
      }
      $('manual-status-msg').textContent = m.isMercadoLivre
        ? 'Dados carregados! Link do Mercado Livre será convertido para seu afiliado.'
        : m.isShopee
          ? 'Dados carregados da Shopee! Confira/edite e clique em Enviar.'
          : `Dados carregados de ${m.storeHost}! Confira/edite e clique em Enviar.`;
      renderManualPreview();
    } catch (err) {
      $('manual-status-msg').textContent = '';
      alert(err.message);
    } finally {
      $('btn-manual-fetch').disabled = false;
    }
  });

  $('btn-manual-send').addEventListener('click', async () => {
    const url = $('manual-url').value.trim();
    if (!url) {
      alert('Informe o link do produto.');
      return;
    }

    $('btn-manual-send').disabled = true;
    $('manual-status-msg').textContent = 'Enviando oferta para o grupo...';

    try {
      const data = await api('/api/manual/send', {
        method: 'POST',
        body: JSON.stringify({
          url,
          title: $('manual-title').value.trim() || null,
          originalPrice: parsePriceInput($('manual-old-price').value),
          currentPrice: parsePriceInput($('manual-price').value),
          installments: $('manual-installments').value.trim() || null,
          coupon: $('manual-coupon').value.trim() || null,
          notes: $('manual-notes').value.trim() || null,
          imageUrl: $('manual-image-url').value.trim() || null,
          convertIfMl: $('manual-convert-ml').checked,
        }),
      });
      clearManualForm();
      $('manual-status-msg').textContent = data.result.convertedToAffiliate
        ? `Enviada com sucesso! Convertido para: ${data.result.finalUrl}`
        : 'Enviada com sucesso para o grupo!';
      setTimeout(() => ($('manual-status-msg').textContent = ''), 6000);
    } catch (err) {
      $('manual-status-msg').textContent = '';
      alert(err.message);
    } finally {
      $('btn-manual-send').disabled = false;
    }
  });

  renderManualPreview();
}

function setupActions() {
  $('btn-toggle-pause').addEventListener('click', async () => {
    const nextPaused = !state.settings?.isPaused;
    const data = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ isPaused: nextPaused }),
    });
    renderState({ settings: data.settings });
  });

  $('btn-wa-reconnect')?.addEventListener('click', async () => {
    try {
      await api('/api/whatsapp/reconnect', { method: 'POST' });
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-wa-logout').addEventListener('click', async () => {
    if (!confirm('Desconectar este número do WhatsApp e gerar novo QR Code?')) return;
    await api('/api/whatsapp/logout', { method: 'POST' });
  });

  $('btn-ml-login').addEventListener('click', async () => {
    try {
      const res = await api('/api/ml/login', { method: 'POST' });
      alert(res.message);
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-toggle-cookies').addEventListener('click', () => {
    $('cookies-box').classList.toggle('hidden');
  });

  $('btn-import-cookies').addEventListener('click', async () => {
    try {
      const cookies = $('input-cookies').value;
      const res = await api('/api/ml/cookies', {
        method: 'POST',
        body: JSON.stringify({ cookies }),
      });
      renderState({ mlSession: res.mlSession });
      $('input-cookies').value = '';
      $('cookies-box').classList.add('hidden');
      alert('Cookies importados! Use a aba "Template & Testador" para validar um link real.');
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-clear-logs').addEventListener('click', () => {
    $('log-console').innerHTML = '';
  });

  $('btn-save-shopee').addEventListener('click', async () => {
    try {
      const payload = {
        shopeeEnabled: $('shopee-enabled').checked,
        shopeeAffiliateId: $('shopee-affiliate-id').value.trim(),
        shopeeAppId: $('shopee-app-id').value.trim(),
        shopeeSubId: $('shopee-sub-id').value.trim(),
      };
      const typedSecret = $('shopee-secret').value.trim();
      if (typedSecret) {
        payload.shopeeSecret = typedSecret;
      }

      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      $('shopee-secret').value = '';
      renderState({ settings: data.settings, shopee: data.shopee });
      renderManualPreview();
      $('shopee-save-msg').textContent = 'Configurações da Shopee salvas!';
      setTimeout(() => ($('shopee-save-msg').textContent = ''), 4000);
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-test-shopee').addEventListener('click', async () => {
    $('btn-test-shopee').disabled = true;
    $('shopee-save-msg').textContent = 'Testando credenciais da Shopee...';
    try {
      const res = await api('/api/shopee/test-connection', {
        method: 'POST',
        body: JSON.stringify({
          shopeeAffiliateId: $('shopee-affiliate-id').value.trim(),
          shopeeAppId: $('shopee-app-id').value.trim(),
          shopeeSecret: $('shopee-secret').value.trim() || undefined,
          shopeeSubId: $('shopee-sub-id').value.trim(),
        }),
      });
      $('shopee-save-msg').textContent = res.result.message;
      setTimeout(() => ($('shopee-save-msg').textContent = ''), 7000);
    } catch (err) {
      $('shopee-save-msg').textContent = '';
      alert(err.message);
    } finally {
      $('btn-test-shopee').disabled = false;
    }
  });

  $('btn-refresh-groups').addEventListener('click', loadGroups);
  $('search-groups').addEventListener('input', renderGroupsList);
  $('search-cs-groups').addEventListener('input', renderCustomSearchGroupsList);

  $('btn-save-groups').addEventListener('click', async () => {
    try {
      const extraOnly = Array.from(state.selectedCustomSearchSources).filter(
        (jid) => !state.selectedSources.has(jid),
      );
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          sourceGroups: Array.from(state.selectedSources),
          customSearchSourceGroups: extraOnly,
          destinationGroup: $('select-destination').value,
          adminPhone: $('input-admin-phone').value,
        }),
      });
      state.settings = data.settings;
      state.selectedCustomSearchSources = new Set(
        data.settings.customSearchSourceGroups || [],
      );
      renderCustomSearchGroupsList();
      $('groups-save-msg').textContent = 'Salvo com sucesso!';
      setTimeout(() => ($('groups-save-msg').textContent = ''), 3000);
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-save-cs-settings').addEventListener('click', async () => {
    try {
      const payload = {
        customSearchEnabled: $('cs-enabled').checked,
        geminiModel: $('cs-gemini-model').value.trim() || 'gemini-3.5-flash-lite',
        maxSearchesPerUser: Number($('cs-max-searches').value) || 1,
        searchExpirationDays: Number($('cs-expiration-days').value) || 30,
        recentLookbackMinutes: Math.max(0, Number($('cs-lookback-min').value) || 0),
        maxDmTurnsPerDay: Number($('cs-max-dm-turns').value) || 15,
        maxOffersPerUserPerDay: Number($('cs-max-offers-day').value) || 10,
        nonMemberReplyText: $('cs-non-member-reply').value.trim(),
      };
      const typedKey = $('cs-gemini-key').value.trim();
      if (typedKey) {
        payload.geminiApiKey = typedKey;
      }

      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      state.settings = data.settings;
      $('cs-gemini-key').value = '';
      renderCustomSearchSummary();
      $('cs-save-msg').textContent = 'Configurações da Busca Customizada salvas!';
      setTimeout(() => ($('cs-save-msg').textContent = ''), 3500);
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-test-gemini').addEventListener('click', async () => {
    $('btn-test-gemini').disabled = true;
    $('cs-save-msg').textContent = 'Testando conexão com Google Gemini...';
    try {
      const res = await api('/api/custom-searches/test-gemini', {
        method: 'POST',
        body: JSON.stringify({
          apiKey: $('cs-gemini-key').value.trim() || undefined,
          model: $('cs-gemini-model').value,
        }),
      });
      $('cs-save-msg').textContent = `Gemini OK (${res.result.model} • ${res.result.latencyMs}ms)!`;
      setTimeout(() => ($('cs-save-msg').textContent = ''), 5000);
    } catch (err) {
      $('cs-save-msg').textContent = '';
      alert(err.message);
    } finally {
      $('btn-test-gemini').disabled = false;
    }
  });

  $('filter-cs-status').addEventListener('change', loadCustomSearches);
  $('btn-refresh-cs').addEventListener('click', loadCustomSearches);

  $('template-chips').querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const token = chip.getAttribute('data-token');
      const ta = $('input-template');
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
      ta.focus();
      void refreshTemplatePreview();
    });
  });

  $('input-template').addEventListener('input', () => {
    clearTimeout(previewDebounce);
    previewDebounce = setTimeout(refreshTemplatePreview, 250);
  });

  $('input-coupon-template').addEventListener('input', () => {
    clearTimeout(previewDebounce);
    previewDebounce = setTimeout(refreshTemplatePreview, 250);
  });

  $('input-sample-msg').addEventListener('input', () => {
    clearTimeout(previewDebounce);
    previewDebounce = setTimeout(refreshTemplatePreview, 250);
  });

  $('btn-reset-template').addEventListener('click', () => {
    $('input-template').value = state.defaultTemplate;
    $('input-coupon-template').value = state.defaultCouponTemplate;
    void refreshTemplatePreview();
  });

  $('btn-save-template').addEventListener('click', async () => {
    try {
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          template: $('input-template').value,
          couponTemplate: $('input-coupon-template').value,
        }),
      });
      state.settings = data.settings;
      $('template-save-msg').textContent = 'Templates salvos!';
      setTimeout(() => ($('template-save-msg').textContent = ''), 3000);
    } catch (err) {
      alert(err.message);
    }
  });

  $('btn-ml-test').addEventListener('click', async () => {
    const input = $('input-ml-test').value.trim();
    const out = $('ml-test-output');
    if (!input) return;

    $('btn-ml-test').disabled = true;
    out.classList.remove('hidden');
    out.textContent = 'Resolvendo redirecionamento e convertendo link...';

    try {
      const data = await api('/api/ml/test', {
        method: 'POST',
        body: JSON.stringify({ input }),
      });
      const r = data.result;
      out.textContent = [
        `URL Canônica Limpa: ${r.resolved.canonicalUrl}`,
        `Chave Deduplicação: ${r.resolved.dedupKey}`,
        `Seu Link Convertido: ${r.affiliateUrl}`,
        '',
        '--- Mensagem Final Renderizada ---',
        r.renderedMessage,
      ].join('\n');
    } catch (err) {
      out.textContent = `Erro: ${err.message}`;
    } finally {
      $('btn-ml-test').disabled = false;
    }
  });

  $('btn-save-settings').addEventListener('click', async () => {
    try {
      const minSec = Math.max(1, Number($('input-min-delay').value) || 8);
      const maxSec = Math.max(minSec, Number($('input-max-delay').value) || 20);
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          dedupHours: Number($('input-dedup-hours').value) || 24,
          minDelayMs: minSec * 1000,
          maxDelayMs: maxSec * 1000,
          queueStrategy: $('select-queue-strategy').value || 'SMART',
          maxQueueAgeMinutes: Math.max(
            0,
            Math.min(180, Number($('input-max-queue-age').value) || 0),
          ),
          mlTag: $('input-ml-tag').value.trim(),
          preferCleanMlImage: $('input-clean-ml-image').checked,
        }),
      });
      state.settings = data.settings;
      $('settings-save-msg').textContent = 'Configurações salvas!';
      setTimeout(() => ($('settings-save-msg').textContent = ''), 3000);
    } catch (err) {
      alert(err.message);
    }
  });

  $('filter-offer-status').addEventListener('change', loadOffers);
  $('btn-refresh-offers').addEventListener('click', loadOffers);
}

function connectSSE() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => {
    renderState(JSON.parse(e.data));
  });
  es.addEventListener('offers', (e) => {
    const data = JSON.parse(e.data);
    if (data.stats) renderState({ stats: data.stats });
    if ($('filter-offer-status').value === 'ALL') {
      renderOffersTable(data.offers);
    }
  });
  es.addEventListener('customSearches', (e) => {
    const data = JSON.parse(e.data);
    if ($('filter-cs-status').value === 'ALL') {
      renderCustomSearchesTables(data);
    } else {
      if (data.stats) {
        state.customSearchStats = data.stats;
        renderCustomSearchSummary();
      }
      if ($('tab-custom-search').classList.contains('active')) {
        void loadCustomSearches();
      }
    }
  });
  es.addEventListener('log', (e) => {
    appendLog(JSON.parse(e.data));
  });
}

async function init() {
  setupTabs();
  setupActions();
  setupManualOfferActions();

  const [statusData, logsData] = await Promise.all([
    api('/api/status'),
    api('/api/logs'),
  ]);

  renderState(statusData);
  hydrateFormsFromSettings(statusData.settings);
  renderManualPreview();

  for (const entry of (logsData.logs || []).reverse()) {
    appendLog(entry);
  }

  connectSSE();
}

init().catch((err) => console.error('Erro ao iniciar painel:', err));
