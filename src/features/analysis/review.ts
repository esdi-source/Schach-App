/**
 * Partie-Auswertung wie bei Lichess: Gewinnwahrscheinlichkeit, Zugklassifizierung
 * und Genauigkeit pro Spieler. Reine Funktionen ohne Engine/DOM – dadurch testbar.
 *
 * Quellen (Lichess, lila): WinPercent.scala, AccuracyPercent.scala, Advice.scala.
 */
import type { Score, Side } from '../../lib/types';

/** Bewertung einer Stellung (aus Sicht von Weiß) plus Engine-Empfehlung. */
export interface PositionEval {
  /** Centipawns aus Sicht von Weiß (nur wenn kein Matt). */
  cp?: number;
  /** Matt in N; positiv = Weiß setzt matt. 0 = Seite am Zug ist matt. */
  mate?: number;
  /** Bester Zug in UCI ('' in Endstellungen). */
  best: string;
  /** Hauptvariante in UCI. */
  pv: string[];
  depth: number;
}

export type Judgement = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder';

export interface MoveReview {
  /** Index des Halbzugs (0 = erster Zug der Partie). */
  ply: number;
  color: Side;
  /** Gewinnwahrscheinlichkeit für Weiß vor/nach dem Zug (0–100). */
  winBefore: number;
  winAfter: number;
  /** Verlust an Gewinnwahrscheinlichkeit aus Sicht des Ziehenden (≥ 0). */
  loss: number;
  judgement: Judgement;
  /** Genauigkeit dieses Zuges (0–100). */
  accuracy: number;
}

export const JUDGEMENT_SYMBOL: Record<Judgement, string> = {
  best: '★',
  good: '',
  inaccuracy: '?!',
  mistake: '?',
  blunder: '??',
};

export const JUDGEMENT_LABEL: Record<Judgement, string> = {
  best: 'Bester Zug',
  good: 'Guter Zug',
  inaccuracy: 'Ungenauigkeit',
  mistake: 'Fehler',
  blunder: 'Patzer',
};

const MATE_CP = 1000;

/** Wandelt eine Bewertung in Centipawns (aus Sicht von Weiß) um, Matt = ±1000, Begrenzung ±1000. */
export function scoreToCp(score: Pick<Score, 'cp' | 'mate'> | { cp?: number; mate?: number }, whiteToMove = true): number {
  if (score.mate !== undefined) {
    if (score.mate === 0) return whiteToMove ? -MATE_CP : MATE_CP;
    return score.mate > 0 ? MATE_CP : -MATE_CP;
  }
  return Math.max(-MATE_CP, Math.min(MATE_CP, score.cp ?? 0));
}

