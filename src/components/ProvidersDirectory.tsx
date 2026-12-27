import { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Search,
} from 'lucide-react';
import { API_PROVIDERS } from '../data/providers';
import {
  computeCoverageReport,
  filterProviders,
  type ProviderFilter,
} from '../lib/botBuilder';
import type { ModalityId } from '../types';

interface ProvidersDirectoryProps {
  connectedIds: string[];
  onToggleProvider: (id: string) => void;
}

const FILTER_TABS: Array<{ id: ProviderFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'connected', label: 'Подключённые' },
  { id: 'multimodal', label: 'Мультимодальные' },
  { id: 'fast', label: 'Быстрые' },
  { id: 'no-card', label: 'Без карты' },
];

const MODALITY_LABELS: Record<ModalityId, string> = {
  text: 'Текст',
  image: 'Фото',
  video: 'Видео',
  file: 'Файлы',
  presentation: 'Слайды',
  audio: 'Аудио',
};

export function ProvidersDirectory({ connectedIds, onToggleProvider }: ProvidersDirectoryProps) {
  const [filter, setFilter] = useState<ProviderFilter>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>('gemini');
  const [copiedModelId, setCopiedModelId] = useState<string | null>(null);

  const visible = filterProviders(API_PROVIDERS, connectedIds, filter, query);
  const report = computeCoverageReport(connectedIds);

  const handleCopyModel = async (modelId: string) => {
    try {
      await navigator.clipboard.writeText(modelId);
      setCopiedModelId(modelId);
      window.setTimeout(() => setCopiedModelId((curr) => (curr === modelId ? null : curr)), 1600);
    } catch {
      // Clipboard may be blocked in restricted frames
    }
  };

  return (
    <div className="space-y-6">
      <section className="max-w-3xl space-y-2">
        <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.025em] text-[#111827] leading-tight text-balance">
          Где взять бесплатные API-ключи
        </h1>
        <p className="text-[14px] sm:text-[15px] text-[#4B5563] leading-relaxed">
          Сейчас отмечены ваши 4 ключа: Gemini, Groq, Mistral и NVIDIA NIM — это уже высокая отказоустойчивость и полный консенсус разных семейств моделей. Если захотите бесплатную генерацию фото (FLUX.1 Schnell), следующим логичным шагом станет Cloudflare Workers AI.
        </p>
      </section>

      <section className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E2E5EA] rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-[#E2E5EA]">
        <div className="p-5">
          <p className="text-[12px] text-[#6B7280]">Выбрано для бота</p>
          <p className="mt-1 text-[24px] font-bold font-mono-tabular text-[#111827]">
            {report.connectedCount} / {API_PROVIDERS.length}
          </p>
        </div>
        <div className="p-5">
          <p className="text-[12px] text-[#6B7280]">Без привязки карты</p>
          <p className="mt-1 text-[24px] font-bold font-mono-tabular text-[#111827]">
            {report.noCardCount}
          </p>
        </div>
        <div className="p-5 border-t lg:border-t-0 border-[#E2E5EA]">
          <p className="text-[12px] text-[#6B7280]">OpenAI-совместимых</p>
          <p className="mt-1 text-[24px] font-bold font-mono-tabular text-[#111827]">
            {report.openaiCompatibleCount}
          </p>
        </div>
        <div className="p-5 border-t lg:border-t-0 border-[#E2E5EA]">
          <p className="text-[12px] text-[#6B7280]">Отказоустойчивость</p>
          <p
            className={`mt-1 text-[22px] font-bold ${
              report.resilienceLevel === 'высокая'
                ? 'text-[#15803D]'
                : report.resilienceLevel === 'средняя'
                  ? 'text-[#B45309]'
                  : 'text-[#B91C1C]'
            }`}
          >
            {report.resilienceLevel}
          </p>
        </div>
      </section>

      <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1 p-1 bg-white border border-[#E2E5EA] rounded-lg w-fit"
          role="tablist"
          aria-label="Фильтры провайдеров"
        >
          {FILTER_TABS.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 rounded-md text-[12.5px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[#EEF4FA] text-[#0F4C81]'
                    : 'text-[#4B5563] hover:text-[#111827] hover:bg-[#F4F5F7]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="h-4 w-4 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="provider-search" className="sr-only">
            Поиск провайдера или модели
          </label>
          <input
            id="provider-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск: Whisper, FLUX, DeepSeek…"
            className="w-full rounded-lg border border-[#D1D5DB] bg-white pl-9 pr-3 py-2 text-[13px] text-[#111827] placeholder:text-[#6B7280] focus:border-[#0F4C81] focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/15"
          />
        </div>
      </section>

      {visible.length === 0 ? (
        <section className="bg-white border border-[#E2E5EA] rounded-xl p-8 text-center space-y-2">
          <h2 className="text-[15px] font-semibold text-[#111827]">Ничего не найдено</h2>
          <p className="text-[13px] text-[#6B7280]">
            Попробуйте сбросить фильтр или изменить поисковый запрос.
          </p>
        </section>
      ) : (
        <div className="space-y-4">
          {visible.map((provider) => {
            const connected = connectedIds.includes(provider.id);
            const expanded = expandedId === provider.id;

            return (
              <article
                key={provider.id}
                className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 space-y-4"
              >
                <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <h2 className="text-[18px] font-bold text-[#111827]">{provider.name}</h2>
                      <a
                        href={provider.signupUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[#0F4C81] hover:underline whitespace-nowrap"
                      >
                        {provider.signupHost}
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-[#6B7280]">
                      <span
                        className={`font-semibold ${
                          provider.tier === 'permanent' ? 'text-[#15803D]' : 'text-[#B45309]'
                        }`}
                      >
                        {provider.tierLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{provider.requiresCard ? 'Может потребоваться карта' : 'Без карты'}</span>
                      <span aria-hidden="true">·</span>
                      <span>Скорость: {provider.speedLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{provider.envVar}</span>
                    </div>

                    <p className="text-[14px] text-[#1F2937] leading-relaxed max-w-3xl">
                      {provider.strength}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleProvider(provider.id)}
                      aria-pressed={connected}
                      className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[13px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        connected
                          ? 'bg-[#0F4C81] text-white hover:bg-[#0C3D69]'
                          : 'bg-white border border-[#D1D5DB] text-[#111827] hover:bg-[#F4F5F7]'
                      }`}
                    >
                      {connected && <Check className="h-4 w-4" />}
                      {connected ? 'Включён в бота' : 'Добавить в бота'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-[#F1F5F9] text-[13px]">
                  <div>
                    <span className="block text-[12px] text-[#6B7280] mb-1">Лимиты и контекст</span>
                    <p className="text-[#1F2937] leading-snug">{provider.limitsSummary}</p>
                    <p className="text-[12px] text-[#6B7280] mt-0.5">{provider.contextWindow}</p>
                  </div>
                  <div>
                    <span className="block text-[12px] text-[#6B7280] mb-1">Поддерживаемые форматы</span>
                    <p className="text-[#1F2937] leading-snug">
                      Вход: {provider.inputModalities.map((m) => MODALITY_LABELS[m]).join(', ')}
                    </p>
                    <p className="text-[#4B5563] leading-snug mt-0.5">
                      Выход: {provider.outputModalities.map((m) => MODALITY_LABELS[m]).join(', ')}
                    </p>
                  </div>
                  <div>
                    <span className="block text-[12px] text-[#6B7280] mb-1">На что обратить внимание</span>
                    <p className="text-[#4B5563] leading-snug">{provider.caveat}</p>
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : provider.id)}
                    aria-expanded={expanded}
                    className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0F4C81] hover:underline"
                  >
                    {expanded ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                    {expanded
                      ? 'Скрыть модели'
                      : `Показать рекомендуемые модели (${provider.models.length})`}
                  </button>

                  {expanded && (
                    <div className="mt-3 overflow-x-auto border border-[#E2E5EA] rounded-lg">
                      <table className="w-full text-left text-[13px] min-w-[560px]">
                        <thead className="bg-[#F8FAFC] text-[12px] text-[#4B5563] border-b border-[#E2E5EA]">
                          <tr>
                            <th className="px-4 py-2.5 font-semibold">Модель</th>
                            <th className="px-4 py-2.5 font-semibold">ID для API</th>
                            <th className="px-4 py-2.5 font-semibold">Форматы</th>
                            <th className="px-4 py-2.5 font-semibold">Роль в боте</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F1F5F9]">
                          {provider.models.map((m) => (
                            <tr key={m.id} className="hover:bg-[#FAFBFC]">
                              <td className="px-4 py-2.5 font-semibold text-[#111827] whitespace-nowrap">
                                {m.label}
                              </td>
                              <td className="px-4 py-2.5">
                                <button
                                  type="button"
                                  onClick={() => handleCopyModel(m.id)}
                                  className="inline-flex items-center gap-1.5 font-mono text-[12px] text-[#374151] hover:text-[#0F4C81]"
                                  title="Скопировать ID модели"
                                >
                                  <span>{m.id}</span>
                                  {copiedModelId === m.id ? (
                                    <Check className="h-3.5 w-3.5 text-[#15803D]" />
                                  ) : (
                                    <Copy className="h-3 w-3 text-[#9CA3AF]" />
                                  )}
                                </button>
                              </td>
                              <td className="px-4 py-2.5 text-[#4B5563] whitespace-nowrap">
                                {m.modality}
                              </td>
                              <td className="px-4 py-2.5 text-[#4B5563]">{m.note}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
