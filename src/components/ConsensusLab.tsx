import { useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  Download,
  FileText,
  History,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Send,
  ShieldCheck,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { COUNCIL_MEMBERS, PRESET_PROMPTS } from '../data/providers';
import type {
  BotSecretStatus,
  ConsensusMode,
  CouncilAttachment,
  CouncilRunResult,
  SilentCouncilResult,
} from '../types';

interface ConsensusLabProps {
  history: CouncilRunResult[];
  onSaveRun: (run: CouncilRunResult) => void;
  onClearHistory: () => void;
  connectedProviderNames: string[];
  geminiConfigured: boolean | null;
  botStatus: BotSecretStatus | null;
}

const MODE_OPTIONS: Array<{ id: ConsensusMode; label: string; hint: string }> = [
  { id: 'fast', label: 'Быстрый синтез', hint: 'Параллельный опрос и единый ответ' },
  { id: 'debate', label: 'Перекрёстная критика', hint: 'Дополнительный раунд проверки расхождений' },
  { id: 'strict', label: 'Строгий арбитр', hint: 'Акцент на рисках и ограничениях лимитов' },
];

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.csv', '.json', '.py', '.js', '.ts', '.tsx', '.html', '.yml', '.yaml']);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms} мс`;
  return `${(ms / 1000).toFixed(1)} с`;
}

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function ConsensusLab({
  history,
  onSaveRun,
  onClearHistory,
  connectedProviderNames,
  geminiConfigured,
  botStatus,
}: ConsensusLabProps) {
  const [prompt, setPrompt] = useState(PRESET_PROMPTS[0].text);
  const [selectedMembers, setSelectedMembers] = useState<string[]>(['analyst', 'critic', 'architect']);
  const [mode, setMode] = useState<ConsensusMode>('fast');
  const [attachment, setAttachment] = useState<CouncilAttachment | null>(null);
  const [running, setRunning] = useState(false);
  const [runningSilent, setRunningSilent] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [synthesizingAudio, setSynthesizingAudio] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentResult, setCurrentResult] = useState<CouncilRunResult | null>(history[0] ?? null);
  const [silentResult, setSilentResult] = useState<SilentCouncilResult | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const toggleMember = (id: string) => {
    setSelectedMembers((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((item) => item !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);

    if (file.size > 12 * 1024 * 1024) {
      setError('Файл больше 12 МБ. Для быстрого теста выберите файл меньшего размера.');
      event.target.value = '';
      return;
    }

    const lowerName = file.name.toLowerCase();
    const dotIndex = lowerName.lastIndexOf('.');
    const ext = dotIndex >= 0 ? lowerName.slice(dotIndex) : '';

    if (TEXT_EXTENSIONS.has(ext) || file.type.startsWith('text/')) {
      const reader = new FileReader();
      reader.onload = () => {
        setAttachment({
          name: file.name,
          mimeType: file.type || 'text/plain',
          sizeBytes: file.size,
          kind: 'text',
          textContent: String(reader.result || ''),
        });
      };
      reader.readAsText(file);
    } else {
      const reader = new FileReader();
      reader.onload = () => {
        const resultStr = String(reader.result || '');
        const commaIdx = resultStr.indexOf(',');
        const base64Data = commaIdx >= 0 ? resultStr.slice(commaIdx + 1) : resultStr;
        const kind: CouncilAttachment['kind'] = file.type.startsWith('image/')
          ? 'image'
          : file.type.startsWith('audio/')
            ? 'audio'
            : file.type.startsWith('video/')
              ? 'video'
              : 'document';
        setAttachment({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          kind,
          base64Data,
          previewUrl: kind === 'image' ? resultStr : undefined,
        });
      };
      reader.readAsDataURL(file);
    }
    event.target.value = '';
  };

  const handleTranscribeAttachment = async () => {
    if (!attachment?.base64Data || attachment.kind !== 'audio') return;
    setTranscribing(true);
    setError(null);
    try {
      const response = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64Data: attachment.base64Data,
          mimeType: attachment.mimeType,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Не удалось расшифровать аудио.');
      }
      if (data.text) {
        setPrompt((prev) => `${prev ? prev.trim() + '\n\n' : ''}Расшифровка аудио: ${data.text}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка расшифровки аудио.');
    } finally {
      setTranscribing(false);
    }
  };

  const handleRunCouncil = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Напишите вопрос или выберите готовый шаблон перед запуском.');
      return;
    }

    setRunning(true);
    setError(null);
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });

    try {
      const response = await fetch('/api/council', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          memberIds: selectedMembers,
          mode,
          attachment: attachment
            ? {
                name: attachment.name,
                mimeType: attachment.mimeType,
                kind: attachment.kind,
                base64Data: attachment.base64Data,
                textContent: attachment.textContent,
              }
            : undefined,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Не удалось получить консенсус моделей.');
      }

      const run = data as CouncilRunResult;
      setSilentResult(null);
      setCurrentResult(run);
      onSaveRun(run);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка запроса к совету моделей.');
    } finally {
      setRunning(false);
    }
  };

  const handleRunSilentBot = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Напишите вопрос или выберите готовый шаблон перед проверкой бота.');
      return;
    }

    setRunningSilent(true);
    setError(null);
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });

    try {
      const response = await fetch('/api/silent-council', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          debateMode: mode === 'debate',
          attachment: attachment
            ? {
                name: attachment.name,
                mimeType: attachment.mimeType,
                kind: attachment.kind,
                base64Data: attachment.base64Data,
                textContent: attachment.textContent,
              }
            : undefined,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Не удалось запустить скрытый совет бота.');
      }

      setSilentResult(data as SilentCouncilResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка скрытого консилиума.');
    } finally {
      setRunningSilent(false);
    }
  };

  const handleSpeakText = async (textToSpeak: string) => {
    if (!textToSpeak.trim()) return;
    setSynthesizingAudio(true);
    setError(null);

    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: textToSpeak,
          voice: 'Kore',
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Не удалось озвучить ответ.');
      }

      const binary = atob(data.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
      const nextUrl = URL.createObjectURL(blob);
      setAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка синтеза речи.');
    } finally {
      setSynthesizingAudio(false);
    }
  };

  const handleSpeakVerdict = () => {
    if (!currentResult?.verdict.finalAnswer) return;
    void handleSpeakText(`${currentResult.verdict.consensusTitle}. ${currentResult.verdict.finalAnswer}`);
  };

  const handleExportSilentMarkdown = () => {
    if (!silentResult) return;
    const lines = [
      '# Итоговый ответ Telegram-бота',
      '',
      `Моделей ответило: ${silentResult.modelsUsed.length}`,
      `Арбитр: ${silentResult.judgeUsed}`,
      `Время: ${formatMs(silentResult.totalLatencyMs)}`,
      '',
      silentResult.finalAnswer,
      '',
      ...(silentResult.critiqueSummary
        ? ['## Скрытая проверка расхождений', silentResult.critiqueSummary, '']
        : []),
      '## Черновики моделей',
      ...silentResult.drafts.map((d) =>
        d.ok
          ? `### ${d.provider} · ${d.model} (${formatMs(d.latencyMs)})\n${d.text}\n`
          : `### ${d.provider} · ${d.model}\nПропущен: ${d.error}\n`,
      ),
    ];
    downloadTextFile(`bot-silent-council-${Date.now()}.md`, lines.join('\n'));
  };

  const handleExportMarkdown = () => {
    if (!currentResult) return;
    const lines = [
      `# ${currentResult.verdict.consensusTitle}`,
      '',
      `Запрос: ${currentResult.prompt}`,
      `Уровень согласия: ${currentResult.verdict.agreementLevel}`,
      `Время выполнения: ${formatMs(currentResult.totalLatencyMs)}`,
      '',
      '## Итоговое решение',
      currentResult.verdict.finalAnswer,
      '',
      '## В чём сошлись модели',
      ...currentResult.verdict.sharedPoints.map((pt) => `- ${pt}`),
      '',
      '## Разрешённые расхождения',
      ...currentResult.verdict.resolvedConflicts.map((c) => `- **${c.topic}**: ${c.resolution}`),
      '',
      '## Следующие шаги',
      ...currentResult.verdict.nextActions.map((act, i) => `${i + 1}. ${act}`),
      '',
      '## Ответы участников',
      ...currentResult.members.map(
        (m) => `### ${m.name} (${m.modelId})\n${m.status === 'ok' ? m.content : `Ошибка: ${m.error}`}\n`,
      ),
    ];
    downloadTextFile(`consensus-${Date.now()}.md`, lines.join('\n'));
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-3xl">
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.025em] text-[#111827] leading-tight text-balance">
            Совет нейросетей в реальном времени
          </h1>
          <p className="mt-2 text-[14px] sm:text-[15px] text-[#4B5563] leading-relaxed">
            Задайте вопрос или прикрепите фото, аудио, видео или файл. В режиме Telegram-бота скрыто совещаются все модели из ваших сохранённых ключей ({connectedProviderNames.join(', ')}) и выдают один проверенный ответ.
          </p>
        </div>
        {geminiConfigured === false && (
          <div className="text-[13px] font-medium text-[#B45309] shrink-0">
            Добавьте MY_GEMINI_API_KEY в Settings &gt; Secrets
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8 space-y-6 min-w-0">
          <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[13px] font-semibold text-[#111827]">
                Запрос для консилиума
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {PRESET_PROMPTS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setPrompt(preset.text);
                      setError(null);
                    }}
                    className="px-2.5 py-1.5 text-[12px] font-medium text-[#374151] bg-[#F4F5F7] hover:bg-[#E5E7EB] rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="council-prompt" className="sr-only">
                Текст вопроса для совета моделей
              </label>
              <textarea
                id="council-prompt"
                rows={6}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Опишите задачу для Telegram-бота, прикрепите скриншот схемы, PDF или голосовое…"
                className="w-full rounded-lg border border-[#D1D5DB] bg-[#FAFBFC] px-4 py-3 text-[14px] leading-relaxed text-[#111827] placeholder:text-[#6B7280] focus:border-[#0F4C81] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/15 resize-y min-h-[184px] sm:min-h-[116px]"
              />
            </div>

            {attachment && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2E5EA] bg-[#F8FAFC] px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  {attachment.previewUrl ? (
                    <img
                      src={attachment.previewUrl}
                      alt={attachment.name}
                      className="h-10 w-10 rounded-md object-cover border border-[#E2E5EA] shrink-0"
                    />
                  ) : attachment.kind === 'audio' ? (
                    <Mic className="h-5 w-5 text-[#0F4C81] shrink-0" />
                  ) : attachment.kind === 'image' ? (
                    <ImageIcon className="h-5 w-5 text-[#0F4C81] shrink-0" />
                  ) : (
                    <FileText className="h-5 w-5 text-[#0F4C81] shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold text-[#111827] truncate">
                      {attachment.name}
                    </p>
                    <p className="text-[12px] text-[#6B7280] tabular-nums">
                      {attachment.mimeType} · {formatBytes(attachment.sizeBytes)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {attachment.kind === 'audio' && (
                    <button
                      type="button"
                      onClick={handleTranscribeAttachment}
                      disabled={transcribing}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-[#D1D5DB] text-[12px] font-medium text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-60 whitespace-nowrap"
                    >
                      {transcribing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Mic className="h-3.5 w-3.5" />
                      )}
                      Расшифровать
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAttachment(null)}
                    aria-label="Удалить вложение"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#6B7280] hover:bg-[#E5E7EB] hover:text-[#111827]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2 border-t border-[#E2E5EA]">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#4B5563]">
                    Участники совета ({selectedMembers.length})
                  </span>
                  <span className="text-[12px] text-[#6B7280]">Минимум 1 роль</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {COUNCIL_MEMBERS.map((member) => {
                    const active = selectedMembers.includes(member.id);
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => toggleMember(member.id)}
                        aria-pressed={active}
                        className={`px-2.5 py-2.5 rounded-lg border text-left transition-colors ${
                          active
                            ? 'border-[#0F4C81] bg-[#EEF4FA] text-[#0F4C81]'
                            : 'border-[#E2E5EA] bg-white text-[#374151] hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <span className="block text-[13px] font-semibold leading-tight">
                          {member.name}
                        </span>
                        <span className="block text-[11px] font-mono text-[#6B7280] mt-1 leading-tight break-words">
                          {member.modelId}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5">
                <span className="block text-[12px] font-semibold text-[#4B5563]">
                  Режим согласования
                </span>
                <div className="flex flex-col gap-2">
                  {MODE_OPTIONS.map((opt) => {
                    const active = mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setMode(opt.id)}
                        aria-pressed={active}
                        className={`flex flex-col items-start gap-0.5 px-3.5 py-2.5 rounded-lg border text-left transition-colors ${
                          active
                            ? 'border-[#0F4C81] bg-[#EEF4FA]'
                            : 'border-[#E2E5EA] bg-white hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <span
                          className={`text-[13px] font-semibold leading-tight ${
                            active ? 'text-[#0F4C81]' : 'text-[#111827]'
                          }`}
                        >
                          {opt.label}
                        </span>
                        <span className="text-[12px] text-[#6B7280] leading-snug">{opt.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E5EA]">
              <div className="flex items-center gap-2.5 min-w-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,audio/*,video/*,.pdf,.txt,.md,.csv,.json,.py,.js,.ts"
                  onChange={handleFileChange}
                  className="sr-only"
                  aria-label="Прикрепить файл"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-[13px] font-medium text-[#111827] hover:bg-[#F4F5F7] transition-colors whitespace-nowrap shrink-0"
                >
                  <Paperclip className="h-4 w-4 text-[#4B5563]" />
                  Прикрепить файл
                </button>
                <span className="hidden 2xl:inline text-[12px] text-[#6B7280] whitespace-nowrap">
                  Фото · Видео · Аудио · PDF
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleRunSilentBot}
                  disabled={running || runningSilent}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F4C81] text-white text-[13px] font-semibold hover:bg-[#0C3D69] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  {runningSilent ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Скрытый совет…
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-4 w-4" />
                      Скрытый совет TG-бота
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleRunCouncil}
                  disabled={running || runningSilent}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-[#D1D5DB] bg-white text-[#111827] text-[13px] font-semibold hover:bg-[#F4F5F7] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  {running ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Собираю мнения…
                    </>
                  ) : (
                    <>
                      <Send className="h-4 w-4" />
                      Разбор по ролям
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-4 py-3.5 text-[13px] text-[#991B1B]"
            >
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          {(running || runningSilent) && (
            <section
              aria-busy="true"
              className="bg-white border border-[#E2E5EA] rounded-xl p-6 space-y-4"
            >
              <div className="flex items-center gap-3 text-[14px] font-semibold text-[#111827]">
                <Loader2 className="h-4 w-4 animate-spin text-[#0F4C81] shrink-0" />
                {runningSilent
                  ? `Скрытый опрос до 10 здоровых моделей из пула ${botStatus?.totalActiveModels ?? ''}, автопереключение при сбоях и выбор одного ответа…`
                  : `Параллельный опрос ${selectedMembers.length} ролей и арбитраж итогового ответа…`}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="h-24 rounded-lg bg-[#F4F5F7] animate-pulse" />
                ))}
              </div>
            </section>
          )}

          {!running && !runningSilent && silentResult && (
            <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E2E5EA] pb-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#6B7280] tabular-nums">
                    <span className="font-semibold text-[#0F4C81]">Итог скрытого совета TG-бота</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Ответило: {silentResult.modelsUsed.length}
                      {silentResult.poolSize ? ` (пул ${silentResult.poolSize})` : ''}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Арбитр: {silentResult.judgeUsed}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatMs(silentResult.totalLatencyMs)}</span>
                  </div>
                  <h2 className="text-[20px] font-bold tracking-[-0.015em] text-[#111827]">
                    Точно так ответит бот в Telegram
                  </h2>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleSpeakText(silentResult.finalAnswer)}
                    disabled={synthesizingAudio}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-60 whitespace-nowrap"
                  >
                    {synthesizingAudio ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 text-[#0F4C81]" />
                    )}
                    Озвучить
                  </button>
                  <button
                    type="button"
                    onClick={handleExportSilentMarkdown}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7] whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5 text-[#4B5563]" />
                    Скачать .md
                  </button>
                </div>
              </div>

              {audioUrl && (
                <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E5EA] px-4 py-3 flex flex-wrap items-center gap-3">
                  <span className="text-[12px] font-semibold text-[#374151] whitespace-nowrap">
                    Голосовой ответ (WAV):
                  </span>
                  <audio controls src={audioUrl} className="h-9 flex-1 min-w-[220px]" />
                </div>
              )}

              <div className="text-[14.5px] leading-[1.7] text-[#1F2937] whitespace-pre-line">
                {silentResult.finalAnswer}
              </div>

              <details className="group border-t border-[#E2E5EA] pt-4">
                <summary className="flex items-center justify-between gap-2 cursor-pointer list-none text-[13px] font-semibold text-[#374151] hover:text-[#111827]">
                  <span>
                    Показать скрытое обсуждение ({silentResult.drafts.length} моделей — команда /full в TG)
                  </span>
                  <ChevronDown className="h-4 w-4 text-[#6B7280] transition-transform group-open:rotate-180 shrink-0" />
                </summary>
                <div className="mt-4 space-y-4">
                  {silentResult.critiqueSummary && (
                    <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E5EA] p-4 space-y-1.5">
                      <h3 className="text-[12px] font-semibold text-[#0F4C81]">
                        Перекрёстная проверка ошибок и расхождений
                      </h3>
                      <p className="text-[13px] text-[#374151] leading-relaxed whitespace-pre-line">
                        {silentResult.critiqueSummary}
                      </p>
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {silentResult.drafts.map((d) => (
                      <article
                        key={d.id}
                        className="rounded-lg border border-[#E2E5EA] bg-[#FAFBFC] p-4 space-y-2"
                      >
                        <div className="flex items-baseline justify-between gap-2 border-b border-[#E2E5EA] pb-2">
                          <span className="text-[12.5px] font-semibold text-[#111827] break-words">
                            {d.provider} · <span className="font-mono font-normal text-[#4B5563]">{d.model}</span>
                          </span>
                          <span className="text-[11px] font-mono-tabular text-[#6B7280] shrink-0">
                            {d.ok ? formatMs(d.latencyMs) : 'сбой'}
                          </span>
                        </div>
                        {d.ok ? (
                          <p className="text-[12.5px] text-[#374151] leading-relaxed whitespace-pre-line">
                            {d.text.slice(0, 600)}
                          </p>
                        ) : (
                          <p className="text-[12px] text-[#B91C1C]">Пропущена: {d.error}</p>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              </details>
            </section>
          )}

          {!running && !runningSilent && !silentResult && currentResult && (
            <div className="space-y-6">
              <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#E2E5EA] pb-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#6B7280] tabular-nums">
                      <span className="font-semibold text-[#0F4C81]">Итоговый консенсус</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Согласие:{' '}
                        <strong
                          className={
                            currentResult.verdict.agreementLevel === 'высокое'
                              ? 'text-[#15803D]'
                              : currentResult.verdict.agreementLevel === 'среднее'
                                ? 'text-[#B45309]'
                                : 'text-[#B91C1C]'
                          }
                        >
                          {currentResult.verdict.agreementLevel}
                        </strong>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Судья: {currentResult.judgeModelId}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatMs(currentResult.totalLatencyMs)}</span>
                    </div>
                    <h2 className="text-[20px] font-bold tracking-[-0.015em] text-[#111827] text-balance">
                      {currentResult.verdict.consensusTitle}
                    </h2>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleSpeakVerdict}
                      disabled={synthesizingAudio}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-60 whitespace-nowrap"
                    >
                      {synthesizingAudio ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5 text-[#0F4C81]" />
                      )}
                      Озвучить
                    </button>
                    <button
                      type="button"
                      onClick={handleExportMarkdown}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#D1D5DB] bg-white text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5 text-[#4B5563]" />
                      Скачать .md
                    </button>
                  </div>
                </div>

                {audioUrl && (
                  <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E5EA] px-4 py-3 flex flex-wrap items-center gap-3">
                    <span className="text-[12px] font-semibold text-[#374151] whitespace-nowrap">
                      Голосовой ответ (WAV):
                    </span>
                    <audio controls src={audioUrl} className="h-9 flex-1 min-w-[220px]" />
                  </div>
                )}

                <div className="text-[14.5px] leading-[1.7] text-[#1F2937] whitespace-pre-line">
                  {currentResult.verdict.finalAnswer}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-[#E2E5EA]">
                  <div className="space-y-2.5">
                    <h3 className="text-[13px] font-semibold text-[#111827]">
                      В чём модели сошлись
                    </h3>
                    {currentResult.verdict.sharedPoints.length > 0 ? (
                      <ul className="space-y-1.5 text-[13px] text-[#374151] leading-relaxed list-disc pl-4">
                        {currentResult.verdict.sharedPoints.map((pt, idx) => (
                          <li key={idx}>{pt}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[13px] text-[#6B7280]">Общие пункты не выделены.</p>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <h3 className="text-[13px] font-semibold text-[#111827]">
                      Разрешённые расхождения
                    </h3>
                    {currentResult.verdict.resolvedConflicts.length > 0 ? (
                      <ul className="space-y-2 text-[13px] text-[#374151] leading-relaxed">
                        {currentResult.verdict.resolvedConflicts.map((c, idx) => (
                          <li key={idx} className="border-b border-[#F1F5F9] pb-2 last:border-b-0 last:pb-0">
                            <span className="font-semibold text-[#111827]">{c.topic}: </span>
                            {c.resolution}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[13px] text-[#6B7280]">Критичных противоречий не найдено.</p>
                    )}
                  </div>
                </div>

                {currentResult.verdict.nextActions.length > 0 && (
                  <div className="pt-4 border-t border-[#E2E5EA] space-y-2">
                    <h3 className="text-[13px] font-semibold text-[#111827]">Следующие шаги</h3>
                    <ol className="space-y-1.5 text-[13px] text-[#374151] list-decimal pl-4 leading-relaxed">
                      {currentResult.verdict.nextActions.map((act, idx) => (
                        <li key={idx}>{act}</li>
                      ))}
                    </ol>
                  </div>
                )}
              </section>

              <section className="space-y-3">
                <h2 className="text-[15px] font-bold text-[#111827]">
                  Позиции участников совета ({currentResult.members.length})
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {currentResult.members.map((m) => (
                    <article
                      key={m.id}
                      className="bg-white border border-[#E2E5EA] rounded-xl p-5 flex flex-col gap-3"
                    >
                      <header className="flex items-baseline justify-between gap-2 border-b border-[#F1F5F9] pb-2.5">
                        <div className="min-w-0">
                          <h3 className="text-[14px] font-bold text-[#111827] truncate">{m.name}</h3>
                          <p className="text-[12px] text-[#6B7280] font-mono truncate">
                            {m.roleTitle} · {m.modelId}
                          </p>
                        </div>
                        <span className="text-[12px] font-mono-tabular text-[#6B7280] shrink-0">
                          {formatMs(m.latencyMs)}
                        </span>
                      </header>
                      {m.status === 'ok' ? (
                        <p className="text-[13.5px] leading-relaxed text-[#374151] whitespace-pre-line">
                          {m.content}
                        </p>
                      ) : (
                        <p className="text-[13px] text-[#B91C1C]">Ошибка: {m.error}</p>
                      )}
                    </article>
                  ))}
                </div>
              </section>
            </div>
          )}

          {!running && !runningSilent && !silentResult && !currentResult && (
            <section className="bg-white border border-[#E2E5EA] rounded-xl p-8 text-center space-y-2">
              <h2 className="text-[16px] font-semibold text-[#111827]">
                Совет готов к первому запуску
              </h2>
              <p className="text-[13.5px] text-[#6B7280] max-w-md mx-auto">
                Нажмите «Скрытый совет TG-бота», чтобы проверить ответ всех моделей по вашим ключам, или «Разбор по ролям» для подробного сравнения.
              </p>
            </section>
          )}
        </div>

        <aside className="xl:col-span-4 space-y-4">
          <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 space-y-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[14px] font-bold text-[#111827]">Статус секретов бота</h2>
              <span className="text-[12px] font-mono-tabular font-semibold text-[#0F4C81] shrink-0">
                {botStatus ? `${botStatus.totalActiveModels} моделей` : 'Проверка…'}
              </span>
            </div>

            {botStatus && (
              <p className="text-[11.5px] text-[#4B5563] leading-snug -mt-2 tabular-nums">
                Автопоиск: {botStatus.discoveredTotal ?? 0} live · здоровы: {botStatus.healthyModelCount ?? botStatus.totalActiveModels}
                {(botStatus.cooldownCount ?? 0) > 0 ? ` · автозамена: ${botStatus.cooldownCount}` : ''}
              </p>
            )}

            <div className="divide-y divide-[#F1F5F9] text-[12.5px]">
              {[
                {
                  name: 'MY_GEMINI_API_KEY / GEMINI',
                  active: Boolean(botStatus?.geminiActive),
                  detail: botStatus?.customGemini
                    ? '3 модели · свой ключ'
                    : botStatus?.systemGemini
                      ? '3 модели · системный'
                      : '',
                },
                {
                  name: 'GROQ_API_KEY',
                  active: Boolean(botStatus?.groq),
                  detail: botStatus
                    ? `${botStatus.activeModels.filter((m) => m.provider === 'Groq').length} моделей + Whisper`
                    : 'автопоиск + Whisper',
                },
                {
                  name: 'NVIDIA_API_KEY',
                  active: Boolean(botStatus?.nvidia),
                  detail: botStatus
                    ? `${botStatus.activeModels.filter((m) => m.provider === 'NVIDIA').length} live-моделей`
                    : 'автопоиск моделей',
                },
                {
                  name: 'MISTRAL_API_KEY',
                  active: Boolean(botStatus?.mistral),
                  detail: botStatus
                    ? `${botStatus.activeModels.filter((m) => m.provider === 'Mistral').length} моделей`
                    : 'автопоиск моделей',
                },
                { name: 'TELEGRAM_BOT_TOKEN', active: Boolean(botStatus?.telegramToken), detail: '' },
                { name: 'TELEGRAM_WEBHOOK_SECRET', active: Boolean(botStatus?.webhookSecret), detail: '' },
              ].map((row) => (
                <div key={row.name} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <span className="block font-mono text-[11.5px] text-[#111827] truncate">
                      {row.name}
                    </span>
                    {row.detail && (
                      <span className="block text-[11px] text-[#6B7280]">{row.detail}</span>
                    )}
                  </div>
                  <span
                    className={`text-[12px] font-semibold whitespace-nowrap shrink-0 ${
                      !botStatus
                        ? 'text-[#6B7280]'
                        : row.active
                          ? 'text-[#15803D]'
                          : 'text-[#6B7280]'
                    }`}
                  >
                    {!botStatus ? '—' : row.active ? 'Подключён' : 'Не задан'}
                  </span>
                </div>
              ))}
            </div>

            {botStatus && botStatus.activeModels.length > 0 && (
              <details className="group border-t border-[#E2E5EA] pt-3">
                <summary className="flex items-center justify-between gap-2 cursor-pointer list-none text-[12px] font-semibold text-[#374151] hover:text-[#111827]">
                  <span>Активные модели ({botStatus.totalActiveModels})</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[#6B7280] transition-transform group-open:rotate-180 shrink-0" />
                </summary>
                <ul className="mt-2.5 space-y-1.5 text-[11.5px] text-[#4B5563]">
                  {botStatus.activeModels.map((m) => (
                    <li key={`${m.provider}-${m.model}`} className="leading-snug">
                      <span className="font-semibold text-[#111827]">{m.provider}</span>{' '}
                      <span className="font-mono break-words">{m.model}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-[14px] font-bold text-[#111827]">
                <History className="h-4 w-4 text-[#6B7280]" />
                История запусков
              </h2>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onClearHistory();
                    setCurrentResult(null);
                  }}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-[#6B7280] hover:text-[#B91C1C]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Очистить
                </button>
              )}
            </div>

            {history.length === 0 ? (
              <p className="text-[13px] text-[#6B7280] leading-relaxed">
                После запуска консенсуса результаты сохраняются локально в браузере, чтобы к ним можно было вернуться.
              </p>
            ) : (
              <div className="divide-y divide-[#F1F5F9]">
                {history.map((item) => {
                  const selected = currentResult?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setCurrentResult(item);
                        setError(null);
                      }}
                      className={`w-full text-left py-3 first:pt-0 last:pb-0 transition-colors ${
                        selected ? 'text-[#0F4C81]' : 'text-[#111827] hover:text-[#0F4C81]'
                      }`}
                    >
                      <p className="text-[13px] font-semibold line-clamp-1">
                        {item.verdict.consensusTitle}
                      </p>
                      <p className="text-[12px] text-[#6B7280] line-clamp-1 mt-0.5">{item.prompt}</p>
                      <p className="text-[11px] text-[#6B7280] font-mono-tabular mt-1">
                        {item.members.length} роли · {formatMs(item.totalLatencyMs)} · согласие{' '}
                        {item.verdict.agreementLevel}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 space-y-3">
            <h2 className="text-[14px] font-bold text-[#111827]">Как это устроено в TG-боте</h2>
            <ol className="space-y-2.5 text-[13px] text-[#374151] leading-relaxed">
              <li>
                <span className="font-semibold text-[#111827]">1. Роутер формата.</span> Текст, фото, голосовые, видео и PPTX переводятся в единый контекст.
              </li>
              <li>
                <span className="font-semibold text-[#111827]">2. Автопоиск и ротация.</span> Бот сам находит живые модели в Gemini, Groq, NVIDIA NIM, Mistral и OpenRouter (до 10 за раунд).
              </li>
              <li>
                <span className="font-semibold text-[#111827]">3. Автопереключение при сбоях.</span> Ошибки 402/404/410/429 отправляют модель на паузу и мгновенно подключают резервные.
              </li>
              <li>
                <span className="font-semibold text-[#111827]">4. Судья-арбитр.</span> Выдаёт один проверенный ответ текстом, голосом (<span className="font-mono text-[12px]">/voice</span>), файлом <span className="font-mono text-[12px]">.md</span> или <span className="font-mono text-[12px]">.pptx</span>.
              </li>
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
