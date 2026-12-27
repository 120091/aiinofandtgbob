import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCalcKey, safeEvalMath } from './_calc';

test('safeEvalMath evaluates operator precedence, parens, powers, decimals safely', () => {
  assert.equal(safeEvalMath('2+2*2'), 6);
  assert.equal(safeEvalMath('(2+2)*3'), 12);
  assert.equal(safeEvalMath('2^3+1'), 9);
  assert.equal(safeEvalMath('10 ÷ 4'), 2.5);
  assert.equal(safeEvalMath('-5+12'), 7);
});

test('safeEvalMath rejects division by zero and arbitrary code strings', () => {
  assert.equal(safeEvalMath('10/0'), null);
  assert.equal(safeEvalMath('process.exit(1)'), null);
  assert.equal(safeEvalMath('alert(1)'), null);
  assert.equal(safeEvalMath('2^999'), null);
});

test('applyCalcKey drives interactive inline calculator state transitions', () => {
  let state = applyCalcKey('', '7');
  assert.equal(state.expr, '7');
  state = applyCalcKey(state.expr, '*');
  state = applyCalcKey(state.expr, '6');
  state = applyCalcKey(state.expr, '=');
  assert.equal(state.expr, '42');
  assert.ok(state.displayText.includes('42'));

  state = applyCalcKey(state.expr, 'C');
  assert.equal(state.expr, '');
});
