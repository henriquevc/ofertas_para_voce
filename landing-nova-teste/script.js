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

  // 1. Captura UTMs e click IDs
  const params = new URLSearchParams(window.location.search);
  const trackingKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'gclid'];
  const utmData = {};
  for (const key of trackingKeys) {
    const val = params.get(key);
    if (val) utmData[key] = val;
  }

  // 2. Injeta Pixel / GA4 / GTM se configurados em ../config.js
  if (cfg.metaPixelId) {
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
    window.fbq('init', cfg.metaPixelId);
    window.fbq('track', 'PageView');
  }

  if (cfg.ga4MeasurementId) {
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(cfg.ga4MeasurementId);
    document.head.appendChild(s);
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', cfg.ga4MeasurementId);
  }

  if (cfg.gtmId) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(cfg.gtmId);
    document.head.appendChild(s);
  }

  // 3. Textos e links configuráveis
  document.querySelectorAll('[data-group-name]').forEach((el) => {
    el.textContent = cfg.groupName;
  });

  document.querySelectorAll('[data-member-label]').forEach((el) => {
    el.textContent = cfg.memberCountLabel;
  });

  const yearEl = document.getElementById('current-year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  document.querySelectorAll('[data-cta]').forEach((link) => {
    const locationName = link.getAttribute('data-cta') || 'unknown';
    link.setAttribute('href', cfg.whatsappGroupUrl);
    link.addEventListener('click', () => {
      const payload = Object.assign({ cta_location: locationName, group_name: cfg.groupName }, utmData);
      if (typeof window.fbq === 'function') window.fbq('track', cfg.metaCtaEvent || 'Lead', payload);
      if (typeof window.gtag === 'function') window.gtag('event', 'join_group_click', payload);
      if (Array.isArray(window.dataLayer)) window.dataLayer.push(Object.assign({ event: 'join_group_click' }, payload));
    });
  });

  // 4. Barra de progresso e estado do header ao rolar
  const progressBar = document.getElementById('scroll-progress');
  const header = document.getElementById('site-header');
  window.addEventListener(
    'scroll',
    () => {
      const scrollTop = window.scrollY;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      if (progressBar && docHeight > 0) {
        progressBar.style.width = `${Math.min(100, (scrollTop / docHeight) * 100)}%`;
      }
      if (header) {
        header.classList.toggle('is-scrolled', scrollTop > 20);
      }
    },
    { passive: true },
  );

  // 5. Spotlight interativo nos cards
  document.querySelectorAll('.spotlight-card').forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    });
  });

  // 6. Tilt 3D sutil no mockup do WhatsApp (desktop)
  const phone = document.querySelector('[data-tilt]');
  if (phone && window.matchMedia('(pointer: fine)').matches) {
    phone.addEventListener('pointermove', (e) => {
      const rect = phone.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.5;
      phone.style.transform = `rotateY(${x * 6}deg) rotateX(${-y * 6}deg)`;
    });
    phone.addEventListener('pointerleave', () => {
      phone.style.transform = 'rotateY(0deg) rotateX(0deg)';
    });
  }

  // 7. Copiar cupom no mockup
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.getAttribute('data-copy');
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        const old = btn.textContent;
        btn.textContent = 'Copiado ✓';
        setTimeout(() => { btn.textContent = old; }, 1600);
      } catch {
        btn.textContent = code;
      }
    });
  });

  // 8. Filtro da vitrine de achados
  const filterBtns = document.querySelectorAll('[data-filter]');
  const dealCards = document.querySelectorAll('#deals-grid .deal-card');
  filterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-filter');
      filterBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      dealCards.forEach((card) => {
        const store = card.getAttribute('data-store');
        card.classList.toggle('is-hidden', target !== 'all' && store !== target);
      });
    });
  });

  // 9. Simulador interativo da Busca Personalizada
  const presets = {
    monitor: {
      user: '"Quero aviso de Monitor 24 polegadas 144Hz até R$ 650"',
      bot: '<strong>Monitor Gamer 24" IPS 144Hz</strong> caiu para <strong>R$ 589,00</strong> no Mercado Livre!',
    },
    airfryer: {
      user: '"Me avise se aparecer Air Fryer 5L Inox por até R$ 300"',
      bot: '<strong>Air Fryer Digital 5L Inox</strong> baixou para <strong>R$ 269,90</strong> com frete grátis na Shopee!',
    },
    tenis: {
      user: '"Quero Tênis de corrida amortecimento tamanho 41 até R$ 280"',
      bot: '<strong>Tênis Corrida Ultra Cushion 41</strong> caiu para <strong>R$ 239,00</strong> com cupom no Mercado Livre!',
    },
  };

  const userTextEl = document.getElementById('demo-user-text');
  const botTextEl = document.getElementById('demo-bot-text');
  const presetBtns = document.querySelectorAll('[data-preset]');

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-preset');
      const data = presets[key];
      if (!data || !userTextEl || !botTextEl) return;

      presetBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
      userTextEl.textContent = data.user;
      botTextEl.innerHTML = data.bot;
    });
  });

  // 10. Accordion FAQ
  document.querySelectorAll('[data-faq] .faq-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      const panel = btn.nextElementSibling;
      btn.setAttribute('aria-expanded', String(!expanded));
      if (panel) panel.hidden = expanded;
    });
  });

  // 11. Reveal no scroll
  const revealEls = document.querySelectorAll('[data-reveal]');
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.1 },
    );
    revealEls.forEach((el) => observer.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  // 12. Barra Sticky Mobile
  const stickyBar = document.getElementById('sticky-mobile-cta');
  const heroCta = document.querySelector('[data-cta="hero"]');
  if (stickyBar && heroCta && 'IntersectionObserver' in window) {
    const obs = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        const show = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        stickyBar.classList.toggle('is-visible', show);
        stickyBar.setAttribute('aria-hidden', String(!show));
      },
      { threshold: 0 },
    );
    obs.observe(heroCta);
  }
})();
