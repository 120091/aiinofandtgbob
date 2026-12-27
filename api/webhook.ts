import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';
import {
  getGeminiApiKey,
  getSecretStatusAsync,
  probeAllModels,
  runSilentDeliberation,
  type SilentDeliberationResult,
  type SpecialCouncilMode,
} from './_council.js';
import {
  buildAnswerActionKeyboard,
  buildBotCommands,
  buildMainMenuKeyboard,
  extractCsvTable,
  markdownToTelegramHtml,
  parseQuizJson,
  splitTelegramChunks,
} from './_tg_format.js';
import {
  buildDynamicAppPrompt,
  buildMiniAppUrl,
  compressWidgetHtml,
  detectCodeArtifacts,
  isMiniAppBuildRequest,
  safeWrapMiniAppHtml,
} from './_apps.js';
import {
  applyMultiFileEditPr,
  closeGitHubPr,
  listRepoFiles,
  mergeGitHubPr,
  parseRepoEditPlan,
  parseTargetFilesList,
  readRepoFile,
} from './_github_dev.js';
import {
  createGitHubEvolutionPr,
  getCustomCommand,
  isBotEvolutionAllowed,
  listCustomCommands,
  parseCustomCommandFromAi,
  registerCustomCommand,
  removeCustomCommand,
} from './_plugins.js';

type VercelRequest = IncomingMessage & {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  method?: string;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => VercelResponse;
};

interface TelegramFile {
  file_id: string;
  file_size?: number;
  mime_type?: string;
  file_name?: string;
}

interface TelegramUser {
  id: number;
  username?: string;
  first_name?: string;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type?: string };
  text?: string;
  caption?: string;
  photo?: TelegramFile[];
  voice?: TelegramFile;
  audio?: TelegramFile;
  video?: TelegramFile;
  video_note?: TelegramFile;
  document?: TelegramFile;
  reply_to_message?: TelegramMessage;
}

interface TelegramCallbackQuery {
  id: string;
  from?: TelegramUser;
  data?: string;
  message?: {
    message_id: number;
    chat: { id: number; type?: string };
    text?: string;
  };
}

interface TelegramWidgetQuery {
  id: string;
  from?: TelegramUser;
  data?: string;
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  widget_query?: TelegramWidgetQuery;
}

// Warm serverless caches for interactive inline buttons & lightweight follow-up memory
const runCache = new Map<string, SilentDeliberationResult>();
const chatMemory = new Map<number, Array<{ role: 'user' | 'bot'; text: string }>>();
const MAX_RUN_CACHE = 40;
const MAX_MEMORY_TURNS = 6;

function resolveAppOrigin(hostHeader?: string): string {
  const configured = (process.env.APP_PUBLIC_URL || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) return configured.replace(/\/$/, '');
  const cleanHost = (hostHeader || '').trim();
  if (cleanHost) {
    const proto = cleanHost.includes('localhost') || cleanHost.startsWith('127.') ? 'http' : 'https';
    return `${proto}://${cleanHost}`;
  }
  const vercelUrl = (process.env.VERCEL_URL || '').trim();
  if (vercelUrl) return `https://${vercelUrl.replace(/^https?:\/\//, '')}`;
  return '';
}

function getAllBotCommands() {
  return buildBotCommands(
    listCustomCommands().map((c) => ({ command: c.command, description: c.description })),
  );
}

async function sendInteractiveAppMessage(
  chatId: number,
  title: string,
  description: string,
  html: string,
  appOrigin: string,
  extraButtons: Array<Array<{ text: string; callback_data?: string; web_app?: { url: string } }>> = [],
): Promise<{ delivered: 'widget' | 'miniapp' | 'file' }> {
  const stats = compressWidgetHtml(html);

  // 1. Try native Telegram Bot API 10.4 in-message HTML Widget first when size fits (≤32 KB raw, ≤4 KB zlib)
  if (stats.fitsBotApi104) {
    const widgetRes = await tgCall('sendWidget', {
      chat_id: chatId,
      html,
      caption: `${title} — ${description}`.slice(0, 200),
      allow_queries: true,
    }).catch(() => null);
    if (widgetRes?.ok) return { delivered: 'widget' };
  }

  // 2. Seamless production fallback: signed, strictly sandboxed Telegram Mini App button
  const appLink = appOrigin
    ? buildMiniAppUrl(appOrigin, html, process.env.TELEGRAM_WEBHOOK_SECRET)
    : null;

  if (appLink?.fitsUrl && appLink.url) {
    const sizeInfo = `${(stats.zlibBytes / 1024).toFixed(1)} КБ (zlib)`;
    await sendFormattedMessage(
      chatId,
      `${title}\n\n${description}\n\n` +
        `• Формат: HTML/JS песочница без доступа к сети (${sizeInfo})\n` +
        `• Отправку прямо внутрь пузыря (` + '`sendWidget`' + `) Telegram пока ограничивает для обычных ботов — ` +
        `поэтому приложение открывается мгновенно внутри Telegram по кнопке ниже.`,
      {
        inline_keyboard: [
          [{ text: '🚀 Открыть приложение в TG', web_app: { url: appLink.url } }],
          ...extraButtons,
        ],
      },
    );
    return { delivered: 'miniapp' };
  }

  // 3. Fallback if app is too large for URL or no public origin is configured: send runnable standalone HTML file
  await sendTelegramFile(
    chatId,
    'sendDocument',
    'document',
    Buffer.from(html, 'utf8'),
    'app.html',
    'text/html',
    `${title} — открой в браузере (самодостаточный HTML-виджет).`,
  );
  return { delivered: 'file' };
}

function saveRunTrace(result: SilentDeliberationResult): string {
  const id = crypto.randomBytes(4).toString('hex');
  runCache.set(id, result);
  if (runCache.size > MAX_RUN_CACHE) {
    const firstKey = runCache.keys().next().value;
    if (firstKey) runCache.delete(firstKey);
  }
  return id;
}

function appendMemory(chatId: number, role: 'user' | 'bot', text: string): void {
  const list = chatMemory.get(chatId) || [];
  list.push({ role, text: text.slice(0, 600) });
  if (list.length > MAX_MEMORY_TURNS) list.splice(0, list.length - MAX_MEMORY_TURNS);
  chatMemory.set(chatId, list);
}

function formatMemory(chatId: number): string {
  const list = chatMemory.get(chatId);
  if (!list || list.length === 0) return '';
  return list.map((m) => `${m.role === 'user' ? 'Пользователь' : 'Консилиум'}: ${m.text}`).join('\n');
}

function readHeader(req: VercelRequest, name: string): string {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] || '';
  return val || '';
}

