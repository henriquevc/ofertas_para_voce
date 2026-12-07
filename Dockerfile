FROM mcr.microsoft.com/playwright:v1.52.0-noble

WORKDIR /app

# Instala Node.js 22 se a imagem base tiver versão diferente
RUN node -v

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

RUN npm run build

ENV NODE_ENV=production
ENV PORT=3333
ENV DATA_DIR=/app/data
ENV PLAYWRIGHT_HEADLESS=true

VOLUME ["/app/data"]
EXPOSE 3333

CMD ["npm", "start"]
