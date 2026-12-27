import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDynamicAppPrompt,
  buildMiniAppUrl,
  compressWidgetHtml,
  detectCodeArtifacts,
  isMiniAppBuildRequest,
  minifyInlineHtml,
  safeWrapMiniAppHtml,
  signAppToken,
  stripExternalResources,
  verifyAndDecodeAppToken,
} from './_apps';

test('signAppToken & verifyAndDecodeAppToken roundtrip cleanly and reject tampering', () => {
  const secret = 'test-webhook-secret-123';
  const html = '<!doctype html><html><body><h1>Кликер</h1><button>+1</button></body></html>';
  const { d, s, stats } = signAppToken(html, secret);

  assert.equal(stats.fitsBotApi104, true);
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

test('minifyInlineHtml and safeWrapMiniAppHtml compress dynamic fragments with Telegram theme vars', () => {
  const wrapped = safeWrapMiniAppHtml('<!-- comment -->\n<div>\n  <button>Клик</button>\n</div>', 'Игра');
  assert.ok(wrapped.includes('<!doctype html>'));
  assert.ok(wrapped.includes('--tg-theme-bg-color'));
  assert.ok(!wrapped.includes('<!-- comment -->'));
  assert.ok(compressWidgetHtml(wrapped).fitsBotApi104);
  assert.equal(minifyInlineHtml('<div>  </div>'), '<div></div>');
});

test('buildMiniAppUrl builds compact HMAC-signed dynamic URLs', () => {
  const link = buildMiniAppUrl('https://bot.example.com/', '<div>dynamic game</div>', 'sec');
  assert.ok(link.url.startsWith('https://bot.example.com/api/app?d='));
  assert.ok(link.url.includes('&s='));
  assert.equal(link.fitsUrl, true);
});

test('isMiniAppBuildRequest detects natural-language requests for clickers, games, and in-message apps', () => {
  assert.equal(isMiniAppBuildRequest('сделай кликер на питоне чтобы он был в сообщении то есть мини-апп'), true);
  assert.equal(isMiniAppBuildRequest('создай крестики-нолики мини-приложение в сообщении чтобы поиграть с тобой'), true);
  assert.equal(isMiniAppBuildRequest('сделай виджет таймера прямо в сообщении'), true);
  assert.equal(isMiniAppBuildRequest('объясни теорию относительности простыми словами'), false);
});

test('detectCodeArtifacts extracts Python and HTML app blocks accurately', () => {
  const output =
    '```python\nscore = 0\nprint(score)\n```\n```html\n<div><button id="b">+1</button><script>b.onclick=()=>{}</script></div>\n```';
  const artifacts = detectCodeArtifacts(output);
  assert.equal(artifacts.hasPythonCode, true);
  assert.equal(artifacts.hasHtmlApp, true);
  assert.ok(artifacts.pythonCode.includes('score = 0'));
  assert.ok(artifacts.htmlApp.includes('<button'));
});

test('buildDynamicAppPrompt instructs embedded AI opponent and optional Python code', () => {
  const p = buildDynamicAppPrompt('крестики-нолики против тебя', true);
  assert.ok(p.includes('minimax'));
  assert.ok(p.includes('python'));
  assert.ok(p.includes('html'));
});
