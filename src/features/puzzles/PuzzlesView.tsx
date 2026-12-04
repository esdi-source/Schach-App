import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, ExternalLink, Eye, Flame, Lightbulb, PackageOpen, RotateCcw, Upload, X } from 'lucide-react';
import { Board } from '../../components/Board';
import { BoardSkeleton, EmptyState } from '../../components/ui';
import { addPuzzles, clearPuzzles, getPuzzleProgress, getPuzzles, getSetting, recordPuzzleAttempt, setSetting } from '../../lib/storage';
import type { Puzzle, PuzzleAttempt, UciMove } from '../../lib/types';
import { importPuzzleFile } from './importPuzzles';
import { LichessPuzzleSource, pickCandidate, type PuzzleIndex, type ThemeInfo } from './lichessData';
import { isDisplayTheme, themeLabel } from './themes';
import {
  applyResult,
  evaluateMove,
  hintSquare,
  initialPlayer,
  NO_FILTER,
  positionAt,
  solverColor,
  startPosition,
  type PlayedMove,
  type PlayerState,
  type PuzzleFilter,
  type PuzzlePosition,
} from './trainer';
import { useFlow } from '../flow/FlowContext';
import { comboTier } from '../flow/progress';
import { SprintBar, SprintResult, SprintStart, useSprint } from '../flow/Sprint';
import './puzzles.css';

type Status = 'searching' | 'empty' | 'opponent' | 'playing' | 'wrong' | 'solved' | 'revealing' | 'revealed';
type SourceMode = 'lichess' | 'imported';

const OPPONENT_DELAY = 450;
const FIRST_MOVE_DELAY = 600;
const WRONG_SHOW_MS = 750;
const REVEAL_STEP_MS = 700;
/** Flow-Modus: Pause nach einem sauber gelösten Puzzle, bevor das nächste kommt. */
const FLOW_ADVANCE_MS = 1100;
const SPRINT_ADVANCE_MS = 500;

function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* nicht unterstützt */
  }
}

