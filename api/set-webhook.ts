import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildBotCommands } from './_tg_format.js';
import { listCustomCommands } from './_plugins.js';

type VercelRequest = IncomingMessage & {
  query?: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => VercelResponse;
};

function safeEqual(aStr: string, bStr: string): boolean {
  if (!aStr || !bStr) return false;
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const host = (req.headers.host || '').toString().trim();

  if (!token || !expectedSecret) {
    res.status(503).json({
      error: 'Задайте TELEGRAM_BOT_TOKEN и TELEGRAM_WEBHOOK_SECRET в Vercel Environment Variables.',
    });
    return;
  }

  const rawQuerySecret = req.query?.secret;
  const providedSecret = Array.isArray(rawQuerySecret) ? rawQuerySecret[0] || '' : rawQuerySecret || '';
  if (!safeEqual(providedSecret, expectedSecret)) {
    res.status(401).json({ error: 'Неверный параметр ?secret=...' });
    return;
  }

  const protocol = host.includes('localhost') ? 'http' : 'https';
  const webhookUrl = `${protocol}://${host}/api/webhook`;

  let resp = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: expectedSecret,
      allowed_updates: ['message', 'callback_query', 'widget_query'],
      drop_pending_updates: true,
    }),
  });
  let data = await resp.json();

  // Safe fallback if Bot API version rejects widget_query in allowed_updates
  if (!resp.ok || !(data as { ok?: boolean }).ok) {
    resp = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        secret_token: expectedSecret,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: true,
      }),
    });
    data = await resp.json();
  }

  const customCmds = listCustomCommands().map((c) => ({ command: c.command, description: c.description }));

  // Register sleek native Telegram `/` command menu automatically
  const commandsResp = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commands: buildBotCommands(customCmds) }),
  }).catch(() => null);
  const commandsData = commandsResp ? await commandsResp.json().catch(() => null) : null;

  res.status(resp.ok ? 200 : 502).json({
    webhookUrl,
    telegramResponse: data,
    commandsRegistered: Boolean(commandsData && (commandsData as { ok?: boolean }).ok),
    totalCommands: buildBotCommands(customCmds).length,
  });
}
