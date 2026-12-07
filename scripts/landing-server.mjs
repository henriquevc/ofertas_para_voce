import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const landingDir = path.resolve(__dirname, '..', 'landing');
const port = Number(process.env.LANDING_PORT || process.env.PORT || 5500);

const app = express();

app.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.use(
  express.static(landingDir, {
    etag: false,
    lastModified: false,
    cacheControl: false,
  })
);

app.listen(port, '127.0.0.1', () => {
  console.log(`\nLanding rodando em:`);
  console.log(`  http://localhost:${port}`);
  console.log(`  http://localhost:${port}/cupons.html\n`);
  console.log(`Pressione Ctrl+C para parar.`);
});
