import { createStore, del, get, set, update } from 'idb-keyval';
import type { Puzzle, PuzzleAttempt, SavedGame } from './types';

const store = createStore('schach-pwa', 'kv');

const KEYS = {
  puzzles: 'puzzles',
  puzzleProgress: 'puzzle-progress',
  games: 'games',
  currentGame: 'current-game',
  setting: (name: string) => `setting:${name}`,
} as const;

// ---------- generisch ----------

export function getItem<T>(key: string): Promise<T | undefined> {
  return get<T>(key, store);
}

export function setItem<T>(key: string, value: T): Promise<void> {
  return set(key, value, store);
}

export function removeItem(key: string): Promise<void> {
  return del(key, store);
}

export async function getSetting<T>(name: string, fallback: T): Promise<T> {
  const v = await get<T>(KEYS.setting(name), store);
  return v === undefined ? fallback : v;
}

export function setSetting<T>(name: string, value: T): Promise<void> {
  return set(KEYS.setting(name), value, store);
}

// ---------- Puzzles ----------

export async function getPuzzles(): Promise<Puzzle[]> {
  return (await get<Puzzle[]>(KEYS.puzzles, store)) ?? [];
}

/** Fügt Puzzles hinzu (gleiche id wird überschrieben). Gibt die Gesamtanzahl zurück. */
export async function addPuzzles(puzzles: Puzzle[]): Promise<number> {
  let total = 0;
  await update<Puzzle[]>(
    KEYS.puzzles,
    (old) => {
      const map = new Map((old ?? []).map((p) => [p.id, p]));
      for (const p of puzzles) map.set(p.id, p);
      const next = [...map.values()];
      total = next.length;
      return next;
    },
    store,
  );
  return total;
}

export async function clearPuzzles(): Promise<void> {
  await del(KEYS.puzzles, store);
  await del(KEYS.puzzleProgress, store);
}

export async function getPuzzleProgress(): Promise<Record<string, PuzzleAttempt>> {
  return (await get<Record<string, PuzzleAttempt>>(KEYS.puzzleProgress, store)) ?? {};
}

/** Speichert nur den ersten Versuch je Puzzle (spätere Wiederholungen ändern nichts). */
export async function recordPuzzleAttempt(id: string, solved: boolean): Promise<void> {
  await update<Record<string, PuzzleAttempt>>(
    KEYS.puzzleProgress,
    (old) => {
      const next = { ...(old ?? {}) };
      if (!next[id]) next[id] = { id, solved, at: Date.now() };
      return next;
    },
    store,
  );
}

// ---------- Partien ----------

export async function getGames(): Promise<SavedGame[]> {
  const games = (await get<SavedGame[]>(KEYS.games, store)) ?? [];
  return games.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveGame(game: SavedGame): Promise<void> {
  await update<SavedGame[]>(
    KEYS.games,
    (old) => [game, ...(old ?? []).filter((g) => g.id !== game.id)],
    store,
  );
}

/** Speichert mehrere Partien in einem Schritt (gleiche id wird überschrieben). */
export async function saveGames(games: SavedGame[]): Promise<void> {
  if (games.length === 0) return;
  await update<SavedGame[]>(
    KEYS.games,
    (old) => {
      const ids = new Set(games.map((g) => g.id));
      return [...games, ...(old ?? []).filter((g) => !ids.has(g.id))];
    },
    store,
  );
}

export async function deleteGame(id: string): Promise<void> {
  await update<SavedGame[]>(KEYS.games, (old) => (old ?? []).filter((g) => g.id !== id), store);
}

export function getCurrentGame(): Promise<SavedGame | undefined> {
  return get<SavedGame>(KEYS.currentGame, store);
}

export function setCurrentGame(game: SavedGame | null): Promise<void> {
  return game ? set(KEYS.currentGame, game, store) : del(KEYS.currentGame, store);
}
