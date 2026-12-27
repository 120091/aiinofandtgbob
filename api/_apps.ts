import crypto from 'node:crypto';
import zlib from 'node:zlib';

// Official Telegram Bot API 10.4 HTML Widget limits
export const MAX_WIDGET_RAW_BYTES = 32 * 1024;
export const MAX_WIDGET_ZLIB_BYTES = 4 * 1024;
// Safe URL budget for Telegram inline keyboard web_app URLs
export const MAX_MINIAPP_URL_CHARS = 3800;

export type AppPresetKind = 'calc' | 'pomodoro' | 'passgen';

export interface WidgetCompressionResult {
  html: string;
  rawBytes: number;
  zlibBytes: number;
  fitsBotApi104: boolean;
  deflatedBase64Url: string;
}

export interface DetectedCodeArtifacts {
  hasPythonCode: boolean;
  pythonCode: string;
  isCalculator: boolean;
  isInteractiveTool: boolean;
  preset: AppPresetKind | null;
}

const EPHEMERAL_SIGN_KEY = crypto.randomBytes(32);

function getSigningKey(secret?: string): Buffer | string {
  const clean = (secret || '').trim();
  return clean.length > 0 ? clean : EPHEMERAL_SIGN_KEY;
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Buffer {
  const padLen = (4 - (input.length % 4)) % 4;
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return Buffer.from(normalized, 'base64');
}

export function escapeAttr(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function stripExternalResources(rawHtml: string): string {
  let clean = rawHtml.trim();
  const fence = clean.match(/```(?:html|htm)?\s*\n?([\s\S]*?)```/i);
  if (fence) clean = fence[1].trim();

  // Remove external script/stylesheet/object/embed tags so apps stay 100% offline & sandbox-safe
  clean = clean
    .replace(/<script[^>]*\bsrc\s*=\s*["']?[^"'>\s]+["']?[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link[^>]*\bhref\s*=\s*["']?https?:[^>]*>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[^>]*>/gi, '');

  return clean;
}

export function safeWrapMiniAppHtml(rawHtml: string, title = 'Консилиум App'): string {
  const clean = stripExternalResources(rawHtml);
  const safeTitle = escapeAttr(title.slice(0, 60));
  if (/<!doctype html/i.test(clean) || /<html[\s>]/i.test(clean)) {
    return clean;
  }
  return (
    `<!doctype html><html lang="ru"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">` +
    `<title>${safeTitle}</title>` +
    `<style>:root{--bg:var(--tg-theme-bg-color,#0f172a);--card:var(--tg-theme-secondary-bg-color,#1e293b);` +
    `--fg:var(--tg-theme-text-color,#f8fafc);--muted:var(--tg-theme-hint-color,#94a3b8);` +
    `--acc:var(--tg-theme-button-color,#3b82f6);--acc-fg:var(--tg-theme-button-text-color,#ffffff)}` +
    `*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--bg);color:var(--fg);` +
    `font:15px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}</style>` +
    `</head><body>${clean}</body></html>`
  );
}

export function compressWidgetHtml(html: string): WidgetCompressionResult {
  const buf = Buffer.from(html, 'utf8');
  const deflated = zlib.deflateSync(buf, { level: 9 });
  return {
    html,
    rawBytes: buf.length,
    zlibBytes: deflated.length,
    fitsBotApi104: buf.length <= MAX_WIDGET_RAW_BYTES && deflated.length <= MAX_WIDGET_ZLIB_BYTES,
    deflatedBase64Url: toBase64Url(deflated),
  };
}

export function signAppToken(html: string, secret?: string): { d: string; s: string; stats: WidgetCompressionResult } {
  const stats = compressWidgetHtml(html);
  const d = stats.deflatedBase64Url;
  const mac = crypto.createHmac('sha256', getSigningKey(secret)).update(d).digest();
  return { d, s: toBase64Url(mac).slice(0, 22), stats };
}

export function verifyAndDecodeAppToken(d: string, s: string, secret?: string): string | null {
  if (!d || !s || d.length > 16000 || s.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(d) || !/^[A-Za-z0-9_-]+$/.test(s)) return null;

  const expectedMac = toBase64Url(crypto.createHmac('sha256', getSigningKey(secret)).update(d).digest()).slice(0, 22);
  const a = Buffer.from(s, 'utf8');
  const b = Buffer.from(expectedMac, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const raw = zlib.inflateSync(fromBase64Url(d), { maxOutputLength: MAX_WIDGET_RAW_BYTES });
    return raw.toString('utf8');
  } catch {
    return null;
  }
}

export function buildMiniAppUrl(
  baseOrigin: string,
  options: { preset?: AppPresetKind; html?: string; secret?: string },
): { url: string; stats?: WidgetCompressionResult; fitsUrl: boolean } {
  const cleanOrigin = baseOrigin.replace(/\/$/, '');
  if (options.preset) {
    return {
      url: `${cleanOrigin}/api/app?preset=${encodeURIComponent(options.preset)}`,
      fitsUrl: true,
    };
  }
  const html = options.html || '';
  const { d, s, stats } = signAppToken(html, options.secret);
  const url = `${cleanOrigin}/api/app?d=${d}&s=${s}`;
  return { url, stats, fitsUrl: url.length <= MAX_MINIAPP_URL_CHARS };
}

export function detectAppPreset(prompt: string): AppPresetKind | null {
  const lower = prompt.toLowerCase();
  if (/(калькулятор|calculator|calc\b|посчита|вычисл)/.test(lower)) return 'calc';
  if (/(помодоро|pomodoro|таймер|секундомер|timer)/.test(lower)) return 'pomodoro';
  if (/(генератор\s+парол|парол[ьи]|password\s+gen)/.test(lower)) return 'passgen';
  return null;
}

export function detectCodeArtifacts(prompt: string, answer: string): DetectedCodeArtifacts {
  const pyMatch = answer.match(/```(?:python|py)\s*\n([\s\S]*?)```/i);
  const pythonCode = pyMatch ? pyMatch[1].trim() : '';
  const lower = prompt.toLowerCase();
  const preset = detectAppPreset(prompt);
  const isCalculator = preset === 'calc' || /(калькулятор|calculator)/i.test(answer);
  const isInteractiveTool =
    Boolean(preset) ||
    /(игр[ауы]|змейк|крестики|кликер|конвертер|трекер|заметк|список\s+дел|todo|таймер|секундомер|калькулятор|парол|рандомайзер|кубик|монетк)/i.test(
      lower,
    );

  return {
    hasPythonCode: pythonCode.length >= 12,
    pythonCode,
    isCalculator,
    isInteractiveTool,
    preset,
  };
}

export function getPresetAppHtml(preset: AppPresetKind): string {
  if (preset === 'calc') return PRESET_CALCULATOR_HTML;
  if (preset === 'pomodoro') return PRESET_POMODORO_HTML;
  return PRESET_PASSGEN_HTML;
}

// Compact (<2 KB zlib) Telegram-theme-aware interactive calculator (zero eval, safe parser)
const PRESET_CALCULATOR_HTML = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Калькулятор</title>
<style>
:root{--bg:var(--tg-theme-bg-color,#0b1020);--card:var(--tg-theme-secondary-bg-color,#151c33);
--fg:var(--tg-theme-text-color,#f8fafc);--muted:var(--tg-theme-hint-color,#8fa0bf);
--acc:var(--tg-theme-button-color,#3b82f6);--acc-fg:var(--tg-theme-button-text-color,#fff)}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:12px}
.app{width:100%;max-width:340px;background:var(--card);border-radius:22px;padding:16px;box-shadow:0 12px 36px rgba(0,0,0,.35)}
.hdr{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--muted);margin-bottom:8px}
.expr{min-height:22px;text-align:right;font-size:14px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.out{text-align:right;font-size:40px;font-weight:700;letter-spacing:-1px;margin:2px 0 14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
button{height:58px;border:0;border-radius:16px;font-size:21px;font-weight:600;color:var(--fg);background:rgba(148,163,184,.16);cursor:pointer;transition:transform .08s,opacity .1s}
button:active{transform:scale(.94);opacity:.85}
.op{background:rgba(59,130,246,.22);color:#60a5fa}
.fn{background:rgba(148,163,184,.28)}
.eq{background:var(--acc);color:var(--acc-fg)}
.w2{grid-column:span 2;text-align:left;padding-left:24px}
.hist{margin-top:12px;padding-top:10px;border-top:1px solid rgba(148,163,184,.16);font-size:12px;color:var(--muted);max-height:70px;overflow:auto}
.hrow{display:flex;justify-content:space-between;padding:2px 0}
</style></head><body><div class="app">
<div class="hdr"><span>🧮 Калькулятор</span><span>Консилиум App</span></div>
<div class="expr" id="ex"></div><div class="out" id="out">0</div>
<div class="grid" id="g">
<button class="fn" data-k="C">C</button><button class="fn" data-k="B">⌫</button><button class="fn" data-k="%">%</button><button class="op" data-k="/">÷</button>
<button data-k="7">7</button><button data-k="8">8</button><button data-k="9">9</button><button class="op" data-k="*">×</button>
<button data-k="4">4</button><button data-k="5">5</button><button data-k="6">6</button><button class="op" data-k="-">−</button>
<button data-k="1">1</button><button data-k="2">2</button><button data-k="3">3</button><button class="op" data-k="+">+</button>
<button class="w2" data-k="0">0</button><button data-k=".">.</button><button class="eq" data-k="=">=</button>
</div><div class="hist" id="h"></div></div>
<script>
const ex=document.getElementById('ex'),out=document.getElementById('out'),h=document.getElementById('h');
let s='',hist=[];
function calc(str){
  const t=(str.replace(/×/g,'*').replace(/÷/g,'/').match(/(\d+(?:\.\d+)?|[()+\-*/%])/g)||[]);
  let i=0;const p=()=>t[i];
  const atom=()=>{
    if(p()==='('){i++;const v=add();if(p()===')')i++;return v}
    if(p()==='-'){i++;return -atom()}
    if(p()==='+'){i++;return atom()}
    const n=parseFloat(t[i++]);return isFinite(n)?n:NaN;
  };
  const mul=()=>{let v=atom();while(p()==='*'||p()==='/'||p()==='%'){const o=t[i++],r=atom();v=o==='*'?v*r:o==='/'?(r===0?NaN:v/r):v%r}return v};
  const add=()=>{let v=mul();while(p()==='+'||p()==='-'){const o=t[i++],r=mul();v=o==='+'?v+r:v-r}return v};
  const res=add();return(i===t.length&&isFinite(res))?Math.round(res*1e10)/1e10:NaN;
}
function draw(){out.textContent=s||'0'}
function press(k){
  if(k==='C'){s='';ex.textContent='';return draw()}
  if(k==='B'){s=s.slice(0,-1);return draw()}
  if(k==='='){
    if(!s)return;const v=calc(s);
    if(isNaN(v)){ex.textContent=s;out.textContent='Ошибка';return}
    ex.textContent=s+' =';hist.unshift([s,v]);hist=hist.slice(0,4);
    h.innerHTML=hist.map(r=>'<div class="hrow"><span>'+r[0]+'</span><b>'+r[1]+'</b></div>').join('');
    s=String(v);return draw();
  }
  if(k==='%'){const v=calc(s);if(!isNaN(v)){s=String(Math.round(v*1e8)/1e10);return draw()}}
  if('+-*/'.includes(k)&&(!s||'+-*/'.includes(s.slice(-1)))){if(!s&&k!=='-')return;if(s)s=s.slice(0,-1)}
  s+=k;draw();
}
document.getElementById('g').addEventListener('click',e=>{const b=e.target.closest('button');if(b)press(b.dataset.k)});
document.addEventListener('keydown',e=>{if('0123456789.+-*/'.includes(e.key))press(e.key);else if(e.key==='Enter'||e.key==='=')press('=');else if(e.key==='Backspace')press('B');else if(e.key==='Escape')press('C')});
</script></body></html>`;

const PRESET_POMODORO_HTML = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Таймер Помодоро</title>
<style>
:root{--bg:var(--tg-theme-bg-color,#0b1020);--card:var(--tg-theme-secondary-bg-color,#151c33);
--fg:var(--tg-theme-text-color,#f8fafc);--muted:var(--tg-theme-hint-color,#8fa0bf);
--acc:var(--tg-theme-button-color,#ef4444);--acc-fg:var(--tg-theme-button-text-color,#fff)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:16px}
.app{width:100%;max-width:340px;background:var(--card);border-radius:24px;padding:24px;text-align:center}
.modes{display:flex;gap:6px;margin-bottom:20px}.modes button{flex:1;padding:8px;border:0;border-radius:12px;background:rgba(148,163,184,.16);color:var(--fg);font-size:13px;font-weight:600;cursor:pointer}
.modes button.on{background:var(--acc);color:var(--acc-fg)}
.time{font-size:64px;font-weight:700;font-variant-numeric:tabular-nums;margin:12px 0 8px}
.bar{height:8px;background:rgba(148,163,184,.18);border-radius:99px;overflow:hidden;margin-bottom:22px}.fill{height:100%;background:var(--acc);width:100%;transition:width .3s}
.acts{display:flex;gap:10px}.acts button{flex:1;height:52px;border:0;border-radius:16px;font-size:16px;font-weight:700;cursor:pointer}
.go{background:var(--acc);color:var(--acc-fg)}.rst{background:rgba(148,163,184,.2);color:var(--fg)}
.meta{margin-top:14px;font-size:12px;color:var(--muted)}
</style></head><body><div class="app">
<div class="modes"><button class="on" data-m="1500">Фокус 25</button><button data-m="300">Отдых 5</button><button data-m="900">Пауза 15</button></div>
<div class="time" id="t">25:00</div><div class="bar"><div class="fill" id="f"></div></div>
<div class="acts"><button class="go" id="go">Старт</button><button class="rst" id="rst">Сброс</button></div>
<div class="meta" id="st">Сессий завершено: 0</div></div>
<script>
let total=1500,left=1500,iv=null,done=0;
const t=document.getElementById('t'),f=document.getElementById('f'),go=document.getElementById('go'),st=document.getElementById('st');
function draw(){const m=Math.floor(left/60),s=left%60;t.textContent=String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');f.style.width=(left/total*100)+'%'}
function stop(){clearInterval(iv);iv=null;go.textContent='Старт'}
go.onclick=()=>{if(iv)return stop();go.textContent='Пауза';iv=setInterval(()=>{if(left>0){left--;draw()}else{stop();done++;st.textContent='Сессий завершено: '+done}},1000)};
document.getElementById('rst').onclick=()=>{stop();left=total;draw()};
document.querySelectorAll('.modes button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.modes button').forEach(x=>x.classList.remove('on'));b.classList.add('on');stop();total=left=Number(b.dataset.m);draw()});
</script></body></html>`;

const PRESET_PASSGEN_HTML = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Генератор паролей</title>
<style>
:root{--bg:var(--tg-theme-bg-color,#0b1020);--card:var(--tg-theme-secondary-bg-color,#151c33);
--fg:var(--tg-theme-text-color,#f8fafc);--muted:var(--tg-theme-hint-color,#8fa0bf);
--acc:var(--tg-theme-button-color,#10b981);--acc-fg:var(--tg-theme-button-text-color,#fff)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:16px}
.app{width:100%;max-width:340px;background:var(--card);border-radius:22px;padding:20px}
h3{margin:0 0 12px;font-size:17px}
.box{background:rgba(15,23,42,.55);padding:14px;border-radius:14px;font:600 17px/1.3 ui-monospace,monospace;word-break:break-all;min-height:54px;text-align:center;margin-bottom:14px}
label{display:flex;justify-content:space-between;align-items:center;font-size:14px;margin:10px 0;color:var(--muted)}
input[type=range]{width:100%}
.acts{display:flex;gap:8px;margin-top:16px}button{flex:1;height:48px;border:0;border-radius:14px;font-size:15px;font-weight:700;cursor:pointer}
.gen{background:var(--acc);color:var(--acc-fg)}.cp{background:rgba(148,163,184,.22);color:var(--fg)}
</style></head><body><div class="app"><h3>🔐 Генератор паролей</h3>
<div class="box" id="out"></div>
<label>Длина: <b id="lv">16</b></label><input id="len" type="range" min="8" max="40" value="16">
<label><span>Цифры</span><input id="num" type="checkbox" checked></label>
<label><span>Спецсимволы</span><input id="sym" type="checkbox" checked></label>
<div class="acts"><button class="gen" id="gen">Новый</button><button class="cp" id="cp">Копировать</button></div></div>
<script>
const out=document.getElementById('out'),len=document.getElementById('len'),lv=document.getElementById('lv');
function make(){
  let cs='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if(document.getElementById('num').checked)cs+='0123456789';
  if(document.getElementById('sym').checked)cs+='!@#$%^&*-_+=';
  const n=Number(len.value),arr=new Uint32Array(n);crypto.getRandomValues(arr);
  let p='';for(let i=0;i<n;i++)p+=cs[arr[i]%cs.length];out.textContent=p;
}
len.oninput=()=>{lv.textContent=len.value;make()};
document.getElementById('num').onchange=make;document.getElementById('sym').onchange=make;
document.getElementById('gen').onclick=make;
document.getElementById('cp').onclick=()=>{navigator.clipboard&&navigator.clipboard.writeText(out.textContent);const b=document.getElementById('cp');b.textContent='Скопировано!';setTimeout(()=>b.textContent='Копировать',1200)};
make();
</script></body></html>`;
