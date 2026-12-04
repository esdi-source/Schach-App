/**
 * Flow-Modus: reine Spielmechanik (XP, Level, Kombo, Tagesziel, Erfolge).
 * Keine Abhängigkeit von React oder dem Browser, damit alles testbar bleibt.
 *
 * Leitlinie: Belohnen statt bestrafen. Fehler setzen nur die Kombo zurück, kosten
 * aber nie XP, Level oder Erfolge. Die Tagesserie wird ohne Warnungen oder Druck geführt.
 */

export interface FlowState {
  enabled: boolean;
  sound: boolean;
  haptics: boolean;
  /** Nächstes Puzzle startet nach einer sauberen Lösung automatisch. */
  autoNext: boolean;
  dailyGoal: number;
  xp: number;
  combo: number;
  bestCombo: number;
  solved: number;
  wins: number;
  bestSprint: number;
  /** Lokaler Kalendertag (JJJJ-MM-TT), auf den sich dayCount bezieht. */
  day: string;
  dayCount: number;
  /** Aufeinanderfolgende Tage, an denen das Tagesziel erreicht wurde. */
  dayStreak: number;
  lastGoalDay: string | null;
  achievements: string[];
}

export const DAILY_GOALS = [3, 5, 10] as const;

export const DEFAULT_FLOW: FlowState = {
  enabled: false,
  sound: true,
  haptics: true,
  autoNext: true,
  dailyGoal: 5,
  xp: 0,
  combo: 0,
  bestCombo: 0,
  solved: 0,
  wins: 0,
  bestSprint: 0,
  day: '',
  dayCount: 0,
  dayStreak: 0,
  lastGoalDay: null,
  achievements: [],
};

// ---------- Level ----------

export interface LevelInfo {
  level: number;
  /** XP innerhalb des aktuellen Levels. */
  into: number;
  /** XP, die das aktuelle Level insgesamt braucht. */
  needed: number;
  /** 0–1 */
  pct: number;
}

/** Gesamt-XP, ab der ein Level erreicht ist. Level 1 = 0, Level 2 = 100, Level 3 = 240, … */
export function xpForLevel(level: number): number {
  const n = Math.max(1, Math.floor(level)) - 1;
  return 100 * n + 20 * n * (n - 1);
}

export function levelInfo(xp: number): LevelInfo {
  const total = Math.max(0, Math.floor(xp));
  let level = 1;
  while (xpForLevel(level + 1) <= total) level++;
  const base = xpForLevel(level);
  const needed = xpForLevel(level + 1) - base;
  const into = total - base;
  return { level, into, needed, pct: into / needed };
}

// ---------- Kombo & XP ----------

export type Tier = 0 | 1 | 2 | 3;

/** Stufe der Kombo-Anzeige: 0 ruhig, 1 ab 3, 2 ab 5, 3 ab 8 in Folge. */
export function comboTier(combo: number): Tier {
  if (combo >= 8) return 3;
  if (combo >= 5) return 2;
  if (combo >= 3) return 1;
  return 0;
}

/** ×1,0 bei der ersten Lösung, +0,1 je weitere, höchstens ×1,9. */
export function comboMultiplier(combo: number): number {
  const steps = Math.min(Math.max(combo - 1, 0), 9);
  return Math.round((1 + steps * 0.1) * 10) / 10;
}

/** `combo` ist die Kombo nach dieser Lösung. Mit Fehler oder Tipp gibt es halbe XP ohne Multiplikator. */
export function puzzleXp({ rating, clean, combo }: { rating: number; clean: boolean; combo: number }): number {
  const base = 6 + Math.round(rating / 100);
  return Math.max(3, Math.round(base * (clean ? comboMultiplier(combo) : 0.5)));
}

export type GameResult = 'win' | 'draw' | 'loss' | 'casual';

export function gameXp(result: GameResult, engineLevel = 1): number {
  const lvl = Math.max(1, engineLevel);
  switch (result) {
    case 'win':
      return 30 + 5 * lvl;
    case 'draw':
      return 20 + 3 * lvl;
    case 'loss':
      return 12;
    default:
      return 15;
  }
}