function safeSecretEqual(actual: string, expected: string): boolean {
  if (!actual || !expected) return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function readJsonBody(req: VercelRequest): Promise<unknown> {
  if (req.body !== undefined) {
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function tgCall(method: string, payload: Record<string, unknown>): Promise<{ ok?: boolean; result?: unknown }> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');
  const resp = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    12000,
  );
  return (await resp.json()) as { ok?: boolean; result?: unknown; description?: string };
}

async function sendFormattedMessage(
  chatId: number,
  markdownText: string,
  replyMarkup?: unknown,
  editMessageId?: number,
): Promise<void> {
  const safeMd = markdownText.trim() || 'Не удалось сформировать ответ.';
  const chunks = splitTelegramChunks(safeMd, 3500);

  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    const html = markdownToTelegramHtml(chunks[i]);
    const extra: Record<string, unknown> = isLast && replyMarkup ? { reply_markup: replyMarkup } : {};

    if (i === 0 && editMessageId) {
      const editRes = await tgCall('editMessageText', {
        chat_id: chatId,
        message_id: editMessageId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...extra,
      }).catch(() => null);

      if (editRes?.ok) continue;

      // Fallback plain text if HTML entity rejected
      const plainEdit = await tgCall('editMessageText', {
        chat_id: chatId,
        message_id: editMessageId,
        text: chunks[i],
        disable_web_page_preview: true,
        ...extra,
      }).catch(() => null);
      if (plainEdit?.ok) continue;
    }

    const sendRes = await tgCall('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    }).catch(() => null);

    if (!sendRes?.ok) {
      await tgCall('sendMessage', {
        chat_id: chatId,
        text: chunks[i],
        disable_web_page_preview: true,
        ...extra,
      });
    }
  }
}

async function sendTelegramFile(
  chatId: number,
  method: 'sendDocument' | 'sendAudio',
  fieldName: 'document' | 'audio',
  buffer: Buffer,
  filename: string,
  mimeType: string,
  caption?: string,
): Promise<void> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is missing');

  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append(fieldName, new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
  if (caption) form.append('caption', caption.slice(0, 900));

  const resp = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/${method}`,
    { method: 'POST', body: form },
    25000,
  );
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`Telegram ${method} HTTP ${resp.status}: ${body.slice(0, 180)}`);
  }
}

async function downloadTelegramFile(
  fileId: string,
): Promise<{ bytes: Buffer; filePath: string } | null> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return null;
  const infoResp = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
    { method: 'GET' },
    10000,
  );
  if (!infoResp.ok) return null;
  const info = (await infoResp.json()) as { ok?: boolean; result?: { file_path?: string } };
  const filePath = info.result?.file_path;
  if (!info.ok || !filePath) return null;

  const fileResp = await fetchWithTimeout(
    `https://api.telegram.org/file/bot${token}/${filePath}`,
    { method: 'GET' },
    18000,
  );
  if (!fileResp.ok) return null;
  const arrayBuf = await fileResp.arrayBuffer();
  return { bytes: Buffer.from(arrayBuf), filePath };
}

async function transcribeWithGroq(audioBytes: Buffer, filename = 'voice.ogg'): Promise<string | null> {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  if (!apiKey) return null;
  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(audioBytes)], { type: 'audio/ogg' });
    form.append('file', blob, filename);
    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', 'ru');
    const resp = await fetchWithTimeout(
      'https://api.groq.com/openai/v1/audio/transcriptions',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      },
      18000,
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as { text?: string };
    return data.text?.trim() || null;
  } catch {
    return null;
  }
}

