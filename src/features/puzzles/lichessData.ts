/**
 * Lädt die Lichess-Puzzles aus public/puzzles/ (erzeugt von einer GitHub Action).
 *
 * Format:
 *  - puzzles/index.json: Übersicht über Rating-Buckets (100er-Schritte) und Themen
 *  - puzzles/r{bucket}.json: Liste von [id, fen, moves, rating, themes, popularity],
 *    moves/themes als Leerzeichen-getrennte Strings
 *
 * Der Index-Parser ist bewusst tolerant gegenüber kleinen Formatvarianten. Puzzles
 * werden nie erfunden: Fehlen die Dateien, meldet die Quelle einfach "keine Daten".
 */
import { getItem, setItem } from '../../lib/storage';
import type { Puzzle } from '../../lib/types';
import { toPuzzle } from './importPuzzles';
import { isPlayable, matchesFilter, type PuzzleFilter } from './trainer';

export type PuzzleTuple = [id: string, fen: string, moves: string, rating: number, themes: string, popularity: number];

export interface BucketInfo {
  /** Untere Grenze der Wertung (z. B. 1200 für 1200–1299). */
  rating: number;
  file: string;
  count?: number;
}

export interface ThemeInfo {
  name: string;
  count?: number;
}

export interface PuzzleIndex {
  buckets: BucketInfo[];
  themes: ThemeInfo[];
  total?: number;
  /** Kennung des Datenstands (für den Offline-Cache). */
  version: string;
}

/** Puzzle-Kandidat mit den für die Auswahl nötigen Feldern; das Puzzle selbst wird erst bei Bedarf geprüft. */
export interface Candidate {
  id: string;
  rating: number;
  themes: string[];
  raw: unknown;
}

const BUCKET_SIZE = 100;

function bucketFromKey(key: unknown, file?: unknown): BucketInfo | null {
  let n = Number(key);
  if (!Number.isFinite(n) && typeof file === 'string') n = Number(/r(\d+)\.json$/.exec(file)?.[1]);
  if (!Number.isFinite(n) || n < 0) return null;
  // "r12.json" könnte als Bucket-Nummer statt Wertung gemeint sein.
  const rating = n < 50 ? n * BUCKET_SIZE : n;
  return { rating, file: typeof file === 'string' && file ? file : `r${n}.json` };
}

function parseBucketEntry(entry: unknown): BucketInfo | null {
  if (typeof entry === 'number' || typeof entry === 'string') {
    if (typeof entry === 'string' && /\.json$/.test(entry)) return bucketFromKey(undefined, entry);
    return bucketFromKey(entry);
  }
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as Record<string, unknown>;
  const b = bucketFromKey(e.bucket ?? e.rating ?? e.min ?? e.from ?? e.id, e.file ?? e.path ?? e.url);
  if (!b) return null;
  const count = Number(e.count ?? e.n ?? e.size);
  return Number.isFinite(count) ? { ...b, count } : b;
}

function parseThemes(raw: unknown): ThemeInfo[] {
  if (Array.isArray(raw)) {
    return raw
      .map((t): ThemeInfo | null => {
        if (typeof t === 'string') return { name: t };
        if (Array.isArray(t) && typeof t[0] === 'string') return { name: t[0], count: Number(t[1]) || undefined };
        if (t && typeof t === 'object') {
          const o = t as Record<string, unknown>;
          const name = o.name ?? o.theme ?? o.id;
          return typeof name === 'string' ? { name, count: Number(o.count) || undefined } : null;
        }
        return null;
      })
      .filter((t): t is ThemeInfo => !!t);
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>).map(([name, count]) => ({ name, count: Number(count) || undefined }));
  }
  return [];
}

export function parseIndex(raw: unknown): PuzzleIndex | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawBuckets = r.buckets ?? r.files ?? r.ratings;
  let buckets: BucketInfo[] = [];
  if (Array.isArray(rawBuckets)) {
    buckets = rawBuckets.map(parseBucketEntry).filter((b): b is BucketInfo => !!b);
  } else if (rawBuckets && typeof rawBuckets === 'object') {
    buckets = Object.entries(rawBuckets as Record<string, unknown>)
      .map(([key, v]) => {
        if (v && typeof v === 'object') return parseBucketEntry({ bucket: key, ...(v as object) });
        const b = bucketFromKey(key);
        const count = Number(v);
        return b && Number.isFinite(count) ? { ...b, count } : b;
      })
      .filter((b): b is BucketInfo => !!b);
  }
  buckets = buckets.filter((b) => b.count === undefined || b.count > 0).sort((a, b) => a.rating - b.rating);
  if (!buckets.length) return null;
  const themes = parseThemes(r.themes).sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name));
  const total = Number(r.total ?? r.count);
  const version = String(r.version ?? r.generated ?? r.generatedAt ?? r.updated ?? `${buckets.length}:${Number.isFinite(total) ? total : ''}`);
  return { buckets, themes, total: Number.isFinite(total) ? total : undefined, version };
}

/** Wandelt einen Bucket-Eintrag in einen Kandidaten um (ohne die teure FEN-Prüfung). */
export function toCandidate(raw: unknown): Candidate | null {
  if (Array.isArray(raw)) {
    const [id, , , rating, themes] = raw as unknown[];
    if (typeof id !== 'string' || !Number.isFinite(Number(rating))) return null;
    return { id, rating: Number(rating), themes: String(themes ?? '').split(/\s+/).filter(Boolean), raw };
  }
  const p = toPuzzle(raw);
  return p ? { id: p.id, rating: p.rating, themes: p.themes, raw: p } : null;
}

