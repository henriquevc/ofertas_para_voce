/**
 * Configuração padrão da Extensão Chrome — Ofertas pra você
 * Quando publicar seu backend em um domínio HTTPS, atualize `apiBaseUrl` aqui
 * (ou diretamente nas Configurações dentro do popup da extensão).
 */
globalThis.OFERTAS_EXT_CONFIG = {
  groupName: 'Ofertas pra você',
  whatsappGroupUrl: 'https://chat.whatsapp.com/EZ1b05PhDdqDmyfOeUOJaP',
  apiBaseUrl: 'http://localhost:3333/api/public/ml-coupons',
  cacheTtlMs: 5 * 60 * 1000,
  fallbackCoupons: [
    { code: 'MELI10', label: '10% OFF em produtos selecionados' },
    { code: 'QUERO15', label: 'R$ 15 OFF acima de R$ 149' },
    { code: 'DESCONTO20', label: 'R$ 20 OFF em categorias selecionadas' },
    { code: 'FRETEGRATIS', label: 'Frete grátis em compras elegíveis' },
  ],
};
