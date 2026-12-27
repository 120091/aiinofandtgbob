import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileArchive } from 'lucide-react';
import { API_PROVIDERS } from '../data/providers';
import { computeCoverageReport, generateBotFiles } from '../lib/botBuilder';
import type { BotConfig, ConsensusMode, ModalityId } from '../types';

interface BotBuilderProps {
  config: BotConfig;
  onUpdateConfig: (patch: Partial<BotConfig>) => void;
  onToggleProvider: (id: string) => void;
}

const MODALITY_OPTIONS: Array<{ id: ModalityId; label: string }> = [
  { id: 'text', label: 'Текст' },
  { id: 'image', label: 'Фото' },
  { id: 'audio', label: 'Голос' },
  { id: 'video', label: 'Видео' },
  { id: 'file', label: 'Файлы' },
  { id: 'presentation', label: 'PPTX' },
];

function triggerDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function BotBuilder({ config, onUpdateConfig, onToggleProvider }: BotBuilderProps) {
  const [activeFilename, setActiveFilename] = useState<string>('council.py');
  const [copied, setCopied] = useState(false);

  const files = useMemo(() => generateBotFiles(config), [config]);
  const activeFile = files.find((f) => f.filename === activeFilename) ?? files[0];
  const report = useMemo(() => computeCoverageReport(config.connectedProviderIds), [config.connectedProviderIds]);

  const toggleModality = (kind: 'enabledInputs' | 'enabledOutputs', id: ModalityId) => {
    const current = config[kind];
    if (current.includes(id)) {
      if (id === 'text') return;
      onUpdateConfig({ [kind]: current.filter((item) => item !== id) });
    } else {
      onUpdateConfig({ [kind]: [...current, id] });
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored silently
    }
  };

  const handleDownloadBundle = () => {
    const sections = [
      `# Пакет Telegram-бота «${config.botName}»`,
      '',
      '## Быстрый старт',
      '1. Создайте виртуальное окружение: `python -m venv .venv && source .venv/bin/activate`',
      '2. Установите зависимости: `pip install -r requirements.txt`',
      '3. Установите `ffmpeg` в системе для обработки голосовых (OGG/Opus) и видео.',
      '4. Скопируйте `.env.example` в `.env` и заполните переменные окружения на сервере.',
      '5. Запустите бота: `python bot.py`',
      '',
      ...files.flatMap((file) => [
        `---`,
        `## ${file.filename}`,
        file.description,
        '',
        '```' + (file.language === 'python' ? 'python' : file.language === 'env' ? 'bash' : 'text'),
        file.content.trimEnd(),
        '```',
        '',
      ]),
    ];
    triggerDownload('telegram-bot-bundle.md', sections.join('\n'));
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl space-y-2">
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.025em] text-[#111827] leading-tight text-balance">
            Конструктор кода Telegram-бота
          </h1>
          <p className="text-[14px] sm:text-[15px] text-[#4B5563] leading-relaxed">
            Код пересобирается автоматически под выбранные вами бесплатные провайдеры и форматы. Все ключи читаются только из переменных окружения вашего сервера через <span className="font-mono text-[13px]">os.getenv()</span>.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadBundle}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F4C81] text-white text-[13px] font-semibold hover:bg-[#0C3D69] transition-colors whitespace-nowrap shrink-0"
        >
          <FileArchive className="h-4 w-4" />
          Скачать весь проект (.md)
        </button>
      </section>

      <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="space-y-1.5">
            <label htmlFor="bot-name-input" className="block text-[12px] font-semibold text-[#4B5563]">
              Название бота
            </label>
            <input
              id="bot-name-input"
              type="text"
              value={config.botName}
              onChange={(e) => onUpdateConfig({ botName: e.target.value })}
              className="w-full rounded-lg border border-[#D1D5DB] bg-[#FAFBFC] px-3 py-2 text-[13.5px] text-[#111827] focus:border-[#0F4C81] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/15"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="consensus-mode-select" className="block text-[12px] font-semibold text-[#4B5563]">
              Режим консенсуса
            </label>
            <select
              id="consensus-mode-select"
              value={config.consensusMode}
              onChange={(e) => onUpdateConfig({ consensusMode: e.target.value as ConsensusMode })}
              className="w-full rounded-lg border border-[#D1D5DB] bg-[#FAFBFC] px-3 py-2 text-[13.5px] text-[#111827] focus:border-[#0F4C81] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/15"
            >
              <option value="fast">Быстрый (1 раунд + судья)</option>
              <option value="debate">Перекрёстная критика (2 раунда)</option>
              <option value="strict">Строгий арбитр (проверка фактов)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <label htmlFor="max-parallel-input" className="font-semibold text-[#4B5563]">
                Параллельных моделей
              </label>
              <span className="font-mono-tabular font-semibold text-[#111827]">
                {config.maxParallelModels}
              </span>
            </div>
            <input
              id="max-parallel-input"
              type="range"
              min={2}
              max={6}
              value={config.maxParallelModels}
              onChange={(e) => onUpdateConfig({ maxParallelModels: Number(e.target.value) })}
              className="w-full accent-[#0F4C81] mt-2"
            />
          </div>
        </div>

        <div className="space-y-2.5 pt-4 border-t border-[#F1F5F9]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#4B5563]">
              Подключённые провайдеры ({config.connectedProviderIds.length})
            </span>
            <span className="text-[12px] text-[#6B7280]">
              Порядок скорости: {report.fallbackChain.length > 0 ? report.fallbackChain.join(' -> ') : 'не выбрано'}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {API_PROVIDERS.map((p) => {
              const active = config.connectedProviderIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onToggleProvider(p.id)}
                  aria-pressed={active}
                  className={`px-3 py-1.5 rounded-md border text-[12.5px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#0F4C81] bg-[#EEF4FA] text-[#0F4C81]'
                      : 'border-[#E2E5EA] bg-white text-[#4B5563] hover:bg-[#F8FAFC]'
                  }`}
                >
                  {p.shortName}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-[#F1F5F9]">
          <div className="space-y-2">
            <span className="block text-[12px] font-semibold text-[#4B5563]">Входящие форматы</span>
            <div className="flex flex-wrap gap-2">
              {MODALITY_OPTIONS.map((opt) => {
                const active = config.enabledInputs.includes(opt.id);
                return (
                  <button
                    key={`in-${opt.id}`}
                    type="button"
                    onClick={() => toggleModality('enabledInputs', opt.id)}
                    aria-pressed={active}
                    className={`px-3 py-1.5 rounded-md border text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-[#0F4C81] bg-[#EEF4FA] text-[#0F4C81]'
                        : 'border-[#E2E5EA] bg-white text-[#6B7280] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <span className="block text-[12px] font-semibold text-[#4B5563]">Ответные форматы</span>
            <div className="flex flex-wrap gap-2">
              {MODALITY_OPTIONS.map((opt) => {
                const active = config.enabledOutputs.includes(opt.id);
                return (
                  <button
                    key={`out-${opt.id}`}
                    type="button"
                    onClick={() => toggleModality('enabledOutputs', opt.id)}
                    aria-pressed={active}
                    className={`px-3 py-1.5 rounded-md border text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'border-[#0F4C81] bg-[#EEF4FA] text-[#0F4C81]'
                        : 'border-[#E2E5EA] bg-white text-[#6B7280] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-[#1E293B] bg-[#0F172A] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#1E293B] bg-[#111827]">
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Файлы проекта">
            {files.map((file) => {
              const active = file.filename === activeFile.filename;
              return (
                <button
                  key={file.filename}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveFilename(file.filename)}
                  className={`px-3 py-1.5 rounded-md font-mono text-[12.5px] transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#1E293B] text-white font-semibold'
                      : 'text-[#94A3B8] hover:text-white hover:bg-[#1E293B]/60'
                  }`}
                >
                  {file.filename}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1E293B] text-[#E2E8F0] text-[12px] font-medium hover:bg-[#334155] transition-colors whitespace-nowrap"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#4ADE80]" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Скопировано' : 'Копировать'}
            </button>
            <button
              type="button"
              onClick={() => triggerDownload(activeFile.filename, activeFile.content)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0F4C81] text-white text-[12px] font-medium hover:bg-[#1460A3] transition-colors whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Скачать файл
            </button>
          </div>
        </div>

        <div className="px-4 py-2 border-b border-[#1E293B] bg-[#0F172A] text-[12px] text-[#94A3B8]">
          {activeFile.description}
        </div>

        <pre className="code-scroll overflow-auto max-h-[540px] p-5 text-[12.5px] leading-[1.65] font-mono text-[#E2E8F0]">
          <code>{activeFile.content}</code>
        </pre>
      </section>
    </div>
  );
}
