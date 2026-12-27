import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';
import {
  getGeminiApiKey,
  getSecretStatusAsync,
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

interface TelegramMessage {
  message_id: number;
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
  data?: string;
  message?: {
    message_id: number;
    chat: { id: number };
    text?: string;
  };
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

// Warm serverless caches for interactive inline buttons & lightweight follow-up memory
const runCache = new Map<string, SilentDeliberationResult>();
const chatMemory = new Map<number, Array<{ role: 'user' | 'bot'; text: string }>>();
const MAX_RUN_CACHE = 40;
const MAX_MEMORY_TURNS = 6;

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
  return (await resp.json()) as { ok?: boolean; result?: unknown };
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

async function buildStatusReport(): Promise<string> {
  const status = await getSecretStatusAsync();
  const providerCheck = [
    `• **Gemini** (${status.customGemini ? 'свой ключ' : status.systemGemini ? 'системный' : 'нет'}): ${status.geminiActive ? 'активен' : 'не задан'}`,
    `• **Groq** (LPU + Whisper): ${status.groq ? 'активен' : 'не задан'}`,
    `• **NVIDIA NIM**: ${status.nvidia ? 'активен' : 'не задан'}`,
    `• **Mistral**: ${status.mistral ? 'активен' : 'не задан'}`,
    `• **OpenRouter**: ${status.openrouter ? 'активен' : 'не подключён'}`,
  ].join('\n');

  return (
    `📡 **Статус консилиума ИИ**\n\n` +
    `${providerCheck}\n\n` +
    `• Всего моделей в пуле: **${status.totalActiveModels}**\n` +
    `• Автообнаружено live: **${status.discoveredTotal}**\n` +
    `• Здоровы сейчас: **${status.healthyModelCount}**\n` +
    `• На автозамене (сбой/лимит): **${status.cooldownCount}**\n\n` +
    `Используй \`/models\`, чтобы увидеть полный список названий.`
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
    `**Что можно прислать:**\n` +
    `• Любой вопрос или задачу (помню контекст диалога)\n` +
    `• Фото / скриншот — разберу и решу\n` +
    `• Голосовое / аудио — расшифрую (Whisper) и отвечу\n` +
    `• Видео до 15 МБ — просмотрю и перескажу\n` +
    `• PDF, DOCX, PPTX, код, CSV, TXT\n\n` +
    `**Популярные команды:**\n` +
    `• \`/debate <вопрос>\` — глубокий спор 2 критиков\n` +
    `• \`/code <задача>\` — совет инженеров для кода\n` +
    `• \`/summary <текст>\` — краткая выжимка (или ответь на файл)\n` +
    `• \`/translate <язык> <текст>\` — точный перевод\n` +
    `• \`/teach <тема>\` — объяснить просто с примерами\n` +
    `• \`/proscons <выбор>\` — плюсы, минусы и вердикт\n` +
    `• \`/quiz <тема>\` — интерактивный тест-опрос\n` +
    `• \`/pptx <тема>\` — готовая презентация \`.pptx\`\n` +
    `• \`/csv <запрос>\` — таблица для Excel \`.csv\`\n` +
    `• \`/voice <вопрос>\` — ответ голосом\n` +
    `• \`/file <запрос>\` — отчёт в \`.md\`\n` +
    `• \`/ask <вопрос>\` — быстрый ответ 1 моделью\n` +
    `• \`/full <вопрос>\` — ответ + весь ход спора\n` +
    `• \`/models\` · \`/status\` · \`/clear\``
  );
}

async function handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
  const data = query.data || '';
  const chatId = query.message?.chat?.id;
  await tgCall('answerCallbackQuery', { callback_query_id: query.id }).catch(() => undefined);
  if (!chatId) return;

  if (data === 'action:models') {
    await sendFormattedMessage(chatId, await buildModelsReport());
    return;
  }
  if (data === 'action:status') {
    await sendFormattedMessage(chatId, await buildStatusReport());
    return;
  }
  if (data.startsWith('hint:')) {
    const cmd = data.slice(5);
    const hints: Record<string, string> = {
      debate: 'Напиши:\n`/debate Стоит ли переписывать проект с Python на TypeScript?`',
      code: 'Напиши:\n`/code Напиши асинхронный парсер с повторами и таймаутом на Python`',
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

export async function processTelegramUpdate(update: TelegramUpdate): Promise<void> {
  if (update?.callback_query) {
    await handleCallbackQuery(update.callback_query);
    return;
  }

  const message = update?.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;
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
    await tgCall('setMyCommands', { commands: buildBotCommands() });
    await sendFormattedMessage(chatId, '✅ Меню команд Telegram обновлено — нажми кнопку `/` в поле ввода.');
    return;
  }

  if (cmd === 'clear') {
    chatMemory.delete(chatId);
    await sendFormattedMessage(chatId, '🧹 Память диалога очищена. Начинаем с чистого листа!');
    return;
  }

  if (cmd === 'models') {
    await sendFormattedMessage(chatId, await buildModelsReport());
    return;
  }

  if (cmd === 'status') {
    await sendFormattedMessage(chatId, await buildStatusReport());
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
  await sendFormattedMessage(
    chatId,
    result.finalAnswer,
    buildAnswerActionKeyboard(runId),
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
    const update = (await readJsonBody(req)) as TelegramUpdate;
    await processTelegramUpdate(update);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Webhook error:', err);
    res.status(200).json({ ok: false });
  }
}