export function PuzzlesView() {
  const source = useRef<LichessPuzzleSource | null>(null);
  source.current ??= new LichessPuzzleSource();

  // undefined = lädt noch, null = keine Lichess-Daten vorhanden
  const [index, setIndex] = useState<PuzzleIndex | null | undefined>(undefined);
  const [imported, setImported] = useState<Puzzle[] | null>(null);
  const [sourceMode, setSourceMode] = useState<SourceMode>('lichess');
  const [progress, setProgress] = useState<Record<string, PuzzleAttempt>>({});
  const [player, setPlayer] = useState<PlayerState>(initialPlayer);
  const [filter, setFilter] = useState<PuzzleFilter>(NO_FILTER);
  const [ready, setReady] = useState(false);

  const [puzzle, setPuzzle] = useState<Puzzle | null>(null);
  const [pos, setPos] = useState<PuzzlePosition | null>(null);
  const [status, setStatus] = useState<Status>('searching');
  const [wrongMove, setWrongMove] = useState<{
    fen: string;
    move: PlayedMove;
  } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [lastDelta, setLastDelta] = useState<number | null>(null);
  const [celebrate, setCelebrate] = useState(0);
  const [showImport, setShowImport] = useState(false);

  const recorded = useRef(false);
  const timers = useRef<number[]>([]);
  const request = useRef(0);

  // Flow-Modus (Zusatzebene; im Standardmodus bleibt alles beim Alten).
  const flow = useFlow();
  const sprint = useSprint((score) => flow.sprintFinished(score));
  const hintUsed = useRef(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<() => Promise<void>>(async () => {});
  const tap = (pattern: number | number[]) => (flow.enabled ? flow.buzz(pattern) : vibrate(pattern));

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };

  useEffect(() => {
    void (async () => {
      const [idx, all, prog, savedPlayer, savedFilter, savedMode] = await Promise.all([
        source.current!.loadIndex(),
        getPuzzles(),
        getPuzzleProgress(),
        getSetting<PlayerState>('puzzle-player', initialPlayer()),
        getSetting<PuzzleFilter>('puzzle-filter', NO_FILTER),
        getSetting<SourceMode>('puzzle-source', 'lichess'),
      ]);
      setIndex(idx);
      setImported(all);
      setProgress(prog);
      setPlayer(savedPlayer);
      setFilter(savedFilter);
      setSourceMode(savedMode);
      setReady(true);
    })();
    return clearTimers;
  }, []);

  /** Tatsächlich genutzte Quelle: Lichess, sofern vorhanden und gewählt, sonst eigene Puzzles. */
  const effectiveSource: SourceMode | null = useMemo(() => {
    const hasLichess = !!index;
    const hasImported = !!imported?.length;
    if (sourceMode === 'imported' && hasImported) return 'imported';
    if (hasLichess) return 'lichess';
    return hasImported ? 'imported' : null;
  }, [index, imported, sourceMode]);

  const availableThemes: ThemeInfo[] = useMemo(() => {
    if (effectiveSource === 'lichess') return index?.themes ?? [];
    const counts = new Map<string, number>();
    for (const p of imported ?? []) for (const t of p.themes) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  }, [effectiveSource, index, imported]);

  const startPuzzle = useCallback((p: Puzzle) => {
    clearTimers();
    recorded.current = false;
    hintUsed.current = false;
    setPuzzle(p);
    setPos({ fen: p.fen, step: 0, lastMove: null });
    setWrongMove(null);
    setHint(null);
    setFailed(false);
    setLastDelta(null);
    setStatus('opponent');
    // Gegnerzug mit kurzer Animation ausführen.
    later(() => {
      setPos(startPosition(p));
      setStatus('playing');
    }, FIRST_MOVE_DELAY);
  }, []);

  const nextPuzzle = useCallback(async () => {
    if (!effectiveSource) return;
    const req = ++request.current;
    clearTimers();
    setStatus('searching');
    const played = new Set(Object.keys(progress));
    if (puzzle) played.add(puzzle.id);
    const opts = { rating: player.rating, played, filter };
    let next: Puzzle | null = null;
    try {
      next =
        effectiveSource === 'lichess'
          ? await source.current!.pick(opts)
          : pickCandidate(
              (imported ?? []).map((p) => ({
                id: p.id,
                rating: p.rating,
                themes: p.themes,
                raw: p,
              })),
              opts,
            );
    } catch {
      next = null;
    }
    if (req !== request.current) return;
    if (next) startPuzzle(next);
    else {
      setPuzzle(null);
      setStatus('empty');
    }
  }, [effectiveSource, progress, puzzle, player.rating, filter, imported, startPuzzle]);

  nextRef.current = nextPuzzle;

  // Schaltet der Nutzer den Flow-Modus mitten im Sprint aus, endet der Sprint ohne Wertung.
  const sprintPhase = sprint.state.phase;
  const resetSprint = sprint.reset;
  useEffect(() => {
    if (!flow.enabled && sprintPhase !== 'idle') resetSprint();
  }, [flow.enabled, sprintPhase, resetSprint]);
  // Nach dem Sprint-Ende laufen keine Rest-Timer des letzten Puzzles mehr.
  useEffect(() => {
    if (sprintPhase === 'over') clearTimers();
  }, [sprintPhase]);

  // Erstes Puzzle starten, sobald alles geladen ist (und nach einem Quellenwechsel).
  const started = useRef<SourceMode | null>(null);
  useEffect(() => {
    if (!ready || !effectiveSource || started.current === effectiveSource) return;
    started.current = effectiveSource;
    void nextPuzzle();
  }, [ready, effectiveSource, nextPuzzle]);

  /** Verbucht das Ergebnis einmal je Puzzle (Rating, Streak, Verlauf, Fortschritt). */
  function finish(solved: boolean) {
    if (!puzzle || recorded.current) return;
    recorded.current = true;
    const next = applyResult(player, puzzle, solved);
    setPlayer(next);
    setLastDelta(next.rating - player.rating);
    void setSetting('puzzle-player', next);
    void recordPuzzleAttempt(puzzle.id, solved).then(async () => setProgress(await getPuzzleProgress()));
  }

  function onMove(move: UciMove): boolean {
    if (!puzzle || !pos || status !== 'playing') return false;
    const r = evaluateMove(puzzle, pos, move);
    if (r.kind === 'illegal') return false;
    setHint(null);

    if (r.kind === 'wrong') {
      // Zug kurz zeigen, rot markieren und zurücknehmen.
      if (flow.enabled) flow.puzzleFailed();
      else vibrate([90, 60, 90]);
      setWrongMove({ fen: r.fen, move: r.move });
      setStatus('wrong');
      setFailed(true);
      finish(false);
      // Im Sprint kostet ein Fehler ein Leben und das nächste Puzzle folgt sofort.
      const livesLeft = sprint.state.phase === 'running' ? sprint.miss() : null;
      later(() => {
        setWrongMove(null);
        if (livesLeft === null) setStatus('playing');
        else if (livesLeft > 0) void nextRef.current();
      }, WRONG_SHOW_MS);
      return true;
    }

    tap(35);
    setPos({ fen: r.fen, step: pos.step + 1, lastMove: r.move });
    const solvedNow = () => {
      setStatus('solved');
      if (!failed) {
        setCelebrate((c) => c + 1);
        if (!flow.enabled) vibrate([40, 50, 120]);
      }
      finish(true);
      if (!flow.enabled) return;
      flow.puzzleSolved({ rating: puzzle.rating, clean: !failed && !hintUsed.current, anchor: boardRef.current });
      if (sprint.state.phase === 'running') {
        sprint.hit();
        later(() => void nextRef.current(), SPRINT_ADVANCE_MS);
      } else if (flow.state.autoNext && !failed) {
        later(() => void nextRef.current(), FLOW_ADVANCE_MS);
      }
    };
    if (!r.reply) {
      solvedNow();
      return true;
    }
    const reply = r.reply;
    setStatus('opponent');
    later(() => {
      setPos(reply);
      if (r.solved) solvedNow();
      else setStatus('playing');
    }, OPPONENT_DELAY);
    return true;
  }

  function showHint() {
    if (!puzzle || !pos || status !== 'playing') return;
    hintUsed.current = true;
    setHint(hintSquare(puzzle, pos.step));
  }

  function revealSolution() {
    if (!puzzle || !pos) return;
    clearTimers();
    finish(false);
    flow.puzzleFailed(true);
    setFailed(true);
    setWrongMove(null);
    setHint(null);
    setStatus('revealing');
    // Ab der aktuellen Stellung der Lösung (bei laufendem Gegnerzug: dessen Ergebnis) weiter animieren.
    const from = Math.max(pos.step, 1);
    setPos(positionAt(puzzle, from));
    for (let i = from + 1; i <= puzzle.moves.length; i++) {
      later(() => setPos(positionAt(puzzle, i)), REVEAL_STEP_MS * (i - from));
    }
    later(() => setStatus('revealed'), REVEAL_STEP_MS * (puzzle.moves.length - from) + 50);
  }

  function startSprint() {
    sprint.start();
    void nextPuzzle();
  }

  function leaveSprint() {
    sprint.reset();
    void nextPuzzle();
  }

  async function updateFilter(next: PuzzleFilter) {
    setFilter(next);
    await setSetting('puzzle-filter', next);
  }

  async function changeSource(mode: SourceMode) {
    setSourceMode(mode);
    await setSetting('puzzle-source', mode);
  }

  async function retryLoad() {
    setIndex(undefined);
    setIndex(await source.current!.loadIndex());
  }

  const stats = useMemo(() => {
    const vals = Object.values(progress);
    return {
      attempted: vals.length,
      solved: vals.filter((v) => v.solved).length,
    };
  }, [progress]);

  // ---------- Darstellung ----------

  if (!ready || index === undefined || imported === null) {
    return (
      <div className="view">
        <BoardSkeleton label="Puzzles werden geladen" />
      </div>
    );
  }

  const settings = (
    <PuzzleSettings
      index={index}
      imported={imported}
      effectiveSource={effectiveSource}
      onSource={changeSource}
      themes={availableThemes}
      filter={filter}
      onFilter={updateFilter}
      player={player}
      stats={stats}
      showImport={showImport}
      setShowImport={setShowImport}
      onImported={async (all) => {
        setImported(all);
        setProgress(await getPuzzleProgress());
        if (!all.length && effectiveSource === 'imported') {
          setPuzzle(null);
          started.current = null;
        }
      }}
    />
  );

  if (!effectiveSource) {
    return (
      <div className="view">
        <EmptyState
          icon={PackageOpen}
          title="Noch keine Puzzles da"
          actions={
            <>
              <button type="button" className="btn" onClick={() => void retryLoad()}>
                <RotateCcw size={18} aria-hidden="true" />
                Erneut prüfen
              </button>
              <button type="button" className="btn primary" onClick={() => setShowImport(true)}>
                <Upload size={18} aria-hidden="true" />
                Puzzles importieren
              </button>
            </>
          }
        >
          <p>Die Lichess-Puzzles werden gerade vorbereitet und stehen hier bald automatisch bereit.</p>
          <p className="muted">Bis dahin kannst du eigene Puzzles (Lichess-CSV oder JSON) importieren.</p>
        </EmptyState>
        {showImport && (
          <PuzzleImport
            count={imported.length}
            onClose={() => setShowImport(false)}
            onImported={async (all) => {
              setImported(all);
              setProgress(await getPuzzleProgress());
              if (all.length) setShowImport(false);
            }}
          />
        )}
      </div>
    );
  }

  const solver = puzzle ? solverColor(puzzle) : 'w';
  const shownFen = wrongMove?.fen ?? pos?.fen ?? '';
  const shownLast = wrongMove?.move ?? pos?.lastMove ?? null;
  const arrows = wrongMove
    ? [
        {
          startSquare: wrongMove.move.from,
          endSquare: wrongMove.move.to,
          color: 'rgba(239,83,80,0.9)',
        },
      ]
    : [];
  const finished = status === 'solved' || status === 'revealed';

  const statusText: Record<Status, string> = {
    searching: 'Suche Puzzle…',
    empty: '',
    opponent: 'Gegner zieht…',
    playing: `${solver === 'w' ? 'Weiß' : 'Schwarz'} am Zug – finde den besten Zug`,
    wrong: 'Falsch – versuch es nochmal',
    solved: failed ? 'Gelöst (mit Fehler)' : 'Richtig gelöst!',
    revealing: 'Lösung wird gezeigt…',
    revealed: 'Lösung angezeigt',
  };

  return (
    <div className="view">
      <div className="puzzle-player">
        <div className="score">
          <span className="score-label">Dein Rating</span>
          <span className="score-value">
            {player.rating}
            {lastDelta !== null && (
              <span key={`${puzzle?.id}-${lastDelta}`} className={`rating-delta ${lastDelta >= 0 ? 'up' : 'down'}`}>
                {lastDelta >= 0 ? `+${lastDelta}` : `−${Math.abs(lastDelta)}`}
              </span>
            )}
          </span>
        </div>
        <div className={`streak${player.streak > 0 ? ' on' : ''}`} title="Serie richtig gelöster Puzzles">
          <Flame size={18} aria-hidden="true" />
          <span className="score-value small">{player.streak}</span>
          <span className="sr-only">in Folge gelöst</span>
        </div>
      </div>

      {status === 'empty' || !puzzle ? (
        status === 'empty' ? (
          <EmptyState
            icon={PackageOpen}
            title="Kein neues Puzzle gefunden"
            actions={
              <>
                {(filter.themes.length > 0 || filter.mateOnly) && (
                  <button type="button" className="btn" onClick={() => void updateFilter(NO_FILTER)}>
                    Filter zurücksetzen
                  </button>
                )}
                <button type="button" className="btn primary" onClick={() => void nextPuzzle()}>
                  <RotateCcw size={18} aria-hidden="true" />
                  Erneut suchen
                </button>
              </>
            }
          >
            {(filter.themes.length > 0 || filter.mateOnly) && <p>Der Filter ist vermutlich zu eng. Setze ihn zurück oder wähle weitere Themen.</p>}
          </EmptyState>
        ) : (
          <BoardSkeleton label="Suche Puzzle" />
        )
      ) : (
        <>
          {flow.enabled && sprint.state.phase === 'idle' && <SprintStart best={flow.state.bestSprint} onStart={startSprint} />}
          {sprint.state.phase === 'running' && <SprintBar sprint={sprint.state} />}
          {sprint.state.phase === 'over' ? (
            <SprintResult sprint={sprint.state} best={flow.state.bestSprint} onAgain={startSprint} onBack={leaveSprint} />
          ) : (
            <div key={flow.enabled ? puzzle.id : 'static'} className="puzzle-stage">
              <div className="info-row">
                <span className="chip" title="Schwierigkeit des Puzzles">
                  Puzzle <span className="num">{puzzle.rating}</span>
                </span>
                <span className={`status status-${status === 'revealed' ? 'wrong' : status}`} role="status">
                  {status === 'solved' && <Check size={16} strokeWidth={2.5} aria-hidden="true" />}
                  {status === 'wrong' && <X size={16} strokeWidth={2.5} aria-hidden="true" />}
                  {statusText[status]}
                </span>
              </div>
              <div
                ref={boardRef}
                data-tier={flow.enabled ? comboTier(flow.state.combo) : undefined}
                className={`puzzle-board-wrap feedback${status === 'wrong' ? ' shake is-wrong' : ''}${status === 'solved' && !failed ? ' is-solved' : ''}`}
              >
                <Board
                  id="puzzle-board"
                  fen={shownFen}
                  orientation={solver === 'w' ? 'white' : 'black'}
                  movable={status === 'playing' ? solver : 'none'}
                  onMove={onMove}
                  lastMove={shownLast}
                  hintSquare={hint}
                  arrows={arrows}
                />
                {status === 'solved' && !failed && (
                  <div key={celebrate} className="puzzle-success" aria-hidden="true">
                    <span>
                      <Check size={40} strokeWidth={2.75} />
                    </span>
                  </div>
                )}
              </div>
              <div className="controls">
                {!finished && sprint.state.phase !== 'running' && (
                  <>
                    <button type="button" className="btn" onClick={showHint} disabled={status !== 'playing' || !!hint}>
                      <Lightbulb size={18} aria-hidden="true" />
                      Tipp
                    </button>
                    <button type="button" className="btn" onClick={revealSolution} disabled={status === 'revealing' || status === 'searching'}>
                      <Eye size={18} aria-hidden="true" />
                      Lösung zeigen
                    </button>
                  </>
                )}
                <button type="button" className={`btn${finished ? ' primary' : ''}`} onClick={() => void nextPuzzle()} disabled={status === 'searching'}>
                  {sprint.state.phase === 'running' ? 'Überspringen' : 'Nächstes Puzzle'}
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              </div>
              <div className="themes">
                {puzzle.themes.filter(isDisplayTheme).map((t) => (
                  <span key={t} className="chip small">
                    {themeLabel(t)}
                  </span>
                ))}
              </div>
              <a className="lichess-link" href={`https://lichess.org/training/${encodeURIComponent(puzzle.id)}`} target="_blank" rel="noopener noreferrer">
                Auf Lichess ansehen
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            </div>
          )}
        </>
      )}
      {settings}
    </div>
  );
}

