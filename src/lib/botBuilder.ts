import { API_PROVIDERS, INPUT_MODALITIES, OUTPUT_MODALITIES } from '../data/providers';
import type {
  ApiProvider,
  BotConfig,
  GeneratedFile,
  ModalityId,
  ModalitySpec,
} from '../types';

export type ProviderFilter = 'all' | 'connected' | 'multimodal' | 'fast' | 'no-card';

export function filterProviders(
  providers: ApiProvider[],
  connectedIds: string[],
  filter: ProviderFilter,
  query: string,
): ApiProvider[] {
  const connectedSet = new Set(connectedIds);
  const q = query.trim().toLowerCase();

  return providers.filter((p) => {
    if (filter === 'connected' && !connectedSet.has(p.id)) return false;
    if (filter === 'multimodal' && p.inputModalities.length < 2 && p.outputModalities.length < 2) {
      return false;
    }
    if (filter === 'fast' && p.speedClass !== 'ultra' && p.speedClass !== 'fast') return false;
    if (filter === 'no-card' && p.requiresCard) return false;

    if (!q) return true;
    const haystack = [
      p.name,
      p.shortName,
      p.strength,
      p.caveat,
      p.tierLabel,
      ...p.models.map((m) => `${m.id} ${m.label} ${m.modality}`),
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(q);
  });
}

export interface CoverageReport {
  connectedCount: number;
  noCardCount: number;
  openaiCompatibleCount: number;
  inputCoverage: Record<ModalityId, string[]>;
  outputCoverage: Record<ModalityId, string[]>;
  missingInputs: ModalityId[];
  missingOutputs: ModalityId[];
  resilienceLevel: 'низкая' | 'средняя' | 'высокая';
  fallbackChain: string[];
}

export function computeCoverageReport(
  connectedIds: string[],
  providers: ApiProvider[] = API_PROVIDERS,
): CoverageReport {
  const connected = providers.filter((p) => connectedIds.includes(p.id));
  const allModalities: ModalityId[] = ['text', 'image', 'video', 'file', 'presentation', 'audio'];

  const inputCoverage = {} as Record<ModalityId, string[]>;
  const outputCoverage = {} as Record<ModalityId, string[]>;

  for (const mod of allModalities) {
    inputCoverage[mod] = connected
      .filter((p) => p.inputModalities.includes(mod))
      .map((p) => p.shortName);
    outputCoverage[mod] = connected
      .filter((p) => p.outputModalities.includes(mod))
      .map((p) => p.shortName);
  }

  // Local python-pptx / reportlab handle file & presentation outputs reliably when at least 1 text LLM is connected
  const hasText = inputCoverage.text.length > 0;
  if (hasText) {
    if (outputCoverage.file.length === 0) {
      outputCoverage.file = ['Локальный генератор (PDF/DOCX/MD)'];
    }
    if (outputCoverage.presentation.length === 0) {
      outputCoverage.presentation = ['Локальный python-pptx'];
    }
    if (inputCoverage.file.length === 0) {
      inputCoverage.file = ['Локальный pypdf/python-docx'];
    }
    if (inputCoverage.presentation.length === 0) {
      inputCoverage.presentation = ['Локальный python-pptx'];
    }
  }

  const missingInputs = allModalities.filter((m) => inputCoverage[m].length === 0);
  const missingOutputs = allModalities.filter((m) => outputCoverage[m].length === 0);

  const resilienceLevel: CoverageReport['resilienceLevel'] =
    connected.length >= 4 ? 'высокая' : connected.length >= 2 ? 'средняя' : 'низкая';

  const speedRank: Record<ApiProvider['speedClass'], number> = {
    ultra: 0,
    fast: 1,
    standard: 2,
  };
  const fallbackChain = [...connected]
    .sort((a, b) => speedRank[a.speedClass] - speedRank[b.speedClass])
    .map((p) => p.shortName);

  return {
    connectedCount: connected.length,
    noCardCount: connected.filter((p) => !p.requiresCard).length,
    openaiCompatibleCount: connected.filter((p) => p.apiStyle === 'openai').length,
    inputCoverage,
    outputCoverage,
    missingInputs,
    missingOutputs,
    resilienceLevel,
    fallbackChain,
  };
}

export function getModalitySpec(id: ModalityId, direction: 'input' | 'output'): ModalitySpec {
  const list = direction === 'input' ? INPUT_MODALITIES : OUTPUT_MODALITIES;
  return list.find((item) => item.id === id) ?? list[0];
}

export function buildEnvExample(config: BotConfig, providers: ApiProvider[] = API_PROVIDERS): string {
  const active = providers.filter((p) => config.connectedProviderIds.includes(p.id));
  const lines: string[] = [
    '# Токен Telegram-бота (получить у @BotFather)',
    'TELEGRAM_BOT_TOKEN=your_telegram_bot_token_here',
    '',
    '# Настройки консилиума',
    `BOT_DISPLAY_NAME=${config.botName}`,
    `CONSENSUS_MODE=${config.consensusMode}`,
    `MAX_PARALLEL_MODELS=${config.maxParallelModels}`,
    '',
    '# Ключи выбранных провайдеров (храните только в окружении сервера)',
  ];

  for (const p of active) {
    lines.push(`# ${p.name} — ${p.signupUrl}`);
    lines.push(`${p.envVar}=your_${p.envVar.toLowerCase()}_here`);
    if (p.id === 'cloudflare') {
      lines.push('CLOUDFLARE_ACCOUNT_ID=your_cloudflare_account_id_here');
    }
    lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}

export function buildRequirementsTxt(config: BotConfig): string {
  const deps = [
    'aiogram>=3.15.0',
    'httpx>=0.27.2',
    'python-dotenv>=1.0.1',
    'pydantic>=2.9.0',
  ];

  if (config.connectedProviderIds.includes('gemini')) {
    deps.push('google-genai>=1.0.0');
  }
  if (config.enabledInputs.includes('image') || config.enabledOutputs.includes('presentation')) {
    deps.push('Pillow>=11.0.0');
  }
  if (config.enabledInputs.includes('file') || config.enabledOutputs.includes('file')) {
    deps.push('pypdf>=5.1.0', 'python-docx>=1.1.2', 'reportlab>=4.2.5');
  }
  if (
    config.enabledInputs.includes('presentation') ||
    config.enabledOutputs.includes('presentation')
  ) {
    deps.push('python-pptx>=1.0.2');
  }
  if (config.enabledOutputs.includes('audio') || config.enableVoiceFallback) {
    deps.push('edge-tts>=7.0.0');
  }

  return deps.join('\n') + '\n';
}

export function buildCouncilPy(config: BotConfig, providers: ApiProvider[] = API_PROVIDERS): string {
  const active = providers.filter((p) => config.connectedProviderIds.includes(p.id));
  const hasGemini = active.some((p) => p.id === 'gemini');
  const openaiProviders = active.filter((p) => p.apiStyle === 'openai');
  const hasCloudflare = active.some((p) => p.id === 'cloudflare');
  const hasCohere = active.some((p) => p.id === 'cohere');
  const hasGroq = active.some((p) => p.id === 'groq');
  const hasHf = active.some((p) => p.id === 'huggingface');

  const registryEntries = openaiProviders.map((p) => {
    const primaryModel = p.models[0]?.id ?? 'default';
    return `    {
        "id": "${p.id}",
        "name": "${p.shortName}",
        "base_url": "${p.baseUrl}",
        "env_var": "${p.envVar}",
        "model": "${primaryModel}",
    },`;
  });

  const modeComment =
    config.consensusMode === 'debate'
      ? 'Режим перекрёстной критики: 2 раунда + итоговый арбитр'
      : config.consensusMode === 'strict'
        ? 'Строгий режим: проверка фактов, явные расхождения, осторожный вердикт'
        : 'Быстрый режим: параллельный сбор мнений + единый синтез';

  return `"""Движок консенсуса нейросетей.
${modeComment}
"""
from __future__ import annotations

import asyncio
import os
import time
from dataclasses import dataclass
from typing import Any

import httpx

${hasGemini ? 'from google import genai\nfrom google.genai import types\n' : ''}
OPENAI_PROVIDERS: list[dict[str, str]] = [
${registryEntries.length > 0 ? registryEntries.join('\n') : '    # Добавьте OpenAI-совместимые провайдеры (NVIDIA NIM, Groq, OpenRouter, Mistral, Cerebras)'}
]

REQUEST_TIMEOUT_SEC = 18.0
MAX_PARALLEL = ${config.maxParallelModels}
CONSENSUS_MODE = os.getenv("CONSENSUS_MODE", "${config.consensusMode}")


@dataclass
class ModelOpinion:
    provider: str
    model: str
    text: str
    latency_ms: int
    ok: bool = True
    error: str | None = None


async def _call_openai_compat(
    client: httpx.AsyncClient,
    cfg: dict[str, str],
    prompt: str,
    system_prompt: str,
) -> ModelOpinion:
    api_key = os.getenv(cfg["env_var"], "").strip()
    started = time.perf_counter()
    if not api_key:
        return ModelOpinion(cfg["name"], cfg["model"], "", 0, False, f"Не задан {cfg['env_var']}")

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": cfg["model"],
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.4,
    }
    try:
        resp = await client.post(
            f"{cfg['base_url'].rstrip('/')}/chat/completions",
            headers=headers,
            json=payload,
            timeout=REQUEST_TIMEOUT_SEC,
        )
        resp.raise_for_status()
        data = resp.json()
        text = data["choices"][0]["message"]["content"].strip()
        return ModelOpinion(cfg["name"], cfg["model"], text, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        return ModelOpinion(cfg["name"], cfg["model"], "", int((time.perf_counter() - started) * 1000), False, str(exc))

${
  hasGemini
    ? `
async def _call_gemini(
    prompt: str,
    system_prompt: str,
    media_bytes: bytes | None = None,
    media_mime: str | None = None,
    model: str = "gemini-helium",
) -> ModelOpinion:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    started = time.perf_counter()
    if not api_key:
        return ModelOpinion("Gemini", model, "", 0, False, "Не задан GEMINI_API_KEY")

    def _run_sync() -> str:
        gemini_client = genai.Client(api_key=api_key)
        contents: list[Any] = [prompt]
        if media_bytes and media_mime:
            contents.insert(0, types.Part.from_bytes(data=media_bytes, mime_type=media_mime))
        response = gemini_client.models.generate_content(
            model=model,
            contents=contents,
            config=types.GenerateContentConfig(system_instruction=system_prompt),
        )
        return (response.text or "").strip()

    try:
        text = await asyncio.to_thread(_run_sync)
        return ModelOpinion("Gemini", model, text, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        return ModelOpinion("Gemini", model, "", int((time.perf_counter() - started) * 1000), False, str(exc))
`
    : ''
}
${
  hasCloudflare
    ? `
async def _call_cloudflare(client: httpx.AsyncClient, prompt: str) -> ModelOpinion:
    token = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
    account_id = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
    model = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
    started = time.perf_counter()
    if not token or not account_id:
        return ModelOpinion("Cloudflare AI", model, "", 0, False, "Не задан CLOUDFLARE_API_TOKEN/ACCOUNT_ID")
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
    try:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"messages": [{"role": "user", "content": prompt}]},
            timeout=REQUEST_TIMEOUT_SEC,
        )
        resp.raise_for_status()
        text = resp.json().get("result", {}).get("response", "").strip()
        return ModelOpinion("Cloudflare AI", model, text, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        return ModelOpinion("Cloudflare AI", model, "", int((time.perf_counter() - started) * 1000), False, str(exc))
`
    : ''
}
${
  hasCohere
    ? `
async def _call_cohere(client: httpx.AsyncClient, prompt: str) -> ModelOpinion:
    api_key = os.getenv("COHERE_API_KEY", "").strip()
    model = "command-r-plus-08-2024"
    started = time.perf_counter()
    if not api_key:
        return ModelOpinion("Cohere", model, "", 0, False, "Не задан COHERE_API_KEY")
    try:
        resp = await client.post(
            "https://api.cohere.com/v2/chat",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"model": model, "messages": [{"role": "user", "content": prompt}]},
            timeout=REQUEST_TIMEOUT_SEC,
        )
        resp.raise_for_status()
        content = resp.json().get("message", {}).get("content", [])
        text = content[0].get("text", "").strip() if content else ""
        return ModelOpinion("Cohere", model, text, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        return ModelOpinion("Cohere", model, "", int((time.perf_counter() - started) * 1000), False, str(exc))
`
    : ''
}
${
  hasHf
    ? `
async def _call_huggingface(client: httpx.AsyncClient, prompt: str) -> ModelOpinion:
    token = os.getenv("HF_TOKEN", "").strip()
    model = "Qwen/Qwen2.5-72B-Instruct"
    started = time.perf_counter()
    if not token:
        return ModelOpinion("Hugging Face", model, "", 0, False, "Не задан HF_TOKEN")
    try:
        resp = await client.post(
            "https://router.huggingface.co/v1/chat/completions",
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"model": model, "messages": [{"role": "user", "content": prompt}]},
            timeout=REQUEST_TIMEOUT_SEC,
        )
        resp.raise_for_status()
        text = resp.json()["choices"][0]["message"]["content"].strip()
        return ModelOpinion("Hugging Face", model, text, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        return ModelOpinion("Hugging Face", model, "", int((time.perf_counter() - started) * 1000), False, str(exc))
`
    : ''
}

${
  hasGroq
    ? `
async def transcribe_audio_groq(audio_bytes: bytes, filename: str = "voice.ogg") -> str | None:
    """Быстрая расшифровка голосовых и аудио через Groq Whisper Large v3 Turbo."""
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        return None
    async with httpx.AsyncClient() as client:
        try:
            resp = await client.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {api_key}"},
                files={"file": (filename, audio_bytes, "audio/ogg")},
                data={"model": "whisper-large-v3-turbo", "language": "ru"},
                timeout=25.0,
            )
            resp.raise_for_status()
            text = resp.json().get("text", "").strip()
            return text or None
        except Exception:
            return None
`
    : ''
}

async def run_council(
    prompt: str,
    media_bytes: bytes | None = None,
    media_mime: str | None = None,
) -> tuple[str, list[ModelOpinion]]:
    """Параллельно опрашивает подключённые нейросети и сводит единый вердикт."""
    system_prompt = (
        "Ты участник экспертного совета нейросетей. Отвечай по-русски, "
        "конкретно, проверяй факты и не выдумывай несуществующие API."
    )

    async with httpx.AsyncClient() as client:
        tasks = []
        ${hasGemini ? 'tasks.append(_call_gemini(prompt, system_prompt, media_bytes=media_bytes, media_mime=media_mime))' : ''}
        for cfg in OPENAI_PROVIDERS[: max(1, MAX_PARALLEL - len(tasks))]:
            tasks.append(_call_openai_compat(client, cfg, prompt, system_prompt))
        ${hasCloudflare ? 'if len(tasks) < MAX_PARALLEL:\n            tasks.append(_call_cloudflare(client, prompt))' : ''}
        ${hasCohere ? 'if len(tasks) < MAX_PARALLEL:\n            tasks.append(_call_cohere(client, prompt))' : ''}
        ${hasHf ? 'if len(tasks) < MAX_PARALLEL:\n            tasks.append(_call_huggingface(client, prompt))' : ''}

        if not tasks:
            return "Не выбран ни один провайдер. Проверьте переменные окружения.", []

        opinions = await asyncio.gather(*tasks)
        valid = [op for op in opinions if op.ok and op.text]
        if not valid:
            details = "\\n".join(f"- {o.provider}: {o.error}" for o in opinions)
            return f"Ни одна модель не ответила.\\n{details}", list(opinions)

        if len(valid) == 1:
            return valid[0].text, list(opinions)

        # Раунд перекрёстной критики для режима debate
        critique_block = ""
        if CONSENSUS_MODE == "debate":
            draft_text = "\\n\\n".join(f"[{op.provider}]\\n{op.text[:900]}" for op in valid)
            critique_prompt = (
                f"Вопрос: {prompt}\\n\\nЧерновики коллег:\\n{draft_text}\\n\\n"
                "Кратко перечисли главные ошибки, пробелы и расхождения."
            )
            critique_res = await (
                ${hasGemini ? '_call_gemini(critique_prompt, "Ты строгий критик.")' : '_call_openai_compat(client, OPENAI_PROVIDERS[0], critique_prompt, "Ты строгий критик.")'}
            )
            if critique_res.ok and critique_res.text:
                critique_block = f"\\n\\nКритический разбор:\\n{critique_res.text}"

        joined = "\\n\\n".join(f"### {op.provider} ({op.model})\\n{op.text}" for op in valid)
        judge_prompt = (
            f"Вопрос пользователя:\\n{prompt}\\n\\n"
            f"Мнения моделей совета:\\n{joined}{critique_block}\\n\\n"
            "Сведи ответы к ОДНОМУ итоговому решению по-русски. "
            "Формат: 1) Итоговый ответ, 2) В чём модели сошлись, "
            "3) Какие расхождения исправлены."
        )
        judge = await (
            ${hasGemini ? '_call_gemini(judge_prompt, "Ты главный арбитр совета нейросетей.", model="gemini-helium")' : '_call_openai_compat(client, OPENAI_PROVIDERS[0], judge_prompt, "Ты главный арбитр совета нейросетей.")'}
        )
        final_text = judge.text if judge.ok and judge.text else valid[0].text
        return final_text, list(opinions)
`;
}

export function buildMediaHandlersPy(config: BotConfig): string {
  const needsPptx =
    config.enabledInputs.includes('presentation') || config.enabledOutputs.includes('presentation');
  const needsFiles = config.enabledInputs.includes('file') || config.enabledOutputs.includes('file');
  const needsTts = config.enabledOutputs.includes('audio') || config.enableVoiceFallback;
  const needsImageGen = config.enabledOutputs.includes('image');
  const needsVideo = config.enabledInputs.includes('video') || config.enabledOutputs.includes('video');

  return `"""Обработка мультимодальных входов и генерация ответных файлов."""
from __future__ import annotations

import asyncio
import io
import os
import subprocess
import tempfile
from pathlib import Path

import httpx
${needsFiles ? 'from pypdf import PdfReader\nfrom docx import Document\n' : ''}
${needsPptx ? 'from pptx import Presentation\nfrom pptx.util import Inches, Pt\n' : ''}
${needsTts ? 'import edge_tts\n' : ''}


def extract_text_from_file(data: bytes, filename: str) -> str:
    """Извлекает текст из PDF, DOCX, PPTX и текстовых файлов локально."""
    ext = Path(filename).suffix.lower()
    if ext in {".txt", ".md", ".py", ".json", ".csv", ".js", ".ts"}:
        return data.decode("utf-8", errors="ignore")[:18000]
${
  needsFiles
    ? `    if ext == ".pdf":
        reader = PdfReader(io.BytesIO(data))
        return "\\n\\n".join((page.extract_text() or "") for page in reader.pages)[:18000]
    if ext == ".docx":
        doc = Document(io.BytesIO(data))
        return "\\n".join(p.text for p in doc.paragraphs)[:18000]`
    : ''
}
${
  needsPptx
    ? `    if ext == ".pptx":
        prs = Presentation(io.BytesIO(data))
        chunks = []
        for idx, slide in enumerate(prs.slides, start=1):
            texts = [shape.text.strip() for shape in slide.shapes if getattr(shape, "has_text_frame", False) and shape.text.strip()]
            chunks.append(f"Слайд {idx}:\\n" + "\\n".join(texts))
        return "\\n\\n".join(chunks)[:18000]`
    : ''
}
    return f"[Файл {filename} ({len(data)} байт) — требуется обработка через Gemini Vision/Document.]"


${
  needsTts
    ? `async def synthesize_voice_ogg(text: str, voice: str = "ru-RU-DmitryNeural") -> bytes:
    """Бесплатно озвучивает ответ через edge-tts и конвертирует в Telegram OGG/Opus."""
    clean = text.replace("*", "").replace("#", "").replace("\`", "")[:2400]
    with tempfile.TemporaryDirectory() as tmp:
        mp3_path = Path(tmp) / "reply.mp3"
        ogg_path = Path(tmp) / "reply.ogg"
        communicate = edge_tts.Communicate(clean, voice)
        await communicate.save(str(mp3_path))

        def _convert() -> None:
            subprocess.run(
                ["ffmpeg", "-y", "-i", str(mp3_path), "-c:a", "libopus", "-b:a", "48k", str(ogg_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

        try:
            await asyncio.to_thread(_convert)
            return ogg_path.read_bytes()
        except Exception:
            return mp3_path.read_bytes()
`
    : ''
}
${
  needsPptx
    ? `def build_pptx_from_outline(title: str, slides_text: str) -> bytes:
    """Создаёт аккуратную презентацию .pptx из итогового текста консенсуса."""
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)

    title_slide = prs.slides.add_slide(prs.slide_layouts[0])
    title_slide.shapes.title.text = title[:90]
    if len(title_slide.placeholders) > 1:
        title_slide.placeholders[1].text = "Собрано консилиумом ИИ-моделей"

    sections = [s.strip() for s in slides_text.split("\\n\\n") if s.strip()][:10]
    for idx, block in enumerate(sections, start=1):
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        slide = prs.slides.add_slide(prs.slide_layouts[1])
        slide.shapes.title.text = lines[0][:80] if lines else f"Пункт {idx}"
        body = slide.placeholders[1].text_frame
        body.clear()
        for line in lines[1:6]:
            p = body.add_paragraph()
            p.text = line.lstrip("-•* ")
            p.font.size = Pt(18)

    buffer = io.BytesIO()
    prs.save(buffer)
    return buffer.getvalue()
`
    : ''
}
${
  needsImageGen
    ? `async def generate_image_cloudflare(prompt: str) -> bytes | None:
    """Бесплатная генерация фото через Cloudflare Workers AI (FLUX.1 Schnell)."""
    token = os.getenv("CLOUDFLARE_API_TOKEN", "").strip()
    account_id = os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip()
    if not token or not account_id:
        return None
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/@cf/black-forest-labs/flux-1-schnell"
    async with httpx.AsyncClient() as client:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={"prompt": prompt},
            timeout=35.0,
        )
        if resp.status_code != 200:
            return None
        content_type = resp.headers.get("content-type", "")
        if "image" in content_type:
            return resp.content
    return None
`
    : ''
}
${
  needsVideo
    ? `def extract_video_audio_wav(video_bytes: bytes) -> bytes | None:
    """Извлекает аудиодорожку из Telegram-видео или кружка через ffmpeg."""
    with tempfile.TemporaryDirectory() as tmp:
        in_path = Path(tmp) / "input.mp4"
        out_path = Path(tmp) / "audio.wav"
        in_path.write_bytes(video_bytes)
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-i", str(in_path), "-vn", "-ac", "1", "-ar", "16000", str(out_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return out_path.read_bytes()
        except Exception:
            return None
`
    : ''
}
`;
}

export function buildBotPy(config: BotConfig): string {
  const hasGroq = config.connectedProviderIds.includes('groq');
  const hasGemini = config.connectedProviderIds.includes('gemini');
  const hasCloudflare = config.connectedProviderIds.includes('cloudflare');
  const supportsVoiceIn = config.enabledInputs.includes('audio');
  const supportsVideoIn = config.enabledInputs.includes('video');

  return `"""Универсальный Telegram-бот «${config.botName}».
Запуск: python bot.py
"""
from __future__ import annotations

import asyncio
import html
import io
import logging
import os

from aiogram import Bot, Dispatcher, F
from aiogram.filters import Command
from aiogram.types import BufferedInputFile, Message
from dotenv import load_dotenv

from council import run_council${hasGroq ? ', transcribe_audio_groq' : ''}
from media_handlers import (
    extract_text_from_file,
    ${config.enabledOutputs.includes('presentation') ? 'build_pptx_from_outline,' : ''}
    ${config.enabledOutputs.includes('image') ? 'generate_image_cloudflare,' : ''}
    ${config.enabledOutputs.includes('audio') ? 'synthesize_voice_ogg,' : ''}
    ${supportsVideoIn ? 'extract_video_audio_wav,' : ''}
)

load_dotenv()
logging.basicConfig(level=logging.INFO)

BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
dp = Dispatcher()


def split_telegram_text(text: str, limit: int = 3900) -> list[str]:
    if len(text) <= limit:
        return [text]
    return [text[i : i + limit] for i in range(0, len(text), limit)]


@dp.message(Command("start"))
async def cmd_start(message: Message) -> None:
    await message.answer(
        "<b>${config.botName}</b> готов к работе.\\n"
        "Пришлите текст, фото, видео, голосовое, PDF или PPTX — "
        "несколько нейросетей обсудят задачу и дадут единый ответ.\\n\\n"
        "Команды:\\n"
        "/pptx &lt;тема&gt; — собрать презентацию .pptx\\n"
        "/voice &lt;вопрос&gt; — ответить голосовым сообщением\\n"
        "/img &lt;описание&gt; — сгенерировать изображение"
    )


${
  config.enabledOutputs.includes('presentation')
    ? `@dp.message(Command("pptx"))
async def cmd_pptx(message: Message) -> None:
    topic = (message.text or "").replace("/pptx", "", 1).strip()
    if not topic:
        await message.answer("Укажите тему после /pptx")
        return
    await message.answer("Собираю структуру презентации советом моделей…")
    answer, _ = await run_council(f"Составь структуру презентации на 6–8 слайдов по теме: {topic}")
    pptx_bytes = build_pptx_from_outline(topic, answer)
    await message.answer_document(
        BufferedInputFile(pptx_bytes, filename="presentation.pptx"),
        caption=f"Презентация: {topic[:120]}",
    )
`
    : ''
}
${
  config.enabledOutputs.includes('audio')
    ? `@dp.message(Command("voice"))
async def cmd_voice(message: Message) -> None:
    prompt = (message.text or "").replace("/voice", "", 1).strip()
    if not prompt:
        await message.answer("Напишите вопрос после /voice")
        return
    answer, _ = await run_council(prompt)
    voice_bytes = await synthesize_voice_ogg(answer)
    await message.answer_voice(BufferedInputFile(voice_bytes, filename="reply.ogg"))
`
    : ''
}
${
  config.enabledOutputs.includes('image')
    ? `@dp.message(Command("img"))
async def cmd_img(message: Message) -> None:
    prompt = (message.text or "").replace("/img", "", 1).strip()
    if not prompt:
        await message.answer("Опишите картинку после /img")
        return
    ${
      hasCloudflare
        ? `await message.answer("Уточняю промпт и рисую изображение…")
    refined, _ = await run_council(f"Переведи на английский и улучши промпт для FLUX, верни ТОЛЬКО промпт: {prompt}")
    image_bytes = await generate_image_cloudflare(refined[:400])
    if not image_bytes:
        await message.answer("Не удалось сгенерировать изображение: проверьте CLOUDFLARE_API_TOKEN.")
        return
    await message.answer_photo(BufferedInputFile(image_bytes, filename="generated.png"))`
        : `await message.answer("Для бесплатной генерации картинок добавьте ключ Cloudflare Workers AI (FLUX.1 Schnell) в .env и отметьте провайдера в Каталоге API.")`
    }
`
    : ''
}

@dp.message(F.photo)
async def handle_photo(message: Message, bot: Bot) -> None:
    photo = message.photo[-1]
    buf = io.BytesIO()
    await bot.download(photo, destination=buf)
    caption = message.caption or "Подробно разбери это изображение и дай практический вывод."
    answer, opinions = await run_council(caption, media_bytes=buf.getvalue(), media_mime="image/jpeg")
    used = ", ".join(o.provider for o in opinions if o.ok)
    await message.answer(f"{html.escape(answer)}\\n\\n<i>Совет: {html.escape(used)}</i>")


${
  supportsVoiceIn
    ? `@dp.message(F.voice | F.audio)
async def handle_voice(message: Message, bot: Bot) -> None:
    media = message.voice or message.audio
    if not media:
        return
    buf = io.BytesIO()
    await bot.download(media, destination=buf)
    audio_bytes = buf.getvalue()
    transcript = ${hasGroq ? 'await transcribe_audio_groq(audio_bytes, filename="voice.ogg")' : 'None'}
    if transcript:
        await message.answer(f"<i>Расшифровка:</i> {html.escape(transcript[:500])}")
        answer, opinions = await run_council(transcript)
    ${
      hasGemini
        ? `else:
        answer, opinions = await run_council(
            "Расшифруй и подробно ответь на это голосовое сообщение.",
            media_bytes=audio_bytes,
            media_mime="audio/ogg",
        )`
        : `else:
        await message.answer("Не удалось расшифровать аудио. Проверьте GROQ_API_KEY.")
        return`
    }
    used = ", ".join(o.provider for o in opinions if o.ok)
    for i, chunk in enumerate(split_telegram_text(html.escape(answer))):
        suffix = f"\\n\\n<i>Совет: {html.escape(used)}</i>" if i == 0 and used else ""
        await message.answer(chunk + suffix)
`
    : ''
}
${
  supportsVideoIn
    ? `@dp.message(F.video | F.video_note)
async def handle_video(message: Message, bot: Bot) -> None:
    media = message.video or message.video_note
    if not media or (media.file_size or 0) > 20 * 1024 * 1024:
        await message.answer("Видео больше 20 МБ не скачивается через облачный Telegram Bot API.")
        return
    buf = io.BytesIO()
    await bot.download(media, destination=buf)
    video_bytes = buf.getvalue()
    audio_wav = extract_video_audio_wav(video_bytes)
    transcript = ${hasGroq ? 'await transcribe_audio_groq(audio_wav, filename="audio.wav") if audio_wav else None' : 'None'}
    caption = message.caption or "Опиши суть этого видео и дай выводы."
    if transcript:
        caption = f"{caption}\\n\\nРечь из видео:\\n{transcript}"
    answer, opinions = await run_council(
        caption,
        media_bytes=video_bytes if ${hasGemini ? 'True' : 'False'} else None,
        media_mime="video/mp4",
    )
    used = ", ".join(o.provider for o in opinions if o.ok)
    await message.answer(f"{html.escape(answer)}\\n\\n<i>Совет: {html.escape(used)}</i>")
`
    : ''
}

@dp.message(F.document)
async def handle_document(message: Message, bot: Bot) -> None:
    doc = message.document
    if not doc or (doc.file_size or 0) > 20 * 1024 * 1024:
        await message.answer("Файл слишком большой для облачного Telegram Bot API (максимум 20 МБ).")
        return
    buf = io.BytesIO()
    await bot.download(doc, destination=buf)
    extracted = extract_text_from_file(buf.getvalue(), doc.file_name or "document.txt")
    prompt = f"{message.caption or 'Проанализируй документ и выдели главное.'}\\n\\nСодержимое файла:\\n{extracted}"
    answer, opinions = await run_council(prompt)
    for chunk in split_telegram_text(html.escape(answer)):
        await message.answer(chunk)


@dp.message(F.text)
async def handle_text(message: Message) -> None:
    await message.answer("Опрашиваю совет нейросетей…")
    answer, opinions = await run_council(message.text or "")
    used = ", ".join(o.provider for o in opinions if o.ok)
    chunks = split_telegram_text(html.escape(answer))
    for i, chunk in enumerate(chunks):
        suffix = f"\\n\\n<i>Участвовали: {html.escape(used)}</i>" if i == len(chunks) - 1 and used else ""
        await message.answer(chunk + suffix)


async def main() -> None:
    if not BOT_TOKEN:
        raise RuntimeError("Задайте TELEGRAM_BOT_TOKEN в переменных окружения перед запуском.")
    bot = Bot(token=BOT_TOKEN)
    await dp.start_polling(bot)


if __name__ == "__main__":
    asyncio.run(main())
`;
}

export function generateBotFiles(
  config: BotConfig,
  providers: ApiProvider[] = API_PROVIDERS,
): GeneratedFile[] {
  return [
    {
      filename: 'bot.py',
      language: 'python',
      description: 'Основной асинхронный Telegram-бот на aiogram 3 с поддержкой текста, фото, файлов и команд',
      content: buildBotPy(config),
    },
    {
      filename: 'council.py',
      language: 'python',
      description: 'Параллельный движок консенсуса для выбранных API и арбитраж итогового ответа',
      content: buildCouncilPy(config, providers),
    },
    {
      filename: 'media_handlers.py',
      language: 'python',
      description: 'Локальная обработка PDF/DOCX/PPTX, озвучка edge-tts в OGG/Opus и генерация фото',
      content: buildMediaHandlersPy(config),
    },
    {
      filename: 'requirements.txt',
      language: 'text',
      description: 'Python-зависимости под выбранные вами модули и провайдеры',
      content: buildRequirementsTxt(config),
    },
    {
      filename: '.env.example',
      language: 'env',
      description: 'Список переменных окружения для Vercel и сервера (секреты не хранятся в коде)',
      content: buildEnvExample(config, providers),
    },
    {
      filename: 'VERCEL_DEPLOY.md',
      language: 'markdown',
      description: 'Инструкция по публикации 24/7 Telegram-бота на Vercel через GitHub (Webhook)',
      content: `# Деплой «${config.botName}» на Vercel (24/7)

Готовые возможности api/webhook.ts на ваших 4 ключах (Gemini, Groq, Mistral, NVIDIA NIM):
- Вход: текст, фото, видео/кружки (до 15 МБ), голосовые (Groq Whisper), PDF, DOCX, PPTX, код
- Выход: единый ответ, /full (все модели + итог), /debate (споры), /pptx (.pptx), /voice (WAV TTS), /file (.md), /status

1. Создайте бота через @BotFather (/newbot).
2. Выгрузите проект в GitHub и импортируйте репозиторий в Vercel (vercel.com/new).
3. В Vercel → Settings → Environment Variables добавьте:
   - TELEGRAM_BOT_TOKEN
   - TELEGRAM_WEBHOOK_SECRET (случайный пароль для защиты вебхука)
   - GEMINI_API_KEY
   - GROQ_API_KEY
   - MISTRAL_API_KEY
   - NVIDIA_API_KEY
4. После деплоя один раз откройте в браузере:
   https://ВАШ-ПРОЕКТ.vercel.app/api/set-webhook?secret=ВАШ_TELEGRAM_WEBHOOK_SECRET

После ответа {"ok": true} бот работает круглосуточно!
`,
    },
  ];
}
