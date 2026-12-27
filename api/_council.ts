import { GoogleGenAI } from '@google/genai';

export interface EnvLike {
  [key: string]: string | undefined;
}

export type ProviderName = 'Gemini' | 'Groq' | 'Mistral' | 'NVIDIA' | 'OpenRouter';

export interface CouncilModelSpec {
  id: string;
  provider: ProviderName;
  model: string;
  envKey: 'GEMINI' | 'GROQ_API_KEY' | 'MISTRAL_API_KEY' | 'NVIDIA_API_KEY' | 'OPENROUTER_API_KEY';
  baseUrl?: string;
  roleHint: string;
  supportsDirectMedia?: boolean;
  discovered?: boolean;
}

export interface ModelDraft {
  id: string;
  provider: string;
  model: string;
  ok: boolean;
  text: string;
  latencyMs: number;
  error?: string;
  cooldownApplied?: boolean;
}

export interface ModelHealthSnapshot {
  model: string;
  provider: string;
  failures: number;
  lastError: string;
  cooldownUntilMs: number;
  inCooldown: boolean;
}

export interface SecretStatusReport {
  customGemini: boolean;
  systemGemini: boolean;
  geminiActive: boolean;
  groq: boolean;
  mistral: boolean;
  nvidia: boolean;
  openrouter: boolean;
  telegramToken: boolean;
  webhookSecret: boolean;
  activeProviders: string[];
  activeModels: Array<{ provider: string; model: string; roleHint: string; discovered?: boolean }>;
  totalActiveModels: number;
  discoveredTotal: number;
  healthyModelCount: number;
  cooldownCount: number;
  autoRotationEnabled: boolean;
}

export type SpecialCouncilMode =
  | 'default'
  | 'debate'
  | 'code'
  | 'summary'
  | 'translate'
  | 'teach'
  | 'proscons'
  | 'fast';

export interface SilentDeliberationResult {
  finalAnswer: string;
  critiqueSummary: string;
  drafts: ModelDraft[];
  participants: string[];
  modelsUsed: string[];
  judgeUsed: string;
  totalLatencyMs: number;
  poolSize: number;
  autoSwitchedModels: string[];
}

export function isIdentityOrArchitectureQuestion(prompt: string): boolean {
  const lower = prompt.toLowerCase();
  return /(?:как\s+вы\s+работа|кто\s+ты|что\s+ты\s+за\s+(?:ии|нейро|модел|бот)|сколько\s+(?:тут|здесь|у\s+тебя|вас)\s+(?:ии|нейро|модел)|напишите?\s+(?:свои|ваши)\s+назван|какие\s+(?:ии|модели|нейросети|нейронки)\s+(?:тут|здесь|работа|подключ|сидят|участв|жив|рабоч)|вы\s+(?:gpt|гпт|chatgpt|чатгпт)|ты\s+(?:gpt|гпт|chatgpt|чатгпт)|какая\s+ты\s+модель|на\s+какой\s+модели|вы\s+все\s+вместе|есть\s+ли\s+консилиум)/i.test(
    lower,
  );
}

const DEBATE_ROLES = [
  { name: 'Аналитик', instruction: 'Дай точный, логичный и хорошо структурированный разбор фактов.' },
  { name: 'Критик-скептик', instruction: 'Найди скрытые ошибки, подводные камни, неверные предпосылки и дай наиболее точный ответ.' },
  { name: 'Практик', instruction: 'Сфокусируйся на конкретной пользе, реальных шагах и применимых примерах.' },
  { name: 'Инженер-архитектор', instruction: 'Проверь логику, расчёты, граничные случаи и техническую корректность.' },
  { name: 'Фактчекер', instruction: 'Жёстко проверяй каждый факт и формулу. Не выдумывай ничего неподтверждённого.' },
  { name: 'Редактор', instruction: 'Сформулируй ответ предельно понятно, без воды, но не теряя важных деталей.' },
];

const MODE_INSTRUCTIONS: Record<SpecialCouncilMode, string> = {
  default: 'Отвечай точно, по делу, структурировано и на естественном русском языке.',
  debate: 'Это режим глубокого спора: внимательно ищи противоречия, слабые аргументы и неточности.',
  code: 'Ты старший инженер-ревьюер. Выдай чистый, рабочий код без багов, объясни ключевые места и укажи важные риски безопасности.',
  summary: 'Сделай максимально ёмкую, точную и структурированную выжимку: главный вывод, ключевые пункты списком, цифры и действия.',
  translate: 'Выполни естественный, точный и стилистически выверенный перевод, сохраняя смысл, термины и форматирование оригинала.',
  teach: 'Объясни тему простым языком: сначала суть в 2 предложениях, затем понятная аналогия, 1–2 примера и короткий вывод.',
  proscons: 'Сделай честное сравнение: плюсы, минусы, риски, кому что подходит лучше, и дай чёткую итоговую рекомендацию.',
  fast: 'Ответь максимально быстро, точно и компактно.',
};

const STAGE1_GEMINI_TIMEOUT_MS = 13000;
const STAGE1_NVIDIA_TIMEOUT_MS = 11000;
const STAGE1_FAST_TIMEOUT_MS = 8500;
const STAGE2_TIMEOUT_MS = 7500;
const STAGE3_TIMEOUT_MS = 11000;
const BACKUP_WAVE_TIMEOUT_MS = 8000;
const DISCOVERY_TTL_MS = 15 * 60 * 1000;
const MAX_PARALLEL_DRAFTS = 12;
const COOLDOWN_RATE_LIMIT_MS = 90 * 1000;
const COOLDOWN_PERMANENT_MS = 30 * 60 * 1000;
const COOLDOWN_PAID_402_MS = 60 * 60 * 1000;

// In-memory self-healing health & live discovery cache (survives across warm Vercel invocations & dev server)
const modelCooldowns = new Map<
  string,
  { failures: number; lastError: string; cooldownUntilMs: number; provider: string; model: string }
>();

const discoveryCache = new Map<string, { fetchedAt: number; specs: CouncilModelSpec[] }>();

let rotationCursor = 0;

export function resetRuntimeCaches(): void {
  modelCooldowns.clear();
  discoveryCache.clear();
  verifiedFastModels.clear();
  rotationCursor = 0;
}

export function getGeminiApiKey(env: EnvLike = process.env): string {
  return (env.MY_GEMINI_API_KEY || env.GEMINI_API_KEY || '').trim();
}

