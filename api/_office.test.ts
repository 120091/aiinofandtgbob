import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPptxBuffer,
  extractTextFromPptx,
  extractTextFromXmlRuns,
  parseSlideOutline,
} from './_office';

test('extractTextFromXmlRuns decodes XML entities and joins runs cleanly', () => {
  const xml = '<a:p><a:r><a:t>Привет &amp; мир</a:t></a:r><a:r><a:t>&lt;AI&gt;</a:t></a:r></a:p>';
  assert.equal(extractTextFromXmlRuns(xml, 'a:t'), 'Привет & мир <AI>');
});

test('parseSlideOutline parses strict JSON slide structure', () => {
  const raw = JSON.stringify({
    slides: [
      { title: 'Цель проекта', bullets: ['Пункт 1', 'Пункт 2'], notes: 'Комментарий' },
      { title: 'Архитектура', bullets: ['Gemini', 'Groq'] },
    ],
  });
  const slides = parseSlideOutline(raw, 'Резервный заголовок');
  assert.equal(slides.length, 2);
  assert.equal(slides[0].title, 'Цель проекта');
  assert.deepEqual(slides[0].bullets, ['Пункт 1', 'Пункт 2']);
  assert.equal(slides[0].notes, 'Комментарий');
});

test('parseSlideOutline falls back gracefully on plain text outline', () => {
  const raw = '# Идея\n- Пункт один\n- Пункт два\n\n# Запуск\n- Шаг 1\n- Шаг 2';
  const slides = parseSlideOutline(raw, 'Тема');
  assert.equal(slides.length, 2);
  assert.equal(slides[0].title, 'Идея');
  assert.deepEqual(slides[0].bullets, ['Пункт один', 'Пункт два']);
});

test('buildPptxBuffer generates a valid PPTX that extractTextFromPptx can read back', async () => {
  const buffer = await buildPptxBuffer('План запуска бота', [
    { title: 'Зачем консилиум', bullets: ['Сверка фактов', 'Резерв при 429'] },
    { title: 'Каналы ввода', bullets: ['Текст и фото', 'Голосовые и PDF'] },
  ]);
  assert.ok(buffer.length > 2000);

  const extracted = await extractTextFromPptx(buffer);
  assert.ok(extracted.includes('План запуска бота'));
  assert.ok(extracted.includes('Сверка фактов'));
  assert.ok(extracted.includes('Голосовые и PDF'));
});
