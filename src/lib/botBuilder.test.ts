import test from 'node:test';
import assert from 'node:assert/strict';
import { API_PROVIDERS } from '../data/providers';
import {
  buildEnvExample,
  buildRequirementsTxt,
  computeCoverageReport,
  filterProviders,
  generateBotFiles,
} from './botBuilder';
import type { BotConfig } from '../types';

const baseConfig: BotConfig = {
  botName: 'Консилиум',
  connectedProviderIds: ['gemini', 'nvidia'],
  enabledInputs: ['text', 'image', 'audio', 'video', 'file', 'presentation'],
  enabledOutputs: ['text', 'image', 'audio', 'file', 'presentation'],
  consensusMode: 'fast',
  enableVoiceFallback: true,
  maxParallelModels: 4,
  judgeProviderId: 'gemini',
};

test('filterProviders filters by connected state and search query', () => {
  const connected = filterProviders(API_PROVIDERS, ['gemini', 'nvidia'], 'connected', '');
  assert.deepEqual(
    connected.map((p) => p.id),
    ['gemini', 'nvidia'],
  );

  const search = filterProviders(API_PROVIDERS, [], 'all', 'whisper');
  assert.ok(search.some((p) => p.id === 'groq'));
  assert.ok(search.some((p) => p.id === 'cloudflare'));
});

test('filterProviders excludes card-required providers for no-card filter', () => {
  const noCard = filterProviders(API_PROVIDERS, [], 'no-card', '');
  assert.ok(noCard.every((p) => !p.requiresCard));
  assert.ok(!noCard.some((p) => p.id === 'cerebras'));
});

test('computeCoverageReport upgrades resilience as providers are added', () => {
  const low = computeCoverageReport(['gemini']);
  assert.equal(low.resilienceLevel, 'низкая');
  assert.equal(low.connectedCount, 1);

  const medium = computeCoverageReport(['gemini', 'nvidia']);
  assert.equal(medium.resilienceLevel, 'средняя');

  const high = computeCoverageReport(['gemini', 'nvidia', 'groq', 'openrouter']);
  assert.equal(high.resilienceLevel, 'высокая');
  assert.equal(high.fallbackChain[0], 'Groq');
});

test('computeCoverageReport marks video output missing when no video generator connected', () => {
  const report = computeCoverageReport(['gemini', 'nvidia', 'groq']);
  assert.ok(report.missingOutputs.includes('video'));
  assert.ok(report.outputCoverage.presentation.length > 0);
  assert.ok(report.outputCoverage.file.length > 0);
});

test('generateBotFiles reflects selected providers and consensus mode', () => {
  const config: BotConfig = {
    ...baseConfig,
    connectedProviderIds: ['gemini', 'nvidia', 'groq', 'cloudflare'],
    consensusMode: 'debate',
  };
  const files = generateBotFiles(config);
  assert.equal(files.length, 6);

  const councilFile = files.find((f) => f.filename === 'council.py');
  assert.ok(councilFile);
  assert.ok(councilFile.content.includes('GROQ_API_KEY'));
  assert.ok(councilFile.content.includes('_call_cloudflare'));
  assert.ok(councilFile.content.includes('CONSENSUS_MODE = os.getenv("CONSENSUS_MODE", "debate")'));

  const envFile = buildEnvExample(config);
  assert.ok(envFile.includes('CLOUDFLARE_ACCOUNT_ID'));
  assert.ok(envFile.includes('GROQ_API_KEY'));

  const reqs = buildRequirementsTxt(config);
  assert.ok(reqs.includes('google-genai'));
  assert.ok(reqs.includes('python-pptx'));
  assert.ok(reqs.includes('edge-tts'));
});

test('generateBotFiles works when Gemini is excluded', () => {
  const config: BotConfig = {
    ...baseConfig,
    connectedProviderIds: ['nvidia', 'groq'],
  };
  const files = generateBotFiles(config);
  const councilFile = files.find((f) => f.filename === 'council.py');
  assert.ok(councilFile);
  assert.ok(!councilFile.content.includes('from google import genai'));
  assert.ok(councilFile.content.includes('NVIDIA_API_KEY'));
  assert.ok(councilFile.content.includes('GROQ_API_KEY'));
});

test('generateBotFiles wires Groq Whisper, voice, and video handlers for 4-provider stack', () => {
  const config: BotConfig = {
    ...baseConfig,
    connectedProviderIds: ['gemini', 'groq', 'mistral', 'nvidia'],
  };
  const files = generateBotFiles(config);
  const botFile = files.find((f) => f.filename === 'bot.py');
  const councilFile = files.find((f) => f.filename === 'council.py');
  assert.ok(botFile);
  assert.ok(councilFile);

  assert.ok(councilFile.content.includes('transcribe_audio_groq'));
  assert.ok(councilFile.content.includes('MISTRAL_API_KEY'));
  assert.ok(councilFile.content.includes('NVIDIA_API_KEY'));
  assert.ok(botFile.content.includes('handle_voice'));
  assert.ok(botFile.content.includes('handle_video'));
  assert.ok(botFile.content.includes('Cloudflare Workers AI'));
});