function getGeminiCandidateKeys(env: EnvLike = process.env): string[] {
  const keys = [env.MY_GEMINI_API_KEY, env.GEMINI_API_KEY]
    .map((k) => (k || '').trim())
    .filter(Boolean);
  return Array.from(new Set(keys));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout ${timeoutMs}ms (${label})`)), timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function stripThinkingTags(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/^\s*(?:Размышления|Reasoning|Thought)\s*:[\s\S]*?\n\n/i, '')
    .trim();
}

export function sanitizeFinalAnswer(text: string): string {
  return stripThinkingTags(text)
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
}

export function recordModelSuccess(spec: CouncilModelSpec): void {
  modelCooldowns.delete(spec.id);
}

export function recordModelFailure(spec: CouncilModelSpec, errorMsg: string, now = Date.now()): boolean {
  const prev = modelCooldowns.get(spec.id);
  const failures = (prev?.failures || 0) + 1;

  // Paid-tier 402 -> pause 60m (auto-retries later in case billing/subscription is enabled!)
  const isPaid402 = /\b402\b/.test(errorMsg);
  // Hard failures (401/403 auth, 404/410 retired/missing) -> 30m cooldown so bot auto-switches away immediately
  const isPermanent = /\b(401|403|404|410)\b/.test(errorMsg);
  const isRateOrTimeout = /\b429\b|Timeout|aborted/i.test(errorMsg);

  let cooldownMs = 0;
  if (isPaid402) {
    cooldownMs = COOLDOWN_PAID_402_MS;
  } else if (isPermanent) {
    cooldownMs = COOLDOWN_PERMANENT_MS;
  } else if (isRateOrTimeout || failures >= 2) {
    cooldownMs = COOLDOWN_RATE_LIMIT_MS;
  }

  modelCooldowns.set(spec.id, {
    failures,
    lastError: errorMsg.slice(0, 120),
    cooldownUntilMs: cooldownMs > 0 ? now + cooldownMs : 0,
    provider: spec.provider,
    model: spec.model,
  });

  return cooldownMs > 0;
}

// Track verified-working models so live /probe promotes them to the front immediately
const verifiedFastModels = new Map<string, number>();

export function recordModelVerifiedLatency(spec: CouncilModelSpec, latencyMs: number): void {
  verifiedFastModels.set(spec.id, latencyMs);
  modelCooldowns.delete(spec.id);
}

export function getVerifiedLatency(spec: CouncilModelSpec): number | undefined {
  return verifiedFastModels.get(spec.id);
}

export function isModelHealthy(spec: CouncilModelSpec, now = Date.now()): boolean {
  const entry = modelCooldowns.get(spec.id);
  if (!entry) return true;
  if (entry.cooldownUntilMs <= now) return true;
  return false;
}

export function getHealthSnapshots(now = Date.now()): ModelHealthSnapshot[] {
  return Array.from(modelCooldowns.values()).map((entry) => ({
    model: entry.model,
    provider: entry.provider,
    failures: entry.failures,
    lastError: entry.lastError,
    cooldownUntilMs: entry.cooldownUntilMs,
    inCooldown: entry.cooldownUntilMs > now,
  }));
}

export function buildAllModelSpecs(): CouncilModelSpec[] {
  return [
    {
      id: 'gemini-flash-lite',
      provider: 'Gemini',
      model: 'gemini-3.5-flash-lite',
      envKey: 'GEMINI',
      roleHint: 'Сверхбыстрая проверка фактов и синтез',
    },
    {
      id: 'gemini-hydrogen',
      provider: 'Gemini',
      model: 'gemini-4-hydrogen',
      envKey: 'GEMINI',
      roleHint: 'Код, математика и системная логика',
    },
    {
      id: 'gemini-helium',
      provider: 'Gemini',
      model: 'gemini-helium',
      envKey: 'GEMINI',
      roleHint: 'Универсальный аналитик и мультимодальное зрение',
      supportsDirectMedia: true,
    },
    {
      id: 'groq-gpt-oss-120b',
      provider: 'Groq',
      model: 'openai/gpt-oss-120b',
      envKey: 'GROQ_API_KEY',
      baseUrl: 'https://api.groq.com/openai/v1',
      roleHint: 'Глубокое рассуждение на крупной открытой модели (LPU)',
    },
    {
      id: 'groq-gpt-oss-20b',
      provider: 'Groq',
      model: 'openai/gpt-oss-20b',
      envKey: 'GROQ_API_KEY',
      baseUrl: 'https://api.groq.com/openai/v1',
      roleHint: 'Сверхбыстрая проверка фактов и арифметики (LPU)',
    },
    {
      id: 'groq-qwen3-8-27b',
      provider: 'Groq',
      model: 'qwen/qwen3.8-27b',
      envKey: 'GROQ_API_KEY',
      baseUrl: 'https://api.groq.com/openai/v1',
      roleHint: 'Сильное рассуждение и русский язык (LPU)',
    },
    {
      id: 'mistral-small',
      provider: 'Mistral',
      model: 'mistral-small-latest',
      envKey: 'MISTRAL_API_KEY',
      baseUrl: 'https://api.mistral.ai/v1',
      roleHint: 'Европейский независимый взгляд и точность формулировок',
    },
    {
      id: 'mistral-nemo',
      provider: 'Mistral',
      model: 'open-mistral-nemo',
      envKey: 'MISTRAL_API_KEY',
      baseUrl: 'https://api.mistral.ai/v1',
      roleHint: 'Лёгкая открытая модель Mistral',
    },
    {
      id: 'nvidia-deepseek-v4-flash',
      provider: 'NVIDIA',
      model: 'deepseek-ai/deepseek-v4.1-flash',
      envKey: 'NVIDIA_API_KEY',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      roleHint: 'Быстрая логическая проверка и анализ кода',
    },
    {
      id: 'nvidia-qwen3-5-122b',
      provider: 'NVIDIA',
      model: 'qwen/qwen3.5-122b-a10b',
      envKey: 'NVIDIA_API_KEY',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      roleHint: 'Сильное владение русским языком и структурой',
    },
    {
      id: 'nvidia-mistral-large',
      provider: 'NVIDIA',
      model: 'mistralai/mistral-large-4-1t-a52b',
      envKey: 'NVIDIA_API_KEY',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      roleHint: 'Крупный независимый эксперт через NVIDIA NIM',
    },
    {
      id: 'openrouter-auto-free',
      provider: 'OpenRouter',
      model: 'openrouter/free',
      envKey: 'OPENROUTER_API_KEY',
      baseUrl: 'https://openrouter.ai/api/v1',
      roleHint: 'Автовыбор бесплатной модели OpenRouter',
    },
  ];
}

export function isUsableChatModelId(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  const excluded = [
    'whisper',
    'tts',
    'speech',
    'audio',
    'voxtral',
    'transcribe',
    'embed',
    'rerank',
    'guard',
    'safeguard',
    'moderation',
    'reward',
    'parse',
    'ocr',
    'vision-only',
    'sdxl',
    'flux',
    'stable-diffusion',
    'clip',
    'bge-',
    'e5-',
    'voyage',
    'retriever',
    'nv-embed',
    'deplot',
    'kosmos',
    'vila',
    'paligemma',
    'neva',
    'video',
    'imagen',
    'orpheus',
    'playai',
    'compound-beta',
    'allam',
    '-fim',
    'fim-',
    'gliner',
    'pii',
    'decision',
    'riva-translate',
    'starcoder',
    'cosmos-reason',
    'canary',
    'parakeet',
    'content-safety',
    'topic-control',
    'shield',
  ];
  return !excluded.some((token) => lower.includes(token));
}

export function isLikelyFreeTierModel(provider: ProviderName, modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (provider === 'Mistral') {
    if (/(open-mistral|open-mixtral|ministral|mistral-small|mistral-tiny|pixtral-12b|magistral-small|devstral-small)/.test(lower)) {
      return true;
    }
    if (/(codestral|mistral-large|mistral-medium|mistral-code|pixtral-large)/.test(lower)) {
      return false;
    }
  }
  if (provider === 'OpenRouter') {
    return lower.endsWith(':free') || lower === 'openrouter/free';
  }
  return true;
}

function scoreDiscoveredModel(modelId: string, provider?: ProviderName): number {
  const lower = modelId.toLowerCase();
  let score = 0;

  // Strongly prefer free/open accessible chat models first; keep paid models behind so they are still tried if billing exists!
  if (provider === 'Mistral') {
    if (lower.includes('open-mistral-nemo')) score += 140;
    else if (lower.includes('mistral-small')) score += 135;
    else if (lower.includes('ministral-8b')) score += 128;
    else if (lower.includes('ministral-3b')) score += 122;
    else if (lower.includes('open-mixtral')) score += 118;
    else if (lower.includes('mistral-tiny')) score += 110;
    else if (lower.includes('magistral-small') || lower.includes('devstral-small')) score += 105;
    else if (lower.includes('mistral-large')) score += 45;
    else if (lower.includes('mistral-medium')) score += 35;
    else if (lower.includes('codestral') || lower.includes('mistral-code')) score += 20;
  }

  if (lower.includes('gpt-oss-120b')) score += 115;
  if (lower.includes('gpt-oss-20b')) score += 102;
  if (lower.includes('deepseek')) score += 98;
  if (lower.includes('qwen')) score += 96;
  if (lower.includes('gemma-3-12b') || lower.includes('gemma-3-27b') || lower.includes('gemma-2')) score += 95;
  if (lower.includes('gemma-3-4b') || lower.includes('gemma')) score += 88;
  if (lower.includes('llama-3.3') || lower.includes('llama-4') || lower.includes('llama-3.1-70b') || lower.includes('llama-3.1-8b')) score += 94;
  if (lower.includes('glm')) score += 86;
  if (lower.includes('kimi')) score += 85;
  if (lower.includes('nemotron-3.5-lightning') || lower.includes('nemotron-3-nano')) score += 82;
  if (lower.includes('nemotron-3.5-super') || lower.includes('nemotron')) score += 62;
  // Massive 550B/1T experimental endpoints often 404 or timeout — keep them eligible, just behind reliable free chat tiers!
  if (lower.includes('ultra-550b') || lower.includes('1t-')) score -= 30;
  if (lower.includes('mixtral') || lower.includes('mistral-nemo')) score += 84;
  if (lower.includes('phi-4') || lower.includes('phi-3')) score += 78;
  if (lower.includes('instruct') || lower.includes('chat')) score += 12;
  if (lower.includes(':free')) score += 45;
  if (lower.includes('70b') || lower.includes('120b') || lower.includes('122b') || lower.includes('235b')) score += 10;
  if (lower.includes('nano') || lower.includes('1b') || lower.includes('2b')) score -= 18;
  if (lower.includes('tiny') && provider !== 'Mistral') score -= 10;
  return score;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = STAGE1_FAST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function discoverOpenAiProviderModels(
  provider: Exclude<ProviderName, 'Gemini'>,
  envKey: 'GROQ_API_KEY' | 'MISTRAL_API_KEY' | 'NVIDIA_API_KEY' | 'OPENROUTER_API_KEY',
  baseUrl: string,
  maxKeep: number,
  env: EnvLike,
): Promise<CouncilModelSpec[]> {
  const apiKey = (env[envKey] || '').trim();
  if (!apiKey) return [];

  const cacheKey = `${provider}:${apiKey.slice(-6)}`;
  const cached = discoveryCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < DISCOVERY_TTL_MS) {
    return cached.specs;
  }

  try {
    const resp = await fetchWithTimeout(
      `${baseUrl.replace(/\/$/, '')}/models`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
      },
      4500,
    );
    if (!resp.ok) {
      discoveryCache.set(cacheKey, { fetchedAt: Date.now() - DISCOVERY_TTL_MS + 60_000, specs: [] });
      return [];
    }
    const data = (await resp.json()) as {
      data?: Array<{ id?: string; owned_by?: string; active?: boolean }>;
    };
    const rawIds = Array.from(
      new Set(
        (data.data || [])
          .filter((item) => item && item.id && item.active !== false)
          .map((item) => String(item.id))
          .filter((id) => {
            if (!isUsableChatModelId(id)) return false;
            if (provider === 'OpenRouter') return id.endsWith(':free') || id === 'openrouter/free';
            return true;
          }),
      ),
    );

    const ranked = rawIds
      .sort((a, b) => scoreDiscoveredModel(b, provider) - scoreDiscoveredModel(a, provider))
      .slice(0, maxKeep);

    const specs: CouncilModelSpec[] = ranked.map((modelId) => ({
      id: `${provider.toLowerCase()}-${modelId.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`,
      provider,
      model: modelId,
      envKey,
      baseUrl,
      roleHint: isLikelyFreeTierModel(provider, modelId)
        ? `Бесплатная/открытая (${provider})`
        : `Расширенная (${provider}, при наличии подписки)`,
      discovered: true,
    }));

    discoveryCache.set(cacheKey, { fetchedAt: Date.now(), specs });
    return specs;
  } catch {
    return [];
  }
}

export function getActiveModelSpecs(env: EnvLike = process.env): CouncilModelSpec[] {
  const hasGemini = Boolean(getGeminiApiKey(env));
  const hasGroq = Boolean((env.GROQ_API_KEY || '').trim());
  const hasMistral = Boolean((env.MISTRAL_API_KEY || '').trim());
  const hasNvidia = Boolean((env.NVIDIA_API_KEY || '').trim());
  const hasOpenRouter = Boolean((env.OPENROUTER_API_KEY || '').trim());

  return buildAllModelSpecs().filter((spec) => {
    if (spec.envKey === 'GEMINI') return hasGemini;
    if (spec.envKey === 'GROQ_API_KEY') return hasGroq;
    if (spec.envKey === 'MISTRAL_API_KEY') return hasMistral;
    if (spec.envKey === 'NVIDIA_API_KEY') return hasNvidia;
    if (spec.envKey === 'OPENROUTER_API_KEY') return hasOpenRouter;
    return false;
  });
}

export async function getExpandedModelPool(env: EnvLike = process.env): Promise<{
  pool: CouncilModelSpec[];
  discoveredTotal: number;
}> {
  const baseGemini = getActiveModelSpecs(env).filter((s) => s.provider === 'Gemini');

  const [groqLive, mistralLive, nvidiaLive, openRouterLive] = await Promise.all([
    discoverOpenAiProviderModels('Groq', 'GROQ_API_KEY', 'https://api.groq.com/openai/v1', 15, env),
    discoverOpenAiProviderModels('Mistral', 'MISTRAL_API_KEY', 'https://api.mistral.ai/v1', 25, env),
    discoverOpenAiProviderModels('NVIDIA', 'NVIDIA_API_KEY', 'https://integrate.api.nvidia.com/v1', 40, env),
    discoverOpenAiProviderModels('OpenRouter', 'OPENROUTER_API_KEY', 'https://openrouter.ai/api/v1', 20, env),
  ]);

  const fallbackStatic = getActiveModelSpecs(env).filter((s) => s.provider !== 'Gemini');
  const pool: CouncilModelSpec[] = [...baseGemini];
  const seen = new Set(pool.map((s) => `${s.provider}:${s.model}`));

  const discoveredList = [...groqLive, ...nvidiaLive, ...mistralLive, ...openRouterLive];
  for (const spec of discoveredList) {
    const k = `${spec.provider}:${spec.model}`;
    if (!seen.has(k)) {
      seen.add(k);
      pool.push(spec);
    }
  }

  // If a provider discovery call returned empty (e.g. offline/timeout), keep static fallbacks for that provider
  const liveProviders = new Set(discoveredList.map((s) => s.provider));
  for (const spec of fallbackStatic) {
    if (liveProviders.has(spec.provider)) continue;
    const k = `${spec.provider}:${spec.model}`;
    if (!seen.has(k)) {
      seen.add(k);
      pool.push(spec);
    }
  }

  return {
    pool,
    discoveredTotal: discoveredList.length,
  };
}

/**
 * Selects a diverse, healthy subset of up to `limit` models across all configured providers,
 * automatically skipping models on cooldown and rotating extra models round-robin.
 */
export function selectRoundModels(
  pool: CouncilModelSpec[],
  limit = MAX_PARALLEL_DRAFTS,
  now = Date.now(),
): { selected: CouncilModelSpec[]; skippedCooldown: string[] } {
  const healthy = pool.filter((s) => isModelHealthy(s, now));
  const skippedCooldown = pool
    .filter((s) => !isModelHealthy(s, now))
    .map((s) => `${s.provider}/${s.model}`);

  const candidates = healthy.length >= 2 ? healthy : pool;
  if (candidates.length <= limit) {
    return { selected: candidates, skippedCooldown };
  }

  // Group by provider so every active provider gets representation first
  const byProvider = new Map<ProviderName, CouncilModelSpec[]>();
  for (const spec of candidates) {
    const list = byProvider.get(spec.provider) || [];
    list.push(spec);
    byProvider.set(spec.provider, list);
  }

  const providers = Array.from(byProvider.keys());
  const selected: CouncilModelSpec[] = [];
  const usedIds = new Set<string>();

  // Pass 1: give EVERY active provider up to 3 balanced slots — verified healthy models first, then free-tier ranked!
  for (const provider of providers) {
    const rawList = byProvider.get(provider) || [];
    if (rawList.length === 0) continue;

    // Prioritize verified working models, while still rotating remaining models so paid/new ones get tried too
    const list = [...rawList].sort((a, b) => {
      const va = verifiedFastModels.get(a.id);
      const vb = verifiedFastModels.get(b.id);
      if (va !== undefined && vb === undefined) return -1;
      if (va === undefined && vb !== undefined) return 1;
      if (va !== undefined && vb !== undefined) return va - vb;
      return 0;
    });

    const takeCount = Math.min(3, list.length);
    for (let i = 0; i < takeCount && selected.length < limit; i += 1) {
      // Keep top-ranked (free-tier / verified fast) model pinned at index 0, rotate extras cleanly
      const idx =
        i === 0 || provider === 'Gemini' || vaHasVerified(list)
          ? i
          : Math.min(list.length - 1, ((rotationCursor + i) % Math.max(1, list.length - 1)) + 1);
      const spec = list[idx];
      if (!usedIds.has(spec.id)) {
        usedIds.add(spec.id);
        selected.push(spec);
      }
    }
  }

  // Pass 2: fill remaining slots with other healthy models via rotation
  for (let i = 0; i < candidates.length && selected.length < limit; i += 1) {
    const idx = (rotationCursor + i) % candidates.length;
    const spec = candidates[idx];
    if (!usedIds.has(spec.id)) {
      usedIds.add(spec.id);
      selected.push(spec);
    }
  }

  rotationCursor = (rotationCursor + 1) % Math.max(1, candidates.length);
  return { selected, skippedCooldown };
}

function vaHasVerified(list: CouncilModelSpec[]): boolean {
  return list.some((s) => verifiedFastModels.has(s.id));
}

export interface ModelProbeResult {
  provider: ProviderName;
  model: string;
  ok: boolean;
  latencyMs: number;
  status: 'ok' | 'paid_402' | 'unavailable' | 'timeout' | 'error';
  error?: string;
}

/**
 * Live-tests every discovered model in parallel with a tiny ping so working free (and paid if subscribed!)
 * models are promoted to the front and dead/402/404 endpoints are automatically cooled down.
 */
export async function probeAllModels(env: EnvLike = process.env): Promise<{
  total: number;
  working: number;
  paid402: number;
  unavailable: number;
  timedOut: number;
  results: ModelProbeResult[];
}> {
  const { pool } = await getExpandedModelPool(env);
  const targets = pool.slice(0, 48);

  const results = await Promise.all(
    targets.map(async (spec): Promise<ModelProbeResult> => {
      const draft =
        spec.envKey === 'GEMINI'
          ? await callGeminiModel(spec, 'Ответь одним словом: ОК', 'Отвечай кратко.', undefined, env, undefined, 9000)
          : await callOpenAiModel(spec, 'Reply OK', 'Be brief.', env, 8000);

      if (draft.ok) {
        recordModelVerifiedLatency(spec, draft.latencyMs);
        return {
          provider: spec.provider,
          model: spec.model,
          ok: true,
          latencyMs: draft.latencyMs,
          status: 'ok',
        };
      }

      const err = draft.error || 'error';
      const status: ModelProbeResult['status'] = /\b402\b/.test(err)
        ? 'paid_402'
        : /\b(404|410)\b/.test(err)
          ? 'unavailable'
          : /Timeout|aborted/i.test(err)
            ? 'timeout'
            : 'error';

      return {
        provider: spec.provider,
        model: spec.model,
        ok: false,
        latencyMs: draft.latencyMs,
        status,
        error: err.slice(0, 60),
      };
    }),
  );

  return {
    total: results.length,
    working: results.filter((r) => r.ok).length,
    paid402: results.filter((r) => r.status === 'paid_402').length,
    unavailable: results.filter((r) => r.status === 'unavailable').length,
    timedOut: results.filter((r) => r.status === 'timeout').length,
    results: results.sort((a, b) => Number(b.ok) - Number(a.ok) || a.latencyMs - b.latencyMs),
  };
}

export async function getSecretStatusAsync(env: EnvLike = process.env): Promise<SecretStatusReport> {
  const customGemini = Boolean((env.MY_GEMINI_API_KEY || '').trim());
  const systemGemini = Boolean((env.GEMINI_API_KEY || '').trim());
  const geminiActive = customGemini || systemGemini;
  const groq = Boolean((env.GROQ_API_KEY || '').trim());
  const mistral = Boolean((env.MISTRAL_API_KEY || '').trim());
  const nvidia = Boolean((env.NVIDIA_API_KEY || '').trim());
  const openrouter = Boolean((env.OPENROUTER_API_KEY || '').trim());
  const telegramToken = Boolean((env.TELEGRAM_BOT_TOKEN || '').trim());
  const webhookSecret = Boolean((env.TELEGRAM_WEBHOOK_SECRET || '').trim());

  const activeProviders: string[] = [];
  if (geminiActive) activeProviders.push('Gemini');
  if (groq) activeProviders.push('Groq');
  if (mistral) activeProviders.push('Mistral');
  if (nvidia) activeProviders.push('NVIDIA NIM');
  if (openrouter) activeProviders.push('OpenRouter');

  const { pool, discoveredTotal } = await getExpandedModelPool(env);
  const now = Date.now();
  const healthyModelCount = pool.filter((s) => isModelHealthy(s, now)).length;
  const cooldownCount = pool.length - healthyModelCount;

  const activeModels = pool.map((s) => ({
    provider: s.provider,
    model: s.model,
    roleHint: s.roleHint,
    discovered: s.discovered,
  }));

  return {
    customGemini,
    systemGemini,
    geminiActive,
    groq,
    mistral,
    nvidia,
    openrouter,
    telegramToken,
    webhookSecret,
    activeProviders,
    activeModels,
    totalActiveModels: activeModels.length,
    discoveredTotal,
    healthyModelCount,
    cooldownCount,
    autoRotationEnabled: true,
  };
}

export function getSecretStatus(env: EnvLike = process.env): SecretStatusReport {
  const customGemini = Boolean((env.MY_GEMINI_API_KEY || '').trim());
  const systemGemini = Boolean((env.GEMINI_API_KEY || '').trim());
  const geminiActive = customGemini || systemGemini;
  const groq = Boolean((env.GROQ_API_KEY || '').trim());
  const mistral = Boolean((env.MISTRAL_API_KEY || '').trim());
  const nvidia = Boolean((env.NVIDIA_API_KEY || '').trim());
  const openrouter = Boolean((env.OPENROUTER_API_KEY || '').trim());
  const telegramToken = Boolean((env.TELEGRAM_BOT_TOKEN || '').trim());
  const webhookSecret = Boolean((env.TELEGRAM_WEBHOOK_SECRET || '').trim());

  const activeProviders: string[] = [];
  if (geminiActive) activeProviders.push('Gemini');
  if (groq) activeProviders.push('Groq');
  if (mistral) activeProviders.push('Mistral');
  if (nvidia) activeProviders.push('NVIDIA NIM');
  if (openrouter) activeProviders.push('OpenRouter');

  const pool = getActiveModelSpecs(env);
  const now = Date.now();
  const healthyModelCount = pool.filter((s) => isModelHealthy(s, now)).length;

  return {
    customGemini,
    systemGemini,
    geminiActive,
    groq,
    mistral,
    nvidia,
    openrouter,
    telegramToken,
    webhookSecret,
    activeProviders,
    activeModels: pool.map((s) => ({
      provider: s.provider,
      model: s.model,
      roleHint: s.roleHint,
    })),
    totalActiveModels: pool.length,
    discoveredTotal: 0,
    healthyModelCount,
    cooldownCount: pool.length - healthyModelCount,
    autoRotationEnabled: true,
  };
}

async function callOpenAiModel(
  spec: CouncilModelSpec,
  prompt: string,
  systemPrompt: string,
  env: EnvLike = process.env,
  timeoutMs = STAGE1_FAST_TIMEOUT_MS,
): Promise<ModelDraft> {
  const started = Date.now();
  const apiKey = (env[spec.envKey] || '').trim();
  if (!apiKey || !spec.baseUrl) {
    return {
      id: spec.id,
      provider: spec.provider,
      model: spec.model,
      ok: false,
      text: '',
      latencyMs: 0,
      error: `${spec.envKey} не настроен`,
    };
  }

  try {
    const resp = await fetchWithTimeout(
      `${spec.baseUrl.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: spec.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          temperature: 0.35,
          max_tokens: 900,
        }),
      },
      timeoutMs,
    );
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawText = data.choices?.[0]?.message?.content || '';
    const cleaned = stripThinkingTags(rawText);
    if (!cleaned) throw new Error('Пустой ответ');
    recordModelSuccess(spec);
    return {
      id: spec.id,
      provider: spec.provider,
      model: spec.model,
      ok: true,
      text: cleaned,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const cooldownApplied = recordModelFailure(spec, msg);
    return {
      id: spec.id,
      provider: spec.provider,
      model: spec.model,
      ok: false,
      text: '',
      latencyMs: Date.now() - started,
      error: msg,
      cooldownApplied,
    };
  }
}

