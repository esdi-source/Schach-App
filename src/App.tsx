import { useCallback, useState } from 'react';
import { ChartSpline, ChessKnight, Puzzle, type LucideIcon } from 'lucide-react';
import { PuzzlesView } from './features/puzzles/PuzzlesView';
import { GamesView } from './features/games/GamesView';
import { AnalysisView } from './features/analysis/AnalysisView';
import { FlowProvider } from './features/flow/FlowContext';
import { FlowHeader } from './features/flow/FlowChrome';

type Tab = 'puzzles' | 'games' | 'analysis';

const TAB_KEY = 'schach-pwa:tab';

const ICONS: Record<Tab, LucideIcon> = {
  puzzles: Puzzle,
  games: ChessKnight,
  analysis: ChartSpline,
};

const LABELS: Record<Tab, string> = {
  puzzles: 'Puzzles',
  games: 'Partien',
  analysis: 'Analyse',
};

function initialTab(): Tab {
  const t = localStorage.getItem(TAB_KEY);
  return t === 'games' || t === 'analysis' || t === 'puzzles' ? t : 'puzzles';
}

export default function App() {
  const [tab, setTabState] = useState<Tab>(initialTab);
  const [analysisPgn, setAnalysisPgn] = useState<string | null>(null);

  const setTab = useCallback((t: Tab) => {
    setTabState(t);
    localStorage.setItem(TAB_KEY, t);
    window.scrollTo({ top: 0 });
  }, []);

  const openInAnalysis = useCallback(
    (pgn: string) => {
      setAnalysisPgn(pgn);
      setTab('analysis');
    },
    [setTab],
  );
  const seedConsumed = useCallback(() => setAnalysisPgn(null), []);

  return (
    <FlowProvider>
      <div className="app">
        <header className="app-header">
          <div className="app-header-inner">
            <h1>{LABELS[tab]}</h1>
            <FlowHeader />
          </div>
        </header>
        <main className="app-main">
          {/* Nur der aktive Tab ist gemountet, damit sich Engine-Anfragen nicht überschneiden. */}
          <div key={tab} className="tab-pane">
            {tab === 'puzzles' && <PuzzlesView />}
            {tab === 'games' && <GamesView onAnalyse={openInAnalysis} />}
            {tab === 'analysis' && <AnalysisView seedPgn={analysisPgn} onSeedConsumed={seedConsumed} />}
          </div>
        </main>
        <nav className="bottom-nav" aria-label="Hauptnavigation">
          {(Object.keys(LABELS) as Tab[]).map((t) => {
            const Icon = ICONS[t];
            return (
              <button key={t} type="button" className={t === tab ? 'active' : ''} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>
                <Icon size={22} strokeWidth={t === tab ? 2.1 : 1.7} aria-hidden="true" />
                <span>{LABELS[t]}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </FlowProvider>
  );
}