async function synthesizeSpeechWav(text: string): Promise<Buffer | null> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  const cleanText = text
    .replace(/[#*`>_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);
  if (!cleanText) return null;

  const audioAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.8-flash-lite-tts',
    input: [
      {
        type: 'text',
        text: cleanText,
        annotations: [
          {
            type: 'speech_metadata',
            style: 'Спокойный, чёткий голос ассистента на русском языке',
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [{ language: 'ru-RU', voice: 'Kore' }],
    },
    store: false,
  });

  const data = interaction.output_audio?.data;
  return data ? Buffer.from(data, 'base64') : null;
}

async function buildModelsReport(): Promise<string> {
  const status = await getSecretStatusAsync();
  const grouped = new Map<string, string[]>();
  for (const m of status.activeModels) {
    const arr = grouped.get(m.provider) || [];
    arr.push(`\`${m.model}\`${m.discovered ? ' · live' : ''}`);
    grouped.set(m.provider, arr);
  }
  const sections = Array.from(grouped.entries()).map(
    ([prov, list]) => `**${prov} (${list.length})**\n${list.map((x) => `• ${x}`).join('\n')}`,
  );
  return (
    `🧩 **Активный пул нейросетей: ${status.totalActiveModels} моделей**\n` +
    `Автопоиск: **${status.discoveredTotal}** live · Здоровы: **${status.healthyModelCount}** · На автопаузе: **${status.cooldownCount}**\n\n` +
    (sections.length > 0 ? sections.join('\n\n') : 'Ключи окружения пока не добавлены.')
  );
}

async function buildProbeReport(): Promise<string> {
  const probe = await probeAllModels();
  const working = probe.results.filter((r) => r.ok);
  const paid = probe.results.filter((r) => r.status === 'paid_402');
  const unavailable = probe.results.filter((r) => r.status === 'unavailable' || r.status === 'error');
  const timedOut = probe.results.filter((r) => r.status === 'timeout');

  const okLines = working.map((r) => `• **${r.provider}** · \`${r.model}\` — ${r.latencyMs} мс`);
  const paidLines = paid.slice(0, 10).map((r) => `• ${r.provider} · \`${r.model}\` (402)`);
  const deadLines = unavailable.slice(0, 8).map((r) => `• ${r.provider} · \`${r.model}\` (${r.error || r.status})`);
  const slowLines = timedOut.slice(0, 8).map((r) => `• ${r.provider} · \`${r.model}\` (таймаут)`);

  return (
    `🧪 **Живая проверка всех моделей (${probe.total})**\n` +
    `✅ Работают: **${probe.working}** · 💳 Платный тариф (402): **${probe.paid402}** · ⏱ Медленные: **${probe.timedOut}** · 🚫 Недоступны: **${probe.unavailable}**\n\n` +
    `*(Рабочие модели автоматически поставлены в начало очереди, остальные временно отложены — бот снова проверит их позже, если появится подписка!)*\n\n` +
    (okLines.length > 0 ? `**✅ Работают прямо сейчас (${okLines.length}):**\n${okLines.join('\n')}\n\n` : '') +
    (paidLines.length > 0 ? `**💳 Требуют подписку / оплату (402):**\n${paidLines.join('\n')}\n\n` : '') +
    (slowLines.length > 0 ? `**⏱ Не успели ответить вовремя:**\n${slowLines.join('\n')}\n\n` : '') +
    (deadLines.length > 0 ? `**🚫 Недоступны на этом API:**\n${deadLines.join('\n')}` : '')
  );
}

async function buildStatusReport(userId?: number): Promise<string> {
  const status = await getSecretStatusAsync();
  const skills = listCustomCommands();
  const ghReady = Boolean((process.env.GITHUB_TOKEN || '').trim() && (process.env.GITHUB_REPO || '').trim());
  const providerCheck = [
    `• **Gemini** (${status.customGemini ? 'свой ключ' : status.systemGemini ? 'системный' : 'нет'}): ${status.geminiActive ? 'активен' : 'не задан'}`,
    `• **Groq** (LPU + Whisper): ${status.groq ? 'активен' : 'не задан'}`,
    `• **NVIDIA NIM**: ${status.nvidia ? 'активен' : 'не задан'}`,
    `• **Mistral**: ${status.mistral ? 'активен' : 'не задан'}`,
    `• **OpenRouter**: ${status.openrouter ? 'активен' : 'не подключён'}`,
    `• **GitHub PR-самообновление**: ${ghReady ? 'подключено' : 'опционально (добавь GITHUB_TOKEN + GITHUB_REPO)'}`,
  ].join('\n');

  return (
    `📡 **Статус консилиума ИИ**\n\n` +
    `${providerCheck}\n\n` +
    `• Всего моделей в пуле: **${status.totalActiveModels}**\n` +
    `• Автообнаружено live: **${status.discoveredTotal}**\n` +
    `• Здоровы сейчас: **${status.healthyModelCount}**\n` +
    `• На автозамене (сбой/лимит): **${status.cooldownCount}**\n` +
    `• Созданных ИИ команд (/skills): **${skills.length}**\n` +
    (userId ? `• Твой Telegram ID: \`${userId}\` *(для TELEGRAM_ADMIN_IDS)*\n\n` : '\n') +
    `Используй \`/models\`, чтобы увидеть полный список названий.`
  );
}

function buildSkillsReport(): string {
  const skills = listCustomCommands();
  if (skills.length === 0) {
    return (
      `🧰 **Созданных ИИ команд пока нет**\n\n` +
      `Попроси консилиум добавить новую функцию:\n` +
      `\`/build добавь команду /workout для плана тренировки на день\``
    );
  }
  const list = skills
    .map(
      (s) =>
        `• \`/${s.command}\` — ${s.description} *(режим: ${s.style})*` +
        (s.exampleInput ? `\n  Пример: \`/${s.command} ${s.exampleInput}\`` : ''),
    )
    .join('\n\n');
  return (
    `🧰 **Команды, добавленные ИИ (${skills.length})**\n\n` +
    `${list}\n\n` +
    `Добавить новую: \`/build <что должна делать команда>\`\n` +
    `Удалить: \`/delcmd <имя>\`\n` +
    `Сохранить в GitHub PR: \`/patch sync\``
  );
}

function formatTraceReport(result: SilentDeliberationResult): string {
  const lines = result.drafts.map((d) => {
    if (d.ok) {
      return `• **${d.provider}** · \`${d.model}\` — ${d.latencyMs} мс\n${d.text.slice(0, 320)}`;
    }
    return `• **${d.provider}** · \`${d.model}\` — пропущена (${d.error || 'ошибка'})`;
  });

  return (
    `🔍 **Как спорили нейросети (${(result.totalLatencyMs / 1000).toFixed(1)} с)**\n` +
    `Пул: **${result.poolSize}** · Ответили: **${result.modelsUsed.length}** · Арбитр: \`${result.judgeUsed}\`\n` +
    (result.autoSwitchedModels.length > 0
      ? `Автозаменены (лимит/сбой): ${result.autoSwitchedModels.length}\n`
      : '') +
    (result.critiqueSummary ? `\n**⚔️ Скрытая критика и проверка фактов:**\n${result.critiqueSummary}\n` : '') +
    `\n**Черновики экспертов:**\n${lines.join('\n\n')}`
  );
}

function buildWelcomeText(statusTotal: number, providers: string[]): string {
  return (
    `✨ **Консилиум ИИ — мультимодальный бот**\n\n` +
    `Вместо одной модели здесь работают **${statusTotal} нейросетей** (${providers.join(', ') || 'не настроены'}): ` +
    `они получают разные роли, **скрыто спорят, проверяют ошибки друг друга** и выдают **один точный ответ**.\n\n` +
    `**Динамические мини-приложения (любая идея):**\n` +
    `• \`/app <идея>\` или напиши прямо в чат: *«сделай кликер / игру / инструмент в сообщении»*\n` +
    `• Никаких шаблонов — ИИ каждый раз пишут новое живое приложение под твой запрос!\n\n` +
    `**Полное управление кодом бота (только владелец):**\n` +
    `• \`/edit <задача>\` — ИИ читают реальные файлы репозитория, правят код и открывают PR с кнопкой **Применить (Merge)**\n` +
    `• \`/repo\` — дерево всех файлов кода бота · \`/read <путь>\` — прочитать файл\n` +
    `• \`/build <описание>\` — быстро добавить новую команду · \`/skills\` · \`/delcmd\`\n` +
    `• \`/patch sync\` — закрепить команды в GitHub PR\n\n` +
    `**Режимы консилиума:**\n` +
    `• \`/debate\` · \`/code\` · \`/summary\` · \`/translate\` · \`/teach\` · \`/proscons\`\n` +
    `• \`/quiz\` · \`/pptx\` · \`/csv\` · \`/voice\` · \`/file\` · \`/ask\` · \`/full\`\n` +
    `• \`/probe\` (тест всех моделей) · \`/models\` · \`/status\` · \`/clear\``
  );
}

async function handleCallbackQuery(query: TelegramCallbackQuery, _appOrigin: string): Promise<void> {
  const data = query.data || '';
  const chatId = query.message?.chat?.id;
  const userId = query.from?.id;
  const chatType = query.message?.chat?.type;
  await tgCall('answerCallbackQuery', { callback_query_id: query.id }).catch(() => undefined);
  if (!chatId) return;

  // Owner-only GitHub PR merge / close directly from Telegram
  if (data.startsWith('mergepr:')) {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const prNumber = Number(data.slice(8));
    const merged = await mergeGitHubPr(prNumber);
    if (merged.ok) {
      await sendFormattedMessage(chatId, `✅ **PR #${prNumber} применён!**\nVercel автоматически пересобирает обновлённого бота (~15–30 сек).`);
    } else {
      await sendFormattedMessage(chatId, `⚠️ Не удалось слить PR #${prNumber}: ${merged.error}`);
    }
    return;
  }

  if (data.startsWith('closepr:')) {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const prNumber = Number(data.slice(8));
    const closed = await closeGitHubPr(prNumber);
    await sendFormattedMessage(chatId, closed.ok ? `🗑 PR #${prNumber} отклонён и закрыт.` : `⚠️ Ошибка закрытия PR: ${closed.error}`);
    return;
  }

  if (data === 'action:repo') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const tree = await listRepoFiles();
    if (!tree.ok) {
      await sendFormattedMessage(chatId, `⚠️ ${tree.error}`);
      return;
    }
    await sendFormattedMessage(
      chatId,
      `📂 **Файлы бота (${tree.files.length})**\nВетка: \`${tree.branch}\`\n\n` +
        tree.files.map((f) => `• \`${f}\``).join('\n') +
        `\n\nПрочитать файл: \`/read api/webhook.ts\`\nИзменить код: \`/edit <что сделать>\``,
    );
    return;
  }

  if (data === 'action:skills') {
    await sendFormattedMessage(chatId, buildSkillsReport());
    return;
  }
  if (data === 'action:models') {
    await sendFormattedMessage(chatId, await buildModelsReport(), {
      inline_keyboard: [[{ text: '🧪 Проверить все модели сейчас', callback_data: 'action:probe' }]],
    });
    return;
  }
  if (data === 'action:probe') {
    const waitRes = await tgCall('sendMessage', {
      chat_id: chatId,
      text: '🧪 Пингую все подключённые модели (бесплатные и расширенные)… займёт до 10 секунд.',
    }).catch(() => null);
    const waitId =
      waitRes?.ok && waitRes.result && typeof (waitRes.result as { message_id?: number }).message_id === 'number'
        ? (waitRes.result as { message_id: number }).message_id
        : undefined;
    const report = await buildProbeReport();
    await sendFormattedMessage(chatId, report, undefined, waitId);
    return;
  }
  if (data === 'action:status') {
    await sendFormattedMessage(chatId, await buildStatusReport(query.from?.id));
    return;
  }
  if (data.startsWith('hint:')) {
    const cmd = data.slice(5);
    const hints: Record<string, string> = {
      app:
        'Опиши ЛЮБОЕ интерактивное мини-приложение — ИИ соберут его с нуля под твой запрос:\n' +
        '• `/app космический кликер с улучшениями и уровнями`\n' +
        '• `/app крестики-нолики против нейросети`\n' +
        '• `/app любая твоя идея`',
      edit:
        'Попроси ИИ напрямую **изменить код всего бота** (работает через GitHub PR + кнопку Merge):\n' +
        '• `/edit добавь команду /dice с броском кубика 1–6`\n' +
        '• `/edit измени текст приветствия и убери лишние кнопки`',
      build:
        'Быстрое добавление новой команды без пересборки:\n' +
        '`/build добавь команду /workout которая составляет план тренировки`',
      debate: 'Напиши:\n`/debate Стоит ли переписывать проект с Python на TypeScript?`',
      code: 'Напиши:\n`/code <описание задачи>`',
      pptx: 'Напиши:\n`/pptx План запуска Telegram-магазина на 7 слайдов`',
      csv: 'Напиши:\n`/csv Сравнительная таблица 5 бесплатных API нейросетей`',
      quiz: 'Напиши:\n`/quiz Космос и планеты`',
      voice: 'Напиши:\n`/voice Объясни за 20 секунд, как работают нейросети`',
    };
    await sendFormattedMessage(chatId, hints[cmd] || 'Напиши вопрос прямо в чат!');
    return;
  }

  const [action, runId] = data.split(':');
  const cached = runId ? runCache.get(runId) : undefined;
  if (!cached) {
    await sendFormattedMessage(
      chatId,
      'Эта запись уже очистилась из памяти сервера. Отправь вопрос с командой `/full <вопрос>`, чтобы увидеть ход спора.',
    );
    return;
  }

  if (action === 'py') {
    const pyMatch = cached.finalAnswer.match(/```(?:python|py)\s*\n([\s\S]*?)```/i);
    const code = pyMatch ? pyMatch[1].trim() : '';
    if (!code) {
      await sendFormattedMessage(chatId, 'В этом ответе не найден блок Python-кода.');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => undefined);
    await sendTelegramFile(
      chatId,
      'sendDocument',
      'document',
      Buffer.from(`${code}\n`, 'utf8'),
      'script.py',
      'text/x-python',
      'Готовый Python-скрипт (можно запустить локально: python script.py)',
    );
    return;
  }

  if (action === 'trace') {
    await sendFormattedMessage(chatId, formatTraceReport(cached));
    return;
  }

  if (action === 'tts') {
    await tgCall('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => undefined);
    const wav = await synthesizeSpeechWav(cached.finalAnswer).catch(() => null);
    if (wav) {
      await sendTelegramFile(chatId, 'sendAudio', 'audio', wav, 'reply.wav', 'audio/wav');
    } else {
      await sendFormattedMessage(chatId, 'Не удалось озвучить этот ответ (проверьте лимит Gemini TTS).');
    }
    return;
  }

  if (action === 'md') {
    await tgCall('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => undefined);
    const md = `# Ответ консилиума ИИ\n\n${cached.finalAnswer}\n`;
    await sendTelegramFile(chatId, 'sendDocument', 'document', Buffer.from(md, 'utf8'), 'answer.md', 'text/markdown');
  }
}

export async function processTelegramUpdate(
  update: TelegramUpdate,
  context: { appOrigin?: string } = {},
): Promise<void> {
  const appOrigin = context.appOrigin || resolveAppOrigin();

  // Bot API 10.4 widget interaction: live council response right inside native widgets!
  if (update?.widget_query?.id) {
    const payload = (update.widget_query.data || '').trim().slice(0, 600);
    let replyData = JSON.stringify({ ok: true, ts: Date.now() });
    if (payload) {
      const aiMove = await runSilentDeliberation(
        `Пользователь взаимодействует с интерактивным виджетом в Telegram. Данные состояния: ${payload}. ` +
          'Ответь максимально кратко (строго JSON до 300 байт) с нужным ходом или ответом.',
        { specialMode: 'fast', rawJsonOutput: true },
      ).catch(() => null);
      if (aiMove?.finalAnswer) {
        replyData = aiMove.finalAnswer.slice(0, 900);
      }
    }
    await tgCall('answerWidgetQuery', {
      widget_query_id: update.widget_query.id,
      data: replyData,
    }).catch(() => undefined);
    return;
  }

  if (update?.callback_query) {
    await handleCallbackQuery(update.callback_query, appOrigin);
    return;
  }

  const message = update?.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;
  const userId = message.from?.id;
  const chatType = message.chat.type;
  const rawText = (message.text || '').trim();
  const replyText = message.reply_to_message?.text || message.reply_to_message?.caption || '';

  // Handle commands cleanly (also supports @botname suffix in groups)
  const cmdMatch = rawText.match(/^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  const cmd = cmdMatch ? cmdMatch[1].toLowerCase() : '';
  const cmdArg = cmdMatch ? (cmdMatch[2] || '').trim() : '';

  if (cmd === 'start' || cmd === 'help' || cmd === 'menu') {
    const status = await getSecretStatusAsync();
    await sendFormattedMessage(
      chatId,
      buildWelcomeText(status.totalActiveModels, status.activeProviders),
      buildMainMenuKeyboard(),
    );
    return;
  }

  if (cmd === 'setmenu') {
    await tgCall('setMyCommands', { commands: getAllBotCommands() });
    await sendFormattedMessage(chatId, '✅ Меню команд Telegram обновлено — нажми кнопку `/` в поле ввода.');
    return;
  }

  if (cmd === 'clear') {
    chatMemory.delete(chatId);
    await sendFormattedMessage(chatId, '🧹 Память диалога очищена. Начинаем с чистого листа!');
    return;
  }

  if (cmd === 'models') {
    await sendFormattedMessage(chatId, await buildModelsReport(), {
      inline_keyboard: [[{ text: '🧪 Проверить все модели сейчас', callback_data: 'action:probe' }]],
    });
    return;
  }

  if (cmd === 'probe') {
    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const waitRes = await tgCall('sendMessage', {
      chat_id: chatId,
      text: '🧪 Пингую все подключённые модели (бесплатные и расширенные)… займёт до 10 секунд.',
    }).catch(() => null);
    const waitId =
      waitRes?.ok && waitRes.result && typeof (waitRes.result as { message_id?: number }).message_id === 'number'
        ? (waitRes.result as { message_id: number }).message_id
        : undefined;
    const report = await buildProbeReport();
    await sendFormattedMessage(chatId, report, undefined, waitId);
    return;
  }

  if (cmd === 'status') {
    await sendFormattedMessage(chatId, await buildStatusReport(userId));
    return;
  }

  if (cmd === 'skills') {
    await sendFormattedMessage(chatId, buildSkillsReport());
    return;
  }

  // Owner-only: inspect full bot repository file tree on GitHub
  if (cmd === 'repo' || cmd === 'files') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const tree = await listRepoFiles();
    if (!tree.ok) {
      await sendFormattedMessage(chatId, `⚠️ ${tree.error}`);
      return;
    }
    await sendFormattedMessage(
      chatId,
      `📂 **Файлы бота (${tree.files.length})**\nВетка: \`${tree.branch}\`\n\n` +
        tree.files.map((f) => `• \`${f}\``).join('\n') +
        `\n\nПрочитать: \`/read api/webhook.ts\`\nИзменить: \`/edit <описание задачи>\``,
    );
    return;
  }

  // Owner-only: read any allowed source file directly from GitHub
  if (cmd === 'read') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const targetPath = cmdArg.trim();
    if (!targetPath) {
      await sendFormattedMessage(chatId, 'Укажи путь к файлу: `/read api/webhook.ts`');
      return;
    }
    const file = await readRepoFile(targetPath);
    if (!file.ok || file.content === undefined) {
      await sendFormattedMessage(chatId, `⚠️ ${file.error}`);
      return;
    }
    if (file.content.length > 3200) {
      await sendTelegramFile(
        chatId,
        'sendDocument',
        'document',
        Buffer.from(file.content, 'utf8'),
        targetPath.split('/').pop() || 'file.ts',
        'text/plain',
        `Файл из репозитория: ${targetPath}`,
      );
      return;
    }
    await sendFormattedMessage(chatId, `📄 **${targetPath}**\n\`\`\`ts\n${file.content}\n\`\`\``);
    return;
  }

  // Owner-only: FULL multi-file code modification via AI council -> GitHub PR + Telegram Merge button!
  if (cmd === 'edit') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const task = cmdArg || replyText;
    if (!task) {
      await sendFormattedMessage(
        chatId,
        '🧬 **Полное управление кодом бота**\n\n' +
          'Напиши, что изменить, добавить или удалить в самом коде бота:\n' +
          '• `/edit добавь команду /dice которая кидает кубик 1–6`\n' +
          '• `/edit поменяй приветственное сообщение в меню`\n' +
          '• `/edit убери кнопку CSV из главного меню`\n\n' +
          'Консилиум сам прочитает файлы с GitHub, напишет изменения, создаст PR и пришлёт кнопку **Применить (Merge)** прямо сюда!',
      );
      return;
    }

    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const progressRes = await tgCall('sendMessage', {
      chat_id: chatId,
      text: '🧬 Читаю репозиторий GitHub и подбираю нужные файлы…',
    }).catch(() => null);
    const progressId =
      progressRes?.ok && progressRes.result && typeof (progressRes.result as { message_id?: number }).message_id === 'number'
        ? (progressRes.result as { message_id: number }).message_id
        : undefined;

    const tree = await listRepoFiles();
    if (!tree.ok) {
      await sendFormattedMessage(chatId, `⚠️ ${tree.error}`, undefined, progressId);
      return;
    }

    // Step 1: pick relevant files from real repo tree
    const pickRes = await runSilentDeliberation(
      `Задача по изменению Telegram-бота: "${task}".\n` +
        `Вот реальный список файлов репозитория:\n${tree.files.join('\n')}\n\n` +
        'Выбери от 1 до 3 файлов, которые нужно прочитать и изменить. Верни СТРОГО JSON-массив строк, например: ["api/webhook.ts","api/_tg_format.ts"].',
      { specialMode: 'fast', rawJsonOutput: true },
    );
    const targetPaths = parseTargetFilesList(pickRes.finalAnswer, tree.files);

    // Step 2: fetch real file contents
    const loaded: Array<{ path: string; content: string }> = [];
    for (const p of targetPaths) {
      const f = await readRepoFile(p);
      if (f.ok && f.content !== undefined && f.content.length < 36000) {
        loaded.push({ path: p, content: f.content });
      }
    }
    if (loaded.length === 0) {
      await sendFormattedMessage(
        chatId,
        '⚠️ Выбранные файлы слишком большие для одного авто-запроса или недоступны. Укажи более узкую задачу или конкретный файл.',
        undefined,
        progressId,
      );
      return;
    }

    if (progressId) {
      await tgCall('editMessageText', {
        chat_id: chatId,
        message_id: progressId,
        text: `🧠 Консилиум проектирует и проверяет правку файлов: ${loaded.map((f) => f.path).join(', ')}…`,
      }).catch(() => undefined);
    }

    // Step 3: multi-model council writes complete, safe TypeScript edits
    const filesContext = loaded
      .map((f) => `=== ФАЙЛ: ${f.path} ===\n${f.content}`)
      .join('\n\n');

    const editRes = await runSilentDeliberation(
      `Ты команда старших инженеров этого Telegram-бота (TypeScript, ESM с расширениями .js в относительных импортах, Vercel Serverless).\n` +
        `Задача владельца: "${task}"\n\n` +
        `Текущие файлы:\n${filesContext}\n\n` +
        'Верни СТРОГО валидный JSON без markdown:\n' +
        '{"title":"короткий заголовок PR","explanation":"что изменено и зачем (по-русски)","files":[{"path":"api/...","action":"update|create|delete","summary":"кратко","content":"ПОЛНОЕ новое содержимое файла"}]}',
      { specialMode: 'code', rawJsonOutput: true },
    );

    const plan = parseRepoEditPlan(editRes.finalAnswer);
    if (!plan) {
      await sendFormattedMessage(
        chatId,
        '⚠️ Консилиум не смог сформировать валидный JSON-план правки для этой задачи. Попробуй сформулировать изменение короче или разбить на 2 шага.',
        undefined,
        progressId,
      );
      return;
    }

    const pr = await applyMultiFileEditPr(plan);
    if (!pr.ok || !pr.prNumber) {
      await sendFormattedMessage(chatId, `⚠️ Ошибка создания PR: ${pr.error}`, undefined, progressId);
      return;
    }

    const fileList = plan.files.map((f) => `• \`${f.action}\` \`${f.path}\`${f.summary ? ` — ${f.summary}` : ''}`).join('\n');
    await sendFormattedMessage(
      chatId,
      `🚀 **Готов Pull Request #${pr.prNumber}: ${plan.title}**\n\n` +
        `${plan.explanation}\n\n` +
        `**Файлы:**\n${fileList}\n\n` +
        `Нажми **Применить**, и Vercel автоматически переобновит бота на новый код!`,
      {
        inline_keyboard: [
          [
            { text: `✅ Применить (Merge #${pr.prNumber})`, callback_data: `mergepr:${pr.prNumber}` },
            { text: '🗑 Отклонить', callback_data: `closepr:${pr.prNumber}` },
          ],
          ...(pr.prUrl ? [[{ text: '🔍 Посмотреть diff на GitHub', url: pr.prUrl }]] : []),
        ],
      },
      progressId,
    );
    return;
  }

  // Dynamic universal mini-app generation (NO hardcoded templates!)
  if (cmd === 'app' || (!cmd && isMiniAppBuildRequest(rawText || replyText))) {
    const idea = cmd === 'app' ? cmdArg || replyText : [rawText, replyText].filter(Boolean).join('\n\n');
    if (!idea) {
      await sendFormattedMessage(
        chatId,
        '🚀 Опиши ЛЮБОЕ интерактивное мини-приложение:\n' +
          '• `/app космический кликер с уровнями и магазином`\n' +
          '• `/app крестики-нолики против нейросети`\n' +
          '• `/app любая твоя идея`',
      );
      return;
    }

    const wantsPython = /питон|python|\.py/i.test(idea);
    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const waitRes = await tgCall('sendMessage', {
      chat_id: chatId,
      text: '🚀 Консилиум собирает интерактивное мини-приложение с нуля под твой запрос…',
    }).catch(() => null);
    const waitId =
      waitRes?.ok && waitRes.result && typeof (waitRes.result as { message_id?: number }).message_id === 'number'
        ? (waitRes.result as { message_id: number }).message_id
        : undefined;

    const appPrompt = buildDynamicAppPrompt(idea, wantsPython);
    const built = await runSilentDeliberation(appPrompt, { specialMode: 'code' });
    const artifacts = detectCodeArtifacts(built.finalAnswer);
    const html = safeWrapMiniAppHtml(artifacts.hasHtmlApp ? artifacts.htmlApp : built.finalAnswer, idea.slice(0, 40));

    if (waitId) {
      await tgCall('deleteMessage', { chat_id: chatId, message_id: waitId }).catch(() => undefined);
    }

    const extraButtons: Array<Array<{ text: string; callback_data?: string }>> = [];
    const runId = saveRunTrace(built);
    const bottomRow: Array<{ text: string; callback_data?: string }> = [
      { text: '🔍 Кто собирал', callback_data: `trace:${runId}` },
    ];
    if (artifacts.hasPythonCode) {
      bottomRow.push({ text: '🐍 Скачать .py', callback_data: `py:${runId}` });
    }
    extraButtons.push(bottomRow);

    await sendInteractiveAppMessage(
      chatId,
      `🚀 ${idea.slice(0, 55)}`,
      wantsPython
        ? 'Собрано консилиумом ИИ с нуля — внутри и рабочее приложение, и Python-код.'
        : 'Собрано консилиумом ИИ с нуля под твой запрос.',
      html,
      appOrigin,
      extraButtons,
    );
    return;
  }

  if (cmd === 'build' || cmd === 'addcmd') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const specRequest = cmdArg || replyText;
    if (!specRequest) {
      await sendFormattedMessage(
        chatId,
        '🛠 Опиши новую команду для бота, и ИИ сами её создадут и подключат:\n' +
          '`/build добавь команду /workout которая составляет план тренировки на 30 минут`\n' +
          '`/build сделай команду /english которая исправляет ошибки и объясняет правила`',
      );
      return;
    }

    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const designPrompt =
      `Спроектируй новую команду для Telegram-бота «Консилиум» по запросу пользователя: "${specRequest}".\n` +
      'Верни СТРОГО JSON (без комментариев и без markdown):\n' +
      '{"command":"латиница_2_20_символов","description":"короткое описание до 55 символов","systemPrompt":"чёткая инструкция для консилиума ИИ","style":"council|debate|fast|csv|quiz|app","exampleInput":"пример аргумента"}';
    const result = await runSilentDeliberation(designPrompt, { rawJsonOutput: true });
    const parsed = parseCustomCommandFromAi(result.finalAnswer);
    if (!parsed) {
      await sendFormattedMessage(
        chatId,
        'Не удалось корректно спроектировать команду (имя должно быть уникальным латинским словом 2–20 символов). Попробуй уточнить описание.',
      );
      return;
    }

    parsed.createdBy = message.from?.username ? `@${message.from.username}` : 'owner';
    const reg = registerCustomCommand(parsed);
    if (!reg.ok) {
      await sendFormattedMessage(chatId, `⚠️ ${reg.error}`);
      return;
    }

    // Push updated slash menu to Telegram immediately
    await tgCall('setMyCommands', { commands: getAllBotCommands() }).catch(() => undefined);

    const ghReady = Boolean((process.env.GITHUB_TOKEN || '').trim() && (process.env.GITHUB_REPO || '').trim());
    let prNote = 'Команда **уже активна прямо сейчас** в этом инстансе. Для постоянного сохранения после перезапуска нажми или настрой `GITHUB_TOKEN` + `GITHUB_REPO` в Vercel и отправь `/patch sync`.';
    if (ghReady) {
      const pr = await createGitHubEvolutionPr({
        title: `bot: add /${parsed.command} command`,
        description: `Автоматически создано консилиумом ИИ:\n- \`/${parsed.command}\` — ${parsed.description}`,
        slug: `cmd-${parsed.command}`,
        customCommands: listCustomCommands(),
      });
      if (pr.ok && pr.prUrl) {
        prNote = `✅ Создан Pull Request на GitHub (нажми **Merge**, и Vercel навсегда закрепит команду):\n${pr.prUrl}`;
      }
    }

    await sendFormattedMessage(
      chatId,
      `🎉 **Новая команда добавлена в бота!**\n\n` +
        `• Команда: \`/${parsed.command}\`\n` +
        `• Описание: ${parsed.description}\n` +
        `• Режим: \`${parsed.style}\`\n` +
        (parsed.exampleInput ? `• Попробуй: \`/${parsed.command} ${parsed.exampleInput}\`\n\n` : '\n') +
        prNote,
    );
    return;
  }

  if (cmd === 'delcmd') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const target = cmdArg.replace(/^\//, '').trim();
    if (!target) {
      await sendFormattedMessage(chatId, 'Укажи имя команды: `/delcmd <имя>`');
      return;
    }
    const removed = removeCustomCommand(target);
    if (!removed) {
      await sendFormattedMessage(chatId, `Команда \`/${target}\` не найдена среди пользовательских. Посмотри \`/skills\`.`);
      return;
    }
    await tgCall('setMyCommands', { commands: getAllBotCommands() }).catch(() => undefined);
    await sendFormattedMessage(chatId, `🗑 Команда \`/${target}\` удалена и убрана из меню.`);
    return;
  }

  if (cmd === 'patch') {
    const auth = isBotEvolutionAllowed(userId, chatType);
    if (!auth.allowed) {
      await sendFormattedMessage(chatId, `🔒 ${auth.reason}`);
      return;
    }
    const request = cmdArg || replyText;
    if (!request) {
      await sendFormattedMessage(
        chatId,
        '🧬 `/patch sync` — сохранить все созданные команды в GitHub PR\n' +
          '`/patch <описание новой фичи>` — консилиум составит архитектурную правку и откроет Pull Request на GitHub.',
      );
      return;
    }

    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);

    if (request.toLowerCase() === 'sync') {
      const pr = await createGitHubEvolutionPr({
        title: 'bot: sync AI-created custom commands',
        description: `Синхронизация ${listCustomCommands().length} команд из \`/skills\`.`,
        slug: 'sync-skills',
        customCommands: listCustomCommands(),
      });
      if (pr.ok && pr.prUrl) {
        await sendFormattedMessage(chatId, `✅ Pull Request создан:\n${pr.prUrl}\n\nНажми **Merge** на GitHub — Vercel автоматически переобновит бота!`);
      } else {
        await sendFormattedMessage(chatId, `⚠️ ${pr.error}`);
      }
      return;
    }

    const proposal = await runSilentDeliberation(
      `Ты команда разработчиков этого Telegram-бота (TypeScript, Vercel Serverless, api/webhook.ts, api/_council.ts, api/_apps.ts, api/_plugins.ts). ` +
        `Подготовь аккуратный, безопасный и реалистичный план правки и готовые фрагменты кода для задачи: "${request}".`,
      { specialMode: 'code' },
    );

    const pr = await createGitHubEvolutionPr({
      title: `bot proposal: ${request.slice(0, 60)}`,
      description: `Предложение от консилиума ИИ для задачи:\n> ${request}`,
      slug: request.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 24) || 'feature',
      proposalMarkdown: `# ${request}\n\n${proposal.finalAnswer}`,
    });

    if (pr.ok && pr.prUrl) {
      await sendFormattedMessage(
        chatId,
        `🚀 **Консилиум подготовил Pull Request на GitHub!**\n${pr.prUrl}\n\n${proposal.finalAnswer.slice(0, 2400)}`,
      );
    } else {
      await sendFormattedMessage(
        chatId,
        `⚠️ ${pr.error}\n\n**Черновик решения консилиума:**\n${proposal.finalAnswer}`,
      );
    }
    return;
  }

  // Execute dynamic AI-created custom commands (e.g. /prompt, /plan, or any created via /build)
  const customCmd = cmd ? getCustomCommand(cmd) : undefined;
  if (customCmd) {
    const userBody = [cmdArg, replyText].filter(Boolean).join('\n\n');
    if (!userBody) {
      await sendFormattedMessage(
        chatId,
        `⚡ **/${customCmd.command}** — ${customCmd.description}\n\n` +
          (customCmd.exampleInput ? `Пример:\n\`/${customCmd.command} ${customCmd.exampleInput}\`` : `Напиши текст после \`/${customCmd.command}\`.`),
      );
      return;
    }
    if (customCmd.style === 'app') {
      await processTelegramUpdate(
        { message: { ...message, text: `/app ${customCmd.systemPrompt}\n${userBody}` } },
        context,
      );
      return;
    }
    if (customCmd.style === 'quiz') {
      await processTelegramUpdate(
        { message: { ...message, text: `/quiz ${userBody}` } },
        context,
      );
      return;
    }
    if (customCmd.style === 'csv') {
      await processTelegramUpdate(
        { message: { ...message, text: `/csv ${customCmd.systemPrompt}\n${userBody}` } },
        context,
      );
      return;
    }

    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const waitRes = await tgCall('sendMessage', {
      chat_id: chatId,
      text: `⚡ Выполняю навык /${customCmd.command}…`,
    }).catch(() => null);
    const waitId =
      waitRes?.ok && waitRes.result && typeof (waitRes.result as { message_id?: number }).message_id === 'number'
        ? (waitRes.result as { message_id: number }).message_id
        : undefined;
    const result = await runSilentDeliberation(
      `${customCmd.systemPrompt}\n\nЗапрос пользователя:\n${userBody}`,
      {
        specialMode: customCmd.style === 'debate' ? 'debate' : customCmd.style === 'fast' ? 'fast' : 'default',
        debateMode: customCmd.style === 'debate',
      },
    );
    const runId = saveRunTrace(result);
    await sendFormattedMessage(chatId, result.finalAnswer, buildAnswerActionKeyboard(runId), waitId);
    return;
  }

  // Extract attached media / documents (supports reply-to fallback!)
  let prompt = cmd ? [cmdArg, replyText].filter(Boolean).join('\n\n') : rawText || message.caption || '';
  let media: { bytes: Buffer; mimeType: string } | undefined;

  if (cmd === 'pptx') {
    const topic = prompt.trim();
    if (!topic) {
      await sendFormattedMessage(chatId, 'Укажи тему после команды:\n`/pptx Как работает квантовый компьютер`');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => undefined);
    const slidePrompt =
      `Составь структуру презентации на 6–8 слайдов на русском языке по теме: "${topic}". ` +
      'Верни СТРОГО JSON вида {"slides":[{"title":"Заголовок","bullets":["Тезис 1","Тезис 2"],"notes":"Заметка спикера"}]}.';
    const result = await runSilentDeliberation(slidePrompt, { rawJsonOutput: true });
    const { parseSlideOutline, buildPptxBuffer } = await import('./_office.js');
    const slides = parseSlideOutline(result.finalAnswer, topic);
    const pptxBuffer = await buildPptxBuffer(topic, slides);
    await sendTelegramFile(
      chatId,
      'sendDocument',
      'document',
      pptxBuffer,
      'presentation.pptx',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      `Презентация: ${topic.slice(0, 120)}`,
    );
    return;
  }

  if (cmd === 'csv') {
    if (!prompt.trim()) {
      await sendFormattedMessage(chatId, 'Укажи, какую таблицу собрать:\n`/csv План бюджета на месяц с колонками`');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => undefined);
    const result = await runSilentDeliberation(
      `Собери аккуратную таблицу в формате CSV с разделителем точка с запятой (;) по запросу: "${prompt}". Верни ТОЛЬКО CSV-данные.`,
    );
    const csv = extractCsvTable(result.finalAnswer);
    await sendTelegramFile(
      chatId,
      'sendDocument',
      'document',
      Buffer.from(csv, 'utf8'),
      'table.csv',
      'text/csv',
      'Готовая таблица (открывается в Excel и Google Sheets)',
    );
    return;
  }

  if (cmd === 'quiz') {
    const topic = prompt.trim() || 'Общая эрудиция и наука';
    await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const result = await runSilentDeliberation(
      `Придумай один интересный проверочный вопрос-викторину с 4 вариантами ответа на русском языке по теме: "${topic}". ` +
        'Верни СТРОГО JSON: {"question":"...","options":["А","Б","В","Г"],"correctOptionId":0,"explanation":"Короткое пояснение"}',
      { rawJsonOutput: true },
    );
    const quiz = parseQuizJson(result.finalAnswer, topic);
    if (quiz) {
      const pollRes = await tgCall('sendPoll', {
        chat_id: chatId,
        question: quiz.question,
        options: quiz.options,
        type: 'quiz',
        correct_option_id: quiz.correctOptionId,
        explanation: quiz.explanation,
        is_anonymous: false,
      }).catch(() => null);
      if (pollRes?.ok) return;
    }
    await sendFormattedMessage(chatId, result.finalAnswer);
    return;
  }

  if (cmd === 'voice') {
    if (!prompt.trim()) {
      await sendFormattedMessage(chatId, 'Напиши вопрос после команды:\n`/voice Расскажи кратко про чёрные дыры`');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => undefined);
    const result = await runSilentDeliberation(prompt);
    const wavBuffer = await synthesizeSpeechWav(result.finalAnswer).catch(() => null);
    if (wavBuffer) {
      await sendTelegramFile(chatId, 'sendAudio', 'audio', wavBuffer, 'reply.wav', 'audio/wav');
    } else {
      await sendFormattedMessage(chatId, result.finalAnswer);
    }
    return;
  }

  if (cmd === 'file') {
    if (!prompt.trim()) {
      await sendFormattedMessage(chatId, 'Напиши запрос после команды:\n`/file Бизнес-план кофейни`');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => undefined);
    const result = await runSilentDeliberation(prompt);
    const markdown = `# ${prompt.slice(0, 80)}\n\n${result.finalAnswer}\n`;
    await sendTelegramFile(
      chatId,
      'sendDocument',
      'document',
      Buffer.from(markdown, 'utf8'),
      'report.md',
      'text/markdown',
      'Готовый отчёт консилиума ИИ',
    );
    return;
  }

  // Handle multimodal attachments (photo / video / voice / document)
  const targetMediaMsg = message.photo || message.video || message.video_note || message.voice || message.audio || message.document
    ? message
    : message.reply_to_message;

  if (targetMediaMsg?.photo && targetMediaMsg.photo.length > 0) {
    const largest = targetMediaMsg.photo[targetMediaMsg.photo.length - 1];
    const file = await downloadTelegramFile(largest.file_id);
    if (file) {
      media = { bytes: file.bytes, mimeType: 'image/jpeg' };
      if (!prompt) prompt = 'Подробно разбери изображение и дай точный практический ответ.';
    }
  } else if (targetMediaMsg?.video || targetMediaMsg?.video_note) {
    const video = targetMediaMsg.video || targetMediaMsg.video_note;
    if (video) {
      if ((video.file_size || 0) > 15 * 1024 * 1024) {
        await sendFormattedMessage(chatId, 'Видео больше 15 МБ превышает лимит обработки.');
        return;
      }
      const file = await downloadTelegramFile(video.file_id);
      if (file) {
        media = { bytes: file.bytes, mimeType: video.mime_type || 'video/mp4' };
        if (!prompt) prompt = 'Разбери это видео: что происходит, что сказано и какой главный вывод.';
      }
    }
  } else if (targetMediaMsg?.voice || targetMediaMsg?.audio) {
    const audio = targetMediaMsg.voice || targetMediaMsg.audio;
    if (audio) {
      const file = await downloadTelegramFile(audio.file_id);
      if (file) {
        const transcript = await transcribeWithGroq(file.bytes, 'voice.ogg');
        if (transcript) {
          prompt = prompt ? `${prompt}\n\n[Расшифровка голосового]\n${transcript}` : transcript;
        } else {
          media = { bytes: file.bytes, mimeType: audio.mime_type || 'audio/ogg' };
          if (!prompt) prompt = 'Расшифруй голосовое сообщение и дай точный ответ.';
        }
      }
    }
  } else if (targetMediaMsg?.document) {
    const doc = targetMediaMsg.document;
    if ((doc.file_size || 0) > 15 * 1024 * 1024) {
      await sendFormattedMessage(chatId, 'Файл слишком большой (максимум 15 МБ).');
      return;
    }
    const file = await downloadTelegramFile(doc.file_id);
    if (file) {
      const mime = doc.mime_type || 'application/octet-stream';
      const name = doc.file_name || 'document';
      if (/\.pptx$/i.test(name)) {
        const { extractTextFromPptx } = await import('./_office.js');
        const extracted = await extractTextFromPptx(file.bytes);
        prompt = `${prompt || 'Разбери презентацию по слайдам и предложи улучшения.'}\n\n[Презентация ${name}]\n${extracted}`;
      } else if (/\.docx$/i.test(name)) {
        const { extractTextFromDocx } = await import('./_office.js');
        const extracted = await extractTextFromDocx(file.bytes);
        prompt = `${prompt || 'Проанализируй документ и выдели главное.'}\n\n[Документ ${name}]\n${extracted}`;
      } else if (mime === 'application/pdf' || /\.pdf$/i.test(name)) {
        media = { bytes: file.bytes, mimeType: 'application/pdf' };
        if (!prompt) prompt = `Проанализируй PDF «${name}» и выдели главное.`;
      } else if (mime.startsWith('text/') || /\.(txt|md|py|js|ts|tsx|json|csv|html|yml|yaml)$/i.test(name)) {
        const content = file.bytes.toString('utf8').slice(0, 14000);
        prompt = `${prompt || 'Проанализируй файл и выдели главное.'}\n\n[Файл ${name}]\n${content}`;
      } else {
        await sendFormattedMessage(
          chatId,
          `Формат \`${name}\` пока не поддерживается. Пришли PDF, DOCX, PPTX, фото, видео, голосовое или текст.`,
        );
        return;
      }
    }
  }

  if (!prompt.trim()) {
    await sendFormattedMessage(chatId, 'Напиши вопрос или пришли фото, голосовое, видео, PDF, DOCX или PPTX.', buildMainMenuKeyboard());
    return;
  }

  // Determine specialized council mode
  const modeMap: Record<string, SpecialCouncilMode> = {
    debate: 'debate',
    code: 'code',
    summary: 'summary',
    translate: 'translate',
    teach: 'teach',
    proscons: 'proscons',
    ask: 'fast',
  };
  const specialMode: SpecialCouncilMode = modeMap[cmd] || 'default';
  const fullMode = cmd === 'full';

  // Live progress placeholder message for a sleek responsive UX
  await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
  const progressRes = await tgCall('sendMessage', {
    chat_id: chatId,
    text:
      specialMode === 'fast'
        ? '⚡ Быстрый ответ…'
        : specialMode === 'debate'
          ? '⚔️ Созываю модели на глубокий спор и перекрёстную проверку…'
          : '🧠 Созываю совет нейросетей…',
  }).catch(() => null);
  const progressId =
    progressRes?.ok && progressRes.result && typeof (progressRes.result as { message_id?: number }).message_id === 'number'
      ? (progressRes.result as { message_id: number }).message_id
      : undefined;

  const result = await runSilentDeliberation(prompt, {
    specialMode,
    debateMode: specialMode === 'debate',
    media,
    conversationContext: cmd ? '' : formatMemory(chatId),
  });

  // Save compact memory for natural follow-up questions
  if (!media && specialMode !== 'translate' && specialMode !== 'summary') {
    appendMemory(chatId, 'user', prompt);
    appendMemory(chatId, 'bot', result.finalAnswer);
  }

  if (fullMode) {
    await sendFormattedMessage(
      chatId,
      `${result.finalAnswer}\n\n──────────\n${formatTraceReport(result)}`,
      undefined,
      progressId,
    );
    return;
  }

  const runId = saveRunTrace(result);
  const artifacts = detectCodeArtifacts(result.finalAnswer);
  let dynamicWebAppUrl: string | undefined;
  if (appOrigin && artifacts.hasHtmlApp) {
    const wrapped = safeWrapMiniAppHtml(artifacts.htmlApp, prompt.slice(0, 40));
    const link = buildMiniAppUrl(appOrigin, wrapped, process.env.TELEGRAM_WEBHOOK_SECRET);
    if (link.fitsUrl) dynamicWebAppUrl = link.url;
  }

  await sendFormattedMessage(
    chatId,
    result.finalAnswer,
    buildAnswerActionKeyboard(runId, {
      webAppUrl: dynamicWebAppUrl,
      hasPythonCode: artifacts.hasPythonCode,
    }),
    progressId,
  );
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method === 'GET') {
    try {
      const status = await getSecretStatusAsync();
      res.status(200).json({
        ok: true,
        service: 'Консилиум Telegram Webhook',
        ...status,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const incomingSecret = readHeader(req, 'x-telegram-bot-api-secret-token').trim();
  if (!expectedSecret || !safeSecretEqual(incomingSecret, expectedSecret)) {
    res.status(401).json({ error: 'Unauthorized webhook request' });
    return;
  }

  try {
    const host = readHeader(req, 'host');
    const update = (await readJsonBody(req)) as TelegramUpdate;
    await processTelegramUpdate(update, { appOrigin: resolveAppOrigin(host) });
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Webhook error:', err);
    res.status(200).json({ ok: false });
  }
}
