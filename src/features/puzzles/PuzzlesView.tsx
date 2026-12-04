import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { Board } from '../../components/Board';
import { parseUci, toUci, tryMove } from '../../lib/chess';
import { addPuzzles, clearPuzzles, getPuzzleProgress, getPuzzles, getSetting, recordPuzzleAttempt, setSetting } from '../../lib/storage';
import type { Puzzle, PuzzleAttempt, UciMove } from '../../lib/types';
import { importPuzzleFile } from './importPuzzles';

type Status = 'loading' | 'opponent' | 'playing' | 'wrong' | 'solved' | 'revealed';

interface RatingRange {
  min: number;
  max: number;
}

const OPPONENT_DELAY = 450;

function pickPuzzle(all: Puzzle[], progress: Record<string, PuzzleAttempt>, range: RatingRange, excludeId?: string): Puzzle | null {
  const inRange = all.filter((p) => p.rating >= range.min && p.rating <= range.max && p.id !== excludeId);
  const fresh = inRange.filter((p) => !progress[p.id]);
  const pool = fresh.length ? fresh : inRange;
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

export function PuzzlesView() {
  const [puzzles, setPuzzles] = useState<Puzzle[] | null>(null);
  const [progress, setProgress] = useState<Record<string, PuzzleAttempt>>({});
  const [range, setRange] = useState<RatingRange>({ min: 0, max: 4000 });
  const [puzzle, setPuzzle] = useState<Puzzle | null>(null);
  const [fen, setFen] = useState('');
  const [step, setStep] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const attemptRecorded = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    void (async () => {
      const [all, prog, savedRange] = await Promise.all([getPuzzles(), getPuzzleProgress(), getSetting<RatingRange>('puzzle-range', { min: 0, max: 4000 })]);
      setPuzzles(all);
      setProgress(prog);
      setRange(savedRange);
      if (!all.length) setShowImport(true);
    })();
    return () => window.clearTimeout(timer.current);
  }, []);

  const solverColor = useMemo(() => {
    if (!puzzle) return 'w';
    // Löser ist die Seite, die in der Ausgangsstellung NICHT am Zug ist.
    return puzzle.fen.split(' ')[1] === 'w' ? 'b' : 'w';
  }, [puzzle]);

  const startPuzzle = useCallback((p: Puzzle) => {
    window.clearTimeout(timer.current);
    attemptRecorded.current = false;
    setPuzzle(p);
    setFen(p.fen);
    setStep(0);
    setHint(null);
    setLastMove(null);
    setStatus('opponent');
    timer.current = window.setTimeout(() => {
      const chess = new Chess(p.fen);
      const mv = tryMove(chess, parseUci(p.moves[0]));
      if (!mv) return;
      setFen(chess.fen());
      setLastMove({ from: mv.from, to: mv.to });
      setStep(1);
      setStatus('playing');
    }, OPPONENT_DELAY);
  }, []);

  const nextPuzzle = useCallback(() => {
    if (!puzzles) return;
    const p = pickPuzzle(puzzles, progress, range, puzzle?.id);
    if (p) startPuzzle(p);
    else {
      setPuzzle(null);
      setStatus('loading');
    }
  }, [puzzles, progress, range, puzzle, startPuzzle]);

  // Erstes Puzzle starten, sobald Daten geladen sind.
  useEffect(() => {
    if (puzzles && puzzles.length && !puzzle) nextPuzzle();
  }, [puzzles, puzzle, nextPuzzle]);

  async function record(solved: boolean) {
    if (!puzzle || attemptRecorded.current) return;
    attemptRecorded.current = true;
    await recordPuzzleAttempt(puzzle.id, solved);
    setProgress(await getPuzzleProgress());
  }

  function onMove(move: UciMove): boolean {
    if (!puzzle || status !== 'playing') return false;
    const chess = new Chess(fen);
    const mv = tryMove(chess, move);
    if (!mv) return false;
    const expected = puzzle.moves[step];
    // Alternative Mattzüge gelten ebenfalls als richtig.
    const correct = toUci(mv) === expected || chess.isCheckmate();
    setFen(chess.fen());
    setLastMove({ from: mv.from, to: mv.to });
    setHint(null);

    if (!correct) {
      setStatus('wrong');
      void record(false);
      return true;
    }
    const nextStep = step + 1;
    if (nextStep >= puzzle.moves.length || chess.isCheckmate()) {
      setStep(nextStep);
      setStatus('solved');
      void record(true);
      return true;
    }
    setStep(nextStep);
    setStatus('opponent');
    timer.current = window.setTimeout(() => {
      const reply = tryMove(chess, parseUci(puzzle.moves[nextStep]));
      if (!reply) return;
      setFen(chess.fen());
      setLastMove({ from: reply.from, to: reply.to });
      setStep(nextStep + 1);
      setStatus(nextStep + 1 >= puzzle.moves.length ? 'solved' : 'playing');
      if (nextStep + 1 >= puzzle.moves.length) void record(true);
    }, OPPONENT_DELAY);
    return true;
  }

  /** Spielt die Stellung bis zum aktuellen Schritt erneut auf (nach falschem Zug). */
  function retry() {
    if (!puzzle) return;
    const chess = new Chess(puzzle.fen);
    let last: { from: string; to: string } | null = null;
    for (let i = 0; i < step; i++) {
      const mv = tryMove(chess, parseUci(puzzle.moves[i]));
      if (mv) last = { from: mv.from, to: mv.to };
    }
    setFen(chess.fen());
    setLastMove(last);
    setStatus('playing');
  }

  function showHint() {
    if (!puzzle || status !== 'playing') return;
    setHint(parseUci(puzzle.moves[step]).from);
    void record(false);
  }

  function revealSolution() {
    if (!puzzle) return;
    void record(false);
    window.clearTimeout(timer.current);
    const chess = new Chess(puzzle.fen);
    let last: { from: string; to: string } | null = null;
    for (const uci of puzzle.moves) {
      const mv = tryMove(chess, parseUci(uci));
      if (mv) last = { from: mv.from, to: mv.to };
    }
    setFen(chess.fen());
    setLastMove(last);
    setHint(null);
    setStatus('revealed');
  }

  async function applyRange(next: RatingRange) {
    setRange(next);
    await setSetting('puzzle-range', next);
  }

  const stats = useMemo(() => {
    const vals = Object.values(progress);
    return { attempted: vals.length, solved: vals.filter((v) => v.solved).length };
  }, [progress]);

  const solutionArrows =
    status === 'revealed' && puzzle
      ? []
      : status === 'wrong' && puzzle
        ? [{ startSquare: parseUci(puzzle.moves[step]).from, endSquare: parseUci(puzzle.moves[step]).to, color: 'rgba(129,199,132,0.85)' }]
        : [];

  const statusText: Record<Status, string> = {
    loading: '',
    opponent: '…',
    playing: `${solverColor === 'w' ? 'Weiß' : 'Schwarz'} am Zug – finde den besten Zug`,
    wrong: 'Leider falsch. Der richtige Zug ist eingezeichnet.',
    solved: 'Gelöst! 🎉',
    revealed: 'Lösung angezeigt',
  };

  return (
    <div className="view">
      {puzzles === null ? (
        <p className="muted center">Lade Puzzles…</p>
      ) : puzzles.length === 0 || showImport ? (
        <PuzzleImport
          count={puzzles.length}
          onClose={puzzles.length ? () => setShowImport(false) : undefined}
          onImported={async (all) => {
            setPuzzles(all);
            setProgress(await getPuzzleProgress());
            setPuzzle(null);
            if (all.length) setShowImport(false);
          }}
        />
      ) : !puzzle ? (
        <div className="card">
          <p>Keine Puzzles im gewählten Wertungsbereich.</p>
          <RangeEditor range={range} onChange={applyRange} />
          <button type="button" className="btn primary" onClick={nextPuzzle}>
            Erneut suchen
          </button>
        </div>
      ) : (
        <>
          <div className="info-row">
            <span className="chip">Wertung {puzzle.rating}</span>
            <span className={`status status-${status}`}>{statusText[status]}</span>
          </div>
          <Board
            id="puzzle-board"
            fen={fen}
            orientation={solverColor === 'w' ? 'white' : 'black'}
            movable={status === 'playing' ? solverColor : 'none'}
            onMove={onMove}
            lastMove={lastMove}
            hintSquare={hint}
            arrows={solutionArrows}
          />
          <div className="controls">
            {status === 'playing' && (
              <>
                <button type="button" className="btn" onClick={showHint}>
                  Tipp
                </button>
                <button type="button" className="btn" onClick={revealSolution}>
                  Lösung
                </button>
              </>
            )}
            {status === 'wrong' && (
              <>
                <button type="button" className="btn" onClick={retry}>
                  Nochmal
                </button>
                <button type="button" className="btn" onClick={revealSolution}>
                  Lösung
                </button>
              </>
            )}
            <button type="button" className="btn primary" onClick={nextPuzzle}>
              Nächstes
            </button>
          </div>
          {(status === 'solved' || status === 'revealed') && puzzle.themes.length > 0 && (
            <div className="themes">
              {puzzle.themes.map((t) => (
                <span key={t} className="chip small">
                  {t}
                </span>
              ))}
            </div>
          )}
          <details className="card">
            <summary>
              Statistik &amp; Einstellungen · {stats.solved}/{stats.attempted} gelöst
            </summary>
            <p className="muted">{puzzles.length.toLocaleString('de-DE')} Puzzles gespeichert.</p>
            <RangeEditor range={range} onChange={applyRange} />
            <div className="controls">
              <button type="button" className="btn" onClick={() => setShowImport(true)}>
                Puzzles importieren
              </button>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

function RangeEditor({ range, onChange }: { range: RatingRange; onChange: (r: RatingRange) => void }) {
  const [min, setMin] = useState(String(range.min));
  const [max, setMax] = useState(String(range.max));
  useEffect(() => {
    setMin(String(range.min));
    setMax(String(range.max));
  }, [range]);
  return (
    <form
      className="range-editor"
      onSubmit={(e) => {
        e.preventDefault();
        const lo = Number(min) || 0;
        const hi = Number(max) || 4000;
        onChange({ min: Math.min(lo, hi), max: Math.max(lo, hi) });
      }}
    >
      <label>
        Wertung von
        <input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} />
      </label>
      <label>
        bis
        <input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} />
      </label>
      <button type="submit" className="btn">
        Übernehmen
      </button>
    </form>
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
        Die App enthält keine eigenen Puzzles. Importiere eine CSV im Format der Lichess-Puzzle-Datenbank (database.lichess.org, Datei
        vorher entpacken) oder eine JSON-Liste mit Objekten <code>{'{id, fen, moves, rating, themes, popularity}'}</code>.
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
