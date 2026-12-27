/**
 * Full-codebase self-management engine for the bot owner.
 * Reads real repository files from GitHub, prepares multi-file code edits proposed
 * by the AI council, opens Pull Requests, and merges/closes them directly from Telegram.
 */

export interface GitHubConfig {
  token: string;
  repo: string;
  apiBase: string;
  headers: Record<string, string>;
}

export interface RepoEditOperation {
  path: string;
  action: 'update' | 'create' | 'delete';
  content?: string;
  summary?: string;
}

export interface RepoEditPlan {
  title: string;
  explanation: string;
  files: RepoEditOperation[];
}

export function getGitHubConfig(env: Record<string, string | undefined> = process.env): GitHubConfig | null {
  const token = (env.GITHUB_TOKEN || '').trim();
  const repo = (env.GITHUB_REPO || '').trim();
  if (!token || !repo) return null;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;

  return {
    token,
    repo,
    apiBase: `https://api.github.com/repos/${repo}`,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'consilium-telegram-bot',
    },
  };
}

/**
 * Strictly confines AI-driven repo operations to safe source directories inside the repository.
 * Blocks path traversal, dotfiles (.env, .git), node_modules, and lockfiles.
 */
export function isSafeRepoPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized || normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
    return false;
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.env') || seg === '.git' || seg === 'node_modules')) {
    return false;
  }
  return /^(api|src|public)\/[A-Za-z0-9_./-]+\.(ts|tsx|js|jsx|json|md|css|html)$/.test(normalized);
}

export function parseRepoEditPlan(rawText: string): RepoEditPlan | null {
  const start = rawText.indexOf('{');
  const end = rawText.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(rawText.slice(start, end + 1)) as {
      title?: unknown;
      explanation?: unknown;
      files?: unknown;
    };
    const title = String(parsed.title || 'AI bot update').trim().slice(0, 80);
    const explanation = String(parsed.explanation || '').trim().slice(0, 1500);
    if (!Array.isArray(parsed.files)) return null;

    const files: RepoEditOperation[] = [];
    for (const item of parsed.files.slice(0, 5)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const path = String(obj.path || '').replace(/^\.\//, '').trim();
      const action = String(obj.action || 'update').toLowerCase();
      if (!isSafeRepoPath(path)) continue;
      if (action !== 'update' && action !== 'create' && action !== 'delete') continue;
      if (action !== 'delete' && (typeof obj.content !== 'string' || obj.content.trim().length < 5)) continue;
      files.push({
        path,
        action,
        content: typeof obj.content === 'string' ? obj.content : undefined,
        summary: obj.summary ? String(obj.summary).trim().slice(0, 160) : undefined,
      });
    }

    if (files.length === 0) return null;
    return { title, explanation, files };
  } catch {
    return null;
  }
}

export function parseTargetFilesList(rawText: string, availablePaths: string[]): string[] {
  const allowed = new Set(availablePaths);
  const start = rawText.indexOf('[');
  const end = rawText.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(rawText.slice(start, end + 1)) as unknown;
      if (Array.isArray(arr)) {
        const picked = arr
          .map((x) => String(x).replace(/^\.\//, '').trim())
          .filter((p) => allowed.has(p) && isSafeRepoPath(p));
        if (picked.length > 0) return Array.from(new Set(picked)).slice(0, 3);
      }
    } catch {
      // fall through
    }
  }
  return ['api/webhook.ts', 'api/_tg_format.ts'].filter((p) => allowed.has(p));
}

async function getDefaultBranchInfo(cfg: GitHubConfig): Promise<{ branch: string; sha: string } | null> {
  const repoResp = await fetch(cfg.apiBase, { headers: cfg.headers });
  if (!repoResp.ok) return null;
  const repoInfo = (await repoResp.json()) as { default_branch?: string };
  const branch = repoInfo.default_branch || 'main';
  const refResp = await fetch(`${cfg.apiBase}/git/ref/heads/${encodeURIComponent(branch)}`, { headers: cfg.headers });
  if (!refResp.ok) return null;
  const refData = (await refResp.json()) as { object?: { sha?: string } };
  if (!refData.object?.sha) return null;
  return { branch, sha: refData.object.sha };
}

