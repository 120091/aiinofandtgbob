import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSafeRepoPath,
  parseRepoEditPlan,
  parseTargetFilesList,
} from './_github_dev';

test('isSafeRepoPath confines AI edits strictly to safe source folders and blocks traversal/secrets', () => {
  assert.equal(isSafeRepoPath('api/webhook.ts'), true);
  assert.equal(isSafeRepoPath('api/_tg_format.ts'), true);
  assert.equal(isSafeRepoPath('src/App.tsx'), true);
  assert.equal(isSafeRepoPath('../etc/passwd'), false);
  assert.equal(isSafeRepoPath('/api/webhook.ts'), false);
  assert.equal(isSafeRepoPath('api/.env'), false);
  assert.equal(isSafeRepoPath('.env.local'), false);
  assert.equal(isSafeRepoPath('.git/config'), false);
  assert.equal(isSafeRepoPath('node_modules/pkg/index.js'), false);
});

test('parseTargetFilesList keeps only valid paths present in the repository', () => {
  const available = ['api/webhook.ts', 'api/_tg_format.ts', 'src/App.tsx'];
  const picked = parseTargetFilesList('["api/webhook.ts","../secret.ts","api/_tg_format.ts"]', available);
  assert.deepEqual(picked, ['api/webhook.ts', 'api/_tg_format.ts']);

  const fallback = parseTargetFilesList('invalid output', available);
  assert.deepEqual(fallback, ['api/webhook.ts', 'api/_tg_format.ts']);
});

test('parseRepoEditPlan parses valid multi-file edit JSON and drops unsafe paths', () => {
  const raw = JSON.stringify({
    title: 'Add /dice command',
    explanation: 'Добавлена команда броска кубика.',
    files: [
      {
        path: 'api/_tg_format.ts',
        action: 'update',
        summary: 'Регистрация /dice',
        content: 'export const dice = () => 1 + Math.floor(Math.random() * 6);\n',
      },
      {
        path: '../evil.ts',
        action: 'create',
        content: 'console.log(12345);',
      },
    ],
  });
  const plan = parseRepoEditPlan(raw);
  assert.ok(plan);
  assert.equal(plan.title, 'Add /dice command');
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0].path, 'api/_tg_format.ts');
});
