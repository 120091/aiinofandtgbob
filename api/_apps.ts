import crypto from 'node:crypto';
import zlib from 'node:zlib';

// Official Telegram Bot API 10.4 HTML Widget limits
export const MAX_WIDGET_RAW_BYTES = 32 * 1024;
export const MAX_WIDGET_ZLIB_BYTES = 4 * 1024;
// Safe URL budget for Telegram inline keyboard web_app URLs
export const MAX_MINIAPP_URL_CHARS = 3850;

export interface WidgetCompressionResult {
  html: string;
  rawBytes: number;
  zlibBytes: number;
  fitsBotApi104: boolean;
  deflatedBase64Url: string;
}

export interface DetectedCodeArtifacts {
  hasPythonCode: boolean;
  pythonCode: string;
  hasHtmlApp: boolean;
  htmlApp: string;
}

const EPHEMERAL_SIGN_KEY = crypto.randomBytes(32);

function getSigningKey(secret?: string): Buffer | string {
  const clean = (secret || '').trim();
  return clean.length > 0 ? clean : EPHEMERAL_SIGN_KEY;
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Buffer {
  const padLen = (4 - (input.length % 4)) % 4;
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(normalized, 'base64');
}

export function escapeAttr(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function stripExternalResources(rawHtml: string): string {
  let clean = rawHtml.trim();
  const fence = clean.match(/```(?:html|htm)?\s*\n?([\s\S]*?)```/i);
  if (fence) clean = fence[1].trim();

  // Keep apps 100% self-contained, offline, and safe for both Bot API 10.4 QuickJS sandbox & Mini App CSP
  clean = clean
    .replace(/<script[^>]*\bsrc\s*=\s*["']?[^"'>\s]+["']?[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link[^>]*\bhref\s*=\s*["']?https?:[^>]*>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[^>]*>/gi, '');

  return clean;
}

/**
 * Gently minifies HTML whitespace/comments so dynamically AI-generated apps
 * easily fit within Telegram Bot API 10.4 (≤ 4 KB zlib) and web_app URL limits.
 */
export function minifyInlineHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s+/gm, '')
    .replace(/\n{2,}/g, '\n')
    .replace(/>\s+</g, '><')
    .trim();
}

export function safeWrapMiniAppHtml(rawHtml: string, title = 'Консилиум App'): string {
  const clean = minifyInlineHtml(stripExternalResources(rawHtml));
  const safeTitle = escapeAttr(title.slice(0, 60));
  if (/<!doctype html/i.test(clean) || /<html[\s>]/i.test(clean)) {
    return clean;
  }
  return (
    `<!doctype html><html lang="ru"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">` +
    `<title>${safeTitle}</title>` +
    `<style>:root{--bg:var(--tg-theme-bg-color,#0b1020);--card:var(--tg-theme-secondary-bg-color,#151c33);` +
    `--fg:var(--tg-theme-text-color,#f8fafc);--muted:var(--tg-theme-hint-color,#94a3b8);` +
    `--acc:var(--tg-theme-button-color,#3b82f6);--acc-fg:var(--tg-theme-button-text-color,#ffffff)}` +
    `*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}` +
    `body{margin:0;padding:14px;background:var(--bg);color:var(--fg);` +
    `font:15px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}</style>` +
    `</head><body>${clean}</body></html>`
  );
}

export function compressWidgetHtml(html: string): WidgetCompressionResult {
  const buf = Buffer.from(html, 'utf8');
  const deflated = zlib.deflateSync(buf, { level: 9 });
  return {
    html,
    rawBytes: buf.length,
    zlibBytes: deflated.length,
    fitsBotApi104: buf.length <= MAX_WIDGET_RAW_BYTES && deflated.length <= MAX_WIDGET_ZLIB_BYTES,
    deflatedBase64Url: toBase64Url(deflated),
  };
}

export function signAppToken(html: string, secret?: string): { d: string; s: string; stats: WidgetCompressionResult } {
  const stats = compressWidgetHtml(html);
  const d = stats.deflatedBase64Url;
  const mac = crypto.createHmac('sha256', getSigningKey(secret)).update(d).digest();
  return { d, s: toBase64Url(mac).slice(0, 22), stats };
}

export function verifyAndDecodeAppToken(d: string, s: string, secret?: string): string | null {
  if (!d || !s || d.length > 16000 || s.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(d) || !/^[A-Za-z0-9_-]+$/.test(s)) return null;

  const expectedMac = toBase64Url(crypto.createHmac('sha256', getSigningKey(secret)).update(d).digest()).slice(0, 22);
  const a = Buffer.from(s, 'utf8');
  const b = Buffer.from(expectedMac, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const raw = zlib.inflateSync(fromBase64Url(d), { maxOutputLength: MAX_WIDGET_RAW_BYTES });
    return raw.toString('utf8');
  } catch {
    return null;
  }
}

export function buildMiniAppUrl(
  baseOrigin: string,
  html: string,
  secret?: string,
): { url: string; stats: WidgetCompressionResult; fitsUrl: boolean } {
  const cleanOrigin = baseOrigin.replace(/\/$/, '');
  const { d, s, stats } = signAppToken(html, secret);
  const url = `${cleanOrigin}/api/app?d=${d}&s=${s}`;
  return { url, stats, fitsUrl: url.length <= MAX_MINIAPP_URL_CHARS };
}

/**
 * Detects natural-language requests asking the bot to build an interactive
 * mini-app / widget directly inside a Telegram message (clicker, game, tool, etc.).
 */
export function isMiniAppBuildRequest(prompt: string): boolean {
  const lower = prompt.toLowerCase();
  const asksApp =
    /(?:мини[\s-]?ап+|мини[\s-]?прилож\w*|mini[\s-]?app|виджет\w*|widget|приложен\w*\s+в\s+сообщ|прямо\s+в\s+сообщ|внутри\s+сообщ|в\s+самом\s+сообщ|чтобы\s+можно\s+было\s+(?:потыкать|кликать|поиграть|играть|нажимать)|интерактивн\w+\s+(?:прилож|игр|виджет|интерфейс))/i.test(
      lower,
    );
  const asksBuild = /(?:сделай|создай|напиши|собери|построй|сгенерируй|придумай|запусти|хочу)/i.test(lower);
  return asksApp && (asksBuild || /мини[\s-]?(?:ап|прилож)|виджет/.test(lower));
}

export function detectCodeArtifacts(answer: string): DetectedCodeArtifacts {
  const pyMatch = answer.match(/```(?:python|py)\s*\n([\s\S]*?)```/i);
  const pythonCode = pyMatch ? pyMatch[1].trim() : '';

  const htmlMatch = answer.match(/```(?:html|htm)\s*\n([\s\S]*?)```/i);
  const htmlApp = htmlMatch ? htmlMatch[1].trim() : '';

  return {
    hasPythonCode: pythonCode.length >= 12,
    pythonCode,
    hasHtmlApp: htmlApp.length >= 40 && /<(?:div|button|canvas|input|script|style|html)/i.test(htmlApp),
    htmlApp,
  };
}

export function buildDynamicAppPrompt(userIdea: string, includePythonHint = false): string {
  return (
    `Ты инженер компактных интерактивных приложений для Telegram (Bot API 10.4 Widgets / Mini Apps). ` +
    `Создай ПОЛНОЦЕННОЕ, красивое, отзывчивое интерактивное приложение прямо под запрос пользователя: "${userIdea}".\n\n` +
    'СТРОГИЕ ТРЕБОВАНИЯ:\n' +
    '1. Всё (HTML + CSS + JS) в ОДНОМ максимально компактном файле. НИКАКИХ внешних ссылок, CDN, шрифтов, картинок и fetch.\n' +
    '2. Если пользователь просит игру или взаимодействие с ИИ (например крестики-нолики против тебя, викторина, шахматы и т.д.), ' +
    'встрой УМНЫЙ встроенный JS-алгоритм соперника (например minimax для крестиков-ноликов, адаптивный AI для игр) + подпись «Соперник: Консилиум ИИ», ' +
    'чтобы играть прямо мгновенно и без задержек даже без сети!\n' +
    '3. Если пользователь хочет что-то считать, кликать, переключать, рисовать или сохранять — всё должно РЕАЛЬНО работать при нажатии на кнопки/экран (счётчики, уровни, апгрейды, анимации, кнопка сброса).\n' +
    '4. Используй переменные темы Telegram: var(--tg-theme-bg-color,#0b1020), var(--tg-theme-secondary-bg-color,#151c33), var(--tg-theme-text-color,#f8fafc), var(--tg-theme-hint-color,#94a3b8), var(--tg-theme-button-color,#3b82f6), var(--tg-theme-button-text-color,#fff).\n' +
    '5. НЕ используй eval, new Function и document.write.\n' +
    '6. Код должен быть чистым, компактным и адаптивным под экран телефона (желательно до 2.6 КБ в zlib-сжатии).\n' +
    (includePythonHint
      ? '7. Верни СНАЧАЛА краткий рабочий Python-код в блоке ```python ... ```, а ЗАТЕМ готовое интерактивное приложение в блоке ```html ... ```.'
      : '7. Верни ТОЛЬКО готовый код приложения в одном блоке ```html ... ``` без лишнего текста.')
  );
}
