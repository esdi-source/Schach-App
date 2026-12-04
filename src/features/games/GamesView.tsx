import { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ArrowUpDown, ChartSpline, Cpu, Flag, Plus, Save, Trash2, Undo2, Users } from 'lucide-react';
import { Board } from '../../components/Board';
import { ErrorNote, Spinner } from '../../components/ui';
import { analyse, EngineCancelled, newGame as engineNewGame } from '../../lib/engine';
import { gameResultCode, gameResultText, parseUci, tryMove } from '../../lib/chess';
import { claimOnce, useFlow } from '../flow/FlowContext';
import type { GameResult } from '../flow/progress';
import { deleteGame, getCurrentGame, getGames, saveGame, setCurrentGame } from '../../lib/storage';
import type { SavedGame, Side, UciMove } from '../../lib/types';
import { ChesscomView } from './ChesscomView';

/** Spielstärke 1–8 → Suchtiefe und Stockfish-Skill-Level. */
const LEVELS = [
  { depth: 1, skill: 0 },
  { depth: 2, skill: 3 },
  { depth: 4, skill: 6 },
  { depth: 6, skill: 9 },
  { depth: 8, skill: 12 },
  { depth: 10, skill: 15 },
  { depth: 12, skill: 18 },
  { depth: 15, skill: 20 },
];

interface GameSetup {
  mode: 'engine' | 'local';
  playerColor: Side;
  level: number; // 1..8
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildPgn(chess: Chess, setup: GameSetup, startedAt: number, result?: string): string {
  const date = new Date(startedAt);
  const d = `${date.getFullYear()}.${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}`;
  const engineName = `Stockfish (Stufe ${setup.level})`;
  chess.setHeader('Event', setup.mode === 'engine' ? 'Partie gegen Stockfish' : 'Partie zu zweit');
  chess.setHeader('Date', d);
  chess.setHeader('White', setup.mode === 'engine' ? (setup.playerColor === 'w' ? 'Ich' : engineName) : 'Weiß');
  chess.setHeader('Black', setup.mode === 'engine' ? (setup.playerColor === 'b' ? 'Ich' : engineName) : 'Schwarz');
  chess.setHeader('Result', result ?? gameResultCode(chess));
  return chess.pgn();
}

type Section = 'play' | 'chesscom';
const SECTION_KEY = 'schach-pwa:games-section';

export function GamesView({ onAnalyse }: { onAnalyse: (pgn: string) => void }) {
  const [section, setSectionState] = useState<Section>(() => (localStorage.getItem(SECTION_KEY) === 'chesscom' ? 'chesscom' : 'play'));
  const setSection = (s: Section) => {
    setSectionState(s);
    localStorage.setItem(SECTION_KEY, s);
  };
  return (
    <div className="view">
      <div className="segmented section-switch" role="tablist" aria-label="Bereich">
        <button type="button" role="tab" aria-selected={section === 'play'} className={section === 'play' ? 'active' : ''} onClick={() => setSection('play')}>
          Spielen
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'chesscom'}
          className={section === 'chesscom' ? 'active' : ''}
          onClick={() => setSection('chesscom')}
        >
          Chess.com
        </button>
      </div>
      {/* Nur der aktive Bereich ist gemountet (keine Engine-Anfragen im Hintergrund). */}
      {section === 'play' ? <PlayView onAnalyse={onAnalyse} /> : <ChesscomView onAnalyse={onAnalyse} />}
    </div>
  );
}

/** Imports (Chess.com/PGN) haben ihren eigenen Bereich. */
async function getPlayedGames(): Promise<SavedGame[]> {
  return (await getGames()).filter((g) => g.mode !== 'import');
}

