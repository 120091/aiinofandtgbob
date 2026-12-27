import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { getSecretStatusAsync, runSilentDeliberation } from './api/_council';
import { processTelegramUpdate } from './api/webhook';
import appHandler from './api/app';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const getGeminiKey = () => (process.env.MY_GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();

const ai = new GoogleGenAI({
  apiKey: getGeminiKey() || undefined,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta client for speech transcription and TTS models.
const audioAi = new GoogleGenAI({
  apiKey: getGeminiKey() || undefined,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface MemberConfig {
  id: 'analyst' | 'critic' | 'architect' | 'creative';
  name: string;
  roleTitle: string;
  modelId: string;
  systemInstruction: string;
  thinkingLevel?: 'low' | 'medium';
}

const COUNCIL_REGISTRY: Record<string, MemberConfig> = {
  analyst: {
    id: 'analyst',
    name: 'Аналитик',
    roleTitle: 'Быстрый практический разбор',
    modelId: 'gemini-helium',
    thinkingLevel: 'low',
    systemInstruction:
      'Ты Аналитик в совете нейросетей. Отвечай по-русски чётко, практично и структурировано. ' +
      'Сразу давай решение, ключевые аргументы и конкретные шаги. Избегай воды (до 220 слов).',
  },
  critic: {
    id: 'critic',
    name: 'Критик',
    roleTitle: 'Поиск рисков и ошибок',
    modelId: 'gemini-3.5-flash-lite',
    systemInstruction:
      'Ты Критик и верификатор в совете нейросетей. Отвечай по-русски. Твоя задача — найти слабые места, ' +
      'ограничения бесплатных лимитов, скрытые риски, ошибки в предположениях и предложить как их закрыть (до 220 слов).',
  },
  architect: {
    id: 'architect',
    name: 'Архитектор',
    roleTitle: 'Системное и глубокое решение',
    modelId: 'gemini-4-hydrogen',
    thinkingLevel: 'medium',
    systemInstruction:
      'Ты Системный архитектор в совете нейросетей. Отвечай по-русски. Проектируй надёжную, масштабируемую ' +
      'схему с учётом отказоустойчивости, таймаутов, резервных маршрутов и модульности (до 250 слов).',
  },
  creative: {
    id: 'creative',
    name: 'Стратег',
    roleTitle: 'Нестандартные идеи и альтернативы',
    modelId: 'gemini-helium',
    thinkingLevel: 'medium',
    systemInstruction:
      'Ты Продуктовый стратег в совете нейросетей. Отвечай по-русски. Предложи свежие идеи, ' +
      'удобные UX-сценарии и способы получить максимум качества с минимальным бюджетом (до 220 слов).',
  },
};

interface IncomingAttachment {
  name?: string;
  mimeType?: string;
  kind?: 'image' | 'audio' | 'video' | 'document' | 'text';
  base64Data?: string;
  textContent?: string;
}

type InputBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mime_type: string; data: string }
  | { type: 'audio'; mime_type: string; data: string }
  | { type: 'video'; mime_type: string; data: string }
  | { type: 'document'; mime_type: string; data: string };

function buildMultimodalInput(prompt: string, attachment?: IncomingAttachment): string | InputBlock[] {
  if (!attachment) return prompt;

  if (attachment.textContent && attachment.textContent.trim().length > 0) {
    return `${prompt}\n\n[Прикреплённый файл: ${attachment.name || 'document'}]\n${attachment.textContent.slice(0, 16000)}`;
  }

  if (attachment.base64Data && attachment.mimeType) {
    const mime = attachment.mimeType;
    const blocks: InputBlock[] = [];
    if (mime.startsWith('image/')) {
      blocks.push({ type: 'image', mime_type: mime, data: attachment.base64Data });
    } else if (mime.startsWith('audio/')) {
      blocks.push({ type: 'audio', mime_type: mime, data: attachment.base64Data });
    } else if (mime.startsWith('video/')) {
      blocks.push({ type: 'video', mime_type: mime, data: attachment.base64Data });
    } else if (mime === 'application/pdf') {
      blocks.push({ type: 'document', mime_type: mime, data: attachment.base64Data });
    }
    if (blocks.length > 0) {
      blocks.push({
        type: 'text',
        text: `${prompt}\n\n[Учти прикреплённый файл: ${attachment.name || 'attachment'}]`,
      });
      return blocks;
    }
  }

  return prompt;
}

function formatUpstreamError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('401') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Серверный ключ Gemini отклонён. Проверьте настройку GEMINI_API_KEY в Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Превышен лимит запросов к Gemini (429). Подождите минуту или выберите более лёгкий состав совета.',
    };
  }
  return {
    status: 502,
    message: `Ошибка обращения к моделям: ${raw.slice(0, 260)}`,
  };
}

function ensureApiKey(res: express.Response): boolean {
  if (!getGeminiKey()) {
    res.status(503).json({
      error: 'На сервере не настроен GEMINI_API_KEY. Добавьте его в панели Settings > Secrets, чтобы запустить живой консенсус.',
    });
    return false;
  }
  return true;
}

async function runMember(
  cfg: MemberConfig,
  prompt: string,
  attachment?: IncomingAttachment,
): Promise<{
  id: string;
  name: string;
  roleTitle: string;
  modelId: string;
  status: 'ok' | 'error';
  content: string;
  latencyMs: number;
  error?: string;
}> {
  const started = Date.now();
  try {
    const input = buildMultimodalInput(prompt, attachment);
    const interaction = await ai.interactions.create({
      model: cfg.modelId,
      input,
      system_instruction: cfg.systemInstruction,
      ...(cfg.thinkingLevel ? { generation_config: { thinking_level: cfg.thinkingLevel } } : {}),
      store: false,
    });
    const text = interaction.output_text?.trim() || '';
    if (!text) {
      throw new Error('Модель вернула пустой ответ');
    }
    return {
      id: cfg.id,
      name: cfg.name,
      roleTitle: cfg.roleTitle,
      modelId: cfg.modelId,
      status: 'ok',
      content: text,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const formatted = formatUpstreamError(err);
    return {
      id: cfg.id,
      name: cfg.name,
      roleTitle: cfg.roleTitle,
      modelId: cfg.modelId,
      status: 'error',
      content: '',
      latencyMs: Date.now() - started,
      error: formatted.message,
    };
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(getGeminiKey()),
    });
  });

  app.get('/api/bot-status', async (_req, res) => {
    const status = await getSecretStatusAsync();
    res.json(status);
  });

  app.post('/api/silent-council', async (req, res) => {
    const body = req.body as {
      prompt?: string;
      debateMode?: boolean;
      attachment?: IncomingAttachment;
    };
    const prompt = (body.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Введите вопрос для скрытого консилиума.' });
      return;
    }

    const media =
      body.attachment?.base64Data && body.attachment?.mimeType
        ? {
            bytes: Buffer.from(body.attachment.base64Data, 'base64'),
            mimeType: body.attachment.mimeType,
          }
        : undefined;

    const fullPrompt = body.attachment?.textContent
      ? `${prompt}\n\n[Файл ${body.attachment.name || 'document'}]\n${body.attachment.textContent.slice(0, 14000)}`
      : prompt;

    try {
      const result = await runSilentDeliberation(fullPrompt, {
        debateMode: Boolean(body.debateMode),
        media,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatUpstreamError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/webhook', async (req, res) => {
    const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
    const incomingSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '').trim();
    const safeEqual =
      expectedSecret.length > 0 &&
      incomingSecret.length === expectedSecret.length &&
      crypto.timingSafeEqual(Buffer.from(incomingSecret), Buffer.from(expectedSecret));

    if (!safeEqual) {
      res.status(401).json({ error: 'Unauthorized webhook request' });
      return;
    }
    try {
      await processTelegramUpdate(req.body);
      res.json({ ok: true });
    } catch (err) {
      console.error('Local webhook error:', err);
      res.json({ ok: false });
    }
  });

  app.get('/api/app', async (req, res) => {
    await appHandler(req as never, res as never);
  });

  app.post('/api/council', async (req, res) => {
    if (!ensureApiKey(res)) return;

    const totalStart = Date.now();
    const body = req.body as {
      prompt?: string;
      memberIds?: string[];
      mode?: 'fast' | 'debate' | 'strict';
      attachment?: IncomingAttachment;
    };

    const prompt = (body.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Введите вопрос для совета моделей.' });
      return;
    }
    if (prompt.length > 10000) {
      res.status(400).json({ error: 'Слишком длинный запрос (максимум 10 000 символов).' });
      return;
    }

    const mode = body.mode === 'debate' || body.mode === 'strict' ? body.mode : 'fast';
    const requestedIds = Array.isArray(body.memberIds) ? body.memberIds : ['analyst', 'critic', 'architect'];
    const selectedMembers = requestedIds
      .map((id) => COUNCIL_REGISTRY[id])
      .filter((cfg): cfg is MemberConfig => Boolean(cfg))
      .slice(0, 4);

    if (selectedMembers.length === 0) {
      res.status(400).json({ error: 'Выберите хотя бы одного участника совета.' });
      return;
    }

    try {
      const results = await Promise.all(
        selectedMembers.map((cfg) => runMember(cfg, prompt, body.attachment)),
      );

      const validMembers = results.filter((r) => r.status === 'ok' && r.content.length > 0);
      if (validMembers.length === 0) {
        const firstError = results.find((r) => r.error)?.error || 'Ни одна модель не смогла ответить.';
        res.status(502).json({ error: firstError, members: results });
        return;
      }

      let debateNote = '';
      if (mode === 'debate' && validMembers.length >= 2) {
        const draftSummary = validMembers
          .map((m) => `[${m.name} · ${m.modelId}]\n${m.content.slice(0, 800)}`)
          .join('\n\n');
        try {
          const critiqueInteraction = await ai.interactions.create({
            model: 'gemini-3.5-flash-lite',
            input:
              `Вопрос пользователя: ${prompt}\n\nЧерновики участников:\n${draftSummary}\n\n` +
              'Кратко (до 120 слов) перечисли главные расхождения между участниками и фактические пробелы.',
            system_instruction: 'Ты беспристрастный рецензент. Пиши по-русски.',
            store: false,
          });
          debateNote = critiqueInteraction.output_text?.trim() || '';
        } catch {
          debateNote = '';
        }
      }

      const opinionsBlock = validMembers
        .map((m) => `### ${m.name} (${m.roleTitle}, ${m.modelId})\n${m.content}`)
        .join('\n\n');

      const strictRule =
        mode === 'strict'
          ? ' Будь особенно осторожен: отмечай любые неподтверждённые допущения и ограничения бесплатных API.'
          : '';

      const judgeModelId = 'gemini-helium';
      const judgeInteraction = await ai.interactions.create({
        model: judgeModelId,
        input:
          `Вопрос пользователя:\n${prompt}\n\n` +
          (body.attachment?.name ? `Прикреплённый файл: ${body.attachment.name}\n\n` : '') +
          `Ответы участников совета:\n${opinionsBlock}\n\n` +
          (debateNote ? `Замечания раунда перекрёстной критики:\n${debateNote}\n\n` : '') +
          'Сведи все позиции к одному проверенному, ясному и практичному итоговому решению по-русски.' +
          strictRule,
        system_instruction:
          'Ты главный арбитр консилиума нейросетей. Верни строго JSON по заданной схеме на русском языке.',
        generation_config: { thinking_level: 'medium' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              consensusTitle: { type: 'string' },
              agreementLevel: { type: 'string' },
              finalAnswer: { type: 'string' },
              sharedPoints: {
                type: 'array',
                items: { type: 'string' },
              },
              resolvedConflicts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    topic: { type: 'string' },
                    resolution: { type: 'string' },
                  },
                  required: ['topic', 'resolution'],
                },
              },
              nextActions: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: [
              'consensusTitle',
              'agreementLevel',
              'finalAnswer',
              'sharedPoints',
              'resolvedConflicts',
              'nextActions',
            ],
          },
        },
        store: false,
      });

      const rawJson = judgeInteraction.output_text?.trim() || '{}';
      let parsed: {
        consensusTitle?: string;
        agreementLevel?: string;
        finalAnswer?: string;
        sharedPoints?: string[];
        resolvedConflicts?: Array<{ topic: string; resolution: string }>;
        nextActions?: string[];
      };

      try {
        parsed = JSON.parse(rawJson);
      } catch {
        parsed = {
          consensusTitle: 'Итоговый синтез совета',
          agreementLevel: validMembers.length >= 2 ? 'среднее' : 'высокое',
          finalAnswer: rawJson || validMembers[0].content,
          sharedPoints: [],
          resolvedConflicts: [],
          nextActions: [],
        };
      }

      const normLevel =
        parsed.agreementLevel === 'высокое' ||
        parsed.agreementLevel === 'среднее' ||
        parsed.agreementLevel === 'низкое'
          ? parsed.agreementLevel
          : validMembers.length >= 3
            ? 'высокое'
            : 'среднее';

      res.json({
        id: `run-${Date.now()}`,
        timestamp: new Date().toISOString(),
        prompt,
        mode,
        attachmentName: body.attachment?.name,
        members: results,
        judgeModelId,
        totalLatencyMs: Date.now() - totalStart,
        verdict: {
          consensusTitle: parsed.consensusTitle || 'Единое решение совета',
          agreementLevel: normLevel,
          finalAnswer: parsed.finalAnswer || validMembers[0].content,
          sharedPoints: Array.isArray(parsed.sharedPoints) ? parsed.sharedPoints : [],
          resolvedConflicts: Array.isArray(parsed.resolvedConflicts) ? parsed.resolvedConflicts : [],
          nextActions: Array.isArray(parsed.nextActions) ? parsed.nextActions : [],
        },
      });
    } catch (err) {
      const formatted = formatUpstreamError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    if (!ensureApiKey(res)) return;

    const { base64Data, mimeType } = req.body as { base64Data?: string; mimeType?: string };
    if (!base64Data || !mimeType) {
      res.status(400).json({ error: 'Передайте аудиофайл для расшифровки.' });
      return;
    }

    try {
      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          { type: 'audio', data: base64Data, mime_type: mimeType },
          { type: 'text', text: 'Расшифруй речь точно на языке оригинала без лишних комментариев.' },
        ],
        store: false,
      });
      res.json({ text: interaction.output_text?.trim() || '' });
    } catch (err) {
      const formatted = formatUpstreamError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/tts', async (req, res) => {
    if (!ensureApiKey(res)) return;

    const { text, voice } = req.body as { text?: string; voice?: string };
    const cleanText = (text || '')
      .replace(/[#*`>_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1400);

    if (!cleanText) {
      res.status(400).json({ error: 'Нет текста для озвучки.' });
      return;
    }

    const safeVoice =
      voice && ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'].includes(voice) ? voice : 'Kore';

    try {
      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: cleanText,
            annotations: [
              {
                type: 'speech_metadata',
                style: 'Спокойный, чёткий голос технического ассистента на русском языке',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: 'ru-RU',
              voice: safeVoice,
            },
          ],
        },
        store: false,
      });

      const audio = interaction.output_audio;
      if (!audio?.data) {
        res.status(502).json({ error: 'Модель озвучки не вернула аудиопоток.' });
        return;
      }
      res.json({
        audioBase64: audio.data,
        mimeType: audio.mime_type || 'audio/wav',
      });
    } catch (err) {
      const formatted = formatUpstreamError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
