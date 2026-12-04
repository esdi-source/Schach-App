import { validateFen } from 'chess.js';
import { isUci } from '../../lib/chess';
import type { Puzzle } from '../../lib/types';

export interface ImportOptions {
  minRating?: number;
  maxRating?: number;
  /** Maximale Anzahl zu importierender Puzzles. */
  limit?: number;
  onProgress?: (imported: number, scannedLines: number) => void;
}

export interface ImportResult {
  puzzles: Puzzle[];
  skipped: number;
}

/** Prüft und normalisiert ein Puzzle-Objekt. */
export function toPuzzle(raw: unknown): Puzzle | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? r.PuzzleId ?? '').trim();
  const fen = String(r.fen ?? r.FEN ?? '').trim();
  const movesRaw = r.moves ?? r.Moves;
  const moves = Array.isArray(movesRaw)
    ? movesRaw.map(String)
    : String(movesRaw ?? '').trim().split(/\s+/).filter(Boolean);
  const themesRaw = r.themes ?? r.Themes;
  const themes = Array.isArray(themesRaw)
    ? themesRaw.map(String)
    : String(themesRaw ?? '').trim().split(/\s+/).filter(Boolean);
  const rating = Number(r.rating ?? r.Rating);
  const popularity = Number(r.popularity ?? r.Popularity ?? 0);

  if (!id || !fen || moves.length < 2) return null;
  if (!validateFen(fen).ok) return null;
  if (!moves.every(isUci)) return null;
  if (!Number.isFinite(rating)) return null;
  return { id, fen, moves, rating, themes, popularity: Number.isFinite(popularity) ? popularity : 0 };
}

/**
 * Lichess-Format:
 * PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags
 */
function parseCsvLine(line: string, columns: Record<string, number>): Puzzle | null {
  const cells = line.split(',');
  const col = (name: string) => cells[columns[name]] ?? '';
  return toPuzzle({
    id: col('PuzzleId'),
    fen: col('FEN'),
    moves: col('Moves'),
    rating: col('Rating'),
    popularity: col('Popularity'),
    themes: col('Themes'),
  });
}

const LICHESS_COLUMNS = ['PuzzleId', 'FEN', 'Moves', 'Rating', 'RatingDeviation', 'Popularity', 'NbPlays', 'Themes', 'GameUrl', 'OpeningTags'];

function inRange(p: Puzzle, o: ImportOptions) {
  return (o.minRating === undefined || p.rating >= o.minRating) && (o.maxRating === undefined || p.rating <= o.maxRating);
}

async function importCsv(file: File, o: ImportOptions): Promise<ImportResult> {
  const limit = o.limit ?? Infinity;
  const puzzles: Puzzle[] = [];
  let skipped = 0;
  let scanned = 0;
  let columns: Record<string, number> | null = null;
  let rest = '';

  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  const handle = (rawLine: string) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) return;
    scanned++;
    if (!columns) {
      if (line.startsWith('PuzzleId,')) {
        columns = Object.fromEntries(line.split(',').map((c, i) => [c.trim(), i]));
        return;
      }
      columns = Object.fromEntries(LICHESS_COLUMNS.map((c, i) => [c, i]));
    }
    const p = parseCsvLine(line, columns);
    if (!p) skipped++;
    else if (inRange(p, o)) puzzles.push(p);
  };

  try {
    while (puzzles.length < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + value).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        handle(line);
        if (puzzles.length >= limit) break;
      }
      o.onProgress?.(puzzles.length, scanned);
    }
    if (rest && puzzles.length < limit) handle(rest);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  o.onProgress?.(puzzles.length, scanned);
  return { puzzles: puzzles.slice(0, limit), skipped };
}

async function importJson(file: File, o: ImportOptions): Promise<ImportResult> {
  const data: unknown = JSON.parse(await file.text());
  const list = Array.isArray(data) ? data : [data];
  const puzzles: Puzzle[] = [];
  let skipped = 0;
  for (const item of list) {
    const p = toPuzzle(item);
    if (!p) skipped++;
    else if (inRange(p, o)) puzzles.push(p);
    if (puzzles.length >= (o.limit ?? Infinity)) break;
  }
  o.onProgress?.(puzzles.length, list.length);
  return { puzzles, skipped };
}

export function importPuzzleFile(file: File, o: ImportOptions = {}): Promise<ImportResult> {
  if (/\.zst$/i.test(file.name)) {
    return Promise.reject(new Error('Bitte die .zst-Datei zuerst entpacken (z. B. mit "unzstd") und die CSV importieren.'));
  }
  return /\.json$/i.test(file.name) ? importJson(file, o) : importCsv(file, o);
}