export const MISTAKE_FIXED_XP = 8;
export const ANALYSIS_XP = 25;
export const DAILY_BONUS_XP = 25;

/** Zusätzlich zu den XP der einzelnen Puzzles: Abschlussbonus für den Sprint. */
export function sprintBonus(score: number, newBest: boolean): number {
  return Math.min(score, 10) * 3 + (newBest && score > 0 ? 25 : 0);
}

// ---------- Tagesziel ----------

export function dayKey(d = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function prevDayKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d - 1));
}

/** Setzt beim Tageswechsel den Tageszähler zurück; die Serie reißt nur nach einem ganz verpassten Tag. */
export function normalizeDay(s: FlowState, today: string): FlowState {
  if (s.day === today) return s;
  const alive = s.lastGoalDay !== null && (s.lastGoalDay === today || s.lastGoalDay === prevDayKey(today));
  return { ...s, day: today, dayCount: 0, dayStreak: alive ? s.dayStreak : 0 };
}

/** Zählt eine gelöste Aufgabe für heute. `goalReached` ist genau einmal pro Tag wahr. */
export function countForToday(s: FlowState, today: string): { state: FlowState; goalReached: boolean } {
  const base = normalizeDay(s, today);
  const dayCount = base.dayCount + 1;
  const goalReached = dayCount === base.dailyGoal && base.lastGoalDay !== today;
  const state: FlowState = goalReached
    ? { ...base, dayCount, dayStreak: base.dayStreak + 1, lastGoalDay: today, xp: base.xp + DAILY_BONUS_XP }
    : { ...base, dayCount };
  return { state, goalReached };
}

// ---------- Erfolge ----------

export type AchievementIcon = 'target' | 'flame' | 'zap' | 'star' | 'trophy' | 'calendar' | 'timer' | 'swords';

export interface Achievement {
  id: string;
  title: string;
  /** So wird er freigeschaltet. */
  how: string;
  icon: AchievementIcon;
  test: (s: FlowState) => boolean;
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first', title: 'Erster Treffer', how: 'Löse dein erstes Puzzle im Flow-Modus.', icon: 'target', test: (s) => s.solved >= 1 },
  { id: 'combo5', title: 'Heiß gelaufen', how: 'Löse 5 Puzzles in Folge ohne Fehler.', icon: 'flame', test: (s) => s.bestCombo >= 5 },
  { id: 'combo10', title: 'Unaufhaltsam', how: 'Löse 10 Puzzles in Folge ohne Fehler.', icon: 'zap', test: (s) => s.bestCombo >= 10 },
  { id: 'solved25', title: 'Routine', how: 'Löse 25 Puzzles.', icon: 'star', test: (s) => s.solved >= 25 },
  { id: 'solved100', title: 'Hundertschaft', how: 'Löse 100 Puzzles.', icon: 'trophy', test: (s) => s.solved >= 100 },
  { id: 'level5', title: 'Aufsteiger', how: 'Erreiche Level 5.', icon: 'star', test: (s) => levelInfo(s.xp).level >= 5 },
  { id: 'level10', title: 'Veteran', how: 'Erreiche Level 10.', icon: 'trophy', test: (s) => levelInfo(s.xp).level >= 10 },
  { id: 'goal', title: 'Tagesziel', how: 'Erreiche dein Tagesziel.', icon: 'calendar', test: (s) => s.dayStreak >= 1 },
  { id: 'streak3', title: 'Dranbleiber', how: 'Erreiche dein Tagesziel an 3 Tagen in Folge.', icon: 'calendar', test: (s) => s.dayStreak >= 3 },
  { id: 'sprint10', title: 'Sprinter', how: 'Löse im Sprint 10 Puzzles.', icon: 'timer', test: (s) => s.bestSprint >= 10 },
  { id: 'win', title: 'Erster Sieg', how: 'Gewinne eine Partie gegen Stockfish.', icon: 'swords', test: (s) => s.wins >= 1 },
];

