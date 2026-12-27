import { useState } from 'react';
import { ArrowRight, CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import { INPUT_MODALITIES, OUTPUT_MODALITIES } from '../data/providers';
import { computeCoverageReport, getModalitySpec } from '../lib/botBuilder';
import type { ModalityId } from '../types';

interface ModalityRouterProps {
  connectedIds: string[];
  onGoToBuilder: () => void;
}

export function ModalityRouter({ connectedIds, onGoToBuilder }: ModalityRouterProps) {
  const [selectedDirection, setSelectedDirection] = useState<'input' | 'output'>('input');
  const [selectedId, setSelectedId] = useState<ModalityId>('text');

  const report = computeCoverageReport(connectedIds);
  const spec = getModalitySpec(selectedId, selectedDirection);
  const activeProviders =
    selectedDirection === 'input'
      ? report.inputCoverage[selectedId]
      : report.outputCoverage[selectedId];

  const handleSelect = (direction: 'input' | 'output', id: ModalityId) => {
    setSelectedDirection(direction);
    setSelectedId(id);
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl space-y-2">
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.025em] text-[#111827] leading-tight text-balance">
            Мультимодальный роутер 6 × 6
          </h1>
          <p className="text-[14px] sm:text-[15px] text-[#4B5563] leading-relaxed">
            Полная схема работы бота с текстом, фото, видео, голосовыми, файлами и презентациями — на входе и на выходе. Нажмите на любой формат, чтобы посмотреть бесплатную цепочку моделей и Python-библиотеки.
          </p>
        </div>
        <button
          type="button"
          onClick={onGoToBuilder}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#0F4C81] text-white text-[13px] font-semibold hover:bg-[#0C3D69] transition-colors whitespace-nowrap shrink-0"
        >
          Открыть код обработчиков
          <ArrowRight className="h-4 w-4" />
        </button>
      </section>

      <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 overflow-x-auto">
        <svg
          viewBox="0 0 960 156"
          className="w-full min-w-[720px] h-auto"
          role="img"
          aria-label="Схема обработки мультимодального запроса через совет нейросетей"
        >
          <defs>
            <marker
              id="arrowHead"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 8 5 L 0 9 z" fill="#6B7280" />
            </marker>
          </defs>

          <g transform="translate(8, 28)">
            <rect width="152" height="100" rx="10" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth="1.2" />
            <text x="16" y="34" fontSize="13" fontWeight="700" fill="#111827">Пользователь TG</text>
            <text x="16" y="56" fontSize="11.5" fill="#4B5563">Текст · Фото · Видео</text>
            <text x="16" y="74" fontSize="11.5" fill="#4B5563">Голос · PDF · PPTX</text>
          </g>

          <line x1="160" y1="78" x2="196" y2="78" stroke="#6B7280" strokeWidth="1.4" markerEnd="url(#arrowHead)" />

          <g transform="translate(200, 28)">
            <rect width="164" height="100" rx="10" fill="#EEF4FA" stroke="#0F4C81" strokeWidth="1.2" />
            <text x="16" y="34" fontSize="13" fontWeight="700" fill="#0F4C81">Парсер и роутер</text>
            <text x="16" y="56" fontSize="11.5" fill="#1F2937">Whisper · ffmpeg · pypdf</text>
            <text x="16" y="74" fontSize="11.5" fill="#1F2937">python-pptx · Pillow</text>
          </g>

          <line x1="364" y1="78" x2="400" y2="78" stroke="#6B7280" strokeWidth="1.4" markerEnd="url(#arrowHead)" />

          <g transform="translate(404, 16)">
            <rect width="176" height="124" rx="10" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1.2" />
            <text x="16" y="30" fontSize="13" fontWeight="700" fill="#111827">Параллельный совет</text>
            <text x="16" y="52" fontSize="11" fill="#4B5563">Gemini · NVIDIA NIM</text>
            <text x="16" y="69" fontSize="11" fill="#4B5563">Groq · OpenRouter :free</text>
            <text x="16" y="86" fontSize="11" fill="#4B5563">Cloudflare · Mistral</text>
            <text x="16" y="106" fontSize="11" fontWeight="600" fill="#0F4C81">Таймаут 18 с + фоллбэк</text>
          </g>

          <line x1="580" y1="78" x2="616" y2="78" stroke="#6B7280" strokeWidth="1.4" markerEnd="url(#arrowHead)" />

          <g transform="translate(620, 28)">
            <rect width="152" height="100" rx="10" fill="#EEF4FA" stroke="#0F4C81" strokeWidth="1.2" />
            <text x="16" y="34" fontSize="13" fontWeight="700" fill="#0F4C81">Арбитр-судья</text>
            <text x="16" y="56" fontSize="11.5" fill="#1F2937">Сверка фактов и</text>
            <text x="16" y="74" fontSize="11.5" fill="#1F2937">единый вердикт</text>
          </g>

          <line x1="772" y1="78" x2="808" y2="78" stroke="#6B7280" strokeWidth="1.4" markerEnd="url(#arrowHead)" />

          <g transform="translate(812, 28)">
            <rect width="140" height="100" rx="10" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth="1.2" />
            <text x="16" y="34" fontSize="13" fontWeight="700" fill="#111827">Ответ в TG</text>
            <text x="16" y="56" fontSize="11.5" fill="#4B5563">Текст · FLUX Фото</text>
            <text x="16" y="74" fontSize="11.5" fill="#4B5563">TTS · PPTX · MP4</text>
          </g>
        </svg>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 grid grid-cols-1 md:grid-cols-2 gap-6">
          <section className="space-y-3">
            <h2 className="text-[14px] font-bold text-[#111827]">Входящие от пользователя</h2>
            <div className="space-y-2">
              {INPUT_MODALITIES.map((item) => {
                const active = selectedDirection === 'input' && selectedId === item.id;
                const coveredBy = report.inputCoverage[item.id];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect('input', item.id)}
                    aria-pressed={active}
                    className={`w-full rounded-xl border p-4 text-left transition-colors ${
                      active
                        ? 'border-[#0F4C81] bg-[#EEF4FA]'
                        : 'border-[#E2E5EA] bg-white hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`text-[14px] font-bold ${
                          active ? 'text-[#0F4C81]' : 'text-[#111827]'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span
                        className={`text-[11.5px] font-semibold shrink-0 ${
                          coveredBy.length > 0 ? 'text-[#15803D]' : 'text-[#B91C1C]'
                        }`}
                      >
                        {coveredBy.length > 0 ? `${coveredBy.length} ист.` : 'Не покрыт'}
                      </span>
                    </div>
                    <p className="text-[12px] text-[#6B7280] mt-1">{item.formats}</p>
                    <p className="text-[12px] text-[#4B5563] mt-1.5">{item.freeStatusLabel}</p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-[14px] font-bold text-[#111827]">Ответные форматы бота</h2>
            <div className="space-y-2">
              {OUTPUT_MODALITIES.map((item) => {
                const active = selectedDirection === 'output' && selectedId === item.id;
                const coveredBy = report.outputCoverage[item.id];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect('output', item.id)}
                    aria-pressed={active}
                    className={`w-full rounded-xl border p-4 text-left transition-colors ${
                      active
                        ? 'border-[#0F4C81] bg-[#EEF4FA]'
                        : 'border-[#E2E5EA] bg-white hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`text-[14px] font-bold ${
                          active ? 'text-[#0F4C81]' : 'text-[#111827]'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span
                        className={`text-[11.5px] font-semibold shrink-0 ${
                          item.freeStatus === 'limited'
                            ? 'text-[#B45309]'
                            : coveredBy.length > 0
                              ? 'text-[#15803D]'
                              : 'text-[#B45309]'
                        }`}
                      >
                        {item.freeStatus === 'limited'
                          ? 'Ограничено'
                          : coveredBy.length > 0
                            ? 'Готов'
                            : 'Нужен ключ'}
                      </span>
                    </div>
                    <p className="text-[12px] text-[#6B7280] mt-1">{item.formats}</p>
                    <p className="text-[12px] text-[#4B5563] mt-1.5">{item.freeStatusLabel}</p>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <aside className="xl:col-span-5 xl:sticky xl:top-20">
          <section className="bg-white border border-[#E2E5EA] rounded-xl p-5 sm:p-6 space-y-5">
            <header className="border-b border-[#E2E5EA] pb-4 space-y-1.5">
              <div className="flex items-center gap-2 text-[12px] text-[#6B7280]">
                <span className="font-semibold text-[#0F4C81]">
                  {selectedDirection === 'input' ? 'Входящий маршрут' : 'Исходящий маршрут'}
                </span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    spec.freeStatus === 'full'
                      ? 'text-[#15803D] font-semibold'
                      : 'text-[#B45309] font-semibold'
                  }
                >
                  {spec.freeStatusLabel}
                </span>
              </div>
              <h2 className="text-[20px] font-bold text-[#111827]">{spec.title}</h2>
              <p className="text-[13px] text-[#6B7280]">{spec.formats}</p>
            </header>

            <p className="text-[14px] text-[#1F2937] leading-relaxed">{spec.pipelineSummary}</p>

            <dl className="space-y-3 text-[13px] border-t border-[#F1F5F9] pt-4">
              <div>
                <dt className="text-[12px] text-[#6B7280]">Основной движок</dt>
                <dd className="font-semibold text-[#111827] mt-0.5">{spec.primaryEngine}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-[#6B7280]">Резервная цепочка</dt>
                <dd className="text-[#374151] mt-0.5">{spec.fallbackEngine}</dd>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <dt className="text-[12px] text-[#6B7280]">Python-стек</dt>
                  <dd className="font-mono text-[12px] text-[#111827] mt-0.5">
                    {spec.pythonLibrary}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-[#6B7280]">Метод Telegram API</dt>
                  <dd className="font-mono text-[12px] text-[#111827] mt-0.5">
                    {spec.telegramMethod}
                  </dd>
                </div>
              </div>
              <div>
                <dt className="text-[12px] text-[#6B7280]">
                  Покрытие вашими выбранными провайдерами
                </dt>
                <dd className="mt-1 flex items-center gap-2 text-[#1F2937]">
                  {activeProviders.length > 0 ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-[#15803D] shrink-0" />
                      <span>{activeProviders.join(', ')}</span>
                    </>
                  ) : (
                    <>
                      <TriangleAlert className="h-4 w-4 text-[#B45309] shrink-0" />
                      <span>
                        Нужен дополнительный провайдер (например, Cloudflare AI или Hugging Face) либо локальный ffmpeg.
                      </span>
                    </>
                  )}
                </dd>
              </div>
            </dl>

            <div className="border-t border-[#F1F5F9] pt-4 space-y-2">
              <h3 className="text-[13px] font-semibold text-[#111827]">Пошаговый поток</h3>
              <ol className="space-y-1.5 text-[13px] text-[#374151] list-decimal pl-4 leading-relaxed">
                {spec.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            </div>

            <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E5EA] p-3.5 flex items-start gap-2.5 text-[12.5px] text-[#374151] leading-relaxed">
              <Info className="h-4 w-4 text-[#0F4C81] mt-0.5 shrink-0" />
              <p>{spec.practicalNote}</p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
