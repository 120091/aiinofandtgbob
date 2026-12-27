import type { IncomingMessage, ServerResponse } from 'node:http';
import { getPresetAppHtml, verifyAndDecodeAppToken, type AppPresetKind } from './_apps.js';

type VercelRequest = IncomingMessage & {
  query?: Record<string, string | string[] | undefined>;
  method?: string;
};

type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  send?: (body: string) => VercelResponse;
};

function readParam(req: VercelRequest, name: string): string {
  const val = req.query?.[name];
  if (Array.isArray(val)) return val[0] || '';
  return val || '';
}

function sendHtml(res: VercelResponse, statusCode: number, html: string): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // Strict sandbox WITHOUT allow-same-origin: gives opaque null origin so micro-apps
  // cannot access cookies, storage, or /api/* endpoints on the host domain.
  res.setHeader(
    'Content-Security-Policy',
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org 'self'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.end(html);
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  const preset = readParam(req, 'preset').trim() as AppPresetKind;
  if (preset === 'calc' || preset === 'pomodoro' || preset === 'passgen') {
    sendHtml(res, 200, getPresetAppHtml(preset));
    return;
  }

  const d = readParam(req, 'd').trim();
  const s = readParam(req, 's').trim();
  const html = verifyAndDecodeAppToken(d, s, process.env.TELEGRAM_WEBHOOK_SECRET);

  if (!html) {
    sendHtml(
      res,
      403,
      '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Ошибка</title></head>' +
        '<body style="background:#0f172a;color:#f8fafc;font-family:sans-serif;padding:32px;text-align:center">' +
        '<h2>Ссылка недействительна</h2><p>Откройте мини-приложение через кнопку в Telegram-боте.</p></body></html>',
    );
    return;
  }

  sendHtml(res, 200, html);
}