export async function listRepoFiles(
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: boolean; files: string[]; branch?: string; error?: string }> {
  const cfg = getGitHubConfig(env);
  if (!cfg) {
    return {
      ok: false,
      files: [],
      error: 'Добавьте в Vercel переменные GITHUB_TOKEN и GITHUB_REPO (owner/repo), чтобы ИИ могли читать и менять весь код бота.',
    };
  }
  try {
    const info = await getDefaultBranchInfo(cfg);
    if (!info) return { ok: false, files: [], error: 'Не удалось прочитать основную ветку GitHub.' };

    const treeResp = await fetch(`${cfg.apiBase}/git/trees/${encodeURIComponent(info.sha)}?recursive=1`, {
      headers: cfg.headers,
    });
    if (!treeResp.ok) return { ok: false, files: [], error: `GitHub tree HTTP ${treeResp.status}` };
    const treeData = (await treeResp.json()) as { tree?: Array<{ path?: string; type?: string }> };
    const files = (treeData.tree || [])
      .filter((item) => item.type === 'blob' && item.path && isSafeRepoPath(item.path))
      .map((item) => item.path!)
      .sort();
    return { ok: true, files, branch: info.branch };
  } catch (err) {
    return { ok: false, files: [], error: err instanceof Error ? err.message : String(err) };
  }
}

