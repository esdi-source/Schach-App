import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react';
import { Chess, validateFen } from 'chess.js';
import {
  ArrowUpDown,
  ChartSpline,
  Check,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  MessageSquareText,
  Plus,
  Settings2,
  Star,
  Target,
  X,
} from 'lucide-react';
import { Board } from '../../components/Board';
import { ErrorNote, Spinner } from '../../components/ui';
import { analyse, EngineCancelled, stopAnalysis } from '../../lib/engine';
import { formatLine, formatScore, gameResultText, parseUci, START_FEN, toUci, tryMove, uciLineToSan } from '../../lib/chess';
import { claimOnce, useFlow } from '../flow/FlowContext';
import { getSetting, setSetting } from '../../lib/storage';
import type { EngineResult, Side, UciMove } from '../../lib/types';
import { EvalGraph } from './EvalGraph';
import { AiAnswer } from './AiAnswer';
import {
  isComplete,
  loadExplanations,
  loadReview,
  REVIEW_DEPTH_DEFAULT,
  REVIEW_DEPTH_MAX,
  REVIEW_DEPTH_MIN,
  runGameAnalysis,
  saveExplanation,
  type RunHandle,
  type StoredExplanations,
  type StoredReview,
} from './gameAnalysis';
import { gameAccuracy, JUDGEMENT_LABEL, JUDGEMENT_SYMBOL, keyMoments, reviewMoves, winPercent, type MoveReview, type PositionEval } from './review';
import { askClaude, buildGamePrompt, buildMovePrompt, evalText, moveLabel, shareText, type MoveContext } from './aiExplain';

interface Line {
  startFen: string;
  /** Züge in UCI ab startFen. */
  moves: string[];
  /** PGN-Kopfzeilen der geladenen Partie. */
  headers?: Record<string, string>;
  /** Geladene Partie: eigene Züge auf dem Brett werden zu Varianten statt die Partie zu ändern. */
  locked?: boolean;
}

interface Ply {
  fen: string;
  san: string;
  from: string;
  to: string;
}

interface Variation {
  /** Stellung der Partie (Halbzug-Index), von der die Variante abzweigt. */
  base: number;
  moves: string[];
}

interface Practice {
  plies: number[];
  idx: number;
  status: 'solve' | 'right' | 'wrong' | 'shown';
}

const DEPTHS = [10, 14, 18, 22];
const REVIEW_DEPTHS = Array.from({ length: REVIEW_DEPTH_MAX - REVIEW_DEPTH_MIN + 1 }, (_, i) => REVIEW_DEPTH_MIN + i);
/** Name der Einstellung mit dem Chess.com-Benutzernamen (wird ggf. von einem anderen Tab gesetzt). */
const CHESSCOM_SETTING = 'chesscom-username';
const API_KEY_SETTING = 'anthropic-api-key';

function replay(line: { startFen: string; moves: string[] }): Ply[] {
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
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(chess.getHeaders())) if (v) headers[k] = v;
  return {
    startFen,
    moves: verbose.map((m) => toUci(m)),
    headers,
    locked: true,
  };
}

function pgnOf(line: Line): string {
  const chess = new Chess(line.startFen);
  for (const [k, v] of Object.entries(line.headers ?? {})) {
    if (k !== 'FEN' && k !== 'SetUp') chess.setHeader(k, v);
  }
  for (const uci of line.moves) if (!tryMove(chess, parseUci(uci))) break;
  // Leere Standard-Kopfzeilen ("?") weglassen – hält den Prompt kompakt.
  return chess.pgn().replace(/^\[\w+ "[?.]*"\]\n/gm, '');
}

/** Brettausrichtung aus Sicht des eigenen Spielers (Chess.com-Name oder "Ich" aus dem Partien-Tab). */
function ownSide(headers: Record<string, string> | undefined, username: string): Side | null {
  if (!headers) return null;
  const names = [username.trim().toLowerCase(), 'ich'].filter(Boolean);
  const white = (headers.White ?? '').trim().toLowerCase();
  const black = (headers.Black ?? '').trim().toLowerCase();
  if (names.includes(black)) return 'b';
  if (names.includes(white)) return 'w';
  return null;
}

function toEval(r: EngineResult): PositionEval {
  return r.mate !== undefined ? { mate: r.mate, best: r.bestMove, pv: r.pv, depth: r.depth } : { cp: r.cp, best: r.bestMove, pv: r.pv, depth: r.depth };
}

const sideOfFen = (fen: string): Side => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
const sideName = (s: Side) => (s === 'w' ? 'Weiß' : 'Schwarz');

