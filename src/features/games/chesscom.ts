import { Chess } from 'chess.js';
import type { ImportedGameInfo, SavedGame, Side, TimeClass } from '../../lib/types';

// ---------- Typen der öffentlichen Chess.com-API (nur die genutzten Felder) ----------

export interface ChesscomPlayer {
  username: string;
  rating?: number;
  result?: string;
}

export interface ChesscomGame {
  url?: string;
  uuid?: string;
  pgn?: string;
  end_time?: number;
  time_class?: string;
  rules?: string;
  initial_setup?: string;
  eco?: string;
  accuracies?: { white?: number; black?: number };
  white: ChesscomPlayer;
  black: ChesscomPlayer;
}

// ---------- Hilfsfunktionen ----------

const TIME_CLASSES: TimeClass[] = ['bullet', 'blitz', 'rapid', 'daily'];

export const TIME_CLASS_LABEL: Record<TimeClass, string> = {
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  daily: 'Daily',
};

/** Macht aus einer Chess.com-Eröffnungs-URL einen lesbaren Namen (ohne angehängte Züge). */
export function openingFromEcoUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const slug = url.split('?')[0].split('#')[0].replace(/\/+$/, '').split('/').pop();
  if (!slug) return undefined;
  let text: string;
  try {
    text = decodeURIComponent(slug);
  } catch {
    text = slug;
  }
  const words: string[] = [];
  for (const part of text.split('-')) {
    if (/^\d+\.|^\d+$/.test(part)) break; // ab hier folgen nur Züge
    if (part) words.push(part);
  }
  return words.length ? words.join(' ') : undefined;
}

/** Ergebnis aus Sicht einer Farbe. */
export function outcomeFor(result: string, color: Side | undefined): 'win' | 'draw' | 'loss' | null {
  if (result === '1/2-1/2') return 'draw';
  if (!color || (result !== '1-0' && result !== '0-1')) return null;
  return (result === '1-0') === (color === 'w') ? 'win' : 'loss';
}

/** Kleiner, stabiler String-Hash (FNV-1a) für Duplikat-Erkennung eingefügter PGNs. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function num(v: string | undefined): number | undefined {
  const n = Number(v);
  return v && Number.isFinite(n) ? n : undefined;
}

/** Datum aus PGN-Headern (UTCDate/Date + UTCTime/EndTime), falls lesbar. */
function dateFromHeaders(h: Record<string, string>): number | undefined {
  const d = (h.UTCDate ?? h.Date ?? '').match(/^(\d{4})\.(\d{2})\.(\d{2})$/);
  if (!d) return undefined;
  const t = (h.UTCTime ?? '00:00:00').match(/^(\d{2}):(\d{2}):(\d{2})/);
  return Date.UTC(+d[1], +d[2] - 1, +d[3], t ? +t[1] : 0, t ? +t[2] : 0, t ? +t[3] : 0);
}

// ---------- Parsen ----------

export type ParseResult = { ok: true; game: SavedGame } | { ok: false; reason: 'variant' | 'invalid' };