/** Erfolge, die laut Stand neu erfüllt sind. */
export function newlyUnlocked(s: FlowState): Achievement[] {
  return ACHIEVEMENTS.filter((a) => !s.achievements.includes(a.id) && a.test(s));
}

// ---------- Belohnungen ----------

export interface Reward {
  state: FlowState;
  /** Insgesamt gutgeschriebene XP (inkl. Tagesbonus). */
  xp: number;
  combo: number;
  goalReached: boolean;
  /** Neu erreichte Level, aufsteigend. */
  levelUps: number[];
  unlocked: Achievement[];
}

function settle(start: FlowState, next: FlowState, xp: number, goalReached: boolean): Reward {
  const after: FlowState = { ...next, xp: next.xp + xp };
  const from = levelInfo(start.xp).level;
  const to = levelInfo(after.xp).level;
  const levelUps = Array.from({ length: Math.max(0, to - from) }, (_, i) => from + 1 + i);
  const unlocked = newlyUnlocked(after);
  const state = unlocked.length ? { ...after, achievements: [...after.achievements, ...unlocked.map((a) => a.id)] } : after;
  return { state, xp: xp + (goalReached ? DAILY_BONUS_XP : 0), combo: state.combo, goalReached, levelUps, unlocked };
}

/** Puzzle gelöst. Sauber = ohne Fehlversuch und ohne Tipp: zählt für die Kombo und gibt volle XP. */
export function rewardSolve(s: FlowState, o: { rating: number; clean: boolean }, today: string): Reward {
  const { state: counted, goalReached } = countForToday(s, today);
  const combo = o.clean ? counted.combo + 1 : counted.combo;
  const xp = puzzleXp({ rating: o.rating, clean: o.clean, combo });
  const next: FlowState = { ...counted, combo, bestCombo: Math.max(counted.bestCombo, combo), solved: counted.solved + 1 };
  return settle(s, next, xp, goalReached);
}

/** Falscher Zug: nur die Kombo endet. XP, Level und Erfolge bleiben unberührt. */
export function breakCombo(s: FlowState): FlowState {
  return s.combo === 0 ? s : { ...s, combo: 0 };
}

export function rewardGame(s: FlowState, result: GameResult, engineLevel: number, today: string): Reward {
  const { state: counted, goalReached } = countForToday(s, today);
  const next: FlowState = { ...counted, wins: counted.wins + (result === 'win' ? 1 : 0) };
  return settle(s, next, gameXp(result, engineLevel), goalReached);
}

/** Fehler in der Analyse richtig nachgespielt. */
export function rewardMistakeFixed(s: FlowState, today: string): Reward {
  const { state: counted, goalReached } = countForToday(s, today);
  return settle(s, counted, MISTAKE_FIXED_XP, goalReached);
}

/** Partie vollständig analysiert. */
export function rewardAnalysis(s: FlowState, today: string): Reward {
  const { state: counted, goalReached } = countForToday(s, today);
  return settle(s, counted, ANALYSIS_XP, goalReached);
}

export function rewardSprint(s: FlowState, score: number, today: string): Reward & { newBest: boolean } {
  const base = normalizeDay(s, today);
  const newBest = score > base.bestSprint;
  const next: FlowState = { ...base, bestSprint: Math.max(base.bestSprint, score) };
  return { ...settle(s, next, sprintBonus(score, newBest), false), newBest };
}

/** Lädt einen gespeicherten Stand; Unbekanntes oder Beschädigtes fällt auf die Vorgaben zurück. */
export function parseFlowState(raw: unknown): FlowState {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_FLOW };
  const r = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...DEFAULT_FLOW };
  for (const key of Object.keys(DEFAULT_FLOW) as (keyof FlowState)[]) {
    const v = r[key];
    const d = DEFAULT_FLOW[key];
    if (key === 'lastGoalDay') out[key] = typeof v === 'string' ? v : null;
    else if (key === 'achievements') out[key] = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    else if (typeof v === typeof d && (typeof v !== 'number' || Number.isFinite(v))) out[key] = v;
  }
  return out as unknown as FlowState;
}