async function loadUsername(): Promise<string> {
  const fromDb = await getSetting<string>(CHESSCOM_SETTING, '');
  if (fromDb) return fromDb;
  try {
    return localStorage.getItem(CHESSCOM_SETTING) ?? '';
  } catch {
    return '';
  }
}

export function AnalysisView({ seedPgn, onSeedConsumed }: { seedPgn: string | null; onSeedConsumed: () => void }) {
  const [line, setLine] = useState<Line>({ startFen: START_FEN, moves: [] });
  const [cursor, setCursor] = useState(0); // Anzahl gespielter Halbzüge
  const [variation, setVariation] = useState<Variation | null>(null);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [engineOn, setEngineOn] = useState(true);
  const [depth, setDepth] = useState(14);
  const [reviewDepth, setReviewDepth] = useState(REVIEW_DEPTH_DEFAULT);
  const [apiKey, setApiKey] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [username, setUsername] = useState('');
  const [result, setResult] = useState<{
    fen: string;
    r: EngineResult;
    done: boolean;
  } | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [loadOpen, setLoadOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [review, setReview] = useState<StoredReview | null>(null);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [explanations, setExplanations] = useState<StoredExplanations>({});
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [practice, setPractice] = useState<Practice | null>(null);
  const runRef = useRef<RunHandle | null>(null);
  const aiAbort = useRef<AbortController | null>(null);
  const autoStart = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const moveListRef = useRef<HTMLOListElement | null>(null);

  const plies = useMemo(() => replay(line), [line]);
  const fenAt = useCallback((pos: number) => (pos === 0 ? line.startFen : (plies[pos - 1]?.fen ?? line.startFen)), [line.startFen, plies]);
  const varPlies = useMemo(() => (variation ? replay({ startFen: fenAt(variation.base), moves: variation.moves }) : []), [variation, fenAt]);
  const practicePly = practice ? practice.plies[practice.idx] : null;
  const fen = practicePly !== null ? fenAt(practicePly) : variation && varPlies.length ? varPlies[varPlies.length - 1].fen : fenAt(cursor);
  const last =
    practicePly !== null
      ? practicePly > 0
        ? plies[practicePly - 1]
        : null
      : variation && varPlies.length
        ? varPlies[varPlies.length - 1]
        : cursor > 0
          ? plies[cursor - 1]
          : null;
  const gameOver = useMemo(() => gameResultText(new Chess(fen)), [fen]);
  const firstColor = sideOfFen(line.startFen);
  const running = progress !== null;

  // ---------- Laden / Speichern ----------

  useEffect(() => {
    void (async () => {
      setDepth(await getSetting('analysis-depth', 14));
      setEngineOn(await getSetting('analysis-engine', true));
      setReviewDepth(await getSetting('review-depth', REVIEW_DEPTH_DEFAULT));
      const key = await getSetting<string>(API_KEY_SETTING, '');
      setApiKey(key);
      setApiKeyInput(key);
      setUsername(await loadUsername());
      if (!seedPgn) {
        const saved = await getSetting<(Line & { cursor: number }) | null>('analysis-line', null);
        if (saved) {
          setLine({
            startFen: saved.startFen,
            moves: saved.moves,
            headers: saved.headers,
            locked: saved.locked,
          });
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
      openLine(l, 0);
      autoStart.current = true;
      void loadUsername().then((u) => {
        const side = ownSide(l.headers, u);
        if (side) setOrientation(side === 'w' ? 'white' : 'black');
      });
    } catch {
      setLoadError('PGN konnte nicht gelesen werden.');
    }
    onSeedConsumed();
  }, [seedPgn, onSeedConsumed]);

  useEffect(() => {
    if (restored) void setSetting('analysis-line', { ...line, cursor });
  }, [line, cursor, restored]);

  // Gespeicherte Partie-Analyse und KI-Erklärungen zur aktuellen Zugfolge laden
  useEffect(() => {
    runRef.current?.cancel();
    runRef.current = null;
    setProgress(null);
    setReview(null);
    setExplanations({});
    setPractice(null);
    if (line.moves.length === 0) return;
    let alive = true;
    void (async () => {
      const r = await loadReview(line.startFen, line.moves);
      if (!alive) return;
      setReview(r);
      setExplanations(await loadExplanations(r.key));
    })();
    return () => {
      alive = false;
    };
  }, [line.startFen, line.moves]);

  // Automatischer Start der Partie-Analyse, wenn eine Partie aus dem Partien-Tab geöffnet wurde
  useEffect(() => {
    if (!review || !autoStart.current) return;
    autoStart.current = false;
    if (!isComplete(review, reviewDepth)) startReview(review);
  }, [review]);

  useEffect(
    () => () => {
      runRef.current?.cancel();
      aiAbort.current?.abort();
      stopAnalysis();
    },
    [],
  );

  function openLine(l: Line, pos: number) {
    setLine(l);
    setCursor(pos);
    setVariation(null);
    setPractice(null);
  }

  // ---------- Partie-Analyse ----------

  function startReview(base = review) {
    if (!base || running) return;
    setReviewError(null);
    const handle = runGameAnalysis(base, reviewDepth, (r, done, total) => {
      setReview(r);
      setProgress({ done, total });
    });
    runRef.current = handle;
    handle.done
      .then((r) => {
        if (runRef.current === handle) setReview(r);
      })
      .catch((e) => {
        if (runRef.current === handle) setReviewError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (runRef.current === handle) {
          runRef.current = null;
          setProgress(null);
        }
      });
  }

  function cancelReview() {
    runRef.current?.cancel();
  }

  const evals = review?.evals ?? [];
  const reviews: (MoveReview | null)[] = useMemo(() => {
    const out: (MoveReview | null)[] = [];
    for (let i = 0; i < line.moves.length; i++) {
      const a = evals[i];
      const b = evals[i + 1];
      if (!a || !b) {
        out.push(null);
        continue;
      }
      const color: Side = (i % 2 === 0) === (firstColor === 'w') ? 'w' : 'b';
      const [r] = reviewMoves([a, b], [line.moves[i]], color);
      out.push({ ...r, ply: i });
    }
    return out;
  }, [evals, line.moves, firstColor]);
  const complete = reviews.length > 0 && reviews.every(Boolean);

  // Flow-Modus: einmalige Belohnung, wenn eine Partie vollständig analysiert ist.
  const flow = useFlow();
  useEffect(() => {
    if (!complete || !review || !flow.enabled) return;
    if (claimOnce(`analysis:${review.key}`)) flow.analysisDone();
  }, [complete, review, flow.enabled]);
  const doneReviews = useMemo(() => reviews.filter((r): r is MoveReview => !!r), [reviews]);
  const accuracy = useMemo(() => (complete ? gameAccuracy(doneReviews) : null), [complete, doneReviews]);
  const moments = useMemo(() => keyMoments(doneReviews), [doneReviews]);
  const counts = useMemo(() => {
    const c = {
      w: { inaccuracy: 0, mistake: 0, blunder: 0 },
      b: { inaccuracy: 0, mistake: 0, blunder: 0 },
    };
    for (const r of doneReviews) if (r.judgement === 'inaccuracy' || r.judgement === 'mistake' || r.judgement === 'blunder') c[r.color][r.judgement]++;
    return c;
  }, [doneReviews]);
  const wins = useMemo(() => evals.map((e, i) => (e ? winPercent(e, sideOfFen(fenAt(i)) === 'w') : null)), [evals, fenAt]);
  const mySide: Side = orientation === 'white' ? 'w' : 'b';

  // ---------- Live-Engine ----------

  const storedEval = !variation && practicePly === null ? (evals[cursor] ?? null) : null;

  useEffect(() => {
    if (running || practicePly !== null) return; // Partie-Analyse bzw. Puzzle nutzt die Engine
    if (!engineOn || gameOver || storedEval) {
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
  }, [fen, depth, engineOn, gameOver, running, !!storedEval, practicePly]);

  const live = result && result.fen === fen ? result.r : null;
  const shown: PositionEval | null = storedEval ?? (live ? toEval(live) : null);
  const pvSan = shown ? uciLineToSan(fen, shown.pv.slice(0, 10)) : [];
  const whiteShare = shown ? winPercent(shown, sideOfFen(fen) === 'w') / 100 : 0.5;

  // ---------- Navigation ----------

  const goTo = useCallback(
    (pos: number) => {
      setVariation(null);
      setCursor(Math.max(0, Math.min(plies.length, pos)));
    },
    [plies.length],
  );

  const prev = useCallback(() => {
    if (practice) return;
    if (variation) {
      const moves = variation.moves.slice(0, -1);
      setVariation(moves.length ? { ...variation, moves } : null);
      return;
    }
    goTo(cursor - 1);
  }, [practice, variation, cursor, goTo]);

  const next = useCallback(() => {
    if (practice || variation) return;
    goTo(cursor + 1);
  }, [practice, variation, cursor, goTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prev, next]);

  // Aktuellen Zug in der Zugliste sichtbar halten. Nur die Liste selbst scrollen:
  // scrollIntoView würde auch die Seite bewegen und das Brett beim Durchklicken wegschieben.
  useEffect(() => {
    const list = moveListRef.current;
    const el = list?.querySelector<HTMLElement>('.move.current');
    if (!list || !el) return;
    const lr = list.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    if (er.top < lr.top) list.scrollTop -= lr.top - er.top + 4;
    else if (er.bottom > lr.bottom) list.scrollTop += er.bottom - lr.bottom + 4;
  }, [cursor]);

  function onTouchStart(e: TouchEvent) {
    const t = e.target as HTMLElement;
    if (t.closest('.board, .eval-graph, textarea, input, select')) {
      touchStart.current = null;
      return;
    }
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }

  function onTouchEnd(e: TouchEvent) {
    const s = touchStart.current;
    touchStart.current = null;
    if (!s) return;
    const dx = e.changedTouches[0].clientX - s.x;
    const dy = e.changedTouches[0].clientY - s.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) next();
    else prev();
  }

  // ---------- Züge auf dem Brett ----------

  function onMove(m: UciMove): boolean {
    if (practice) return onPracticeMove(m);
    const chess = new Chess(fen);
    const mv = tryMove(chess, m);
    if (!mv) return false;
    const uci = toUci(mv);
    if (variation) {
      setVariation({ ...variation, moves: [...variation.moves, uci] });
    } else if (line.moves[cursor] === uci) {
      setCursor(cursor + 1);
    } else if (line.locked) {
      setVariation({ base: cursor, moves: [uci] });
    } else {
      setLine({ ...line, moves: [...line.moves.slice(0, cursor), uci] });
      setCursor(cursor + 1);
    }
    return true;
  }

  function load() {
    const text = input.trim();
    setLoadError(null);
    if (!text) return;
    if (validateFen(text).ok) {
      openLine({ startFen: text, moves: [] }, 0);
      setOrientation(text.split(' ')[1] === 'b' ? 'black' : 'white');
      setLoadOpen(false);
      return;
    }
    try {
      const l = lineFromPgn(text);
      openLine(l, 0);
      const side = ownSide(l.headers, username);
      if (side) setOrientation(side === 'w' ? 'white' : 'black');
      setLoadOpen(false);
    } catch {
      setLoadError('Weder gültige FEN noch lesbares PGN.');
    }
  }

  // ---------- KI ----------

  function moveContext(ply: number): MoveContext | null {
    const r = reviews[ply];
    const before = evals[ply];
    if (!r || !before) return null;
    return {
      pgn: pgnOf(line),
      fenBefore: fenAt(ply),
      fenAfter: fenAt(ply + 1),
      san: plies[ply].san,
      review: r,
      before,
      after: evals[ply + 1] ?? null,
    };
  }

  function gamePrompt(): string {
    const ctxs = moments.map((m) => moveContext(m.ply)).filter((c): c is MoveContext => !!c);
    return buildGamePrompt({
      pgn: pgnOf(line),
      accuracy: accuracy ?? { w: null, b: null },
      moments: ctxs,
      counts,
    });
  }

  async function share(text: string) {
    const msg = await shareText(text);
    if (msg) {
      setToast(msg);
      window.setTimeout(() => setToast(null), 2500);
    }
  }

  async function explain(slot: string, prompt: string) {
    if (!apiKey || !review) return;
    aiAbort.current?.abort();
    const ctrl = new AbortController();
    aiAbort.current = ctrl;
    setAiBusy(slot);
    setAiError(null);
    try {
      const text = await askClaude(apiKey, prompt, ctrl.signal);
      setExplanations(await saveExplanation(review.key, slot, text));
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setAiError(e instanceof Error ? e.message : String(e));
    } finally {
      if (aiAbort.current === ctrl) {
        aiAbort.current = null;
        setAiBusy(null);
      }
    }
  }

  // ---------- Fehler üben ----------

  const practiceList = useMemo(
    () => doneReviews.filter((r) => r.color === mySide && (r.judgement === 'blunder' || r.judgement === 'mistake') && evals[r.ply]?.best).map((r) => r.ply),
    [doneReviews, mySide, evals],
  );

  function onPracticeMove(m: UciMove): boolean {
    if (!practice || practicePly === null || practice.status === 'right' || practice.status === 'shown') return false;
    const solution = evals[practicePly]?.best ?? '';
    const chess = new Chess(fen);
    const mv = tryMove(chess, m);
    if (!mv) return false;
    const right = toUci(mv) === solution;
    setPractice({
      ...practice,
      status: right ? 'right' : 'wrong',
    });
    if (flow.enabled) {
      if (!right) flow.sound('wrong');
      else if (review && claimOnce(`fix:${review.key}:${practicePly}`)) flow.mistakeFixed();
      else flow.sound('correct', { combo: 2 });
    }
    return false; // Brett bleibt in der Ausgangsstellung, die Lösung wird als Pfeil gezeigt
  }

  // ---------- Darstellung ----------

  const arrows: { startSquare: string; endSquare: string; color: string }[] = [];
  const arrow = (uci: string, color: string) => {
    if (!uci) return;
    const u = parseUci(uci);
    arrows.push({ startSquare: u.from, endSquare: u.to, color });
  };
  if (practice && practicePly !== null) {
    if (practice.status === 'right' || practice.status === 'shown') arrow(evals[practicePly]?.best ?? '', 'rgba(70,140,60,0.9)');
  } else if (engineOn && shown?.best) {
    arrow(shown.best, 'rgba(52,92,48,0.78)');
  }
  const curReview = !variation && !practice && cursor > 0 ? reviews[cursor - 1] : null;

  const movePairs = useMemo(() => {
    const blackStarts = firstColor === 'b';
    const startNo = Number(line.startFen.split(' ')[5]) || 1;
    const rows: {
      no: number;
      w?: { san: string; idx: number };
      b?: { san: string; idx: number };
    }[] = [];
    plies.forEach((p, i) => {
      const plyFromWhite = i + (blackStarts ? 1 : 0);
      const no = startNo + Math.floor(plyFromWhite / 2);
      const entry = { san: p.san, idx: i + 1 };
      if (plyFromWhite % 2 === 0) rows.push({ no, w: entry });
      else if (rows.length && rows[rows.length - 1].no === no) rows[rows.length - 1].b = entry;
      else rows.push({ no, b: entry });
    });
    return rows;
  }, [plies, line.startFen, firstColor]);

  const moveButton = (e: { san: string; idx: number }) => {
    const r = reviews[e.idx - 1];
    const j = r?.judgement;
    return (
      <button
        type="button"
        className={`move${cursor === e.idx && !variation ? ' current' : ''}${j ? ` j-${j}` : ''}`}
        onClick={() => goTo(e.idx)}
        title={j ? JUDGEMENT_LABEL[j] : undefined}
      >
        {e.san}
        {j === 'best' ? (
          <Star className="judgement best-mark" size={10} fill="currentColor" strokeWidth={0} aria-label={JUDGEMENT_LABEL.best} />
        ) : (
          j && JUDGEMENT_SYMBOL[j] && <span className="judgement">{JUDGEMENT_SYMBOL[j]}</span>
        )}
      </button>
    );
  };

  // Bewertung (groß) und Zusatzinfo (klein) getrennt, statt sie mit Trennpunkt zu verketten.
  const [evalMain, evalSub]: [string, string] = gameOver
    ? [gameOver, '']
    : storedEval
      ? [evalText(storedEval), `Tiefe ${storedEval.depth}`]
      : engineOn
        ? live
          ? [formatScore(live), `Tiefe ${live.depth}${result?.done ? '' : '…'}`]
          : running
            ? ['', 'Partie wird analysiert…']
            : ['', 'Engine startet…']
        : ['', 'Engine aus'];
  const evalPending = engineOn && !gameOver && !storedEval && !live;

  const curCtx = curReview ? moveContext(cursor - 1) : null;
  const curSlot = String(cursor - 1);
  const curBestSan = curReview && evals[cursor - 1]?.best ? uciLineToSan(fenAt(cursor - 1), [evals[cursor - 1]!.best])[0] : null;
  const pct = progress ? Math.round((progress.done / Math.max(1, progress.total)) * 100) : 0;

  return (
    <div className="view analysis" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="eval-head" aria-live="polite">
        {practice ? (
          <span className="eval-text">
            <Target size={18} aria-hidden="true" /> Fehler üben
          </span>
        ) : (
          <>
            <span className="eval-text">{evalMain || (evalPending && <Spinner size={16} />)}</span>
            <span className="eval-sub">{evalSub}</span>
          </>
        )}
      </div>
      <div className={`board-with-eval${orientation === 'black' ? ' flipped' : ''}`}>
        <div
          className="eval-bar"
          role="meter"
          aria-label="Gewinnchance Weiß"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(whiteShare * 100)}
        >
          <div className="eval-fill" style={{ height: `${whiteShare * 100}%` }} />
        </div>
        <Board
          id="analysis-board"
          fen={fen}
          orientation={orientation}
          movable={practice ? (practice.status === 'solve' || practice.status === 'wrong' ? sideOfFen(fen) : 'none') : 'both'}
          onMove={onMove}
          lastMove={last ? { from: last.from, to: last.to } : null}
          arrows={arrows}
        />
      </div>
      {engineError && <ErrorNote>{engineError}</ErrorNote>}

      {!practice && (
        <div className="controls nav-controls">
          <button type="button" className="btn" onClick={() => goTo(0)} disabled={cursor === 0 && !variation} aria-label="Zum Anfang">
            <ChevronFirst size={22} aria-hidden="true" />
          </button>
          <button type="button" className="btn step" onClick={prev} disabled={cursor === 0 && !variation} aria-label="Zurück">
            <ChevronLeft size={26} aria-hidden="true" />
          </button>
          <button type="button" className="btn step" onClick={next} disabled={cursor >= plies.length || !!variation} aria-label="Vor">
            <ChevronRight size={26} aria-hidden="true" />
          </button>
          <button type="button" className="btn" onClick={() => goTo(plies.length)} disabled={cursor >= plies.length && !variation} aria-label="Zum Ende">
            <ChevronLast size={22} aria-hidden="true" />
          </button>
          <button type="button" className="btn" onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))} aria-label="Brett drehen">
            <ArrowUpDown size={20} aria-hidden="true" />
          </button>
        </div>
      )}

      {practice && practicePly !== null ? (
        <div className="card practice">
          <div className="practice-head">
            <strong>
              Stellung <span className="num">{practice.idx + 1}</span> von <span className="num">{practice.plies.length}</span>
            </strong>
            <button type="button" className="btn small" onClick={() => setPractice(null)}>
              <X size={16} aria-hidden="true" />
              Beenden
            </button>
          </div>
          <p>
            {sideName(sideOfFen(fen))} am Zug – finde den besten Zug.{' '}
            <span className="muted">
              In der Partie: {moveLabel(fenAt(practicePly), plies[practicePly].san)}
              {JUDGEMENT_SYMBOL[reviews[practicePly]?.judgement ?? 'good']}
            </span>
          </p>
          {practice.status === 'right' && (
            <p className="status status-solved">
              <Check size={16} strokeWidth={2.5} aria-hidden="true" />
              Richtig! Das ist der beste Zug.
            </p>
          )}
          {practice.status === 'wrong' && (
            <p className="status status-wrong">
              <X size={16} strokeWidth={2.5} aria-hidden="true" />
              Nicht der beste Zug – versuch es noch einmal.
            </p>
          )}
          {practice.status === 'shown' && (
            <p className="status">
              Lösung: {uciLineToSan(fen, [evals[practicePly]?.best ?? ''])[0]} ·{' '}
              {formatLine(fen, uciLineToSan(fen, (evals[practicePly]?.pv ?? []).slice(0, 6)))}
            </p>
          )}
          <div className="controls">
            {(practice.status === 'solve' || practice.status === 'wrong') && (
              <button type="button" className="btn" onClick={() => setPractice({ ...practice, status: 'shown' })}>
                Lösung zeigen
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={practice.idx + 1 >= practice.plies.length}
              onClick={() =>
                setPractice({
                  ...practice,
                  idx: practice.idx + 1,
                  status: 'solve',
                })
              }
            >
              Nächste Stellung
            </button>
          </div>
        </div>
      ) : (
        <>
          {review && line.moves.length > 0 && <EvalGraph wins={wins} reviews={reviews} cursor={variation ? variation.base : cursor} onSelect={goTo} />}

          {variation ? (
            <div className="variation-bar">
              <span className="pv">
                Variante:{' '}
                {formatLine(
                  fenAt(variation.base),
                  varPlies.map((p) => p.san),
                )}
              </span>
              <button type="button" className="btn small primary" onClick={() => setVariation(null)}>
                Zurück zur Partie
              </button>
            </div>
          ) : (
            curReview && (
              <div className={`move-info j-${curReview.judgement}`}>
                <div className="move-info-text">
                  <span className="move-info-title">
                    <strong>
                      {moveLabel(fenAt(cursor - 1), plies[cursor - 1].san)}
                      {curReview.judgement !== 'best' && JUDGEMENT_SYMBOL[curReview.judgement]}
                    </strong>
                    <span className="move-info-verdict">
                      {curReview.judgement === 'best' && <Star size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />}
                      {JUDGEMENT_LABEL[curReview.judgement]}
                    </span>
                  </span>
                  <span className="move-info-detail muted num">
                    {curBestSan && curReview.judgement !== 'best' && <span className="better">Besser {curBestSan}</span>}
                    <span>
                      {evalText(evals[cursor - 1])} → {evalText(evals[cursor])}
                    </span>
                  </span>
                </div>
                <div className="row-actions">
                  {curCtx && (
                    <button type="button" className="btn small" onClick={() => void share(buildMovePrompt(curCtx))}>
                      <Copy size={16} aria-hidden="true" />
                      Für Claude kopieren
                    </button>
                  )}
                  {apiKey && curCtx && (
                    <button type="button" className="btn small" disabled={aiBusy !== null} onClick={() => void explain(curSlot, buildMovePrompt(curCtx))}>
                      {aiBusy === curSlot ? <Spinner size={16} /> : <MessageSquareText size={16} aria-hidden="true" />}
                      {aiBusy === curSlot ? 'KI denkt…' : explanations[curSlot] ? 'Neu erklären' : 'KI erklären'}
                    </button>
                  )}
                </div>
              </div>
            )
          )}
          {!variation && curReview && explanations[curSlot] && (
            <div className="card ai-card">
              <AiAnswer text={explanations[curSlot].text} />
            </div>
          )}
          {!variation && shown && pvSan.length > 0 && engineOn && <p className="pv">{formatLine(fen, pvSan)}</p>}
          {variation && shown && pvSan.length > 0 && <p className="pv">{formatLine(fen, pvSan)}</p>}
        </>
      )}

      {aiError && <ErrorNote>{aiError}</ErrorNote>}
      {toast && (
        <p className="toast" role="status">
          <Check size={16} aria-hidden="true" />
          {toast}
        </p>
      )}

      {!practice && movePairs.length > 0 && (
        <ol className="move-list review-moves" ref={moveListRef}>
          {movePairs.map((row) => (
            <li key={`${row.no}-${row.w?.idx ?? row.b?.idx}`}>
              <span className="move-no">{row.no}.</span>
              {row.w ? moveButton(row.w) : <span>…</span>}
              {row.b ? moveButton(row.b) : <span />}
            </li>
          ))}
        </ol>
      )}

      {!practice && line.moves.length > 0 && (
        <div className="card review-card">
          <div className="review-head">
            <h2>Partie-Analyse</h2>
            {accuracy && (
              <div className="accuracy">
                <span className="acc acc-w" title="Genauigkeit Weiß">
                  <span className="side-swatch white" aria-hidden="true" />
                  <span className="sr-only">Weiß </span>
                  {accuracy.w?.toFixed(0) ?? '–'} %
                </span>
                <span className="acc acc-b" title="Genauigkeit Schwarz">
                  <span className="side-swatch black" aria-hidden="true" />
                  <span className="sr-only">Schwarz </span>
                  {accuracy.b?.toFixed(0) ?? '–'} %
                </span>
              </div>
            )}
          </div>

          {running ? (
            <div className="progress-row">
              <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <span className="muted num">
                {progress.done}/{progress.total}
              </span>
              <button type="button" className="btn small danger" onClick={cancelReview}>
                Abbrechen
              </button>
            </div>
          ) : (
            !complete && (
              <div className="controls">
                <button type="button" className="btn primary" onClick={() => startReview()} disabled={!review}>
                  <ChartSpline size={18} aria-hidden="true" />
                  {doneReviews.length > 0 ? 'Analyse fortsetzen' : 'Partie analysieren'} (Tiefe {reviewDepth})
                </button>
              </div>
            )
          )}
          {reviewError && <ErrorNote>{reviewError}</ErrorNote>}

          {complete && (
            <>
              <table className="counts">
                <tbody>
                  {(['w', 'b'] as Side[]).map((s) => (
                    <tr key={s}>
                      <th>
                        <span className={`side-swatch ${s === 'w' ? 'white' : 'black'}`} aria-hidden="true" />
                        {sideName(s)}
                      </th>
                      <td className="j-inaccuracy">{counts[s].inaccuracy} ?!</td>
                      <td className="j-mistake">{counts[s].mistake} ?</td>
                      <td className="j-blunder">{counts[s].blunder} ??</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 className="sub">Schlüsselmomente</h3>
              {moments.length === 0 ? (
                <p className="muted">Keine Fehler oder Patzer – stark gespielt!</p>
              ) : (
                <div className="moments">
                  {moments.map((m) => (
                    <button
                      key={m.ply}
                      type="button"
                      className={`chip moment j-${m.judgement}${cursor === m.ply + 1 && !variation ? ' current' : ''}`}
                      onClick={() => goTo(m.ply + 1)}
                    >
                      {moveLabel(fenAt(m.ply), plies[m.ply].san)}
                      {JUDGEMENT_SYMBOL[m.judgement]}
                    </button>
                  ))}
                </div>
              )}

              <div className="controls">
                <button type="button" className="btn small" onClick={() => void share(gamePrompt())}>
                  <Copy size={16} aria-hidden="true" />
                  Partie für Claude kopieren
                </button>
                {apiKey && (
                  <button type="button" className="btn small" disabled={aiBusy !== null} onClick={() => void explain('game', gamePrompt())}>
                    {aiBusy === 'game' ? <Spinner size={16} /> : <MessageSquareText size={16} aria-hidden="true" />}
                    {aiBusy === 'game' ? 'KI denkt…' : explanations.game ? 'Partie neu erklären' : 'KI: Partie erklären'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn small"
                  disabled={practiceList.length === 0}
                  onClick={() =>
                    setPractice({
                      plies: practiceList,
                      idx: 0,
                      status: 'solve',
                    })
                  }
                  title={`Fehler und Patzer von ${sideName(mySide)} (Brettausrichtung)`}
                >
                  <Target size={16} aria-hidden="true" />
                  Meine Fehler üben ({practiceList.length})
                </button>
              </div>
              {explanations.game && <AiAnswer text={explanations.game.text} />}
            </>
          )}
        </div>
      )}

      {!practice && (
        <div className="controls analysis-tools">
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
          <button type="button" className={`btn${loadOpen ? ' pressed' : ''}`} aria-expanded={loadOpen} onClick={() => setLoadOpen((o) => !o)}>
            <ClipboardPaste size={18} aria-hidden="true" />
            Laden
          </button>
          <button type="button" className="btn" onClick={() => openLine({ startFen: START_FEN, moves: [] }, 0)}>
            <Plus size={18} aria-hidden="true" />
            Neu
          </button>
          <button
            type="button"
            className={`btn icon${settingsOpen ? ' pressed' : ''}`}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((o) => !o)}
            aria-label="Einstellungen"
          >
            <Settings2 size={20} aria-hidden="true" />
          </button>
        </div>
      )}

      {loadOpen && !practice && (
        <div className="card">
          <label className="block-label">
            FEN oder PGN einfügen
            <textarea rows={4} value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} />
          </label>
          {loadError && <ErrorNote>{loadError}</ErrorNote>}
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
              <Copy size={18} aria-hidden="true" />
              FEN kopieren
            </button>
          </div>
          <p className="fen muted">{fen}</p>
        </div>
      )}

      {settingsOpen && !practice && (
        <div className="card settings">
          <h2>Einstellungen Analyse</h2>
          <label className="select">
            Tiefe der Partie-Analyse
            <select
              value={reviewDepth}
              onChange={(e) => {
                const d = Number(e.target.value);
                setReviewDepth(d);
                void setSetting('review-depth', d);
              }}
            >
              {REVIEW_DEPTHS.map((d) => (
                <option key={d} value={d}>
                  {d}
                  {d === REVIEW_DEPTH_DEFAULT ? ' (Standard)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block-label">
            Anthropic-API-Key (optional)
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-ant-…"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
            />
          </label>
          <p className="muted small-text">
            Der Schlüssel wird nur lokal auf diesem Gerät gespeichert und ausschließlich direkt an api.anthropic.com gesendet. Mit Schlüssel erklärt die KI Züge
            direkt in der App (Kosten laufen über dein Anthropic-Konto). Ohne Schlüssel kannst du die Prompts mit „Für Claude kopieren“ teilen.
          </p>
          <div className="controls">
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const k = apiKeyInput.trim();
                setApiKey(k);
                void setSetting(API_KEY_SETTING, k);
                setToast(k ? 'API-Key gespeichert' : 'API-Key entfernt');
                window.setTimeout(() => setToast(null), 2500);
              }}
            >
              Speichern
            </button>
            {apiKey && (
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  setApiKey('');
                  setApiKeyInput('');
                  void setSetting(API_KEY_SETTING, '');
                }}
              >
                Entfernen
              </button>
            )}
          </div>
          <p className="muted small-text">
            Brettausrichtung: {username ? `Chess.com-Name „${username}“ erkannt.` : 'Kein Chess.com-Benutzername gespeichert.'} Partien werden aus Sicht des
            eigenen Spielers gezeigt.
          </p>
        </div>
      )}
    </div>
  );
}
