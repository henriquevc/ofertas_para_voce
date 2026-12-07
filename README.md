# Ofertas Para Você — Bot de Afiliados Mercado Livre para WhatsApp

Bot em **Node.js 22 + TypeScript + Baileys + Playwright** que monitora grupos comuns de promoção no WhatsApp, identifica ofertas do **Mercado Livre**, remove o rastreamento do afiliado original, gera o seu **link curto oficial (`mercadolivre.com/sec/...`)**, reconstrói a mensagem no **seu template fixo** com extração híbrida e dispara automaticamente no seu grupo destino com fila humanizada anti-ban.

## Recursos

- **Monitoramento WhatsApp nativo (Baileys):** leve, conecta via QR Code (recomendado usar número secundário dedicado).
- **Conversão oficial Mercado Livre (`mercadolivre.com/sec/...`):** usa sua sessão autenticada no Link Builder oficial (`mercadolivre.com.br/afiliados/linkbuilder`), com tentativa HTTP leve + fallback via Playwright.
- **Proteção de sessão:** caso a sessão expire ou o ML peça verificação, o bot pausa automaticamente e avisa no seu WhatsApp pessoal (Admin) e no Painel Web.
- **Extração híbrida + template fixo:** extrai título, preço "de/por", parcelamento, cupom (código ou "resgate no anúncio"), observações e imagem da mensagem original; completa título/foto da página do ML quando faltar.
- **Filtro e deduplicação inteligente:** aceita apenas links do Mercado Livre (produtos, listas, ofertas e cupons) e bloqueia duplicados nas últimas 24h — **liberando automaticamente se o preço cair**.
- **Painel Web local (`http://localhost:3333`):** QR Code em tempo real, seleção de grupos fonte/destino, editor de template com preview, testador de conversão e histórico.

---

## Como Rodar Localmente (Windows)

### Pré-requisitos
- **Node.js 22+**

### 1. Instalar dependências e configurar `.env`
```powershell
npm install
Copy-Item .env.example .env
```

*(Opcional)* Se quiser usar o Chromium empacotado do Playwright em vez do Edge/Chrome já instalado no Windows:
```powershell
npx playwright install chromium
```

### 2. Iniciar o bot
```powershell
npm run dev
```

Abra o Painel Web em: **http://localhost:3333**

### 3. Configuração inicial pelo Painel Web
1. **WhatsApp:** escaneie o QR Code na aba **Dashboard** com o número secundário do bot.
2. **Mercado Livre:** clique em **"Conectar / Renovar Sessão ML"**, faça login manualmente na janela do navegador até carregar o Gerador de Links de Afiliados.
3. **Grupos & Admin:** abra a aba **Grupos**, marque os grupos fonte, selecione o seu grupo destino e informe o seu número pessoal (Admin, ex: `5511999999999`).
4. **Template & Teste:** personalize o template na aba **Template & Testador** e teste um link real do Mercado Livre em **"Testar Conversão Real"**.

---

## Comandos do Admin pelo WhatsApp

Enviados do seu número pessoal (Admin) no privado para o número do bot:
- `!status` — mostra status do bot, WhatsApp, sessão ML, fila e métricas do dia.
- `!pausar` — pausa imediatamente os disparos.
- `!retomar` — retoma os disparos automáticos.
- `!testar <link ou mensagem ML>` — testa extração + conversão e retorna o preview apenas no privado.
- `!ajuda` — lista os comandos.

---

## Rodar com Docker (VPS)

```bash
cp .env.example .env
docker compose up -d --build
```

Em VPS sem interface gráfica, conecte sua sessão do Mercado Livre usando o botão **"Importar Cookies (VPS)"** no Painel Web. Os dados (SQLite, sessão Baileys e sessão ML) ficam persistidos na pasta `./data`.

---

## Testes e Build

```powershell
npm test
npm run build
```
