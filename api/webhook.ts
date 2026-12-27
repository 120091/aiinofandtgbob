import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';
import { getGeminiApiKey, getSecretStatusAsync, runSilentDeliberation } from './_council.js';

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
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
}

const TELEGRAM_LIMIT = 3900;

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
    if (typeof req.body === 'string') {
      return JSON.parse(req.body);
    }
    return req.body;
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

async function tgCall(method: string, payload: Record<string, unknown>): Promise<unknown> {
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
  return resp.json();
}

async function sendTelegramText(chatId: number, text: string): Promise<void> {
  const safeText = text.trim() || 'Не удалось сформировать ответ.';
  for (let i = 0; i < safeText.length; i += TELEGRAM_LIMIT) {
    await tgCall('sendMessage', {
      chat_id: chatId,
      text: safeText.slice(i, i + TELEGRAM_LIMIT),
    });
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
      speech_config: [
        {
          language: 'ru-RU',
          voice: 'Kore',
        },
      ],
    },
    store: false,
  });

  const data = interaction.output_audio?.data;
  return data ? Buffer.from(data, 'base64') : null;
}

export async function processTelegramUpdate(update: TelegramUpdate): Promise<void> {
  const message = update?.message;
  if (!message?.chat?.id) return;

  const chatId = message.chat.id;
  const rawText = (message.text || '').trim();

  if (rawText === '/start' || rawText === '/help') {
    const status = await getSecretStatusAsync();
    await sendTelegramText(
      chatId,
      `Привет! Я универсальный ИИ-бот.\n` +
        `В моём пуле ${status.totalActiveModels} моделей (${status.activeProviders.join(', ') || 'не настроены'}): они автоматически выбираются, заменяют сбоящие модели на лету и скрыто совещаются, чтобы выдать один точный ответ.\n\n` +
        `Можно просто писать текст или присылать фото, видео (до 15 МБ), голосовые, PDF, DOCX, PPTX и код.\n\n` +
        `Доп. команды:\n` +
        `• /pptx <тема> — собрать и прислать презентацию .pptx\n` +
        `• /voice <вопрос> — ответить голосовым аудиофайлом\n` +
        `• /file <запрос> — прислать готовый отчёт .md\n` +
        `• /debate <вопрос> — усиленная проверка споров\n` +
        `• /full <вопрос> — показать скрытый ход обсуждения\n` +
        `• /status — список живых моделей и автопереключений`,
    );
    return;
  }

  if (rawText === '/status') {
    const status = await getSecretStatusAsync();
    const modelLines = status.activeModels
      .slice(0, 24)
      .map((m) => `• ${m.provider}: ${m.model}${m.discovered ? ' (live)' : ''}`);
    await sendTelegramText(
      chatId,
      `Провайдеров активно: ${status.activeProviders.length}\n` +
        `Всего моделей в пуле: ${status.totalActiveModels} (автопоиск: ${status.discoveredTotal})\n` +
        `Здоровы: ${status.healthyModelCount} · На автопаузе (заменены): ${status.cooldownCount}\n\n` +
        (modelLines.length > 0 ? modelLines.join('\n') : 'Ключи окружения не заданы.'),
    );
    return;
  }

  if (rawText.startsWith('/pptx ')) {
    const topic = rawText.slice('/pptx '.length).trim();
    if (!topic) {
      await sendTelegramText(chatId, 'Укажите тему после /pptx');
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

  if (rawText.startsWith('/voice ')) {
    const question = rawText.slice('/voice '.length).trim();
    if (!question) {
      await sendTelegramText(chatId, 'Напишите вопрос после /voice');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => undefined);
    const result = await runSilentDeliberation(question);
    const wavBuffer = await synthesizeSpeechWav(result.finalAnswer).catch(() => null);
    if (wavBuffer) {
      await sendTelegramFile(
        chatId,
        'sendAudio',
        'audio',
        wavBuffer,
        'reply.wav',
        'audio/wav',
      );
    } else {
      await sendTelegramText(chatId, result.finalAnswer);
    }
    return;
  }

  if (rawText.startsWith('/file ')) {
    const question = rawText.slice('/file '.length).trim();
    if (!question) {
      await sendTelegramText(chatId, 'Напишите запрос после /file');
      return;
    }
    await tgCall('sendChatAction', { chat_id: chatId, action: 'upload_document' }).catch(() => undefined);
    const result = await runSilentDeliberation(question);
    const markdown = `# ${question.slice(0, 80)}\n\n${result.finalAnswer}\n`;
    await sendTelegramFile(
      chatId,
      'sendDocument',
      'document',
      Buffer.from(markdown, 'utf8'),
      'report.md',
      'text/markdown',
      'Готовый отчёт',
    );
    return;
  }

  await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);

  const debateMode = rawText.startsWith('/debate ');
  const fullMode = rawText.startsWith('/full ');
  let prompt = debateMode
    ? rawText.slice('/debate '.length).trim()
    : fullMode
      ? rawText.slice('/full '.length).trim()
      : rawText || message.caption || '';
  let media: { bytes: Buffer; mimeType: string } | undefined;

  if (message.photo && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1];
    const file = await downloadTelegramFile(largest.file_id);
    if (file) {
      media = { bytes: file.bytes, mimeType: 'image/jpeg' };
      if (!prompt) prompt = 'Подробно опиши изображение и дай точный практический вывод.';
    }
  } else if (message.video || message.video_note) {
    const video = message.video || message.video_note;
    if (video) {
      if ((video.file_size || 0) > 15 * 1024 * 1024) {
        await sendTelegramText(chatId, 'Видео больше 15 МБ превышает лимит serverless-обработки.');
        return;
      }
      const file = await downloadTelegramFile(video.file_id);
      if (file) {
        media = { bytes: file.bytes, mimeType: video.mime_type || 'video/mp4' };
        if (!prompt) prompt = 'Разбери это видео: что происходит, что сказано и какой главный вывод.';
      }
    }
  } else if (message.voice || message.audio) {
    const audio = message.voice || message.audio;
    if (audio) {
      const file = await downloadTelegramFile(audio.file_id);
      if (file) {
        const transcript = await transcribeWithGroq(file.bytes, 'voice.ogg');
        if (transcript) {
          prompt = transcript;
        } else {
          media = { bytes: file.bytes, mimeType: audio.mime_type || 'audio/ogg' };
          prompt = 'Расшифруй голосовое сообщение и дай точный ответ.';
        }
      }
    }
  } else if (message.document) {
    const doc = message.document;
    if ((doc.file_size || 0) > 15 * 1024 * 1024) {
      await sendTelegramText(chatId, 'Файл слишком большой (максимум 15 МБ).');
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
        await sendTelegramText(
          chatId,
          `Формат ${name} пока не поддерживается напрямую. Пришлите PDF, DOCX, PPTX, фото, видео, голосовое или текст.`,
        );
        return;
      }
    }
  }

  if (!prompt) {
    await sendTelegramText(chatId, 'Пришлите вопрос, фото, видео, голосовое, PDF, DOCX или PPTX.');
    return;
  }

  const result = await runSilentDeliberation(prompt, { debateMode, media });

  if (fullMode) {
    const draftLines = result.drafts
      .map((d) =>
        d.ok
          ? `[${d.provider} / ${d.model} · ${d.latencyMs} мс]\n${d.text.slice(0, 500)}`
          : `[${d.provider} / ${d.model}] пропущен (${d.error})`,
      )
      .join('\n\n');
    await sendTelegramText(
      chatId,
      `${result.finalAnswer}\n\n—\nСкрытая работа (${result.totalLatencyMs} мс, арбитр ${result.judgeUsed}):\n` +
        (result.critiqueSummary ? `\nПроверка расхождений:\n${result.critiqueSummary}\n\n` : '\n') +
        draftLines,
    );
    return;
  }

  // Ordinary messages: ONLY ONE clean, verified, accurate answer!
  await sendTelegramText(chatId, result.finalAnswer);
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
