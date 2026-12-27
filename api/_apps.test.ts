import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMiniAppUrl,
  compressWidgetHtml,
  detectAppPreset,
  detectCodeArtifacts,
  getPresetAppHtml,
  MAX_WIDGET_ZLIB_BYTES,
  safeWrapMiniAppHtml,
  signAppToken,
  stripExternalResources,
  verifyAndDecodeAppToken,
} from './_apps';

test('preset calculator, pomodoro, and passgen fit Telegram Bot API 10.4 4KB zlib limit', () => {
  for (const preset of ['calc', 'pomodoro', 'passgen'] as const) {
    const html = getPresetAppHtml(preset);
    const stats = compressWidgetHtml(html);
    assert.ok(stats.fitsBotApi104, `${preset} exceeded 4KB zlib: ${stats.zlibBytes} bytes`);
    assert.ok(stats.zlibBytes <= MAX_WIDGET_ZLIB_BYTES);
    assert.ok(!/<script[^>]*src=/i.test(html));
  }
});

test('signAppToken & verifyAndDecodeAppToken roundtrip cleanly and reject tampering', () => {
  const secret = 'test-webhook-secret-123';
  const html = '<!doctype html><html><body><h1>Привет</h1></body></html>';
  const { d, s } = signAppToken(html, secret);

  assert.equal(verifyAndDecodeAppToken(d, s, secret), html);
  assert.equal(verifyAndDecodeAppToken(d, 'tampered_sig', secret), null);
  assert.equal(verifyAndDecodeAppToken(d, s, 'wrong-secret'), null);
});

test('stripExternalResources removes external scripts, links, and iframes', () => {
  const dirty =
    '```html\n<script src="https://evil.test/x.js"></script><link rel="stylesheet" href="https://evil.test/a.css"><iframe src="https://evil.test"></iframe><div>OK</div>\n```';
  const clean = stripExternalResources(dirty);
  assert.equal(clean, '<div>OK</div>');
});

test('safeWrapMiniAppHtml wraps fragments with Telegram theme variables', () => {
  const wrapped = safeWrapMiniAppHtml('<button>Нажми</button>', 'Тест');
  assert.ok(wrapped.includes('<!doctype html>'));
  assert.ok(wrapped.includes('--tg-theme-bg-color'));
  assert.ok(wrapped.includes('<button>Нажми</button>'));
});

test('buildMiniAppUrl creates compact preset URLs and signed custom URLs', () => {
  const presetLink = buildMiniAppUrl('https://bot.example.com/', { preset: 'calc' });
  assert.equal(presetLink.url, 'https://bot.example.com/api/app?preset=calc');
  assert.equal(presetLink.fitsUrl, true);

  const customLink = buildMiniAppUrl('https://bot.example.com', {
    html: '<div>mini</div>',
    secret: 'sec',
  });
  assert.ok(customLink.url.startsWith('https://bot.example.com/api/app?d='));
  assert.ok(customLink.url.includes('&s='));
  assert.equal(customLink.fitsUrl, true);
});

test('detectAppPreset and detectCodeArtifacts detect Python calculator requests accurately', () => {
  assert.equal(detectAppPreset('Сделай мне базовый калькулятор на питоне'), 'calc');
  assert.equal(detectAppPreset('нужен таймер помодоро'), 'pomodoro');
  assert.equal(detectAppPreset('генератор паролей'), 'passgen');
  assert.equal(detectAppPreset('рецепт борща'), null);

  const artifacts = detectCodeArtifacts(
    'сделай мне базовый калькулятор на питоне',
    'Вот код:\n```python\ndef add(a, b):\n    return a + b\nprint(add(2, 3))\n```',
  );
  assert.equal(artifacts.isCalculator, true);
  assert.equal(artifacts.hasPythonCode, true);
  assert.equal(artifacts.preset, 'calc');
  assert.ok(artifacts.pythonCode.includes('def add'));
});