/** Wandelt eine Partie aus der Chess.com-API in eine speicherbare Partie um. */
export function parseChesscomGame(g: ChesscomGame, username: string): ParseResult {
  if ((g.rules && g.rules !== 'chess') || (g.initial_setup && g.initial_setup !== new Chess().fen())) {
    return { ok: false, reason: 'variant' };
  }
  if (!g.pgn) return { ok: false, reason: 'invalid' };
  const chess = new Chess();
  try {
    chess.loadPgn(g.pgn);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const h = chess.getHeaders();
  if (h.Variant && h.Variant.toLowerCase() !== 'standard') return { ok: false, reason: 'variant' };

  const user = username.toLowerCase();
  const userColor: Side | undefined =
    g.white.username?.toLowerCase() === user ? 'w' : g.black.username?.toLowerCase() === user ? 'b' : undefined;
  const endTime = g.end_time ? g.end_time * 1000 : dateFromHeaders(h);
  const timeClass = TIME_CLASSES.includes(g.time_class as TimeClass) ? (g.time_class as TimeClass) : undefined;
  const result = h.Result && h.Result !== '*' ? h.Result : resultFromPlayers(g);

  const imported: ImportedGameInfo = {
    source: 'chesscom',
    username: user,
    white: g.white.username ?? h.White ?? 'Weiß',
    black: g.black.username ?? h.Black ?? 'Schwarz',
    whiteRating: g.white.rating ?? num(h.WhiteElo),
    blackRating: g.black.rating ?? num(h.BlackElo),
    userColor,
    timeClass,
    endTime,
    eco: h.ECO,
    opening: openingFromEcoUrl(h.ECOUrl ?? g.eco),
    accuracyWhite: g.accuracies?.white,
    accuracyBlack: g.accuracies?.black,
    url: g.url ?? h.Link,
  };
  const id = `chesscom:${g.uuid ?? g.url ?? hash(g.pgn)}`;
  const at = endTime ?? Date.now();
  return { ok: true, game: { id, pgn: g.pgn, result, mode: 'import', createdAt: at, updatedAt: at, imported } };
}

const DRAW_RESULTS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

function resultFromPlayers(g: ChesscomGame): string {
  if (g.white.result === 'win') return '1-0';
  if (g.black.result === 'win') return '0-1';
  if (g.white.result && DRAW_RESULTS.has(g.white.result)) return '1/2-1/2';
  return '*';
}

/** Ein manuell eingefügtes PGN parsen. `username` (optional) bestimmt die eigene Farbe. */
export function parsePastedPgn(pgn: string, username?: string): ParseResult {
  const text = pgn.trim();
  if (!text) return { ok: false, reason: 'invalid' };
  const chess = new Chess();
  try {
    chess.loadPgn(text);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const h = chess.getHeaders();
  if (h.Variant && h.Variant.toLowerCase() !== 'standard') return { ok: false, reason: 'variant' };
  if (h.SetUp === '1' && h.FEN && h.FEN !== new Chess().fen()) return { ok: false, reason: 'variant' };
  const moves = chess.history();
  if (moves.length === 0) return { ok: false, reason: 'invalid' };

  const user = username?.toLowerCase();
  const white = h.White && h.White !== '?' ? h.White : 'Weiß';
  const black = h.Black && h.Black !== '?' ? h.Black : 'Schwarz';
  const userColor: Side | undefined = user ? (white.toLowerCase() === user ? 'w' : black.toLowerCase() === user ? 'b' : undefined) : undefined;
  const link = h.Link ?? h.Site;
  const chesscomUrl = link && /chess\.com\/game\//.test(link) ? link : undefined;
  const endTime = dateFromHeaders(h);
  const now = Date.now();

  const imported: ImportedGameInfo = {
    source: 'pgn',
    white,
    black,
    whiteRating: num(h.WhiteElo),
    blackRating: num(h.BlackElo),
    userColor,
    timeClass: timeClassFromControl(h.TimeControl),
    endTime,
    eco: h.ECO,
    opening: openingFromEcoUrl(h.ECOUrl) ?? (h.Opening && h.Opening !== '?' ? h.Opening : undefined),
    url: chesscomUrl,
  };
  // Gleicher Inhalt (Spieler, Datum, Züge) → gleiche id → kein Duplikat.
  const id = `pgn:${hash([white, black, h.Date ?? '', moves.join(' ')].join('|'))}`;
  const result = h.Result && ['1-0', '0-1', '1/2-1/2', '*'].includes(h.Result) ? h.Result : '*';
  return { ok: true, game: { id, pgn: text, result, mode: 'import', createdAt: endTime ?? now, updatedAt: now, imported } };
}

/** Grobe Zeitklasse aus einem PGN-TimeControl-Header ("180+2", "1/86400"). */
function timeClassFromControl(tc: string | undefined): TimeClass | undefined {
  if (!tc || tc === '-' || tc === '?') return undefined;
  if (tc.includes('/')) return 'daily';
  const m = tc.match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return undefined;
  const total = +m[1] + 40 * (m[2] ? +m[2] : 0); // Chess.com-Formel
  return total < 180 ? 'bullet' : total < 600 ? 'blitz' : 'rapid';
}

// ---------- Netzwerk ----------

export class ChesscomError extends Error {
  constructor(
    public kind: 'not-found' | 'rate-limit' | 'offline' | 'http',
    message: string,
  ) {
    super(message);
  }
}

const API = 'https://api.chess.com/pub';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET mit Wiederholung bei 429 (Rate-Limit). */
export async function fetchJson<T>(url: string, opts: { retries?: number; signal?: AbortSignal } = {}): Promise<T> {
  const retries = opts.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { signal: opts.signal, headers: { Accept: 'application/json' } });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      throw new ChesscomError('offline', 'Keine Verbindung zu Chess.com. Bist du offline?');
    }
    if (res.ok) return (await res.json()) as T;
    if (res.status === 404 || res.status === 410) throw new ChesscomError('not-found', 'Benutzer nicht gefunden.');
    if (res.status === 429) {
      if (attempt >= retries) throw new ChesscomError('rate-limit', 'Chess.com bremst gerade (zu viele Anfragen). Bitte gleich nochmal versuchen.');
      const retryAfter = Number(res.headers.get('Retry-After'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1500 * (attempt + 1));
      continue;
    }
    throw new ChesscomError('http', `Chess.com antwortet mit Fehler ${res.status}.`);
  }
}

/** Monats-Archive eines Spielers, neueste zuerst. */
export async function fetchArchives(username: string, signal?: AbortSignal): Promise<string[]> {
  const data = await fetchJson<{ archives?: string[] }>(`${API}/player/${encodeURIComponent(username.toLowerCase())}/games/archives`, { signal });
  return [...(data.archives ?? [])].reverse();
}

export async function fetchMonth(url: string, signal?: AbortSignal): Promise<ChesscomGame[]> {
  const data = await fetchJson<{ games?: ChesscomGame[] }>(url, { signal });
  return data.games ?? [];
}

/** "…/games/2024/05" → "Mai 2024" */
export function monthLabel(archiveUrl: string): string {
  const m = archiveUrl.match(/(\d{4})\/(\d{2})\/?$/);
  if (!m) return archiveUrl;
  return new Date(+m[1], +m[2] - 1, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
}

/** Liegt der Archivmonat vollständig in der Vergangenheit (Inhalt ändert sich nicht mehr)? */
export function isPastMonth(archiveUrl: string, now = new Date()): boolean {
  const m = archiveUrl.match(/(\d{4})\/(\d{2})\/?$/);
  if (!m) return false;
  return +m[1] * 12 + +m[2] < now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
}