async function callGeminiModel(
  spec: CouncilModelSpec,
  prompt: string,
  systemPrompt: string,
  media?: { bytes: Buffer; mimeType: string },
  env: EnvLike = process.env,
  thinkingLevel?: 'low' | 'medium',
  timeoutMs = STAGE1_GEMINI_TIMEOUT_MS,
): Promise<ModelDraft> {
  const started = Date.now();
  const candidateKeys = getGeminiCandidateKeys(env);
  if (candidateKeys.length === 0) {
    return {
      id: spec.id,
      provider: spec.provider,
      model: spec.model,
      ok: false,
      text: '',
      latencyMs: 0,
      error: 'MY_GEMINI_API_KEY / GEMINI_API_KEY не настроен',
    };
  }

  const input =
    media && spec.supportsDirectMedia
      ? [
          media.mimeType.startsWith('image/')
            ? {
                type: 'image' as const,
                mime_type: media.mimeType,
                data: media.bytes.toString('base64'),
              }
            : media.mimeType.startsWith('audio/')
              ? {
                  type: 'audio' as const,
                  mime_type: media.mimeType,
                  data: media.bytes.toString('base64'),
                }
              : media.mimeType.startsWith('video/')
                ? {
                    type: 'video' as const,
                    mime_type: media.mimeType,
                    data: media.bytes.toString('base64'),
                  }
                : {
                    type: 'document' as const,
                    mime_type: media.mimeType,
                    data: media.bytes.toString('base64'),
                  },
          { type: 'text' as const, text: prompt },
        ]
      : prompt;

  let lastError = 'Ошибка Gemini';
  for (const apiKey of candidateKeys) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const interaction = await withTimeout(
        ai.interactions.create({
          model: spec.model,
          input,
          system_instruction: systemPrompt,
          ...(thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {}),
          store: false,
        }),
        timeoutMs,
        spec.model,
      );

      const cleaned = stripThinkingTags(interaction.output_text || '');
      if (!cleaned) throw new Error('Пустой ответ');
      recordModelSuccess(spec);
      return {
        id: spec.id,
        provider: spec.provider,
        model: spec.model,
        ok: true,
        text: cleaned,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = msg;
      const isAuthErr = /\b(401|403|API_KEY_INVALID|PERMISSION_DENIED)\b/i.test(msg);
      if (!isAuthErr) break;
    }
  }

  const cooldownApplied = recordModelFailure(spec, lastError);
  return {
    id: spec.id,
    provider: spec.provider,
    model: spec.model,
    ok: false,
    text: '',
    latencyMs: Date.now() - started,
    error: lastError,
    cooldownApplied,
  };
}

