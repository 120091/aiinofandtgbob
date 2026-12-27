import { Code2, Database, Layers, MessageSquareText, X } from 'lucide-react';
import type { NavView } from '../types';

interface SidebarProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  connectedCount: number;
  totalProviders: number;
  resilienceLevel: 'низкая' | 'средняя' | 'высокая';
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: NavView;
  label: string;
  subtitle: string;
  icon: typeof MessageSquareText;
}> = [
  {
    id: 'council',
    label: 'Совет моделей',
    subtitle: 'Живой консенсус',
    icon: MessageSquareText,
  },
  {
    id: 'providers',
    label: 'Каталог API',
    subtitle: 'Бесплатные ключи',
    icon: Database,
  },
  {
    id: 'router',
    label: 'Роутер медиа',
    subtitle: 'Вход и выход 6×6',
    icon: Layers,
  },
  {
    id: 'builder',
    label: 'Конструктор бота',
    subtitle: 'Код Telegram-бота',
    icon: Code2,
  },
];

export function Sidebar({
  activeView,
  onSelectView,
  connectedCount,
  totalProviders,
  resilienceLevel,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const handleSelect = (view: NavView) => {
    onSelectView(view);
    onCloseMobile();
  };

  const resilienceTone =
    resilienceLevel === 'высокая'
      ? 'text-[#15803D]'
      : resilienceLevel === 'средняя'
        ? 'text-[#B45309]'
        : 'text-[#B91C1C]';

  const content = (
    <div className="flex h-full flex-col bg-white border-r border-[#E2E5EA]">
      <div className="flex h-16 items-center justify-between px-6 border-b border-[#E2E5EA] shrink-0">
        <a
          href="#council"
          onClick={(e) => {
            e.preventDefault();
            handleSelect('council');
          }}
          className="text-[19px] font-extrabold tracking-[-0.02em] text-[#111827] whitespace-nowrap shrink-0"
        >
          Консилиум
        </a>
        <button
          type="button"
          onClick={onCloseMobile}
          className="md:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#4B5563] hover:bg-[#F4F5F7] hover:text-[#111827] transition-colors"
          aria-label="Закрыть меню"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Разделы студии">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F4C81] ${
                active
                  ? 'bg-[#EEF4FA] text-[#0F4C81]'
                  : 'text-[#374151] hover:bg-[#F4F5F7] hover:text-[#111827]'
              }`}
            >
              <Icon
                className={`h-[18px] w-[18px] shrink-0 ${active ? 'text-[#0F4C81]' : 'text-[#6B7280]'}`}
                strokeWidth={1.8}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold leading-tight whitespace-nowrap truncate">
                  {item.label}
                </span>
                <span
                  className={`block text-[12px] leading-tight mt-0.5 whitespace-nowrap truncate ${
                    active ? 'text-[#0F4C81]/80' : 'text-[#6B7280]'
                  }`}
                >
                  {item.subtitle}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="px-5 py-4 border-t border-[#E2E5EA] text-[12px] text-[#4B5563] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span>Выбрано API</span>
          <span className="font-mono-tabular font-semibold text-[#111827]">
            {connectedCount} / {totalProviders}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span>Отказоустойчивость</span>
          <span className={`font-semibold ${resilienceTone}`}>{resilienceLevel}</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden md:block md:w-[248px] md:shrink-0 h-screen sticky top-0">
        {content}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-[#111827]/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[268px] max-w-[82vw] h-full shadow-xl">{content}</aside>
        </div>
      )}
    </>
  );
}
