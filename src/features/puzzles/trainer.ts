/**
 * Reine Logik des Puzzle-Trainers (ohne React/DOM), damit sie mit Unit-Tests prüfbar ist.
 *
 * Ablauf eines Puzzles (Lichess-Konvention, siehe `Puzzle` in lib/types):
 * `fen` ist die Stellung VOR dem Gegnerzug `moves[0]`. Danach ist der Löser am Zug
 * (`moves[1]`, `moves[3]`, …), der Gegner antwortet automatisch (`moves[2]`, …).
 */
import { Chess } from 'chess.js';
import { parseUci, sideToMove, toUci, tryMove } from '../../lib/chess';
import type { Puzzle, Side, UciMove } from '../../lib/types';
import { isMateTheme } from './themes';

export interface PlayedMove {
  from: string;
  to: string;
  uci: string;
}

export interface PuzzlePosition {
  fen: string;
  /** Index des nächsten Zugs in `moves`. */
  step: number;
  lastMove: PlayedMove | null;
}

/** Der Löser ist die Seite, die in der Ausgangs-FEN NICHT am Zug ist. */
export function solverColor(p: Puzzle): Side {
  return sideToMove(p.fen) === 'w' ? 'b' : 'w';
}

function play(chess: Chess, uci: string): PlayedMove | null {
  const mv = tryMove(chess, parseUci(uci));
  return mv ? { from: mv.from, to: mv.to, uci: toUci(mv) } : null;
}

/** Stellung nach den ersten `step` Zügen der Lösung. */
export function positionAt(p: Puzzle, step: number): PuzzlePosition {
  const chess = new Chess(p.fen);
  let lastMove: PlayedMove | null = null;
  const n = Math.min(step, p.moves.length);
  for (let i = 0; i < n; i++) {
    const mv = play(chess, p.moves[i]);
    if (!mv) throw new Error(`Puzzle ${p.id}: Zug ${p.moves[i]} ist nicht legal`);
    lastMove = mv;
  }
  return { fen: chess.fen(), step: n, lastMove };
}

/** Stellung, in der der Löser zum ersten Mal am Zug ist (nach dem Gegnerzug). */
export function startPosition(p: Puzzle): PuzzlePosition {
  return positionAt(p, 1);
}

/** Prüft, ob alle Züge des Puzzles legal sind. */
export function isPlayable(p: Puzzle): boolean {
  if (p.moves.length < 2) return false;
  try {
    positionAt(p, p.moves.length);
    return true;
  } catch {
    return false;
  }
}

export type MoveResult =
  | { kind: 'illegal' }
  /** Falscher Zug: `fen`/`move` zeigen ihn (zum kurzen Markieren), danach zurücknehmen. */
  | { kind: 'wrong'; fen: string; move: PlayedMove }
  /**
   * Richtiger Zug. Ist das Puzzle damit nicht gelöst, enthält `reply` die automatische
   * Antwort des Gegners und die Stellung danach (Löser wieder am Zug).
   */
  | { kind: 'correct'; fen: string; move: PlayedMove; solved: boolean; reply: PuzzlePosition | null };

/**
 * Bewertet einen Zug des Lösers in der Stellung `pos`.
 * Richtig ist der erwartete Zug – oder jeder andere Zug, der sofort mattsetzt.
 */
export function evaluateMove(p: Puzzle, pos: PuzzlePosition, move: UciMove): MoveResult {
  if (pos.step >= p.moves.length) return { kind: 'illegal' };
  const chess = new Chess(pos.fen);
  const mv = tryMove(chess, move);
  if (!mv) return { kind: 'illegal' };
  const played: PlayedMove = { from: mv.from, to: mv.to, uci: toUci(mv) };
  const fen = chess.fen();
  const mate = chess.isCheckmate();
  if (played.uci !== p.moves[pos.step] && !mate) return { kind: 'wrong', fen, move: played };

  const next = pos.step + 1;
  if (mate || next >= p.moves.length) return { kind: 'correct', fen, move: played, solved: true, reply: null };

  const reply = play(chess, p.moves[next]);
  if (!reply) return { kind: 'correct', fen, move: played, solved: true, reply: null };
  return {
    kind: 'correct',
    fen,
    move: played,
    solved: next + 1 >= p.moves.length,
    reply: { fen: chess.fen(), step: next + 1, lastMove: reply },
  };
}

/** Startfeld des erwarteten Zugs (für den Tipp). */
export function hintSquare(p: Puzzle, step: number): string | null {
  const uci = p.moves[step];
  return uci ? parseUci(uci).from : null;
}

// ---------- Wertung ----------

export const START_RATING = 1200;
export const K_FACTOR = 32;

export function expectedScore(player: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - player) / 400));
}

/** Elo-Update: Puzzle gelöst = gewonnen, sonst verloren. */
export function updateRating(player: number, puzzleRating: number, won: boolean, k = K_FACTOR): number {
  return Math.round(player + k * ((won ? 1 : 0) - expectedScore(player, puzzleRating)));
}

// ---------- Filter ----------

export interface PuzzleFilter {
  /** Gewählte Themen; leer = alle. Ein Puzzle passt, wenn es mindestens eines davon hat. */
  themes: string[];
  mateOnly: boolean;
}

export const NO_FILTER: PuzzleFilter = { themes: [], mateOnly: false };

export function matchesFilter(themes: readonly string[], f: PuzzleFilter): boolean {
  if (f.mateOnly && !themes.some(isMateTheme)) return false;
  if (f.themes.length && !f.themes.some((t) => themes.includes(t))) return false;
  return true;
}

// ---------- Spielerstand ----------

export interface HistoryEntry {
  id: string;
  puzzleRating: number;
  solved: boolean;
  ratingBefore: number;
  ratingAfter: number;
  at: number;
}

export interface PlayerState {
  rating: number;
  streak: number;
  bestStreak: number;
  history: HistoryEntry[];
}

export const MAX_HISTORY = 500;

export function initialPlayer(): PlayerState {
  return { rating: START_RATING, streak: 0, bestStreak: 0, history: [] };
}

/** Verbucht das Ergebnis eines Puzzles (einmal je Puzzle). */
export function applyResult(s: PlayerState, p: Pick<Puzzle, 'id' | 'rating'>, solved: boolean, at = Date.now()): PlayerState {
  const ratingAfter = updateRating(s.rating, p.rating, solved);
  const streak = solved ? s.streak + 1 : 0;
  const entry: HistoryEntry = { id: p.id, puzzleRating: p.rating, solved, ratingBefore: s.rating, ratingAfter, at };
  return {
    rating: ratingAfter,
    streak,
    bestStreak: Math.max(s.bestStreak, streak),
    history: [...s.history, entry].slice(-MAX_HISTORY),
  };
}
