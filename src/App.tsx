import { useCallback, useState, type ReactNode } from 'react';
import { PuzzlesView } from './features/puzzles/PuzzlesView';
import { GamesView } from './features/games/GamesView';
import { AnalysisView } from './features/analysis/AnalysisView';

type Tab = 'puzzles' | 'games' | 'analysis';

const TAB_KEY = 'schach-pwa:tab';

const ICONS: Record<Tab, ReactNode> = {
  puzzles: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 3a2 2 0 0 1 4 0v1h4a1 1 0 0 1 1 1v4h-1a2 2 0 1 0 0 4h1v4a1 1 0 0 1-1 1h-4v-1a2 2 0 1 0-4 0v1H6a1 1 0 0 1-1-1v-4h1a2 2 0 1 0 0-4H5V5a1 1 0 0 1 1-1h4z" />
    </svg>
  ),
  games: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 20h8v-2l-1-1v-4h1l-1-3 2-3-2-3h-1V3h-4v1H9L7 7l2 3-1 3h1v4l-1 1z" />
      <rect x="6" y="20" width="12" height="2" rx="1" />
    </svg>
  ),
  analysis: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 19V5h2v12h14v2zm4-4 3.5-4.5 3 2.5L19 7l1.5 1.3-6 7.2-3-2.5L9.6 16z" />
    </svg>
  ),
};

const LABELS: Record<Tab, string> = { puzzles: 'Puzzles', games: 'Partien', analysis: 'Analyse' };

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
    <div className="app">
      <header className="app-header">
        <h1>{LABELS[tab]}</h1>
      </header>
      <main className="app-main">
        {/* Nur der aktive Tab ist gemountet, damit sich Engine-Anfragen nicht überschneiden. */}
        {tab === 'puzzles' && <PuzzlesView />}
        {tab === 'games' && <GamesView onAnalyse={openInAnalysis} />}
        {tab === 'analysis' && <AnalysisView seedPgn={analysisPgn} onSeedConsumed={seedConsumed} />}
      </main>
      <nav className="bottom-nav" aria-label="Hauptnavigation">
        {(Object.keys(LABELS) as Tab[]).map((t) => (
          <button key={t} type="button" className={t === tab ? 'active' : ''} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}>
            {ICONS[t]}
            <span>{LABELS[t]}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
