import { useEffect, useMemo, useState } from 'react';
import { Chess, validateFen } from 'chess.js';
import { Board } from '../../components/Board';
import { analyse, EngineCancelled, stopAnalysis } from '../../lib/engine';
import { formatLine, formatScore, gameResultText, parseUci, START_FEN, scoreToWhiteShare, toUci, tryMove, uciLineToSan } from '../../lib/chess';
import { getSetting, setSetting } from '../../lib/storage';
import type { EngineResult, UciMove } from '../../lib/types';

interface Line {
  startFen: string;
  /** Züge in UCI ab startFen. */
  moves: string[];
}

interface Ply {
  fen: string;
  san: string;
  from: string;
  to: string;
}

const DEPTHS = [10, 14, 18, 22];

function replay(line: Line): Ply[] {
  const chess = new Chess(line.startFen);
  const plies: Ply[] = [];
  for (const uci of line.moves) {
    const mv = tryMove(chess, parseUci(uci));
    if (!mv) break;
    plies.push({ fen: chess.fen(), san: mv.san, from: mv.from, to: mv.to });
  }
  return plies;
}

function lineFromPgn(pgn: string): Line {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const verbose = chess.history({ verbose: true });
  const startFen = verbose[0]?.before ?? chess.fen();
  return { startFen, moves: verbose.map((m) => toUci(m)) };
}

