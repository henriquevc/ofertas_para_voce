(function () {
  'use strict';

  const cfg = Object.assign(
    {
      groupName: 'Ofertas pra você',
      whatsappGroupUrl: 'https://chat.whatsapp.com/SEU_LINK_DO_GRUPO_AQUI',
      memberCountLabel: 'Grupo ativo • Vagas abertas',
      metaPixelId: '',
      metaCtaEvent: 'Lead',
      ga4MeasurementId: '',
      gtmId: '',
      debugTracking: false,
    },
    window.OFERTAS_CONFIG || {},
  );

  // 1. Captura UTMs e click IDs da URL para enriquecer eventos de tráfego pago
  const params = new URLSearchParams(window.location.search);
  const trackingKeys = [
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_content',
    'utm_term',
    'fbclid',
    'gclid',
  ];
  const utmData = {};
  for (const key of trackingKeys) {
    const val = params.get(key);
    if (val) utmData[key] = val;
  }

  function logDebug(msg, payload) {
    if (cfg.debugTracking) {
      console.log('[Ofertas Tracking]', msg, payload || '');
    }
  }

  // 2. Injeta Meta Pixel, GA4 e GTM apenas se configurados em config.js
  function initMetaPixel(pixelId) {
    if (!pixelId) return;
    !(function (f, b, e, v, n, t, s) {
      if (f.fbq) return;
      n = f.fbq = function () {
        n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
      };
      if (!f._fbq) f._fbq = n;
      n.push = n;
      n.loaded = true;
      n.version = '2.0';
      n.queue = [];
      t = b.createElement(e);
      t.async = true;
      t.src = v;
      s = b.getElementsByTagName(e)[0];
      s.parentNode.insertBefore(t, s);
    })(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');

    window.fbq('init', pixelId);
    window.fbq('track', 'PageView');
    logDebug('Meta Pixel inicializado', pixelId);
  }

  function initGA4(measurementId) {
    if (!measurementId) return;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(measurementId);
    document.head.appendChild(script);

    window.dataLayer = window.dataLayer || [];
    window.gtag = function () {
      window.dataLayer.push(arguments);
    };
    window.gtag('js', new Date());
    window.gtag('config', measurementId);
    logDebug('GA4 inicializado', measurementId);
  }

  function initGTM(gtmId) {
    if (!gtmId) return;
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(gtmId);
    document.head.appendChild(script);
    logDebug('GTM inicializado', gtmId);
  }

  initMetaPixel(cfg.metaPixelId);
  initGA4(cfg.ga4MeasurementId);
  initGTM(cfg.gtmId);

  // 3. Aplica textos e link do WhatsApp configurados
  document.querySelectorAll('[data-group-name]').forEach(function (el) {
    el.textContent = cfg.groupName;
  });

  document.querySelectorAll('[data-member-label]').forEach(function (el) {
    el.textContent = cfg.memberCountLabel;
  });

  const yearEl = document.getElementById('current-year');
  if (yearEl) {
    yearEl.textContent = String(new Date().getFullYear());
  }

  // 4. Configura todos os CTAs com link do grupo + disparo de eventos
  document.querySelectorAll('[data-cta]').forEach(function (link) {
    const locationName = link.getAttribute('data-cta') || 'unknown';
    link.setAttribute('href', cfg.whatsappGroupUrl);

    link.addEventListener('click', function () {
      const eventPayload = Object.assign(
        {
          cta_location: locationName,
          group_name: cfg.groupName,
        },
        utmData,
      );

      logDebug('CTA clicado', eventPayload);

      if (typeof window.fbq === 'function') {
        window.fbq('track', cfg.metaCtaEvent || 'Lead', eventPayload);
      }

      if (typeof window.gtag === 'function') {
        window.gtag('event', 'join_group_click', eventPayload);
      }

      if (Array.isArray(window.dataLayer)) {
        window.dataLayer.push(
          Object.assign({ event: 'join_group_click' }, eventPayload),
        );
      }
    });
  });

  // 5. Accordion do FAQ
  document.querySelectorAll('[data-faq] .faq-trigger').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      const panel = btn.nextElementSibling;
      btn.setAttribute('aria-expanded', String(!expanded));
      if (panel) {
        panel.hidden = expanded;
      }
    });
  });

  // 6. Barra Sticky Mobile após passar pelo Hero
  const stickyBar = document.getElementById('sticky-mobile-cta');
  const heroCta = document.querySelector('[data-cta="hero"]');

  if (stickyBar && heroCta && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      function (entries) {
        const entry = entries[0];
        const shouldShow = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        stickyBar.classList.toggle('is-visible', shouldShow);
        stickyBar.setAttribute('aria-hidden', String(!shouldShow));
      },
      { threshold: 0 },
    );
    observer.observe(heroCta);
  }
})();
