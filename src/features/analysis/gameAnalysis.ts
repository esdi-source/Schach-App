/**
 * Engine-Analyse aller Stellungen einer Partie mit Fortschritt, Abbruch und
 * Speicherung in IndexedDB (pro Partie, erkennbar am Hash von Startstellung + Zügen).
 */
import { Chess } from 'chess.js';
import { analyse, EngineCancelled, stopAnalysis } from '../../lib/engine';
import { parseUci, tryMove } from '../../lib/chess';
import { getItem, setItem } from '../../lib/storage';
import type { PositionEval } from './review';

export const REVIEW_DEPTH_DEFAULT = 14;
export const REVIEW_DEPTH_MIN = 10;
export const REVIEW_DEPTH_MAX = 20;

export interface StoredReview {
  key: string;
  startFen: string;
  moves: string[];
  /** Bewertung je Stellung: [0] = Start, [i] = nach Halbzug i. null = noch nicht analysiert. */
  evals: (PositionEval | null)[];
  updatedAt: number;
}

/** KI-Erklärungen einer Partie: Schlüssel = Halbzug-Index (als String) oder 'game'. */
export type StoredExplanations = Record<string, { text: string; at: number }>;

/** cyrb53 – kurzer, stabiler String-Hash. */
function hash(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function gameKey(startFen: string, moves: string[]): string {
  return hash(`${startFen}|${moves.join(' ')}`);
}

const reviewKey = (key: string) => `review:${key}`;
const aiKey = (key: string) => `review-ai:${key}`;

export async function loadReview(startFen: string, moves: string[]): Promise<StoredReview> {
  const key = gameKey(startFen, moves);
  const stored = await getItem<StoredReview>(reviewKey(key));
  if (stored && stored.evals.length === moves.length + 1) return stored;
  return { key, startFen, moves, evals: Array.from({ length: moves.length + 1 }, () => null), updatedAt: 0 };
}

export function saveReview(review: StoredReview): Promise<void> {
  return setItem(reviewKey(review.key), { ...review, updatedAt: Date.now() });
}

export async function loadExplanations(key: string): Promise<StoredExplanations> {
  return (await getItem<StoredExplanations>(aiKey(key))) ?? {};
}

export async function saveExplanation(key: string, slot: string, text: string): Promise<StoredExplanations> {
  const all = await loadExplanations(key);
  all[slot] = { text, at: Date.now() };
  await setItem(aiKey(key), all);
  return all;
}

/** FENs aller Stellungen der Partie (Start + nach jedem Halbzug). */
export function positionsOf(startFen: string, moves: string[]): string[] {
  const chess = new Chess(startFen);
  const fens = [chess.fen()];
  for (const uci of moves) {
    if (!tryMove(chess, parseUci(uci))) break;
    fens.push(chess.fen());
  }
  return fens;
}

/** Bewertung ohne Engine für Endstellungen (Matt/Patt/Remis), sonst null. */
export function terminalEval(fen: string): PositionEval | null {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) return { mate: 0, best: '', pv: [], depth: 0 };
  if (chess.isStalemate() || chess.isInsufficientMaterial() || chess.moves().length === 0) return { cp: 0, best: '', pv: [], depth: 0 };
  return null;
}

export function isComplete(review: StoredReview, depth: number): boolean {
  return review.evals.every((e) => e !== null && (e.depth >= depth || e.best === ''));
}

export interface RunHandle {
  cancel: () => void;
  done: Promise<StoredReview>;
}

/**
 * Analysiert alle noch fehlenden Stellungen (bzw. die mit geringerer Tiefe).
 * Zwischenstände werden laufend gespeichert, ein Abbruch verliert also nichts.
 */
export function runGameAnalysis(
  review: StoredReview,
  depth: number,
  onProgress: (review: StoredReview, done: number, total: number) => void,
): RunHandle {
  let cancelled = false;
  const fens = positionsOf(review.startFen, review.moves);
  const done = (async () => {
    const evals = [...review.evals];
    let current: StoredReview = { ...review, evals };
    const needs = (i: number) => {
      const e = evals[i];
      return !e || (e.depth < depth && e.best !== '');
    };
    const total = fens.length;
    let finished = fens.filter((_, i) => !needs(i)).length;
    onProgress(current, finished, total);
    let sinceSave = 0;
    for (let i = 0; i < fens.length; i++) {
      if (cancelled) break;
      if (!needs(i)) continue;
      let ev = terminalEval(fens[i]);
      if (!ev) {
        try {
          const r = await analyse(fens[i], depth);
          if (cancelled) break; // Teilergebnis nach "stop" verwerfen
          ev = r.mate !== undefined ? { mate: r.mate, best: r.bestMove, pv: r.pv, depth: r.depth } : { cp: r.cp, best: r.bestMove, pv: r.pv, depth: r.depth };
          // Stockfish meldet bei sehr kurzen Suchen evtl. geringere Tiefe – mindestens die angeforderte merken.
          ev.depth = Math.max(ev.depth, depth);
        } catch (e) {
          if (e instanceof EngineCancelled) break;
          throw e;
        }
      }
      evals[i] = ev;
      finished++;
      current = { ...review, evals: [...evals] };
      onProgress(current, finished, total);
      if (++sinceSave >= 4) {
        sinceSave = 0;
        await saveReview(current);
      }
    }
    await saveReview(current);
    return current;
  })();
  return {
    cancel: () => {
      cancelled = true;
      stopAnalysis();
    },
    done,
  };
}