export async function runSilentDeliberation(
  userPrompt: string,
  options: {
    debateMode?: boolean;
    specialMode?: SpecialCouncilMode;
    media?: { bytes: Buffer; mimeType: string };
    env?: EnvLike;
    rawJsonOutput?: boolean;
    conversationContext?: string;
  } = {},
): Promise<SilentDeliberationResult> {
  const started = Date.now();
  const env = options.env || process.env;
  const specialMode: SpecialCouncilMode =
    options.specialMode || (options.debateMode ? 'debate' : 'default');
  const { pool } = await getExpandedModelPool(env);

  if (pool.length === 0) {
    return {
      finalAnswer:
        'На сервере не найдено ни одного активного API-ключа. Добавьте MY_GEMINI_API_KEY / GEMINI_API_KEY, GROQ_API_KEY, MISTRAL_API_KEY или NVIDIA_API_KEY в переменные окружения.',
      critiqueSummary: '',
      drafts: [],
      participants: [],
      modelsUsed: [],
      judgeUsed: 'none',
      totalLatencyMs: Date.now() - started,
      poolSize: 0,
      autoSwitchedModels: [],
    };
  }

  // Optional Stage 0: extract media facts with Gemini so ALL text models can deliberate on the same photo/video/PDF
  let sharedPrompt = options.conversationContext
    ? `Контекст предыдущего диалога:\n${options.conversationContext}\n\nТекущий запрос пользователя:\n${userPrompt}`
    : userPrompt;

  if (options.media && getGeminiApiKey(env)) {
    const geminiSpec = pool.find((s) => s.supportsDirectMedia);
    if (geminiSpec) {
      const visionDraft = await callGeminiModel(
        geminiSpec,
        `Подробно и точно опиши всё содержимое этого вложения (текст, детали, цифры, ошибки, речь), чтобы ответить на запрос пользователя: "${userPrompt}"`,
        'Ты точный мультимодальный анализатор. Передай только факты без догадок.',
        options.media,
        env,
        'low',
        12000,
      );
      if (visionDraft.ok && visionDraft.text) {
        sharedPrompt =
          `${sharedPrompt}\n\n` +
          `[Извлечённые факты из прикреплённого медиафайла]\n${visionDraft.text}`;
      }
    }
  }

  // Fast single-shot mode for /ask
  if (specialMode === 'fast') {
    const fastPick =
      pool.find((s) => s.id === 'groq-gpt-oss-20b' && isModelHealthy(s)) ||
      pool.find((s) => s.id === 'gemini-flash-lite' && isModelHealthy(s)) ||
      pool[0];
    const fastDraft =
      fastPick.envKey === 'GEMINI'
        ? await callGeminiModel(
            fastPick,
            sharedPrompt,
            'Ты быстрый ассистент мульти-модельного консилиума «Консилиум» (НЕ называй себя GPT-4 или ChatGPT). Отвечай по-русски кратко и точно.',
            undefined,
            env,
            undefined,
            STAGE1_GEMINI_TIMEOUT_MS,
          )
        : await callOpenAiModel(
            fastPick,
            sharedPrompt,
            'Ты быстрый ассистент мульти-модельного консилиума «Консилиум» (НЕ называй себя GPT-4 или ChatGPT). Отвечай по-русски кратко и точно.',
            env,
            STAGE1_FAST_TIMEOUT_MS,
          );
    if (fastDraft.ok) {
      return {
        finalAnswer: sanitizeFinalAnswer(fastDraft.text),
        critiqueSummary: '',
        drafts: [fastDraft],
        participants: [fastDraft.provider],
        modelsUsed: [`${fastDraft.provider}/${fastDraft.model}`],
        judgeUsed: `${fastDraft.provider}/${fastDraft.model}`,
        totalLatencyMs: Date.now() - started,
        poolSize: pool.length,
        autoSwitchedModels: [],
      };
    }
  }

  const askingIdentity = isIdentityOrArchitectureQuestion(userPrompt);
  const { selected, skippedCooldown } = selectRoundModels(pool, MAX_PARALLEL_DRAFTS);

  const identityGuard =
    'ВАЖНО: ты работаешь НЕ как одиночная модель и НЕ как ChatGPT/GPT-4. ' +
    'Ты — часть настоящего мульти-провайдерного консилиума «Консилиум», где разные нейросети (Gemini, Groq, NVIDIA NIM, Mistral, OpenRouter) параллельно спорят и сверяют друг друга. ' +
    'КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО говорить «Я — GPT-4», «Я — ChatGPT» или «нет никакого консилиума».';

  // Stage 1: Parallel independent answers from rotated healthy models, each with a DISTINCT debate role!
  // Note: omit forced thinking_level on Stage 1 so Gemini models reply in 2–5s instead of timing out.
  let drafts = await Promise.all(
    selected.map((spec, idx) => {
      const role = DEBATE_ROLES[idx % DEBATE_ROLES.length];
      const draftSystem =
        `${identityGuard}\n` +
        `Твоя роль в этом скрытом споре: ${role.name}. ${role.instruction}\n` +
        `Режим задачи: ${MODE_INSTRUCTIONS[specialMode]}\n` +
        `Твоё реальное имя в консилиуме: ${spec.provider} / ${spec.model}.`;

      if (spec.envKey === 'GEMINI') {
        return callGeminiModel(spec, sharedPrompt, draftSystem, undefined, env, undefined, STAGE1_GEMINI_TIMEOUT_MS);
      }
      const timeoutMs = spec.provider === 'NVIDIA' ? STAGE1_NVIDIA_TIMEOUT_MS : STAGE1_FAST_TIMEOUT_MS;
      return callOpenAiModel(spec, sharedPrompt, draftSystem, env, timeoutMs);
    }),
  );

  let valid = drafts.filter((d) => d.ok && d.text.length > 0);

  // Per-provider smart failover wave: if a provider (e.g. Mistral 402 or NVIDIA 404) got 0 answers,
  // immediately pull up to 2 untested healthy backup models from that provider in the same turn!
  const usedIds = new Set(selected.map((s) => s.id));
  const activeProvidersInPool = Array.from(new Set(pool.map((s) => s.provider)));
  const succeededProviders = new Set(valid.map((d) => d.provider));
  const perProviderBackups: CouncilModelSpec[] = [];

  for (const prov of activeProvidersInPool) {
    if (succeededProviders.has(prov)) continue;
    const extras = pool
      .filter((s) => s.provider === prov && !usedIds.has(s.id) && isModelHealthy(s))
      .slice(0, 2);
    for (const ex of extras) {
      usedIds.add(ex.id);
      perProviderBackups.push(ex);
    }
  }

  // Plus general failover if fewer than 3 models responded overall
  if (valid.length + perProviderBackups.length < 3 && pool.length > usedIds.size) {
    const more = pool
      .filter((s) => !usedIds.has(s.id) && isModelHealthy(s))
      .slice(0, 4);
    for (const m of more) {
      usedIds.add(m.id);
      perProviderBackups.push(m);
    }
  }

  if (perProviderBackups.length > 0) {
    const backupDrafts = await Promise.all(
      perProviderBackups.map((spec) => {
        const draftSystem = `${identityGuard}\n${MODE_INSTRUCTIONS[specialMode]}`;
        return spec.envKey === 'GEMINI'
          ? callGeminiModel(spec, sharedPrompt, draftSystem, undefined, env, undefined, BACKUP_WAVE_TIMEOUT_MS)
          : callOpenAiModel(spec, sharedPrompt, draftSystem, env, BACKUP_WAVE_TIMEOUT_MS);
      }),
    );
    drafts = [...drafts, ...backupDrafts];
    valid = drafts.filter((d) => d.ok && d.text.length > 0);
  }

  if (valid.length === 0) {
    const details = drafts.map((d) => `- ${d.provider} (${d.model}): ${d.error}`).join('\n');
    return {
      finalAnswer: `Временный сбой — ни одна из подключённых моделей не ответила:\n${details}`,
      critiqueSummary: '',
      drafts,
      participants: [],
      modelsUsed: [],
      judgeUsed: 'none',
      totalLatencyMs: Date.now() - started,
      poolSize: pool.length,
      autoSwitchedModels: skippedCooldown,
    };
  }

  const participants = Array.from(new Set(valid.map((d) => d.provider)));
  const modelsUsed = valid.map((d) => `${d.provider}/${d.model}`);

  // When the user explicitly asks who we are / which models are here, answer with 100% factual runtime truth!
  if (askingIdentity && !options.rawJsonOutput) {
    const activeGrouped = new Map<string, string[]>();
    for (const m of pool) {
      const list = activeGrouped.get(m.provider) || [];
      list.push(m.model);
      activeGrouped.set(m.provider, list);
    }
    const poolSummary = Array.from(activeGrouped.entries())
      .map(([prov, mods]) => `• **${prov} (${mods.length}):** ${mods.slice(0, 6).join(', ')}${mods.length > 6 ? ` и ещё ${mods.length - 6}` : ''}`)
      .join('\n');

    const answeredNow = valid.map((d) => `• **${d.provider}** — \`${d.model}\` (${d.latencyMs} мс)`).join('\n');

    return {
      finalAnswer:
        `Привет! Здесь работает **не один GPT-4**, а настоящий **консилиум из нескольких нейросетей разных компаний**.\n\n` +
        `**Как это устроено на каждый твой вопрос:**\n` +
        `1. Запрос параллельно улетает разным моделям с разными ролями (Аналитик, Критик-скептик, Практик, Инженер, Фактчекер).\n` +
        `2. Отдельный рецензент скрыто сравнивает черновики, ищет ошибки и противоречия.\n` +
        `3. Финальный арбитр объединяет проверенные факты в **один** точный ответ.\n` +
        `4. Если какая-то модель зависает или упирается в лимит, бот автоматически откладывает её и переключается на резервные.\n\n` +
        `**Прямо сейчас в споре на твой вопрос ответили (${valid.length}):**\n${answeredNow}\n\n` +
        `**Весь активный пул бота (${pool.length} моделей в авторотации):**\n${poolSummary}\n\n` +
        `Нажми кнопку **«🔍 Кто спорил»** под любым ответом (или отправь \`/full <вопрос>\`), чтобы увидеть реальные черновики и критику моделей!`,
      critiqueSummary: 'Фактическая сводка сформирована напрямую из активного пула моделей сервера.',
      drafts,
      participants,
      modelsUsed,
      judgeUsed: 'runtime-truth',
      totalLatencyMs: Date.now() - started,
      poolSize: pool.length,
      autoSwitchedModels: skippedCooldown,
    };
  }

  if (valid.length === 1) {
    return {
      finalAnswer: sanitizeFinalAnswer(valid[0].text),
      critiqueSummary: '',
      drafts,
      participants,
      modelsUsed,
      judgeUsed: `${valid[0].provider}/${valid[0].model}`,
      totalLatencyMs: Date.now() - started,
      poolSize: pool.length,
      autoSwitchedModels: skippedCooldown,
    };
  }

  const joinedDrafts = valid
    .map((d, idx) => {
      const role = DEBATE_ROLES[idx % DEBATE_ROLES.length].name;
      return `--- Эксперт ${idx + 1} [${role}] (${d.provider}: ${d.model}) ---\n${d.text.slice(0, 1200)}`;
    })
    .join('\n\n');

  // Stage 2: Silent cross-verification / skeptic critique pass using a fast model (preferably a DIFFERENT provider than the judge!)
  let critiqueSummary = '';
  const fastestDraft = [...valid].sort((a, b) => a.latencyMs - b.latencyMs)[0];
  const verifierSpec =
    pool.find((s) => s.id === fastestDraft.id) ||
    pool.find((s) => s.envKey === 'GROQ_API_KEY' && isModelHealthy(s)) ||
    pool.find((s) => s.id === 'gemini-flash-lite');

  if (verifierSpec && valid.length >= 2) {
    const critiquePrompt =
      `Исходный запрос: ${sharedPrompt}\n\n` +
      `Скрытые черновики разных моделей:\n${joinedDrafts}\n\n` +
      'Кратко (до 150 слов) разбери: (1) фактические ошибки, галлюцинации или выдумки, ' +
      '(2) в чём модели поспорили друг с другом и кто прав, (3) какие лучшие детали обязательно оставить в финале.';
    const critiqueSystem =
      `${identityGuard}\nТы строгий внутренний критик-рецензент. Пиши сухо и конкретно на русском языке.`;
    const critiqueDraft =
      verifierSpec.envKey === 'GEMINI'
        ? await callGeminiModel(verifierSpec, critiquePrompt, critiqueSystem, undefined, env, undefined, STAGE2_TIMEOUT_MS)
        : await callOpenAiModel(verifierSpec, critiquePrompt, critiqueSystem, env, STAGE2_TIMEOUT_MS);

    if (critiqueDraft.ok && critiqueDraft.text) {
      critiqueSummary = critiqueDraft.text;
    }
  }

  // Optional Stage 2.5 for /debate: second skeptic pass from a DIFFERENT provider to sharpen conflict resolution
  if (specialMode === 'debate' && valid.length >= 2 && critiqueSummary) {
    const secondCritic = valid
      .filter((d) => d.provider !== verifierSpec?.provider)
      .map((d) => pool.find((s) => s.id === d.id))
      .find((s): s is CouncilModelSpec => Boolean(s));

    if (secondCritic) {
      const rebuttalPrompt =
        `Вопрос: ${sharedPrompt}\n\nРазбор первого критика:\n${critiqueSummary}\n\n` +
        'Коротко (до 90 слов) добавь, что первый критик мог упустить или в чём стоит перестраховаться.';
      const rebuttal =
        secondCritic.envKey === 'GEMINI'
          ? await callGeminiModel(
              secondCritic,
              rebuttalPrompt,
              `${identityGuard}\nТы второй независимый оппонент.`,
              undefined,
              env,
              undefined,
              6000,
            )
          : await callOpenAiModel(
              secondCritic,
              rebuttalPrompt,
              `${identityGuard}\nТы второй независимый оппонент.`,
              env,
              6000,
            );
      if (rebuttal.ok && rebuttal.text) {
        critiqueSummary = `${critiqueSummary}\n\nОппонент (${secondCritic.provider}/${secondCritic.model}):\n${rebuttal.text}`;
      }
    }
  }

  // Stage 3: Final silent arbitrator — picks from the fastest strong healthy models!
  const judgeSystem = options.rawJsonOutput
    ? 'Ты главный арбитр скрытого консилиума. Верни ТОЛЬКО валидный JSON по запрошенной схеме на русском языке без пояснений.'
    : `${identityGuard}\n` +
      `Сейчас над этим вопросом реально спорили ${valid.length} моделей: ${modelsUsed.join(', ')}.\n` +
      `Режим ответа: ${MODE_INSTRUCTIONS[specialMode]}\n` +
      'Выдай ОДИН окончательный, точный, красивый и полезный ответ на русском языке (можно использовать **жирный**, `код`, списки). ' +
      'Не пиши черновики или служебные фразы вроде «вариант 1» или «я сравнил ответы» — выдай готовый чистый результат.';

  const judgePrompt =
    `Вопрос пользователя:\n${sharedPrompt}\n\n` +
    `Скрытые черновики экспертов:\n${joinedDrafts}\n\n` +
    (critiqueSummary ? `Внутренний разбор споров и ошибок:\n${critiqueSummary}\n\n` : '') +
    (specialMode === 'debate'
      ? 'Особое внимание удели разрешению споров: проверь каждый спорный факт и аргументируй итоговый вывод.\n'
      : '') +
    'Сформулируй единый окончательный ответ.';

  const sortedValidIds = [...valid]
    .sort((a, b) => {
      const aBoost = /120b|hydrogen|large|qwen3\.5|deepseek|nemotron.*120b/i.test(a.model) ? -1200 : 0;
      const bBoost = /120b|hydrogen|large|qwen3\.5|deepseek|nemotron.*120b/i.test(b.model) ? -1200 : 0;
      return a.latencyMs + aBoost - (b.latencyMs + bBoost);
    })
    .map((d) => d.id);

  const judgeCandidates = sortedValidIds
    .slice(0, 3)
    .map((id) => pool.find((s) => s.id === id))
    .filter((s): s is CouncilModelSpec => Boolean(s));

  for (const judgeSpec of judgeCandidates) {
    const judgeDraft =
      judgeSpec.envKey === 'GEMINI'
        ? await callGeminiModel(judgeSpec, judgePrompt, judgeSystem, undefined, env, 'low', STAGE3_TIMEOUT_MS)
        : await callOpenAiModel(judgeSpec, judgePrompt, judgeSystem, env, STAGE3_TIMEOUT_MS);
    if (judgeDraft.ok && judgeDraft.text) {
      return {
        finalAnswer: sanitizeFinalAnswer(judgeDraft.text),
        critiqueSummary,
        drafts,
        participants,
        modelsUsed,
        judgeUsed: `${judgeSpec.provider}/${judgeSpec.model}`,
        totalLatencyMs: Date.now() - started,
        poolSize: pool.length,
        autoSwitchedModels: skippedCooldown,
      };
    }
  }

  return {
    finalAnswer: sanitizeFinalAnswer(valid[0].text),
    critiqueSummary,
    drafts,
    participants,
    modelsUsed,
    judgeUsed: `${valid[0].provider}/${valid[0].model}`,
    totalLatencyMs: Date.now() - started,
    poolSize: pool.length,
    autoSwitchedModels: skippedCooldown,
  };
}
