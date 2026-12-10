# Extensão Chrome — Ofertas pra você (Testador de Cupons Mercado Livre)

Extensão **Manifest V3** que sincroniza automaticamente os cupons reais capturados pelo seu bot (`GET /api/public/ml-coupons`) e testa todos no carrinho do Mercado Livre do próprio usuário com 1 clique, aplicando o maior desconto encontrado.

## Como instalar e testar agora no Chrome / Edge

1. Inicie o backend do bot (`npm run dev` ou `npm start`) para servir os cupons reais em `http://localhost:3333/api/public/ml-coupons`.
2. No Google Chrome (ou Edge), abra: `chrome://extensions` (ou `edge://extensions`).
3. Ative o **Modo do desenvolvedor** (canto superior direito).
4. Clique em **Carregar sem compactação** (*Load unpacked*) e selecione a pasta `extension/`.
5. Abra qualquer produto no Mercado Livre, adicione ao carrinho e acesse `https://www.mercadolivre.com.br/gz/cart`.
6. O widget flutuante **Ofertas pra você** aparecerá no canto inferior direito — clique em **Testar e aplicar melhor cupom**!

## Publicando em produção (Chrome Web Store)

1. Atualize `apiBaseUrl` em [`config.js`](./config.js) para a URL HTTPS pública da sua API (ex: `https://api.seudominio.com/api/public/ml-coupons`) e adicione esse domínio em `host_permissions` no [`manifest.json`](./manifest.json).
2. Compacte o conteúdo da pasta `extension/` em um arquivo `.zip` e envie no painel da Chrome Web Store.
3. Depois de aprovada, cole o link da loja em `chromeExtensionUrl` no arquivo [`landing/config.js`](../landing/config.js) para ativar o botão de download na landing page.
