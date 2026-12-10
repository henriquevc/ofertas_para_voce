/**
 * Configuração central da Landing Page — Ofertas pra você
 * Edite apenas este arquivo para colocar seu link do grupo e seus pixels de tráfego pago.
 */
window.OFERTAS_CONFIG = {
  // Nome oficial exibido na página e no mockup do WhatsApp
  groupName: 'Ofertas pra você',

  // Link de convite do grupo do WhatsApp (substitua pelo seu link real)
  whatsappGroupUrl: 'https://chat.whatsapp.com/EZ1b05PhDdqDmyfOeUOJaP',

  // Texto auxiliar de prova social no mockup do grupo
  memberCountLabel: 'Grupo ativo • Vagas abertas',

  // =========================================================================
  // TRÁFEGO PAGO & RASTREAMENTO (opcional — deixe vazio '' se não usar ainda)
  // =========================================================================

  // Meta Pixel (Facebook / Instagram Ads) — Ex: '123456789012345'
  metaPixelId: '',

  // Evento do Meta Pixel disparado ao clicar em qualquer botão do WhatsApp
  // Opções comuns: 'Lead', 'CompleteRegistration', 'Subscribe'
  metaCtaEvent: 'Lead',

  // Google Analytics 4 — Ex: 'G-XXXXXXXXXX'
  ga4MeasurementId: '',

  // Google Tag Manager — Ex: 'GTM-XXXXXXX'
  gtmId: '',

  // Ative true para ver logs de clique e UTMs no console do navegador durante testes
  debugTracking: false,

  // =========================================================================
  // TESTADOR DE CUPONS DO MERCADO LIVRE (landing/cupons.html)
  // =========================================================================

  // URL pública do seu backend (ex: 'https://api.seudominio.com/api/public/ml-coupons')
  // Deixe vazio '' para rodar apenas com os cupons de fallback abaixo enquanto não expõe o backend
  couponApiUrl: 'http://localhost:3333/api/public/ml-coupons',

  // Link da sua Extensão na Chrome Web Store (quando publicar, cole aqui)
  chromeExtensionUrl: '#instalar-extensao',

  // Cupons de fallback exibidos quando a API estiver offline ou ainda não configurada
  fallbackMlCoupons: [
    { code: 'MELI10', label: '10% OFF em produtos selecionados' },
    { code: 'QUERO15', label: 'R$ 15 OFF acima de R$ 149' },
    { code: 'DESCONTO20', label: 'R$ 20 OFF em categorias selecionadas' },
    { code: 'FRETEGRATIS', label: 'Frete grátis em compras elegíveis' },
  ],
};