function PlayView({ onAnalyse }: { onAnalyse: (pgn: string) => void }) {
  const [setup, setSetup] = useState<GameSetup>({
    mode: 'engine',
    playerColor: 'w',
    level: 3,
  });
  const [active, setActive] = useState<{
    id: string;
    setup: GameSetup;
    startedAt: number;
  } | null>(null);
  const [chess, setChess] = useState(() => new Chess());
  const [version, setVersion] = useState(0); // erzwingt Re-Render nach Zügen
  const [thinking, setThinking] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [games, setGames] = useState<SavedGame[]>([]);
  const engineToken = useRef(0);

  const fen = chess.fen();
  const history = useMemo(() => chess.history({ verbose: true }), [chess, version]);
  const last = history.at(-1);
  const over = chess.isGameOver();
  const resultText = gameResultText(chess);

  // Flow-Modus: Belohnung, sobald eine Partie regulär zu Ende geht (Aufgeben zählt nicht).
  const flow = useFlow();
  useEffect(() => {
    if (!over || !active || !flow.enabled) return;
    if (!claimOnce(`game:${active.id}`)) return;
    let result: GameResult = 'casual';
    if (active.setup.mode === 'engine') {
      result = chess.isCheckmate() ? (chess.turn() === active.setup.playerColor ? 'loss' : 'win') : 'draw';
    }
    flow.gameFinished(result, active.setup.level);
  }, [over, active, flow.enabled]);

  // Gespeicherte Partien und laufende Partie laden.
  useEffect(() => {
    void (async () => {
      setGames(await getPlayedGames());
      const current = await getCurrentGame();
      if (current) {
        const c = new Chess();
        try {
          c.loadPgn(current.pgn);
        } catch {
          return;
        }
        const s: GameSetup = {
          mode: current.mode === 'local' ? 'local' : 'engine',
          playerColor: current.playerColor ?? 'w',
          level: current.engineLevel ?? 3,
        };
        setSetup(s);
        setChess(c);
        setActive({ id: current.id, setup: s, startedAt: current.createdAt });
        setVersion((v) => v + 1);
      }
    })();
    // Beim Verlassen laufende Engine-Antworten verwerfen.
    return () => {
      engineToken.current++;
    };
  }, []);

  async function persist(c: Chess, a: NonNullable<typeof active>) {
    const pgn = buildPgn(c, a.setup, a.startedAt);
    const game: SavedGame = {
      id: a.id,
      pgn,
      result: gameResultCode(c),
      mode: a.setup.mode,
      playerColor: a.setup.mode === 'engine' ? a.setup.playerColor : undefined,
      engineLevel: a.setup.mode === 'engine' ? a.setup.level : undefined,
      createdAt: a.startedAt,
      updatedAt: Date.now(),
    };
    if (c.isGameOver()) {
      await saveGame(game);
      await setCurrentGame(null);
      setGames(await getPlayedGames());
    } else {
      await setCurrentGame(game);
    }
  }

  function afterMove() {
    setVersion((v) => v + 1);
    if (active) void persist(chess, active);
  }

  const engineSide: Side | null = active && active.setup.mode === 'engine' ? (active.setup.playerColor === 'w' ? 'b' : 'w') : null;
  const engineTurn = !!engineSide && chess.turn() === engineSide && !over;

  // Engine-Zug
  useEffect(() => {
    if (!active || !engineTurn) return;
    const token = ++engineToken.current;
    const lvl = LEVELS[active.setup.level - 1] ?? LEVELS[2];
    setThinking(true);
    setEngineError(null);
    const started = Date.now();
    analyse(fen, lvl.depth, { skillLevel: lvl.skill })
      .then(async (res) => {
        // kurze Mindestbedenkzeit, damit der Zug sichtbar wird
        const wait = Math.max(0, 350 - (Date.now() - started));
        if (wait) await new Promise((r) => setTimeout(r, wait));
        if (token !== engineToken.current || !res.bestMove) return;
        if (tryMove(chess, parseUci(res.bestMove))) afterMove();
      })
      .catch((e) => {
        if (!(e instanceof EngineCancelled) && token === engineToken.current) setEngineError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (token === engineToken.current) setThinking(false);
      });
  }, [fen, engineTurn, active]);

  function onMove(m: UciMove): boolean {
    if (!active || over || engineTurn) return false;
    if (!tryMove(chess, m)) return false;
    afterMove();
    return true;
  }

  function start() {
    engineToken.current++;
    engineNewGame();
    const c = new Chess();
    const a = { id: newId(), setup, startedAt: Date.now() };
    setChess(c);
    setActive(a);
    setFlipped(false);
    setVersion((v) => v + 1);
    void persist(c, a);
  }

  function undo() {
    if (!active) return;
    engineToken.current++;
    setThinking(false);
    if (active.setup.mode === 'engine') {
      // bis der Spieler wieder am Zug ist
      chess.undo();
      if (chess.turn() !== active.setup.playerColor) chess.undo();
    } else {
      chess.undo();
    }
    afterMove();
  }

  async function resign() {
    if (!active) return;
    if (!confirm('Partie aufgeben?')) return;
    engineToken.current++;
    const loser = active.setup.mode === 'engine' ? active.setup.playerColor : chess.turn();
    const result = loser === 'w' ? '0-1' : '1-0';
    chess.setHeader('Termination', `${loser === 'w' ? 'Weiß' : 'Schwarz'} gibt auf`);
    await saveGame({
      id: active.id,
      pgn: buildPgn(chess, active.setup, active.startedAt, result),
      result,
      mode: active.setup.mode,
      playerColor: active.setup.mode === 'engine' ? active.setup.playerColor : undefined,
      engineLevel: active.setup.mode === 'engine' ? active.setup.level : undefined,
      createdAt: active.startedAt,
      updatedAt: Date.now(),
    });
    await setCurrentGame(null);
    setGames(await getPlayedGames());
    setActive(null);
  }

  async function saveCurrent() {
    if (!active) return;
    await saveGame({
      id: active.id,
      pgn: buildPgn(chess, active.setup, active.startedAt),
      result: gameResultCode(chess),
      mode: active.setup.mode,
      playerColor: active.setup.mode === 'engine' ? active.setup.playerColor : undefined,
      engineLevel: active.setup.mode === 'engine' ? active.setup.level : undefined,
      createdAt: active.startedAt,
      updatedAt: Date.now(),
    });
    setGames(await getPlayedGames());
  }

  const baseOrientation = active?.setup.mode === 'engine' && active.setup.playerColor === 'b' ? 'black' : 'white';
  const orientation = flipped ? (baseOrientation === 'white' ? 'black' : 'white') : baseOrientation;
  const movable: Side | 'both' | 'none' = !active || over ? 'none' : active.setup.mode === 'local' ? 'both' : engineTurn ? 'none' : active.setup.playerColor;

  const movePairs = useMemo(() => {
    const pairs: { no: number; w?: string; b?: string }[] = [];
    history.forEach((m, i) => {
      const no = Math.floor(i / 2) + 1;
      if (i % 2 === 0) pairs.push({ no, w: m.san });
      else pairs[pairs.length - 1].b = m.san;
    });
    return pairs;
  }, [history]);

  return (
    <>
      {!active ? (
        <div className="card setup">
          <h2>Neue Partie</h2>
          <div className="mode-picker" role="radiogroup" aria-label="Modus">
            <button
              type="button"
              role="radio"
              aria-checked={setup.mode === 'engine'}
              className={`mode-option${setup.mode === 'engine' ? ' active' : ''}`}
              onClick={() => setSetup({ ...setup, mode: 'engine' })}
            >
              <Cpu size={22} strokeWidth={1.6} aria-hidden="true" />
              <span>Gegen Stockfish</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={setup.mode === 'local'}
              className={`mode-option${setup.mode === 'local' ? ' active' : ''}`}
              onClick={() => setSetup({ ...setup, mode: 'local' })}
            >
              <Users size={22} strokeWidth={1.6} aria-hidden="true" />
              <span>Zu zweit</span>
            </button>
          </div>
          {setup.mode === 'engine' && (
            <>
              <div className="field">
                <span className="field-label">Deine Farbe</span>
                <div className="segmented" role="radiogroup" aria-label="Farbe">
                  <button type="button" className={setup.playerColor === 'w' ? 'active' : ''} onClick={() => setSetup({ ...setup, playerColor: 'w' })}>
                    <span className="side-swatch white" aria-hidden="true" />
                    Weiß
                  </button>
                  <button type="button" className={setup.playerColor === 'b' ? 'active' : ''} onClick={() => setSetup({ ...setup, playerColor: 'b' })}>
                    <span className="side-swatch black" aria-hidden="true" />
                    Schwarz
                  </button>
                </div>
              </div>
              <label className="slider field">
                <span className="field-row">
                  <span className="field-label">Spielstärke</span>
                  <span className="num">
                    Stufe {setup.level} von {LEVELS.length}
                  </span>
                </span>
                <input
                  type="range"
                  min={1}
                  max={LEVELS.length}
                  value={setup.level}
                  style={
                    {
                      '--fill': `${((setup.level - 1) / (LEVELS.length - 1)) * 100}%`,
                    } as React.CSSProperties
                  }
                  onChange={(e) => setSetup({ ...setup, level: Number(e.target.value) })}
                />
              </label>
            </>
          )}
          <button type="button" className="btn primary block" onClick={start}>
            Partie starten
          </button>
        </div>
      ) : (
        <>
          <div className="info-row">
            <span className="chip">
              {active.setup.mode === 'engine' ? (
                <>
                  <Cpu size={14} aria-hidden="true" /> Stockfish, Stufe <span className="num">{active.setup.level}</span>
                </>
              ) : (
                <>
                  <Users size={14} aria-hidden="true" /> Zu zweit
                </>
              )}
            </span>
            <span className={`status${resultText ? ' status-result' : ''}${!resultText && chess.isCheck() ? ' status-check' : ''}`} role="status">
              {thinking && !resultText && <Spinner size={14} />}
              {resultText ?? (thinking ? 'Stockfish denkt…' : `${chess.turn() === 'w' ? 'Weiß' : 'Schwarz'} am Zug${chess.isCheck() ? ' – Schach!' : ''}`)}
            </span>
          </div>
          <Board
            id="game-board"
            fen={fen}
            orientation={orientation}
            movable={movable}
            onMove={onMove}
            lastMove={last ? { from: last.from, to: last.to } : null}
          />
          {engineError && <ErrorNote>{engineError}</ErrorNote>}
          <div className="toolbar">
            <button type="button" className="tool" onClick={undo} disabled={history.length === 0}>
              <Undo2 size={20} aria-hidden="true" />
              <span>Zurück</span>
            </button>
            <button type="button" className="tool" onClick={() => setFlipped((f) => !f)}>
              <ArrowUpDown size={20} aria-hidden="true" />
              <span>Drehen</span>
            </button>
            {!over && (
              <button type="button" className="tool" onClick={resign}>
                <Flag size={20} aria-hidden="true" />
                <span>Aufgeben</span>
              </button>
            )}
            <button type="button" className="tool" onClick={() => onAnalyse(buildPgn(chess, active.setup, active.startedAt))}>
              <ChartSpline size={20} aria-hidden="true" />
              <span>Analysieren</span>
            </button>
          </div>
          <div className="controls">
            <button type="button" className="btn" onClick={saveCurrent}>
              <Save size={18} aria-hidden="true" />
              Speichern
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={async () => {
                engineToken.current++;
                await setCurrentGame(null);
                setActive(null);
              }}
            >
              <Plus size={18} aria-hidden="true" />
              Neue Partie
            </button>
          </div>
          {movePairs.length > 0 && (
            <ol className="move-list">
              {movePairs.map((p) => (
                <li key={p.no}>
                  <span className="move-no">{p.no}.</span>
                  <span>{p.w}</span>
                  <span>{p.b ?? ''}</span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      {games.length > 0 && (
        <div className="card">
          <h2>Gespeicherte Partien</h2>
          <ul className="game-list">
            {games.map((g) => (
              <SavedGameRow
                key={g.id}
                game={g}
                onAnalyse={() => onAnalyse(g.pgn)}
                onDelete={async () => {
                  if (!confirm('Partie löschen?')) return;
                  await deleteGame(g.id);
                  setGames(await getPlayedGames());
                }}
              />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function SavedGameRow({ game, onAnalyse, onDelete }: { game: SavedGame; onAnalyse: () => void; onDelete: () => void }) {
  const info = useMemo(() => {
    const c = new Chess();
    try {
      c.loadPgn(game.pgn);
    } catch {
      return { white: '?', black: '?', moves: 0 };
    }
    const h = c.getHeaders();
    return {
      white: h.White ?? 'Weiß',
      black: h.Black ?? 'Schwarz',
      moves: Math.ceil(c.history().length / 2),
    };
  }, [game.pgn]);
  return (
    <li>
      <div className="game-meta">
        <strong>
          {info.white} – {info.black}
        </strong>
        <span className="game-sub muted">
          <span className="num">{game.result}</span>
          <span className="num">{info.moves} Züge</span>
          <span className="num">{new Date(game.updatedAt).toLocaleDateString('de-DE')}</span>
        </span>
      </div>
      <div className="row-actions">
        <button type="button" className="btn small" onClick={onAnalyse}>
          <ChartSpline size={16} aria-hidden="true" />
          Analyse
        </button>
        <button type="button" className="btn small icon danger" onClick={onDelete} aria-label="Partie löschen">
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}
