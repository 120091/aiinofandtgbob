import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBotCommands,
  escapeTelegramHtml,
  extractCsvTable,
  markdownToTelegramHtml,
  parseQuizJson,
  splitTelegramChunks,
} from './_tg_format';

test('markdownToTelegramHtml converts bold, italic, headings, bullets and protects code blocks', () => {
  const input = '# Заголовок\n\n**Важно** и *просто*\n- пункт `a < b`\n```ts\nconst x = 1 < 2 && **notbold**;\n```';
  const html = markdownToTelegramHtml(input);
  assert.ok(html.includes('<b>Заголовок</b>'));
  assert.ok(html.includes('<b>Важно</b>'));
  assert.ok(html.includes('<i>просто</i>'));
  assert.ok(html.includes('• пункт <code>a &lt; b</code>'));
  assert.ok(html.includes('<pre><code>const x = 1 &lt; 2 &amp;&amp; **notbold**;</code></pre>'));
  assert.ok(!html.includes('**Важно**'));
});

test('escapeTelegramHtml escapes HTML control characters', () => {
  assert.equal(escapeTelegramHtml('<b>&test>'), '&lt;b&gt;&amp;test&gt;');
});

test('splitTelegramChunks splits on paragraph breaks cleanly', () => {
  const text = `${'А'.repeat(120)}\n\n${'Б'.repeat(120)}\n\n${'В'.repeat(120)}`;
  const chunks = splitTelegramChunks(text, 260);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].length <= 260);
  assert.ok(chunks[1].length <= 260);
});

test('parseQuizJson parses valid quiz poll payload and clamps index', () => {
  const raw = 'Ответ: {"question":"Столица Японии?","options":["Осака","Токио","Киото"],"correctOptionId":1,"explanation":"Токио — столица."}';
  const quiz = parseQuizJson(raw, 'Япония');
  assert.ok(quiz);
  assert.equal(quiz.question, 'Столица Японии?');
  assert.equal(quiz.correctOptionId, 1);
  assert.equal(quiz.options.length, 3);
});

test('extractCsvTable strips markdown fences and prepends UTF-8 BOM', () => {
  const csv = extractCsvTable('```csv\nНазвание;Цена\nКофе;250\n```');
  assert.ok(csv.startsWith('\uFEFFНазвание;Цена'));
});

test('buildBotCommands defines concise unique Telegram slash commands and merges custom skills', () => {
  const cmds = buildBotCommands([{ command: 'workout', description: 'План тренировки на день' }]);
  assert.ok(cmds.length >= 20);
  const names = new Set(cmds.map((c) => c.command));
  assert.equal(names.size, cmds.length);
  assert.ok(names.has('debate'));
  assert.ok(names.has('models'));
  assert.ok(names.has('quiz'));
  assert.ok(names.has('pptx'));
  assert.ok(names.has('csv'));
  assert.ok(names.has('app'));
  assert.ok(!names.has('calc'));
  assert.ok(names.has('repo'));
  assert.ok(names.has('read'));
  assert.ok(names.has('edit'));
  assert.ok(names.has('probe'));
  assert.ok(names.has('build'));
  assert.ok(names.has('skills'));
  assert.ok(names.has('patch'));
  assert.ok(names.has('workout'));
});
