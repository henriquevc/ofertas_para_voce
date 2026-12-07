# Landing Page — Ofertas pra você

Landing page standalone (HTML5 + CSS3 + JS vanilla) otimizada para **tráfego pago (Meta Ads / Google Ads)**, com foco em conversão para o grupo do WhatsApp **Ofertas pra você**.

## 1. Como configurar antes de publicar

Abra o arquivo [`config.js`](./config.js) e edite apenas:

```js
window.OFERTAS_CONFIG = {
  groupName: 'Ofertas pra você',
  whatsappGroupUrl: 'https://chat.whatsapp.com/SEU_LINK_REAL',
  metaPixelId: 'SEU_META_PIXEL_ID',       // opcional
  ga4MeasurementId: 'G-SEU_ID_GA4',       // opcional
  gtmId: '',                              // opcional
};
```

- **Meta Pixel:** ao preencher `metaPixelId`, a página dispara automaticamente `PageView` ao carregar e `Lead` quando o visitante clica em qualquer botão do WhatsApp (com `cta_location` e parâmetros UTM).
- **GA4 / GTM:** dispara o evento `join_group_click` com a origem do botão e os parâmetros `utm_*`, `fbclid` e `gclid`.

## 2. Como publicar grátis (sem expor seu painel local)

Esta pasta `landing/` é 100% independente do bot e do painel administrativo.

- **Vercel:** importe o repositório e defina **Root Directory** como `landing`.
- **Netlify:** arraste a pasta `landing/` diretamente no painel (Netlify Drop) ou conecte o Git definindo **Publish directory** como `landing`.
- **Cloudflare Pages:** conecte o Git e defina o diretório de saída como `landing` (sem comando de build).
