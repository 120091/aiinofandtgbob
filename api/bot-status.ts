import type { IncomingMessage, ServerResponse } from 'node:http';
import { getSecretStatusAsync } from './_council.js';

type VercelRequest = IncomingMessage & { method?: string };
type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => VercelResponse;
};

export default async function handler(_req: VercelRequest, res: VercelResponse): Promise<void> {
  try {
    const status = await getSecretStatusAsync();
    res.status(200).json(status);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