export async function readRepoFile(
  filePath: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: boolean; content?: string; sha?: string; error?: string }> {
  const cfg = getGitHubConfig(env);
  if (!cfg) {
    return { ok: false, error: 'Не заданы GITHUB_TOKEN / GITHUB_REPO.' };
  }
  const clean = filePath.replace(/^\.\//, '').trim();
  if (!isSafeRepoPath(clean)) {
    return { ok: false, error: `Путь "${clean}" запрещён (разрешены файлы внутри api/, src/, public/).` };
  }
  try {
    const resp = await fetch(`${cfg.apiBase}/contents/${clean}`, { headers: cfg.headers });
    if (!resp.ok) return { ok: false, error: `Файл ${clean} не найден (HTTP ${resp.status}).` };
    const meta = (await resp.json()) as { content?: string; encoding?: string; sha?: string };
    const content = meta.content ? Buffer.from(meta.content.replace(/\n/g, ''), 'base64').toString('utf8') : '';
    return { ok: true, content, sha: meta.sha };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function applyMultiFileEditPr(
  plan: RepoEditPlan,
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: boolean; prNumber?: number; prUrl?: string; branch?: string; error?: string }> {
  const cfg = getGitHubConfig(env);
  if (!cfg) {
    return { ok: false, error: 'Не заданы GITHUB_TOKEN / GITHUB_REPO.' };
  }
  const safeFiles = plan.files.filter((f) => isSafeRepoPath(f.path));
  if (safeFiles.length === 0) {
    return { ok: false, error: 'План правок не содержит ни одного допустимого файла.' };
  }

  try {
    const base = await getDefaultBranchInfo(cfg);
    if (!base) return { ok: false, error: 'Не удалось прочитать базовую ветку GitHub.' };

    const slug = plan.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 26) || 'code-edit';
    const branch = `ai-edit/${slug}-${Date.now().toString(36).slice(-4)}`;
    const createRefResp = await fetch(`${cfg.apiBase}/git/refs`, {
      method: 'POST',
      headers: cfg.headers,
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: base.sha }),
    });
    if (!createRefResp.ok) {
      return { ok: false, error: `Не удалось создать ветку: HTTP ${createRefResp.status}` };
    }

    const appliedSummary: string[] = [];
    for (const op of safeFiles) {
      const existingResp = await fetch(
        `${cfg.apiBase}/contents/${op.path}?ref=${encodeURIComponent(branch)}`,
        { headers: cfg.headers },
      );
      const existingMeta = existingResp.ok
        ? ((await existingResp.json()) as { sha?: string })
        : undefined;

      if (op.action === 'delete') {
        if (!existingMeta?.sha) continue;
        const delResp = await fetch(`${cfg.apiBase}/contents/${op.path}`, {
          method: 'DELETE',
          headers: cfg.headers,
          body: JSON.stringify({
            message: `ai(delete): ${op.path}`,
            sha: existingMeta.sha,
            branch,
          }),
        });
        if (!delResp.ok) return { ok: false, error: `Ошибка удаления ${op.path}: HTTP ${delResp.status}` };
        appliedSummary.push(`- Удалён: \`${op.path}\``);
      } else {
        const putResp = await fetch(`${cfg.apiBase}/contents/${op.path}`, {
          method: 'PUT',
          headers: cfg.headers,
          body: JSON.stringify({
            message: `ai(${op.action}): ${op.path}`,
            content: Buffer.from(op.content || '', 'utf8').toString('base64'),
            branch,
            ...(existingMeta?.sha ? { sha: existingMeta.sha } : {}),
          }),
        });
        if (!putResp.ok) return { ok: false, error: `Ошибка записи ${op.path}: HTTP ${putResp.status}` };
        appliedSummary.push(`- ${op.action === 'create' ? 'Создан' : 'Изменён'}: \`${op.path}\`${op.summary ? ` — ${op.summary}` : ''}`);
      }
    }

    const prResp = await fetch(`${cfg.apiBase}/pulls`, {
      method: 'POST',
      headers: cfg.headers,
      body: JSON.stringify({
        title: plan.title.slice(0, 90),
        head: branch,
        base: base.branch,
        body: `${plan.explanation}\n\n### Изменённые файлы:\n${appliedSummary.join('\n')}\n\n_Создано консилиумом ИИ через Telegram-управление._`,
      }),
    });
    if (!prResp.ok) return { ok: false, error: `Ошибка создания PR: HTTP ${prResp.status}` };
    const prData = (await prResp.json()) as { number?: number; html_url?: string };

    return { ok: true, prNumber: prData.number, prUrl: prData.html_url, branch };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function mergeGitHubPr(
  prNumber: number,
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const cfg = getGitHubConfig(env);
  if (!cfg) return { ok: false, error: 'Не заданы GITHUB_TOKEN / GITHUB_REPO.' };
  if (!Number.isInteger(prNumber) || prNumber <= 0) return { ok: false, error: 'Неверный номер PR.' };

  try {
    const resp = await fetch(`${cfg.apiBase}/pulls/${prNumber}/merge`, {
      method: 'PUT',
      headers: cfg.headers,
      body: JSON.stringify({ merge_method: 'squash' }),
    });
    const data = (await resp.json().catch(() => ({}))) as { merged?: boolean; message?: string };
    if (!resp.ok || !data.merged) {
      return { ok: false, error: data.message || `HTTP ${resp.status}` };
    }
    return { ok: true, message: data.message || 'PR успешно слит — Vercel уже пересобирает бота!' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function closeGitHubPr(
  prNumber: number,
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: boolean; error?: string }> {
  const cfg = getGitHubConfig(env);
  if (!cfg) return { ok: false, error: 'Не заданы GITHUB_TOKEN / GITHUB_REPO.' };
  if (!Number.isInteger(prNumber) || prNumber <= 0) return { ok: false, error: 'Неверный номер PR.' };

  try {
    const resp = await fetch(`${cfg.apiBase}/pulls/${prNumber}`, {
      method: 'PATCH',
      headers: cfg.headers,
      body: JSON.stringify({ state: 'closed' }),
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
