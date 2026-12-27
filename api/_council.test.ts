import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getActiveModelSpecs,
  getSecretStatus,
  isIdentityOrArchitectureQuestion,
  isLikelyFreeTierModel,
  isModelHealthy,
  isUsableChatModelId,
  recordModelFailure,
  recordModelSuccess,
  resetRuntimeCaches,
  sanitizeFinalAnswer,
  selectRoundModels,
  stripThinkingTags,
} from './_council';

test('isIdentityOrArchitectureQuestion detects meta questions about council and GPT-4', () => {
  assert.equal(
    isIdentityOrArchitectureQuestion('привет, хочу узнать как вы работаете, сколько тут щас ИИ сидят напишите свои названия'),
    true,
  );
  assert.equal(isIdentityOrArchitectureQuestion('ты GPT-4 или несколько моделей?'), true);
  assert.equal(isIdentityOrArchitectureQuestion('какие нейронки рабочие сейчас?'), true);
  assert.equal(isIdentityOrArchitectureQuestion('сколько будет 19 * 21?'), false);
});

test('stripThinkingTags removes DeepSeek R1 think blocks and unclosed trailing tags', () => {
  const withClosed = '<think>\nшаг 1\nшаг 2\n</think>\n\nГотовый ответ: 42.';
  assert.equal(stripThinkingTags(withClosed), 'Готовый ответ: 42.');

  const withReasoning = '<reasoning>скрытые мысли</reasoning>Итог готов.';
  assert.equal(stripThinkingTags(withReasoning), 'Итог готов.');

  const withUnclosed = 'Начало ответа\n<think>незакрытые рассуждения';
  assert.equal(stripThinkingTags(withUnclosed), 'Начало ответа');
});

test('getActiveModelSpecs enables curated pool across configured keys including OpenRouter', () => {
  const fullEnv = {
    MY_GEMINI_API_KEY: 'test-gemini',
    GROQ_API_KEY: 'test-groq',
    MISTRAL_API_KEY: 'test-mistral',
    NVIDIA_API_KEY: 'test-nvidia',
    OPENROUTER_API_KEY: 'test-or',
  };
  const specs = getActiveModelSpecs(fullEnv);
  assert.ok(specs.length >= 12);
  assert.ok(specs.some((s) => s.model === 'openai/gpt-oss-120b'));
  assert.ok(specs.some((s) => s.model === 'qwen/qwen3.8-27b'));
  assert.ok(specs.some((s) => s.model === 'openrouter/free'));
});

test('isUsableChatModelId excludes non-chat utilities while keeping real chat models', () => {
  assert.equal(isUsableChatModelId('whisper-large-v3-turbo'), false);
  assert.equal(isUsableChatModelId('meta-llama/llama-prompt-guard-2-86m'), false);
  assert.equal(isUsableChatModelId('nvidia/nv-embedqa-e5-v5'), false);
  assert.equal(isUsableChatModelId('mistral-code-fim-latest'), false);
  assert.equal(isUsableChatModelId('nvidia/nemotron-3.5-decision-8b'), false);
  assert.equal(isUsableChatModelId('fastino/gliner2-pii'), false);
  assert.equal(isUsableChatModelId('nvidia/riva-translate-4b-instruct-v2'), false);
  assert.equal(isUsableChatModelId('bigcode/starcoder2-15b'), false);
  assert.equal(isUsableChatModelId('nvidia/cosmos-reason2-8b'), false);
  assert.equal(isUsableChatModelId('openai/gpt-oss-120b'), true);
  assert.equal(isUsableChatModelId('deepseek-ai/deepseek-v3.1'), true);
  assert.equal(isUsableChatModelId('open-mistral-nemo'), true);
});

test('isLikelyFreeTierModel distinguishes Mistral open/free models from paid codestral tiers', () => {
  assert.equal(isLikelyFreeTierModel('Mistral', 'open-mistral-nemo'), true);
  assert.equal(isLikelyFreeTierModel('Mistral', 'mistral-small-latest'), true);
  assert.equal(isLikelyFreeTierModel('Mistral', 'ministral-8b-latest'), true);
  assert.equal(isLikelyFreeTierModel('Mistral', 'codestral-2508'), false);
  assert.equal(isLikelyFreeTierModel('Mistral', 'mistral-medium-latest'), false);
  assert.equal(isLikelyFreeTierModel('OpenRouter', 'meta-llama/llama-3.3-70b-instruct:free'), true);
  assert.equal(isLikelyFreeTierModel('OpenRouter', 'openai/gpt-5'), false);
});

test('circuit breaker puts failing 402/410 models on cooldown and auto-switches away', () => {
  resetRuntimeCaches();
  const fullEnv = {
    MY_GEMINI_API_KEY: 'g',
    GROQ_API_KEY: 'q',
    MISTRAL_API_KEY: 'm',
    NVIDIA_API_KEY: 'n',
  };
  const pool = getActiveModelSpecs(fullEnv);
  const mistralSpec = pool.find((s) => s.id === 'mistral-small')!;
  const now = 1_000_000;

  assert.equal(isModelHealthy(mistralSpec, now), true);
  const applied = recordModelFailure(mistralSpec, 'HTTP 402', now);
  assert.equal(applied, true);
  assert.equal(isModelHealthy(mistralSpec, now + 5000), false);

  const round = selectRoundModels(pool, 6, now + 5000);
  assert.ok(round.skippedCooldown.includes('Mistral/mistral-small-latest'));
  assert.ok(!round.selected.some((s) => s.id === 'mistral-small'));

  // Recovery clears cooldown
  recordModelSuccess(mistralSpec);
  assert.equal(isModelHealthy(mistralSpec, now + 5000), true);
  resetRuntimeCaches();
});

test('getSecretStatus reports booleans without leaking values', () => {
  const status = getSecretStatus({
    MY_GEMINI_API_KEY: 'secret-val-123',
    GROQ_API_KEY: 'groq-secret',
    TELEGRAM_BOT_TOKEN: 'tg-secret',
    TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  });
  assert.equal(status.customGemini, true);
  assert.equal(status.geminiActive, true);
  assert.equal(status.groq, true);
  assert.equal(status.mistral, false);
  assert.equal(status.nvidia, false);
  assert.equal(status.telegramToken, true);
  assert.equal(status.webhookSecret, true);
  assert.equal(status.autoRotationEnabled, true);
  assert.ok(status.totalActiveModels >= 6);
  assert.ok(!JSON.stringify(status).includes('secret-val-123'));
  assert.ok(!JSON.stringify(status).includes('tg-secret'));
});

test('sanitizeFinalAnswer removes code fence wrappers and hidden reasoning', () => {
  const raw = '<think>check</think>\n```markdown\nЧистый ответ\n```';
  assert.equal(sanitizeFinalAnswer(raw), 'Чистый ответ');
});
