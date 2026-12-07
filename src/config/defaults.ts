export const DEFAULT_TEMPLATE = `🔥 *{{titulo}}*

{{preco_antigo_linha}}💰 *Por apenas: {{preco}}*
{{parcelamento_linha}}{{cupom_linha}}{{observacao_linha}}
🛒 *Compre aqui:*
{{link}}`;

export const DEFAULT_COUPON_TEMPLATE = `🎟️ *CUPOM NOVO NO MERCADO LIVRE!*

{{desconto_linha}}{{cupom_linha}}{{observacao_linha}}
🛒 *Ative o cupom / confira os produtos:*
{{link}}`;

export const DEFAULT_NON_MEMBER_REPLY =
  'Olá! 👋 A busca customizada de ofertas é exclusiva para membros do nosso grupo de ofertas. Entre no grupo primeiro para liberar seu alerta personalizado!';

export const DEFAULT_SETTINGS = {
  sourceGroups: [] as string[],
  customSearchSourceGroups: [] as string[],
  destinationGroup: '',
  adminPhone: '',
  template: DEFAULT_TEMPLATE,
  couponTemplate: DEFAULT_COUPON_TEMPLATE,
  isPaused: false,
  dedupHours: 24,
  minDelayMs: 8000,
  maxDelayMs: 20000,
  queueStrategy: 'SMART' as 'SMART' | 'LIFO' | 'FIFO',
  maxQueueAgeMinutes: 15,
  mlTag: '',
  preferCleanMlImage: true,
  shopeeEnabled: false,
  shopeeAffiliateId: '',
  shopeeAppId: '',
  shopeeSecret: '',
  shopeeSubId: '',
  customSearchEnabled: false,
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  maxSearchesPerUser: 1,
  searchExpirationDays: 30,
  maxDmTurnsPerDay: 15,
  maxOffersPerUserPerDay: 10,
  recentLookbackMinutes: 30,
  nonMemberReplyText: DEFAULT_NON_MEMBER_REPLY,
};

export type BotSettings = typeof DEFAULT_SETTINGS;

/**
 * Domínios aceitos do Mercado Livre (inclui encurtadores oficiais e subdomínios).
 */
export const ML_ALLOWED_HOST_PATTERNS: RegExp[] = [
  /(^|\.)mercadolivre\.com\.br$/i,
  /(^|\.)mercadolivre\.com$/i,
  /(^|\.)mercadolibre\.com\.br$/i,
  /(^|\.)mercadolibre\.com$/i,
  /(^|\.)meli\.la$/i,
];

/**
 * Domínios aceitos da Shopee Brasil (inclui encurtadores oficiais).
 */
export const SHOPEE_ALLOWED_HOST_PATTERNS: RegExp[] = [
  /(^|\.)shopee\.com\.br$/i,
  /(^|\.)shope\.ee$/i,
  /(^|\.)shp\.ee$/i,
];

/**
 * Subdomínios administrativos/internos da Shopee que não são links de ofertas.
 */
export const SHOPEE_IGNORED_HOST_PATTERNS: RegExp[] = [
  /^(?:affiliate|seller|open-api\.affiliate|partner|help|careers)\.shopee\.com\.br$/i,
];

/**
 * Parâmetros específicos de rastreamento/afiliados da Shopee a remover ao higienizar URLs.
 */
export const SHOPEE_TRACKING_QUERY_PARAMS = new Set([
  'mmp_pid',
  'uls_trackid',
  'af_siteid',
  'af_click_lookback',
  'af_viewthrough_lookback',
  'af_sub_siteid',
  'af_adset_id',
  'af_ad_id',
  'pid',
  'c',
  'is_from_login',
  'deep_and_deferred',
  'smtt',
  'sp_atk',
  'xptdk',
  'affiliate_id',
  'sub_id',
  'sub_id1',
  'sub_id2',
  'sub_id3',
  'sub_id4',
  'sub_id5',
  'gads_t_sig',
  'exp_group',
  '__classic__',
]);

/**
 * Parâmetros de rastreamento de terceiros / afiliados anteriores a remover.
 */
export const TRACKING_QUERY_PARAMS = new Set([
  'matt_tool',
  'matt_word',
  'matt_source',
  'matt_campaign_id',
  'matt_ad_group_id',
  'matt_match_type',
  'matt_network',
  'matt_device',
  'matt_creative',
  'matt_keyword',
  'matt_ad_position',
  'matt_ad_type',
  'matt_merchant_id',
  'matt_product_id',
  'matt_product_partition_id',
  'matt_target_id',
  'tracking_id',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ref',
  'source',
  'origin',
  'forceinapp',
  'c_id',
  'c_uid',
  'sid',
  'reco_item_pos',
  'reco_backend',
  'reco_backend_type',
  'reco_client',
  'reco_id',
  'polycard_client',
  'wid',
]);

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
