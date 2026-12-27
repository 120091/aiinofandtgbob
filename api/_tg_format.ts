export interface BotCommandSpec {
  command: string;
  description: string;
}

export interface QuizPollPayload {
  question: string;
  options: string[];
  correctOptionId: number;
  explanation?: string;
}

export function escapeTelegramHtml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Converts common Markdown emitted by LLMs into clean, safe Telegram HTML
 * without leaving raw `**` asterisks or broken tags.
 */
export function markdownToTelegramHtml(raw: string): string {
  if (!raw) return '';

  const placeholders: string[] = [];
  const hold = (html: string): string => {
    const token = `\u0000TGPH${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };

  let text = raw.replace(/\r\n/g, '\n');

  // 1. Protect fenced code blocks ```lang\n...\n```
  text = text.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_m, _lang, code) => {
    const safe = escapeTelegramHtml(String(code).replace(/\n$/, ''));
    return hold(`<pre><code>${safe}</code></pre>`);
  });

  // 2. Protect inline `code`
  text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
    return hold(`<code>${escapeTelegramHtml(String(code))}</code>`);
  });

  // 3. Escape remaining HTML entities safely
  text = escapeTelegramHtml(text);

  // 4. Headings (# .. ####) -> bold line
  text = text.replace(/^(#{1,4})\s+(.+)$/gm, (_m, _h, title) => `<b>${title.trim()}</b>`);

  // 5. Horizontal rules
  text = text.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '──────────');

  // 6. Bullet items -> crisp dot
  text = text.replace(/^(\s*)[-*]\s+/gm, '$1• ');

  // 7. Bold **text** and __text__
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  text = text.replace(/__([^_\n]+)__/g, '<b>$1</b>');

  // 8. Italic *text* (avoid touching bullets or math like 2 * 3)
  text = text.replace(/(^|[\s(])\*([^*\s][^*\n]*?[^*\s]|\S)\*(?=[\s.,!?:;)]|$)/gm, '$1<i>$2</i>');

  // 9. Markdown links [label](https://...)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');

  // 10. Restore code placeholders
  text = text.replace(/\u0000TGPH(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? '');

  return text.trim();
}

export function splitTelegramChunks(text: string, limit = 3700): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];

  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > limit) {
    let splitAt = rest.lastIndexOf('\n\n', limit);
    if (splitAt < Math.floor(limit * 0.45)) {
      splitAt = rest.lastIndexOf('\n', limit);
    }
    if (splitAt < Math.floor(limit * 0.45)) {
      splitAt = limit;
    }
    chunks.push(rest.slice(0, splitAt).trim());
    rest = rest.slice(splitAt).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function parseQuizJson(raw: string, fallbackTopic: string): QuizPollPayload | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as {
      question?: string;
      options?: unknown;
      correctOptionId?: number;
      correctIndex?: number;
      correct_option_id?: number;
      explanation?: string;
    };
    const question = String(parsed.question || fallbackTopic).trim().slice(0, 290);
    const options = Array.isArray(parsed.options)
      ? parsed.options
          .map((o) => String(o).trim().slice(0, 95))
          .filter(Boolean)
          .slice(0, 6)
      : [];
    if (!question || options.length < 2) return null;
    const rawIdx =
      typeof parsed.correctOptionId === 'number'
        ? parsed.correctOptionId
        : typeof parsed.correct_option_id === 'number'
          ? parsed.correct_option_id
          : typeof parsed.correctIndex === 'number'
            ? parsed.correctIndex
            : 0;
    const correctOptionId = Math.max(0, Math.min(options.length - 1, Math.floor(rawIdx)));
    const explanation = parsed.explanation ? String(parsed.explanation).trim().slice(0, 190) : undefined;
    return { question, options, correctOptionId, explanation };
  } catch {
    return null;
  }
}

export function extractCsvTable(raw: string): string {
  const fence = raw.match(/```(?:csv)?\n?([\s\S]*?)```/i);
  const body = (fence ? fence[1] : raw).trim();
  // Prepend UTF-8 BOM so Microsoft Excel on Windows/Mac displays Russian Cyrillic properly
  return `\uFEFF${body}\n`;
}

export function buildBotCommands(): BotCommandSpec[] {
  return [
    { command: 'start', description: 'Запуск и меню консилиума ИИ' },
    { command: 'menu', description: 'Панель режимов и возможностей' },
    { command: 'debate', description: 'Глубокий скрытый спор моделей' },
    { command: 'full', description: 'Ответ + полный ход спора ИИ' },
    { command: 'models', description: 'Все живые модели и провайдеры' },
    { command: 'status', description: 'Состояние ключей и автозамен' },
    { command: 'code', description: 'Совет для кода и поиска багов' },
    { command: 'summary', description: 'Краткая выжимка текста или файла' },
    { command: 'translate', description: 'Точный перевод с проверкой стиля' },
    { command: 'teach', description: 'Объяснить просто с примерами' },
    { command: 'proscons', description: 'Сравнение плюсов, минусов и выбор' },
    { command: 'quiz', description: 'Интерактивный тест-опрос в чате' },
    { command: 'pptx', description: 'Создать презентацию .pptx' },
    { command: 'csv', description: 'Создать таблицу для Excel (.csv)' },
    { command: 'voice', description: 'Ответить голосовым аудиофайлом' },
    { command: 'file', description: 'Сохранить ответ в файл .md' },
    { command: 'ask', description: 'Молниеносный ответ (1 модель)' },
    { command: 'clear', description: 'Сбросить память диалога' },
    { command: 'help', description: 'Все команды и возможности' },
  ];
}

export function buildMainMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '⚔️ Глубокий спор', callback_data: 'hint:debate' },
        { text: '💻 Режим кода', callback_data: 'hint:code' },
      ],
      [
        { text: '📊 Сделать PPTX', callback_data: 'hint:pptx' },
        { text: '📋 Таблица CSV', callback_data: 'hint:csv' },
      ],
      [
        { text: '🎯 Квиз-тест', callback_data: 'hint:quiz' },
        { text: '🎙 Голосом', callback_data: 'hint:voice' },
      ],
      [
        { text: '🧩 Все модели', callback_data: 'action:models' },
        { text: '📡 Статус ИИ', callback_data: 'action:status' },
      ],
    ],
  };
}

export function buildAnswerActionKeyboard(runId: string) {
  return {
    inline_keyboard: [
      [
        { text: '🔍 Кто спорил', callback_data: `trace:${runId}` },
        { text: '🔊 Озвучить', callback_data: `tts:${runId}` },
        { text: '📄 В файл', callback_data: `md:${runId}` },
      ],
    ],
  };
}