export function AnalysisView({ seedPgn, onSeedConsumed }: { seedPgn: string | null; onSeedConsumed: () => void }) {
  const [line, setLine] = useState<Line>({ startFen: START_FEN, moves: [] });
  const [cursor, setCursor] = useState(0); // Anzahl gespielter Halbzüge
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [engineOn, setEngineOn] = useState(true);
  const [depth, setDepth] = useState(14);
  const [result, setResult] = useState<{ fen: string; r: EngineResult; done: boolean } | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [loadOpen, setLoadOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  const plies = useMemo(() => replay(line), [line]);
  const fen = cursor === 0 ? line.startFen : plies[cursor - 1]?.fen ?? line.startFen;
  const last = cursor > 0 ? plies[cursor - 1] : null;
  const gameOver = useMemo(() => gameResultText(new Chess(fen)), [fen]);

  // Gespeicherte Einstellungen + letzte Stellung laden
  useEffect(() => {
    void (async () => {
      setDepth(await getSetting('analysis-depth', 14));
      setEngineOn(await getSetting('analysis-engine', true));
      if (!seedPgn) {
        const saved = await getSetting<(Line & { cursor: number }) | null>('analysis-line', null);
        if (saved) {
          setLine({ startFen: saved.startFen, moves: saved.moves });
          setCursor(saved.cursor);
        }
      }
      setRestored(true);
    })();
  }, []); // nur beim ersten Rendern

  // Partie aus dem Partien-Tab übernehmen
  useEffect(() => {
    if (!seedPgn) return;
    try {
      const l = lineFromPgn(seedPgn);
      setLine(l);
      setCursor(l.moves.length);
    } catch {
      setLoadError('PGN konnte nicht gelesen werden.');
    }
    onSeedConsumed();
  }, [seedPgn, onSeedConsumed]);

  useEffect(() => {
    if (restored) void setSetting('analysis-line', { ...line, cursor });
  }, [line, cursor, restored]);

  // Engine-Analyse
  useEffect(() => {
    if (!engineOn || gameOver) {
      stopAnalysis();
      setResult(null);
      return;
    }
    let alive = true;
    setEngineError(null);
    analyse(fen, depth, {
      onInfo: (r) => {
        if (alive) setResult({ fen, r, done: false });
      },
    })
      .then((r) => {
        if (alive) setResult({ fen, r, done: true });
      })
      .catch((e) => {
        if (alive && !(e instanceof EngineCancelled)) setEngineError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [fen, depth, engineOn, gameOver]);

  useEffect(() => () => stopAnalysis(), []);

  function onMove(m: UciMove): boolean {
    const chess = new Chess(fen);
    const mv = tryMove(chess, m);
    if (!mv) return false;
    const uci = toUci(mv);
    if (line.moves[cursor] === uci) {
      setCursor(cursor + 1);
    } else {
      setLine({ startFen: line.startFen, moves: [...line.moves.slice(0, cursor), uci] });
      setCursor(cursor + 1);
    }
    return true;
  }

  function load() {
    const text = input.trim();
    setLoadError(null);
    if (!text) return;
    if (validateFen(text).ok) {
      setLine({ startFen: text, moves: [] });
      setCursor(0);
      setOrientation(text.split(' ')[1] === 'b' ? 'black' : 'white');
      setLoadOpen(false);
      return;
    }
    try {
      const l = lineFromPgn(text);
      setLine(l);
      setCursor(l.moves.length);
      setLoadOpen(false);
    } catch {
      setLoadError('Weder gültige FEN noch lesbares PGN.');
    }
  }

  const current = result && result.fen === fen ? result.r : null;
  const pvSan = current ? uciLineToSan(fen, current.pv.slice(0, 10)) : [];
  const arrows =
    current && current.bestMove
      ? [{ startSquare: parseUci(current.bestMove).from, endSquare: parseUci(current.bestMove).to, color: 'rgba(100,181,246,0.85)' }]
      : [];
  const whiteShare = current ? scoreToWhiteShare(current) : 0.5;

  const movePairs = useMemo(() => {
    const blackStarts = line.startFen.split(' ')[1] === 'b';
    const startNo = Number(line.startFen.split(' ')[5]) || 1;
    const rows: { no: number; w?: { san: string; idx: number }; b?: { san: string; idx: number } }[] = [];
    plies.forEach((p, i) => {
      const plyFromWhite = i + (blackStarts ? 1 : 0);
      const no = startNo + Math.floor(plyFromWhite / 2);
      const entry = { san: p.san, idx: i + 1 };
      if (plyFromWhite % 2 === 0) rows.push({ no, w: entry });
      else if (rows.length && rows[rows.length - 1].no === no) rows[rows.length - 1].b = entry;
      else rows.push({ no, b: entry });
    });
    return rows;
  }, [plies, line.startFen]);

  return (
    <div className="view">
      <div className="eval-bar" aria-label="Bewertung">
        <div className="eval-fill" style={{ width: `${whiteShare * 100}%` }} />
        <span className="eval-text">
          {gameOver ?? (engineOn ? (current ? `${formatScore(current)} · Tiefe ${current.depth}${result?.done ? '' : '…'}` : 'Engine startet…') : 'Engine aus')}
        </span>
      </div>
      <Board id="analysis-board" fen={fen} orientation={orientation} movable="both" onMove={onMove} lastMove={last ? { from: last.from, to: last.to } : null} arrows={engineOn ? arrows : []} />
      {engineError && <p className="error">{engineError}</p>}
      {engineOn && pvSan.length > 0 && <p className="pv">{formatLine(fen, pvSan)}</p>}

      <div className="controls nav-controls">
        <button type="button" className="btn" onClick={() => setCursor(0)} disabled={cursor === 0} aria-label="Zum Anfang">
          ⏮
        </button>
        <button type="button" className="btn" onClick={() => setCursor(Math.max(0, cursor - 1))} disabled={cursor === 0} aria-label="Zurück">
          ◀
        </button>
        <button type="button" className="btn" onClick={() => setCursor(Math.min(plies.length, cursor + 1))} disabled={cursor >= plies.length} aria-label="Vor">
          ▶
        </button>
        <button type="button" className="btn" onClick={() => setCursor(plies.length)} disabled={cursor >= plies.length} aria-label="Zum Ende">
          ⏭
        </button>
        <button type="button" className="btn" onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))} aria-label="Brett drehen">
          ⇅
        </button>
      </div>

      <div className="controls">
        <label className="toggle">
          <input
            type="checkbox"
            checked={engineOn}
            onChange={(e) => {
              setEngineOn(e.target.checked);
              void setSetting('analysis-engine', e.target.checked);
            }}
          />
          Stockfish
        </label>
        <label className="select">
          Tiefe
          <select
            value={depth}
            onChange={(e) => {
              const d = Number(e.target.value);
              setDepth(d);
              void setSetting('analysis-depth', d);
            }}
          >
            {DEPTHS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" onClick={() => setLoadOpen((o) => !o)}>
          Laden
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLine({ startFen: START_FEN, moves: [] });
            setCursor(0);
          }}
        >
          Neu
        </button>
      </div>

      {loadOpen && (
        <div className="card">
          <label className="block-label">
            FEN oder PGN einfügen
            <textarea rows={4} value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} />
          </label>
          {loadError && <p className="error">{loadError}</p>}
          <div className="controls">
            <button type="button" className="btn primary" onClick={load}>
              Übernehmen
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void navigator.clipboard?.writeText(fen);
              }}
            >
              FEN kopieren
            </button>
          </div>
          <p className="fen muted">{fen}</p>
        </div>
      )}

      {movePairs.length > 0 && (
        <ol className="move-list">
          {movePairs.map((row) => (
            <li key={`${row.no}-${row.w?.idx ?? row.b?.idx}`}>
              <span className="move-no">{row.no}.</span>
              {row.w ? (
                <button type="button" className={`move${cursor === row.w.idx ? ' current' : ''}`} onClick={() => setCursor(row.w!.idx)}>
                  {row.w.san}
                </button>
              ) : (
                <span>…</span>
              )}
              {row.b ? (
                <button type="button" className={`move${cursor === row.b.idx ? ' current' : ''}`} onClick={() => setCursor(row.b!.idx)}>
                  {row.b.san}
                </button>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