export function parseBucket(raw: unknown): Candidate[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as Record<string, unknown>).puzzles : null;
  if (!Array.isArray(list)) return [];
  return list.map(toCandidate).filter((c): c is Candidate => !!c);
}

/** Vollständiges, geprüftes Puzzle aus einem Kandidaten (null, wenn ungültig). */
export function candidateToPuzzle(c: Candidate): Puzzle | null {
  const raw = c.raw;
  const p = Array.isArray(raw)
    ? toPuzzle({ id: raw[0], fen: raw[1], moves: raw[2], rating: raw[3], themes: raw[4], popularity: raw[5] })
    : toPuzzle(raw);
  return p && isPlayable(p) ? p : null;
}

/** Buckets sortiert nach Nähe zur Spielerwertung. */
export function bucketOrder(buckets: BucketInfo[], rating: number): BucketInfo[] {
  const dist = (b: BucketInfo) => Math.abs(b.rating + BUCKET_SIZE / 2 - rating);
  return [...buckets].sort((a, b) => dist(a) - dist(b));
}

export interface PickOptions {
  rating: number;
  played: ReadonlySet<string>;
  filter: PuzzleFilter;
  /** Zufallsquelle (für Tests). */
  random?: () => number;
  /** Aus wie vielen der wertungsnächsten Kandidaten zufällig gewählt wird. */
  spread?: number;
}

/** Wählt ein noch nicht gespieltes, zum Filter passendes Puzzle möglichst nahe an der Wertung. */
export function pickCandidate(cands: readonly Candidate[], o: PickOptions): Puzzle | null {
  const random = o.random ?? Math.random;
  let pool = cands
    .filter((c) => !o.played.has(c.id) && matchesFilter(c.themes, o.filter))
    .sort((a, b) => Math.abs(a.rating - o.rating) - Math.abs(b.rating - o.rating));
  while (pool.length) {
    const window = Math.min(pool.length, o.spread ?? 20);
    const i = Math.floor(random() * window);
    const p = candidateToPuzzle(pool[i]);
    if (p) return p;
    pool = pool.filter((_, j) => j !== i);
  }
  return null;
}

// ---------- Laden ----------

export type Fetcher = (url: string) => Promise<unknown>;

const defaultFetcher: Fetcher = async (url) => {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const CACHE_PREFIX = 'puzzle-cache:';

export interface SourceOptions {
  baseUrl?: string;
  fetcher?: Fetcher;
  /** Offline-Cache in IndexedDB (in Tests abschaltbar). */
  cache?: boolean;
}

export class LichessPuzzleSource {
  private readonly baseUrl: string;
  private readonly fetcher: Fetcher;
  private readonly useCache: boolean;
  private index: PuzzleIndex | null = null;
  private readonly buckets = new Map<string, Promise<Candidate[]>>();

  constructor(o: SourceOptions = {}) {
    const base = o.baseUrl ?? import.meta.env.BASE_URL ?? '/';
    this.baseUrl = `${base.endsWith('/') ? base : `${base}/`}puzzles/`;
    this.fetcher = o.fetcher ?? defaultFetcher;
    this.useCache = o.cache ?? true;
  }

  /** Lädt den Index (Netz zuerst, sonst Offline-Cache). null = keine Puzzle-Daten vorhanden. */
  async loadIndex(): Promise<PuzzleIndex | null> {
    let index: PuzzleIndex | null = null;
    try {
      const raw = await this.fetcher(`${this.baseUrl}index.json`);
      index = parseIndex(raw);
      if (index && this.useCache) await setItem(`${CACHE_PREFIX}index`, raw).catch(() => undefined);
    } catch {
      if (this.useCache) index = parseIndex(await getItem(`${CACHE_PREFIX}index`).catch(() => undefined));
    }
    this.index = index;
    this.buckets.clear();
    return index;
  }

  getIndex(): PuzzleIndex | null {
    return this.index;
  }

  private loadBucket(b: BucketInfo): Promise<Candidate[]> {
    let p = this.buckets.get(b.file);
    if (!p) {
      p = this.fetchBucket(b).catch(() => {
        this.buckets.delete(b.file);
        return [];
      });
      this.buckets.set(b.file, p);
    }
    return p;
  }

  private async fetchBucket(b: BucketInfo): Promise<Candidate[]> {
    const version = this.index?.version ?? '';
    const key = `${CACHE_PREFIX}${b.file}`;
    if (this.useCache) {
      const cached = await getItem<{ version: string; data: unknown }>(key).catch(() => undefined);
      if (cached && cached.version === version) return parseBucket(cached.data);
    }
    try {
      const data = await this.fetcher(`${this.baseUrl}${b.file.replace(/^.*\//, '')}`);
      if (this.useCache) await setItem(key, { version, data }).catch(() => undefined);
      return parseBucket(data);
    } catch (e) {
      // Offline: notfalls eine ältere Version aus dem Cache verwenden.
      if (this.useCache) {
        const cached = await getItem<{ version: string; data: unknown }>(key).catch(() => undefined);
        if (cached) return parseBucket(cached.data);
      }
      throw e;
    }
  }

  /** Sucht in den Buckets, beginnend beim wertungsnächsten, ein passendes neues Puzzle. */
  async pick(o: PickOptions): Promise<Puzzle | null> {
    const index = this.index ?? (await this.loadIndex());
    if (!index) return null;
    for (const b of bucketOrder(index.buckets, o.rating)) {
      const p = pickCandidate(await this.loadBucket(b), o);
      if (p) return p;
    }
    return null;
  }
}
