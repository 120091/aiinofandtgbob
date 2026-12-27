/**
 * Safe pure-TypeScript arithmetic evaluator (zero eval / Function)
 * and native in-message Telegram inline-keyboard calculator state machine.
 */
export function safeEvalMath(rawExpr: string): number | null {
  const normalized = rawExpr
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/,/g, '.')
    .replace(/\s+/g, '');

  if (!normalized || normalized.length > 80) return null;
  if (!/^[0-9+\-*/()%^.]+$/.test(normalized)) return null;

  const tokens = normalized.match(/(\d+(?:\.\d+)?|[()+\-*/%^])/g);
  if (!tokens || tokens.join('') !== normalized) return null;
  const tokenList: string[] = tokens;

  let i = 0;
  const peek = () => tokenList[i];

  function parsePrimary(): number {
    const tok = peek();
    if (tok === '(') {
      i += 1;
      const val = parseAdd();
      if (peek() !== ')') return NaN;
      i += 1;
      return val;
    }
    if (tok === '-') {
      i += 1;
      return -parsePrimary();
    }
    if (tok === '+') {
      i += 1;
      return parsePrimary();
    }
    if (tok === undefined) return NaN;
    const n = Number(tok);
    i += 1;
    return Number.isFinite(n) ? n : NaN;
  }

  function parsePower(): number {
    let base = parsePrimary();
    if (peek() === '^') {
      i += 1;
      const exp = parsePower();
      if (Math.abs(exp) > 100) return NaN;
      base = base ** exp;
    }
    return base;
  }

  function parseMul(): number {
    let val = parsePower();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = tokenList[i++];
      const rhs = parsePower();
      if (op === '*') val *= rhs;
      else if (op === '/') val = rhs === 0 ? NaN : val / rhs;
      else val = rhs === 0 ? NaN : val % rhs;
    }
    return val;
  }

  function parseAdd(): number {
    let val = parseMul();
    while (peek() === '+' || peek() === '-') {
      const op = tokenList[i++];
      const rhs = parseMul();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  }

  const result = parseAdd();
  if (i !== tokenList.length || !Number.isFinite(result)) return null;
  return Math.round(result * 1e10) / 1e10;
}

export interface CalcUpdateResult {
  expr: string;
  displayText: string;
  keyboard: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
}

export function buildCalcKeyboard(expr: string, miniAppUrl?: string) {
  const safeExpr = expr.slice(0, 36);
  const enc = (key: string) => `calc:${key}:${safeExpr}`;
  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: 'C', callback_data: enc('C') },
      { text: '⌫', callback_data: enc('B') },
      { text: '%', callback_data: enc('%') },
      { text: '÷', callback_data: enc('/') },
    ],
    [
      { text: '7', callback_data: enc('7') },
      { text: '8', callback_data: enc('8') },
      { text: '9', callback_data: enc('9') },
      { text: '×', callback_data: enc('*') },
    ],
    [
      { text: '4', callback_data: enc('4') },
      { text: '5', callback_data: enc('5') },
      { text: '6', callback_data: enc('6') },
      { text: '−', callback_data: enc('-') },
    ],
    [
      { text: '1', callback_data: enc('1') },
      { text: '2', callback_data: enc('2') },
      { text: '3', callback_data: enc('3') },
      { text: '+', callback_data: enc('+') },
    ],
    [
      { text: '0', callback_data: enc('0') },
      { text: '.', callback_data: enc('.') },
      { text: '=', callback_data: enc('=') },
      { text: '^', callback_data: enc('^') },
    ],
  ];

  // Keep rows compatible with callback_data 64-byte Telegram limit; if expr got too long, reset via C
  return {
    inline_keyboard: miniAppUrl
      ? [
          ...rows,
          [{ text: '🚀 Открыть красивый Mini App', callback_data: 'hint:calcapp' }],
        ]
      : rows,
  };
}

export function applyCalcKey(currentExpr: string, key: string): CalcUpdateResult {
  let expr = currentExpr.replace(/[^0-9+\-*/%^().]/g, '').slice(0, 36);
  let note = '';

  if (key === 'C') {
    expr = '';
  } else if (key === 'B') {
    expr = expr.slice(0, -1);
  } else if (key === '=') {
    if (expr) {
      const val = safeEvalMath(expr);
      if (val === null) {
        note = '\n⚠️ Ошибка выражения';
      } else {
        note = `\n\`${expr} =\``;
        expr = String(val);
      }
    }
  } else if (key === '%') {
    const val = safeEvalMath(expr);
    if (val !== null) {
      expr = String(Math.round((val / 100) * 1e10) / 1e10);
    }
  } else if (/^[0-9.]$/.test(key)) {
    if (expr.length < 30) expr += key;
  } else if (/^[+\-*/^]$/.test(key)) {
    if (!expr && key === '-') expr = '-';
    else if (expr) {
      if (/[+\-*/^]$/.test(expr)) expr = expr.slice(0, -1) + key;
      else if (expr.length < 30) expr += key;
    }
  }

  const pretty = expr.replace(/\*/g, '×').replace(/\//g, '÷') || '0';
  const displayText =
    `🧮 **Интерактивный калькулятор** *(прямо в сообщении)*\n` +
    `\`\`\`\n${pretty.padStart(16, ' ')}\n\`\`\`` +
    note;

  return {
    expr,
    displayText,
    keyboard: buildCalcKeyboard(expr),
  };
}
