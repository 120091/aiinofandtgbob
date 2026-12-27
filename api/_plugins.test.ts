import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCustomCommand,
  isBotEvolutionAllowed,
  listCustomCommands,
  parseCustomCommandFromAi,
  registerCustomCommand,
  removeCustomCommand,
  resetCustomCommandsForTest,
  validateCustomCommandSpec,
} from './_plugins';

test('validateCustomCommandSpec accepts valid skills and blocks reserved/invalid names', () => {
  const valid = validateCustomCommandSpec({
    command: '/workout',
    description: 'План тренировки на день',
    systemPrompt: 'Составь эффективный план тренировки с разминкой и заминкой.',
    style: 'council',
  });
  assert.ok(valid);
  assert.equal(valid.command, 'workout');

  assert.equal(
    validateCustomCommandSpec({
      command: 'start',
      description: 'Переопределить старт',
      systemPrompt: 'Нельзя переопределять системную команду start.',
    }),
    null,
  );
  assert.equal(
    validateCustomCommandSpec({
      command: 'a',
      description: 'Too short',
      systemPrompt: 'Valid system prompt text here.',
    }),
    null,
  );
});

test('parseCustomCommandFromAi extracts valid JSON skill spec from AI output', () => {
  const raw =
    'Готово! {"command":"roast","description":"Добрый юмор над идеей","systemPrompt":"По-доброму и смешно оцени идею пользователя, без оскорблений.","style":"fast","exampleInput":"открыть кофейню на Луне"}';
  const spec = parseCustomCommandFromAi(raw);
  assert.ok(spec);
  assert.equal(spec.command, 'roast');
  assert.equal(spec.style, 'fast');
});

test('registerCustomCommand and removeCustomCommand update runtime registry cleanly', () => {
  resetCustomCommandsForTest([]);
  const reg = registerCustomCommand({
    command: 'english',
    description: 'Проверка английского текста',
    systemPrompt: 'Исправь грамматику и объясни каждую правку простым русским языком.',
    style: 'council',
  });
  assert.equal(reg.ok, true);
  assert.equal(listCustomCommands().length, 1);
  assert.ok(getCustomCommand('english'));
  assert.equal(removeCustomCommand('english'), true);
  assert.equal(listCustomCommands().length, 0);
});

test('isBotEvolutionAllowed locks bot management to TELEGRAM_ADMIN_IDS or default owner 8421570211', () => {
  assert.equal(isBotEvolutionAllowed(8421570211, 'private', {}).allowed, true);
  assert.equal(isBotEvolutionAllowed(8421570211, 'group', {}).allowed, true);
  assert.equal(isBotEvolutionAllowed(123, 'private', {}).allowed, false);
  assert.equal(isBotEvolutionAllowed(42, 'group', { TELEGRAM_ADMIN_IDS: '42, 99' }).allowed, true);
  assert.equal(isBotEvolutionAllowed(8421570211, 'private', { TELEGRAM_ADMIN_IDS: '42, 99' }).allowed, false);
});