// ---------- Einstellungen & Statistik ----------

interface SettingsProps {
  index: PuzzleIndex | null;
  imported: Puzzle[];
  effectiveSource: SourceMode | null;
  onSource: (m: SourceMode) => void;
  themes: ThemeInfo[];
  filter: PuzzleFilter;
  onFilter: (f: PuzzleFilter) => void;
  player: PlayerState;
  stats: { attempted: number; solved: number };
  showImport: boolean;
  setShowImport: (v: boolean) => void;
  onImported: (all: Puzzle[]) => void;
}

function PuzzleSettings(props: SettingsProps) {
  const { index, imported, effectiveSource, onSource, themes, filter, onFilter, player, stats, showImport, setShowImport, onImported } = props;
  const [allThemes, setAllThemes] = useState(false);
  const shownThemes = allThemes ? themes : themes.slice(0, 16);
  const filterActive = filter.themes.length > 0 || filter.mateOnly;

  function toggleTheme(name: string) {
    const has = filter.themes.includes(name);
    onFilter({
      ...filter,
      themes: has ? filter.themes.filter((t) => t !== name) : [...filter.themes, name],
    });
  }

  const recent = player.history.slice(-10).reverse();

  return (
    <>
      <details className="card">
        <summary>
          <span>Filter</span>
          {filterActive && (
            <span className="summary-meta">
              {[filter.mateOnly ? 'nur Matt' : '', filter.themes.length ? `${filter.themes.length} ${filter.themes.length === 1 ? 'Thema' : 'Themen'}` : '']
                .filter(Boolean)
                .join(', ')}
            </span>
          )}
        </summary>
        <label className="toggle">
          <input type="checkbox" checked={filter.mateOnly} onChange={(e) => onFilter({ ...filter, mateOnly: e.target.checked })} />
          Nur Matt-Aufgaben
        </label>
        {themes.length > 0 && (
          <>
            <p className="muted puzzle-filter-note">Themen (mindestens eines muss passen):</p>
            <div className="theme-picker">
              {shownThemes.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  className={`chip theme-option${filter.themes.includes(t.name) ? ' selected' : ''}`}
                  aria-pressed={filter.themes.includes(t.name)}
                  onClick={() => toggleTheme(t.name)}
                >
                  {themeLabel(t.name)}
                </button>
              ))}
            </div>
            <div className="controls">
              {themes.length > 16 && (
                <button type="button" className="btn small" onClick={() => setAllThemes((v) => !v)}>
                  {allThemes ? 'Weniger Themen' : `Alle ${themes.length} Themen`}
                </button>
              )}
              {filterActive && (
                <button type="button" className="btn small" onClick={() => onFilter({ themes: [], mateOnly: false })}>
                  Filter zurücksetzen
                </button>
              )}
            </div>
          </>
        )}
        <p className="muted puzzle-filter-note">Der Filter gilt ab dem nächsten Puzzle.</p>
      </details>

      <details className="card">
        <summary>
          <span>Statistik</span>
          <span className="summary-meta num">
            {stats.solved} von {stats.attempted} gelöst
          </span>
        </summary>
        <div className="puzzle-stats">
          <div>
            <strong>{player.rating}</strong>
            <span className="muted">Rating</span>
          </div>
          <div>
            <strong>{stats.attempted ? Math.round((stats.solved / stats.attempted) * 100) : 0}%</strong>
            <span className="muted">Quote</span>
          </div>
          <div>
            <strong>{player.streak}</strong>
            <span className="muted">Serie</span>
          </div>
          <div>
            <strong>{player.bestStreak}</strong>
            <span className="muted">Beste Serie</span>
          </div>
        </div>
        <RatingChart history={player.history} />
        {recent.length > 0 ? (
          <ul className="puzzle-history">
            {recent.map((h) => {
              const d = h.ratingAfter - h.ratingBefore;
              return (
                <li key={`${h.id}-${h.at}`}>
                  <span className={h.solved ? 'ok' : 'fail'}>
                    {h.solved ? <Check size={16} strokeWidth={2.5} aria-label="gelöst" /> : <X size={16} strokeWidth={2.5} aria-label="nicht gelöst" />}
                  </span>
                  <a href={`https://lichess.org/training/${encodeURIComponent(h.id)}`} target="_blank" rel="noopener noreferrer">
                    #{h.id}
                  </a>
                  <span className="muted">{h.puzzleRating}</span>
                  <span className={`rating-delta ${d >= 0 ? 'up' : 'down'}`}>{d >= 0 ? `+${d}` : `−${Math.abs(d)}`}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">Noch keine Puzzles gespielt.</p>
        )}
      </details>

      <details className="card" open={showImport || undefined}>
        <summary>
          <span>Einstellungen</span>
        </summary>
        {index && imported.length > 0 && (
          <div className="segmented" role="group" aria-label="Puzzle-Quelle">
            <button type="button" className={effectiveSource === 'lichess' ? 'active' : ''} onClick={() => onSource('lichess')}>
              Lichess-Puzzles
            </button>
            <button type="button" className={effectiveSource === 'imported' ? 'active' : ''} onClick={() => onSource('imported')}>
              Eigene Puzzles
            </button>
          </div>
        )}
        <p className="muted puzzle-filter-note">
          {index
            ? `Lichess-Datenbank: ${index.total ? `${index.total.toLocaleString('de-DE')} Puzzles` : `${index.buckets.length} Wertungsstufen`}. `
            : 'Lichess-Puzzles sind noch nicht verfügbar. '}
          {imported.length ? `${imported.length.toLocaleString('de-DE')} eigene Puzzles importiert.` : ''}
        </p>
        {showImport ? (
          <PuzzleImport count={imported.length} onClose={() => setShowImport(false)} onImported={onImported} />
        ) : (
          <div className="controls">
            <button type="button" className="btn" onClick={() => setShowImport(true)}>
              <Upload size={18} aria-hidden="true" />
              Eigene Puzzles importieren (CSV/JSON)
            </button>
          </div>
        )}
      </details>
    </>
  );
}

function RatingChart({ history }: { history: PlayerState['history'] }) {
  const points = history.slice(-100);
  if (points.length < 2) return null;
  const values = [points[0].ratingBefore, ...points.map((h) => h.ratingAfter)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(max - min, 1);
  const w = 300;
  const h = 70;
  const coords = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 4 - ((v - min) / span) * (h - 8)).toFixed(1)}`);
  return (
    <figure className="rating-chart">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`Ratingverlauf von ${values[0]} bis ${values[values.length - 1]}`}>
        <polyline points={coords.join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.75" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <figcaption className="muted">
        Letzte {points.length} Puzzles, Rating zwischen <span className="num">{min}</span> und <span className="num">{max}</span>
      </figcaption>
    </figure>
  );
}

function PuzzleImport({ count, onImported, onClose }: { count: number; onImported: (all: Puzzle[]) => void; onClose?: () => void }) {
  const [limit, setLimit] = useState('20000');
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setBusy(true);
    setMessage('Lese Datei…');
    try {
      const res = await importPuzzleFile(file, {
        limit: Number(limit) || undefined,
        minRating: min ? Number(min) : undefined,
        maxRating: max ? Number(max) : undefined,
        onProgress: (n, lines) => setMessage(`${n.toLocaleString('de-DE')} Puzzles gefunden (${lines.toLocaleString('de-DE')} Zeilen gelesen)…`),
      });
      const total = await addPuzzles(res.puzzles);
      setMessage(
        `${res.puzzles.length.toLocaleString('de-DE')} Puzzles importiert` +
          (res.skipped ? `, ${res.skipped.toLocaleString('de-DE')} ungültige übersprungen` : '') +
          `. Insgesamt ${total.toLocaleString('de-DE')}.`,
      );
      onImported(await getPuzzles());
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <div className="card">
      <h2>Puzzles importieren</h2>
      <p className="muted">
        Die App enthält keine eigenen Puzzles. Importiere eine CSV im Format der Lichess-Puzzle-Datenbank (database.lichess.org, Datei vorher entpacken) oder
        eine JSON-Liste mit Objekten <code>{'{id, fen, moves, rating, themes, popularity}'}</code>.
      </p>
      <div className="form-grid">
        <label>
          Max. Anzahl
          <input inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} />
        </label>
        <label>
          Wertung min.
          <input inputMode="numeric" placeholder="beliebig" value={min} onChange={(e) => setMin(e.target.value)} />
        </label>
        <label>
          Wertung max.
          <input inputMode="numeric" placeholder="beliebig" value={max} onChange={(e) => setMax(e.target.value)} />
        </label>
      </div>
      <div className="controls">
        <label className={`btn primary${busy ? ' disabled' : ''}`}>
          <Upload size={18} aria-hidden="true" />
          Datei wählen
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.json,text/csv,application/json"
            hidden
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
            }}
          />
        </label>
        {count > 0 && (
          <button
            type="button"
            className="btn danger"
            disabled={busy}
            onClick={async () => {
              if (!confirm('Alle gespeicherten Puzzles und den Fortschritt löschen?')) return;
              await clearPuzzles();
              setMessage('Alle Puzzles gelöscht.');
              onImported([]);
            }}
          >
            Alle löschen
          </button>
        )}
        {onClose && (
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Schließen
          </button>
        )}
      </div>
      {message && <p className="muted">{message}</p>}
    </div>
  );
}
