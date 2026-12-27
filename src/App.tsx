import { useEffect, useMemo, useState } from 'react';
import { Code2, Menu } from 'lucide-react';
import { API_PROVIDERS } from './data/providers';
import { computeCoverageReport } from './lib/botBuilder';
import { Sidebar } from './components/Sidebar';
import { ConsensusLab } from './components/ConsensusLab';
import { ProvidersDirectory } from './components/ProvidersDirectory';
import { ModalityRouter } from './components/ModalityRouter';
import { BotBuilder } from './components/BotBuilder';
import type { BotConfig, BotSecretStatus, CouncilRunResult, NavView } from './types';

const CONFIG_STORAGE_KEY = 'konsilium_bot_config_v2';
const HISTORY_STORAGE_KEY = 'konsilium_runs_v1';

const DEFAULT_CONFIG: BotConfig = {
  botName: 'Консилиум',
  connectedProviderIds: ['gemini', 'groq', 'mistral', 'nvidia'],
  enabledInputs: ['text', 'image', 'audio', 'video', 'file', 'presentation'],
  enabledOutputs: ['text', 'image', 'audio', 'file', 'presentation', 'video'],
  consensusMode: 'fast',
  enableVoiceFallback: true,
  maxParallelModels: 4,
  judgeProviderId: 'gemini',
};

const VIEW_TITLES: Record<NavView, string> = {
  council: 'Совет моделей',
  providers: 'Каталог бесплатных API',
  router: 'Мультимодальный роутер',
  builder: 'Конструктор Telegram-бота',
};

function loadConfig(): BotConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<BotConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      connectedProviderIds: Array.isArray(parsed.connectedProviderIds)
        ? parsed.connectedProviderIds
        : DEFAULT_CONFIG.connectedProviderIds,
      enabledInputs: Array.isArray(parsed.enabledInputs)
        ? parsed.enabledInputs
        : DEFAULT_CONFIG.enabledInputs,
      enabledOutputs: Array.isArray(parsed.enabledOutputs)
        ? parsed.enabledOutputs
        : DEFAULT_CONFIG.enabledOutputs,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function loadHistory(): CouncilRunResult[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [activeView, setActiveView] = useState<NavView>('council');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [config, setConfig] = useState<BotConfig>(loadConfig);
  const [history, setHistory] = useState<CouncilRunResult[]>(loadHistory);
  const [geminiConfigured, setGeminiConfigured] = useState<boolean | null>(null);
  const [botStatus, setBotStatus] = useState<BotSecretStatus | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Storage quota or restricted context
    }
  }, [config]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, 12)));
    } catch {
      // Storage quota or restricted context
    }
  }, [history]);

  useEffect(() => {
    let active = true;
    fetch('/api/bot-status')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('status failed'))))
      .then((data: BotSecretStatus) => {
        if (!active) return;
        setBotStatus(data);
        setGeminiConfigured(Boolean(data.geminiActive));
      })
      .catch(() => {
        fetch('/api/health')
          .then((res) => res.json())
          .then((data: { geminiConfigured?: boolean }) => {
            if (active) setGeminiConfigured(Boolean(data.geminiConfigured));
          })
          .catch(() => {
            if (active) setGeminiConfigured(null);
          });
      });
    return () => {
      active = false;
    };
  }, []);

  const report = useMemo(
    () => computeCoverageReport(config.connectedProviderIds),
    [config.connectedProviderIds],
  );

  const connectedProviderNames = useMemo(() => {
    const list = API_PROVIDERS.filter((p) => config.connectedProviderIds.includes(p.id)).map(
      (p) => p.shortName,
    );
    return list.length > 0 ? list : ['не выбраны'];
  }, [config.connectedProviderIds]);

  const handleToggleProvider = (id: string) => {
    setConfig((prev) => {
      const exists = prev.connectedProviderIds.includes(id);
      if (exists && prev.connectedProviderIds.length === 1) {
        return prev;
      }
      return {
        ...prev,
        connectedProviderIds: exists
          ? prev.connectedProviderIds.filter((item) => item !== id)
          : [...prev.connectedProviderIds, id],
      };
    });
  };

  const handleUpdateConfig = (patch: Partial<BotConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  };

  const handleSaveRun = (run: CouncilRunResult) => {
    setHistory((prev) => [run, ...prev.filter((item) => item.id !== run.id)].slice(0, 12));
  };

  const handleClearHistory = () => {
    setHistory([]);
  };

  return (
    <div className="min-h-screen flex bg-[#F4F5F7] text-[#111827]">
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        connectedCount={config.connectedProviderIds.length}
        totalProviders={API_PROVIDERS.length}
        resilienceLevel={report.resilienceLevel}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur-sm border-b border-[#E2E5EA] px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#374151] hover:bg-[#F4F5F7] shrink-0"
              aria-label="Открыть меню"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-[14px] min-w-0 whitespace-nowrap">
              <span className="hidden sm:inline text-[#6B7280]">Студия TG-бота</span>
              <span className="hidden sm:inline text-[#D1D5DB]" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-[#111827] truncate">
                {VIEW_TITLES[activeView]}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveView(activeView === 'builder' ? 'council' : 'builder')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111827] text-white text-[13px] font-semibold hover:bg-[#1F2937] transition-colors whitespace-nowrap shrink-0"
          >
            <Code2 className="h-4 w-4 shrink-0" />
            {activeView === 'builder' ? 'К тесту совета' : 'Собрать код бота'}
          </button>
        </header>

        <main className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-8 py-6 sm:py-8">
          {activeView === 'council' && (
            <ConsensusLab
              history={history}
              onSaveRun={handleSaveRun}
              onClearHistory={handleClearHistory}
              connectedProviderNames={connectedProviderNames}
              geminiConfigured={geminiConfigured}
              botStatus={botStatus}
            />
          )}

          {activeView === 'providers' && (
            <ProvidersDirectory
              connectedIds={config.connectedProviderIds}
              onToggleProvider={handleToggleProvider}
            />
          )}

          {activeView === 'router' && (
            <ModalityRouter
              connectedIds={config.connectedProviderIds}
              onGoToBuilder={() => setActiveView('builder')}
            />
          )}

          {activeView === 'builder' && (
            <BotBuilder
              config={config}
              onUpdateConfig={handleUpdateConfig}
              onToggleProvider={handleToggleProvider}
            />
          )}
        </main>
      </div>
    </div>
  );
}
