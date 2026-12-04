import { Chess, type Move } from 'chess.js';
import type { PromotionPiece, Score, UciMove } from './types';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const UCI_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

export function isUci(s: string): boolean {
  return UCI_RE.test(s);
}

export function parseUci(uci: string): UciMove {
  const m = UCI_RE.exec(uci);
  if (!m) throw new Error(`Ungültiger UCI-Zug: ${uci}`);
  return { from: m[1], to: m[2], promotion: m[3] as PromotionPiece | undefined };
}

export function toUci(m: { from: string; to: string; promotion?: string }): string {
  return `${m.from}${m.to}${m.promotion ?? ''}`;
}

/** Führt einen Zug aus; gibt null zurück, wenn er illegal ist. */
export function tryMove(chess: Chess, m: UciMove): Move | null {
  try {
    return chess.move({ from: m.from, to: m.to, promotion: m.promotion });
  } catch {
    return null;
  }
}

/** Wandelt eine UCI-Variante in SAN um (bricht beim ersten illegalen Zug ab). */
export function uciLineToSan(fen: string, line: string[]): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const uci of line) {
    if (!isUci(uci)) break;
    const mv = tryMove(chess, parseUci(uci));
    if (!mv) break;
    out.push(mv.san);
  }
  return out;
}

/** Formatiert SAN-Züge mit Zugnummern, beginnend bei der Stellung `fen`. */
export function formatLine(fen: string, sans: string[]): string {
  const parts = fen.split(' ');
  let moveNo = Number(parts[5]) || 1;
  let white = parts[1] !== 'b';
  const out: string[] = [];
  sans.forEach((san, i) => {
    if (white) out.push(`${moveNo}.`);
    else if (i === 0) out.push(`${moveNo}…`);
    out.push(san);
    if (!white) moveNo++;
    white = !white;
  });
  return out.join(' ');
}

export function formatScore(score: Score): string {
  if (score.mate !== undefined) {
    if (score.mate === 0) return '#';
    return `${score.mate > 0 ? '' : '-'}M${Math.abs(score.mate)}`;
  }
  const v = score.cp / 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
}

/** Anteil Weiß (0..1) für einen Bewertungsbalken. */
export function scoreToWhiteShare(score: Score): number {
  if (score.mate !== undefined) return score.mate > 0 ? 1 : score.mate < 0 ? 0 : 0.5;
  const winChance = 2 / (1 + Math.exp(-0.00368208 * score.cp)) - 1; // Lichess-Formel
  return (winChance + 1) / 2;
}

export function sideToMove(fen: string): 'w' | 'b' {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}

export function findKingSquare(chess: Chess, color: 'w' | 'b'): string | null {
  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq && sq.type === 'k' && sq.color === color) return sq.square;
    }
  }
  return null;
}

export function gameResultText(chess: Chess): string | null {
  if (chess.isCheckmate()) return chess.turn() === 'w' ? 'Schachmatt – Schwarz gewinnt' : 'Schachmatt – Weiß gewinnt';
  if (chess.isStalemate()) return 'Patt – Remis';
  if (chess.isInsufficientMaterial()) return 'Ungenügendes Material – Remis';
  if (chess.isThreefoldRepetition()) return 'Dreifache Stellungswiederholung – Remis';
  if (chess.isDraw()) return '50-Züge-Regel – Remis';
  return null;
}

export function gameResultCode(chess: Chess): string {
  if (chess.isCheckmate()) return chess.turn() === 'w' ? '0-1' : '1-0';
  if (chess.isDraw() || chess.isStalemate()) return '1/2-1/2';
  return '*';
}