/** Lichess: win% = 50 + 50 · (2 / (1 + exp(−0.00368208 · cp)) − 1), cp auf ±1000 begrenzt. */
export function winPercentFromCp(cp: number): number {
  const c = Math.max(-MATE_CP, Math.min(MATE_CP, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

export function winPercent(ev: { cp?: number; mate?: number }, whiteToMove = true): number {
  return winPercentFromCp(scoreToCp(ev, whiteToMove));
}

/** Genauigkeit eines Zuges aus der Gewinnwahrscheinlichkeit des Ziehenden vor/nach dem Zug (Lichess). */
export function moveAccuracy(winBeforeMover: number, winAfterMover: number): number {
  if (winAfterMover >= winBeforeMover) return 100;
  const diff = winBeforeMover - winAfterMover;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * diff) - 3.166924740191411;
  return Math.max(0, Math.min(100, raw + 1)); // +1 Unsicherheitsbonus wie bei Lichess
}

/** Klassifizierung nach Verlust an Gewinnwahrscheinlichkeit (Prozentpunkte). */
export function judge(loss: number, playedBest: boolean): Judgement {
  if (loss >= 30) return 'blunder';
  if (loss >= 20) return 'mistake';
  if (loss >= 10) return 'inaccuracy';
  return playedBest ? 'best' : 'good';
}

/**
 * Bewertet alle Züge.
 * @param evals Bewertung jeder Stellung: evals[0] = Startstellung, evals[i] = nach Halbzug i.
 * @param moves gespielte Züge in UCI (Länge = evals.length − 1).
 * @param firstColor Farbe, die den ersten Zug macht.
 */
export function reviewMoves(evals: PositionEval[], moves: string[], firstColor: Side): MoveReview[] {
  const out: MoveReview[] = [];
  for (let i = 0; i < moves.length && i + 1 < evals.length; i++) {
    const color: Side = (i % 2 === 0) === (firstColor === 'w') ? 'w' : 'b';
    const before = evals[i];
    const after = evals[i + 1];
    // Seite am Zug: vor dem Zug = color, danach = Gegner (nur für mate 0 relevant).
    const winBefore = winPercent(before, color === 'w');
    const winAfter = winPercent(after, color !== 'w');
    const mBefore = color === 'w' ? winBefore : 100 - winBefore;
    const mAfter = color === 'w' ? winAfter : 100 - winAfter;
    const loss = Math.max(0, mBefore - mAfter);
    const playedBest = !!before.best && before.best === moves[i];
    out.push({
      ply: i,
      color,
      winBefore,
      winAfter,
      loss,
      judgement: judge(loss, playedBest),
      accuracy: moveAccuracy(mBefore, mAfter),
    });
  }
  return out;
}

function stdDev(xs: number[]): number {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
  return Math.sqrt(variance);
}

function harmonicMean(xs: number[]): number {
  if (xs.length === 0) return 0;
  // Lichess rechnet mit Werten ≥ 1, damit 0 nicht alles auf 0 zieht.
  return xs.length / xs.reduce((a, x) => a + 1 / Math.max(1, x), 0);
}

function weightedMean(pairs: [number, number][]): number {
  const w = pairs.reduce((a, [, wt]) => a + wt, 0);
  if (w === 0) return 0;
  return pairs.reduce((a, [x, wt]) => a + x * wt, 0) / w;
}

export interface GameAccuracy {
  w: number | null;
  b: number | null;
}

/**
 * Genauigkeit pro Spieler wie bei Lichess: Mittel aus volatilitätsgewichtetem und
 * harmonischem Mittel der Zug-Genauigkeiten.
 */
export function gameAccuracy(reviews: MoveReview[]): GameAccuracy {
  if (reviews.length === 0) return { w: null, b: null };
  // Folge der Gewinnwahrscheinlichkeiten (Weiß) über die Partie.
  const wins = [reviews[0].winBefore, ...reviews.map((r) => r.winAfter)];
  const windowSize = Math.max(2, Math.min(8, Math.floor(reviews.length / 10)));
  const windows: number[][] = [];
  const first = wins.slice(0, windowSize);
  for (let i = 0; i < Math.min(windowSize - 2, reviews.length); i++) windows.push(first);
  for (let i = 0; i + windowSize <= wins.length; i++) windows.push(wins.slice(i, i + windowSize));
  // Bei sehr kurzen Partien kann es weniger Fenster als Züge geben.
  while (windows.length < reviews.length) windows.push(wins.slice(-windowSize));
  const weights = windows.map((w) => Math.max(0.5, Math.min(12, stdDev(w))));

  const result: GameAccuracy = { w: null, b: null };
  for (const side of ['w', 'b'] as Side[]) {
    const pairs: [number, number][] = [];
    reviews.forEach((r, i) => {
      if (r.color === side) pairs.push([r.accuracy, weights[i]]);
    });
    if (pairs.length === 0) continue;
    const wm = weightedMean(pairs);
    const hm = harmonicMean(pairs.map(([x]) => x));
    result[side] = (wm + hm) / 2;
  }
  return result;
}

/** Halbzug-Indizes aller Fehler und Patzer. */
export function keyMoments(reviews: MoveReview[]): MoveReview[] {
  return reviews.filter((r) => r.judgement === 'mistake' || r.judgement === 'blunder');
}
