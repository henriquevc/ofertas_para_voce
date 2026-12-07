import { MlSessionManager } from './sessionManager.js';

async function main(): Promise<void> {
  const manager = new MlSessionManager();
  console.log(
    'Abrindo navegador para login manual no Mercado Livre Afiliados (Link Builder)...',
  );
  console.log(
    'Faça login normalmente e aguarde o carregamento da página do Gerador de Links.',
  );

  const status = await manager.launchInteractiveLogin();
  console.log('Status final da sessão:', status);
}

main().catch((err) => {
  console.error('Erro no login do Mercado Livre:', err);
  process.exit(1);
});
