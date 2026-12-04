/**
 * Ein Schach-Puzzle.
 *
 * Konvention (wie in der Lichess-Puzzle-Datenbank): `fen` ist die Stellung VOR dem
 * Zug des Gegners. `moves[0]` ist dieser Gegnerzug (wird automatisch ausgeführt),
 * danach wechseln sich Löser (`moves[1]`, `moves[3]`, …) und Gegner ab.
 */
export interface Puzzle {
  id: string;
  fen: string;
  /** Züge in UCI-Notation, z. B. "e2e4", "e7e8q". */
  moves: string[];
  rating: number;
  themes: string[];
  popularity: number;
}

export type PromotionPiece = 'q' | 'r' | 'b' | 'n';
export type Side = 'w' | 'b';

export interface UciMove {
  from: string;
  to: string;
  promotion?: PromotionPiece;
}

/** Bewertung aus Sicht von Weiß: positiv = Vorteil Weiß. */
export type Score =
  | { cp: number; mate?: undefined }
  /** Matt in N Zügen; positiv = Weiß setzt matt. 0 = Seite am Zug ist matt. */
  | { mate: number; cp?: undefined };

export type EngineResult = Score & {
  /** Bester Zug in UCI, leer wenn kein Zug möglich (Matt/Patt). */
  bestMove: string;
  /** Hauptvariante in UCI. */
  pv: string[];
  depth: number;
};

export interface SavedGame {
  id: string;
  pgn: string;
  /** "1-0", "0-1", "1/2-1/2" oder "*" */
  result: string;
  /** 'import' = von Chess.com geladen oder als PGN eingefügt (Details in `imported`). */
  mode: 'engine' | 'local' | 'import';
  /** Farbe des menschlichen Spielers im Engine-Modus. */
  playerColor?: Side;
  engineLevel?: number;
  createdAt: number;
  updatedAt: number;
  /** Nur bei mode === 'import'. */
  imported?: ImportedGameInfo;
}

export type TimeClass = 'bullet' | 'blitz' | 'rapid' | 'daily';

/** Metadaten einer importierten Partie (Chess.com oder eingefügtes PGN). */
export interface ImportedGameInfo {
  source: 'chesscom' | 'pgn';
  /** Chess.com-Benutzername (klein geschrieben), für den die Partie geladen wurde. */
  username?: string;
  white: string;
  black: string;
  whiteRating?: number;
  blackRating?: number;
  /** Farbe des eigenen Kontos, falls bekannt. */
  userColor?: Side;
  timeClass?: TimeClass;
  /** Spielende bzw. Datum der Partie (ms). */
  endTime?: number;
  eco?: string;
  opening?: string;
  accuracyWhite?: number;
  accuracyBlack?: number;
  url?: string;
}

export interface PuzzleAttempt {
  id: string;
  solved: boolean;
  at: number;
}
