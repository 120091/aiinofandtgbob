import fs from 'node:fs';

export type CustomCommandStyle = 'council' | 'debate' | 'fast' | 'csv' | 'quiz' | 'app';

export interface CustomCommandSpec {
  command: string;
  description: string;
  systemPrompt: string;
  style: CustomCommandStyle;
  exampleInput?: string;
  createdBy?: string;
  createdAt?: string;
}

const RESERVED_COMMANDS = new Set([
  'start',
  'menu',
  'help',
  'setmenu',
  'clear',
  'models',
  'status',
  'debate',
  'full',
  'code',
  'summary',
  'translate',
  'teach',
  'proscons',
  'quiz',
  'pptx',
  'csv',
  'voice',
  'file',
  'ask',
  'app',
  'calc',
  'build',
  'skills',
  'delcmd',
  'patch',
]);

const VALID_STYLES = new Set<CustomCommandStyle>(['council', 'debate', 'fast', 'csv', 'quiz', 'app']);

let runtimePlugins: Map<string, CustomCommandSpec> | null = null;

function loadSeedCommands(): CustomCommandSpec[] {
  try {
    const raw = fs.readFileSync(new URL('./_custom_commands.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => validateCustomCommandSpec(item))
      .filter((x): x is CustomCommandSpec => x !== null);
  } catch {
    return [];
  }
}

function ensureStore(): Map<string, CustomCommandSpec> {
  if (!runtimePlugins) {
    runtimePlugins = new Map<string, CustomCommandSpec>();
    for (const cmd of loadSeedCommands()) {
      runtimePlugins.set(cmd.command, cmd);
    }
  }
  return runtimePlugins;
}

export function resetCustomCommandsForTest(seeds: CustomCommandSpec[] = []): void {
  runtimePlugins = new Map<string, CustomCommandSpec>();
  for (const s of seeds) {
    const valid = validateCustomCommandSpec(s);
    if (valid) runtimePlugins.set(valid.command, valid);
  }
}

export function validateCustomCommandSpec(raw: unknown): CustomCommandSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const command = String(obj.command || '')
    .toLowerCase()
    .replace(/^\//, '')
    .trim();

  if (!/^[a-z][a-z0-9_]{1,19}$/.test(command)) return null;
  if (RESERVED_COMMANDS.has(command)) return null;

  const description = String(obj.description || '').trim().slice(0, 60);
  const systemPrompt = String(obj.systemPrompt || '').trim().slice(0, 800);
  if (!description || systemPrompt.length < 10) return null;

  const rawStyle = String(obj.style || 'council').toLowerCase() as CustomCommandStyle;
  const style: CustomCommandStyle = VALID_STYLES.has(rawStyle) ? rawStyle : 'council';
  const exampleInput = obj.exampleInput ? String(obj.exampleInput).trim().slice(0, 120) : undefined;
  const createdBy = obj.createdBy ? String(obj.createdBy).trim().slice(0, 40) : undefined;
  const createdAt = obj.createdAt ? String(obj.createdAt).trim().slice(0, 32) : undefined;

  return { command, description, systemPrompt, style, exampleInput, createdBy, createdAt };
}

export function parseCustomCommandFromAi(rawText: string): CustomCommandSpec | null {
  const start = rawText.indexOf('{');
  const end = rawText.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(rawText.slice(start, end + 1)) as unknown;
    return validateCustomCommandSpec(parsed);
  } catch {
    return null;
  }
}

export function listCustomCommands(): CustomCommandSpec[] {
  return Array.from(ensureStore().values());
}

export function getCustomCommand(name: string): CustomCommandSpec | undefined {
  return ensureStore().get(name.toLowerCase().replace(/^\//, ''));
}

export function registerCustomCommand(spec: CustomCommandSpec): { ok: boolean; error?: string } {
  const valid = validateCustomCommandSpec(spec);
  if (!valid) {
    return { ok: false, error: 'Имя команды должно быть 2–20 латинских символов и не совпадать с системными.' };
  }
  const store = ensureStore();
  if (store.size >= 30 && !store.has(valid.command)) {
    return { ok: false, error: 'Достигнут лимит 30 пользовательских команд. Удалите лишние через /delcmd.' };
  }
  store.set(valid.command, {
    ...valid,
    createdAt: valid.createdAt || new Date().toISOString().slice(0, 10),
  });
  return { ok: true };
}

export function removeCustomCommand(name: string): boolean {
  return ensureStore().delete(name.toLowerCase().replace(/^\//, ''));
}

export function isBotEvolutionAllowed(
  userId: number | undefined,
  chatType: string | undefined,
  env: Record<string, string | undefined> = process.env,
): { allowed: boolean; reason?: string } {
  const rawAdmins = (env.TELEGRAM_ADMIN_IDS || '').trim();
  if (rawAdmins) {
    const allowedIds = rawAdmins
      .split(',')
      .map((x) => x.trim())
      .filter((x) => /^\d+$/.test(x));
    if (allowedIds.length > 0) {
      if (userId && allowedIds.includes(String(userId))) {
        return { allowed: true };
      }
      return { allowed: false, reason: 'Команда изменения бота доступна только владельцу (TELEGRAM_ADMIN_IDS).' };
    }
  }
  // Safe default when TELEGRAM_ADMIN_IDS is not configured: private chats only
  if (chatType && chatType !== 'private') {
    return {
      allowed: false,
      reason: 'В группах изменение бота ограничено. Используйте личный чат с ботом или задайте TELEGRAM_ADMIN_IDS.',
    };
  }
  return { allowed: true };
}

export interface GitHubPrResult {
  ok: boolean;
  prUrl?: string;
  branch?: string;
  error?: string;
}

/**
 * Persists newly created bot skills (or proposes a reviewable patch file)
 * as a real GitHub Pull Request so merging triggers instant Vercel auto-redeploy.
 */
export async function createGitHubEvolutionPr(params: {
  title: string;
  description: string;
  slug: string;
  customCommands?: CustomCommandSpec[];
  proposalMarkdown?: string;
  env?: Record<string, string | undefined>;
}): Promise<GitHubPrResult> {
  const env = params.env || process.env;
  const token = (env.GITHUB_TOKEN || '').trim();
  const repo = (env.GITHUB_REPO || '').trim();

  if (!token || !repo) {
    return {
      ok: false,
      error: 'Чтобы ИИ могли сами отправлять правки в GitHub (и автообновлять Vercel), добавьте в Vercel переменные GITHUB_TOKEN и GITHUB_REPO (формат owner/repo).',
    };
  }

  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return { ok: false, error: 'Неверный формат GITHUB_REPO — нужен owner/repo.' };
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'consilium-telegram-bot',
  };
  const apiBase = `https://api.github.com/repos/${repo}`;

  try {
    // 1. Read default branch SHA
    const repoResp = await fetch(apiBase, { headers });
    if (!repoResp.ok) return { ok: false, error: `GitHub repo HTTP ${repoResp.status}` };
    const repoInfo = (await repoResp.json()) as { default_branch?: string };
    const baseBranch = repoInfo.default_branch || 'main';

    const refResp = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(baseBranch)}`, { headers });
    if (!refResp.ok) return { ok: false, error: `GitHub ref HTTP ${refResp.status}` };
    const refData = (await refResp.json()) as { object?: { sha?: string } };
    const baseSha = refData.object?.sha;
    if (!baseSha) return { ok: false, error: 'Не удалось получить SHA основной ветки.' };

    // 2. Create safe feature branch
    const safeSlug = params.slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 28) || 'update';
    const branch = `ai-bot/${safeSlug}-${Date.now().toString(36).slice(-4)}`;
    const createRefResp = await fetch(`${apiBase}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: baseSha }),
    });
    if (!createRefResp.ok) return { ok: false, error: `Не удалось создать ветку: HTTP ${createRefResp.status}` };

    // 3. Commit either persistent declarative JSON plugins OR a safe reviewable proposal file
    const targetPath = params.customCommands
      ? 'api/_custom_commands.json'
      : `proposals/${safeSlug}.md`;
    const fileContent = params.customCommands
      ? `${JSON.stringify(params.customCommands, null, 2)}\n`
      : `${params.proposalMarkdown || params.description}\n`;

    let existingSha: string | undefined;
    const getFileResp = await fetch(
      `${apiBase}/contents/${targetPath}?ref=${encodeURIComponent(branch)}`,
      { headers },
    );
    if (getFileResp.ok) {
      const fileMeta = (await getFileResp.json()) as { sha?: string };
      existingSha = fileMeta.sha;
    }

    const putResp = await fetch(`${apiBase}/contents/${targetPath}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: params.title.slice(0, 72),
        content: Buffer.from(fileContent, 'utf8').toString('base64'),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });
    if (!putResp.ok) return { ok: false, error: `Ошибка записи файла: HTTP ${putResp.status}` };

    // 4. Open Pull Request for safe one-click review & Vercel preview
    const prResp = await fetch(`${apiBase}/pulls`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: params.title.slice(0, 90),
        head: branch,
        base: baseBranch,
        body: `${params.description}\n\n_Создано автоматически консилиумом ИИ через Telegram._`,
      }),
    });
    if (!prResp.ok) return { ok: false, error: `Ошибка создания PR: HTTP ${prResp.status}` };
    const prData = (await prResp.json()) as { html_url?: string };

    return { ok: true, prUrl: prData.html_url, branch };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
