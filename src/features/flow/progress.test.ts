import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS,
  comboMultiplier,
  comboTier,
  countForToday,
  DAILY_BONUS_XP,
  DEFAULT_FLOW,
  dayKey,
  gameXp,
  levelInfo,
  newlyUnlocked,
  normalizeDay,
  prevDayKey,
  puzzleXp,
  sprintBonus,
  breakCombo,
  parseFlowState,
  rewardAnalysis,
  rewardGame,
  rewardMistakeFixed,
  rewardSolve,
  rewardSprint,
  xpForLevel,
  type FlowState,
} from './progress';

const state = (patch: Partial<FlowState> = {}): FlowState => ({ ...DEFAULT_FLOW, enabled: true, ...patch });

describe('Level', () => {
  it('beginnt bei Level 1 und steigt mit wachsendem Bedarf', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(100);
    expect(xpForLevel(3)).toBe(240);
    const steps = [1, 2, 3, 4, 5].map((l) => xpForLevel(l + 1) - xpForLevel(l));
    expect(steps).toEqual([100, 140, 180, 220, 260]);
  });

  it('berechnet Fortschritt innerhalb des Levels', () => {
    expect(levelInfo(0)).toMatchObject({ level: 1, into: 0, needed: 100, pct: 0 });
    expect(levelInfo(99).level).toBe(1);
    expect(levelInfo(100)).toMatchObject({ level: 2, into: 0, needed: 140 });
    expect(levelInfo(170).pct).toBeCloseTo(0.5, 5);
  });

  it('verträgt ungültige Werte', () => {
    expect(levelInfo(-50).level).toBe(1);
    expect(levelInfo(12.9).level).toBe(1);
  });
});

describe('Kombo', () => {
  it('Stufen wechseln bei 3, 5 und 8', () => {
    expect([0, 2, 3, 4, 5, 7, 8, 20].map(comboTier)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it('Multiplikator wächst um 0,1 je Lösung und ist bei 1,9 gedeckelt', () => {
    expect(comboMultiplier(0)).toBe(1);
    expect(comboMultiplier(1)).toBe(1);
    expect(comboMultiplier(2)).toBe(1.1);
    expect(comboMultiplier(6)).toBe(1.5);
    expect(comboMultiplier(10)).toBe(1.9);
    expect(comboMultiplier(99)).toBe(1.9);
  });
});

describe('XP', () => {
  it('saubere Lösung zählt mit Multiplikator, unsaubere halb', () => {
    expect(puzzleXp({ rating: 1200, clean: true, combo: 1 })).toBe(18);
    expect(puzzleXp({ rating: 1200, clean: true, combo: 6 })).toBe(27);
    expect(puzzleXp({ rating: 1200, clean: false, combo: 6 })).toBe(9);
  });

  it('gibt mindestens 3 XP', () => {
    expect(puzzleXp({ rating: 0, clean: false, combo: 0 })).toBeGreaterThanOrEqual(3);
  });

  it('Partien: Sieg > Remis > Niederlage, stärkere Engine bringt mehr', () => {
    expect(gameXp('win', 3)).toBeGreaterThan(gameXp('draw', 3));
    expect(gameXp('draw', 3)).toBeGreaterThan(gameXp('loss', 3));
    expect(gameXp('win', 8)).toBeGreaterThan(gameXp('win', 2));
  });

  it('Sprint-Bonus nur bei neuem Bestwert mit mindestens einem Punkt', () => {
    expect(sprintBonus(10, false)).toBe(30);
    expect(sprintBonus(10, true)).toBe(55);
    expect(sprintBonus(40, false)).toBe(30);
    expect(sprintBonus(0, true)).toBe(0);
  });
});

describe('Tagesziel', () => {
  it('Tagesschlüssel und Vortag', () => {
    expect(dayKey(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(prevDayKey('2026-03-01')).toBe('2026-02-28');
    expect(prevDayKey('2026-01-01')).toBe('2025-12-31');
  });

  it('setzt den Zähler am neuen Tag zurück und hält die Serie bei gestern', () => {
    const s = state({ day: '2026-05-10', dayCount: 4, dayStreak: 2, lastGoalDay: '2026-05-10' });
    const n = normalizeDay(s, '2026-05-11');
    expect(n).toMatchObject({ day: '2026-05-11', dayCount: 0, dayStreak: 2 });
  });

  it('beendet die Serie erst nach einem ganz verpassten Tag', () => {
    const s = state({ day: '2026-05-10', dayStreak: 4, lastGoalDay: '2026-05-10' });
    expect(normalizeDay(s, '2026-05-12').dayStreak).toBe(0);
  });

  it('meldet das Ziel genau einmal und gibt den Bonus', () => {
    let s = normalizeDay(state({ dailyGoal: 3 }), '2026-05-11');
    const hits: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const r = countForToday(s, '2026-05-11');
      hits.push(r.goalReached);
      s = r.state;
    }
    expect(hits).toEqual([false, false, true, false, false]);
    expect(s.dayStreak).toBe(1);
    expect(s.xp).toBe(DAILY_BONUS_XP);
    expect(s.dayCount).toBe(5);
  });

  it('zählt die Serie an aufeinanderfolgenden Tagen weiter', () => {
    let s = normalizeDay(state({ dailyGoal: 1 }), '2026-05-11');
    s = countForToday(s, '2026-05-11').state;
    s = countForToday(s, '2026-05-12').state;
    expect(s.dayStreak).toBe(2);
    s = countForToday(s, '2026-05-14').state;
    expect(s.dayStreak).toBe(1);
  });
});

describe('Erfolge', () => {
  it('Ids sind eindeutig', () => {
    const ids = ACHIEVEMENTS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('meldet nur neu erfüllte Erfolge', () => {
    const s = state({ solved: 1, bestCombo: 1 });
    expect(newlyUnlocked(s).map((a) => a.id)).toEqual(['first']);
    expect(newlyUnlocked({ ...s, achievements: ['first'] })).toEqual([]);
    expect(newlyUnlocked(state({ solved: 30, bestCombo: 5 })).map((a) => a.id)).toEqual(['first', 'combo5', 'solved25']);
  });

  it('Level-Erfolge richten sich nach den XP', () => {
    expect(newlyUnlocked(state({ xp: xpForLevel(5) })).map((a) => a.id)).toContain('level5');
    expect(newlyUnlocked(state({ xp: xpForLevel(5) - 1 })).map((a) => a.id)).not.toContain('level5');
  });
});

describe('Belohnungen', () => {
  const today = '2026-05-11';

  it('saubere Lösungen bauen die Kombo auf und steigern die XP', () => {
    let s = state();
    const xps: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = rewardSolve(s, { rating: 1200, clean: true }, today);
      xps.push(r.xp);
      s = r.state;
    }
    expect(s.combo).toBe(4);
    expect(s.bestCombo).toBe(4);
    expect(s.solved).toBe(4);
    expect(xps[3]).toBeGreaterThan(xps[0]);
  });

  it('unsaubere Lösung gibt halbe XP und lässt die Kombo unverändert', () => {
    const r = rewardSolve(state({ combo: 3, bestCombo: 3 }), { rating: 1200, clean: false }, today);
    expect(r.combo).toBe(3);
    expect(r.xp).toBe(9);
    expect(r.state.solved).toBe(1);
  });

  it('ein Fehler setzt nur die Kombo zurück', () => {
    const before = state({ combo: 6, bestCombo: 6, xp: 500, solved: 20, achievements: ['first'] });
    const after = breakCombo(before);
    expect(after).toMatchObject({ combo: 0, bestCombo: 6, xp: 500, solved: 20, achievements: ['first'] });
    expect(breakCombo(after)).toBe(after);
  });

  it('meldet Levelaufstiege und Erfolge genau einmal', () => {
    const s = state({ xp: 95, day: today });
    const r = rewardSolve(s, { rating: 1200, clean: true }, today);
    expect(r.levelUps).toEqual([2]);
    expect(r.unlocked.map((a) => a.id)).toContain('first');
    const again = rewardSolve(r.state, { rating: 1200, clean: true }, today);
    expect(again.unlocked.map((a) => a.id)).not.toContain('first');
    expect(again.levelUps).toEqual([]);
  });

  it('Tagesziel gibt den Bonus einmal und zählt ihn in die XP', () => {
    let s = normalizeDay(state({ dailyGoal: 3 }), today);
    let gained = 0;
    let reached = 0;
    for (let i = 0; i < 5; i++) {
      const r = rewardSolve(s, { rating: 1000, clean: false }, today);
      gained += r.xp;
      reached += r.goalReached ? 1 : 0;
      s = r.state;
    }
    expect(reached).toBe(1);
    expect(s.xp).toBe(gained);
    expect(s.dayStreak).toBe(1);
  });

  it('Partie, Analyse und Fehler-Üben geben XP; nur ein Sieg zählt als Sieg', () => {
    const w = rewardGame(state(), 'win', 3, today);
    expect(w.state.wins).toBe(1);
    expect(w.xp).toBe(gameXp('win', 3));
    expect(rewardGame(state(), 'loss', 3, today).state.wins).toBe(0);
    expect(rewardMistakeFixed(state(), today).xp).toBeGreaterThan(0);
    expect(rewardAnalysis(state(), today).state.dayCount).toBe(1);
  });

  it('Sprint merkt sich den Bestwert', () => {
    const a = rewardSprint(state(), 8, today);
    expect(a.newBest).toBe(true);
    expect(a.state.bestSprint).toBe(8);
    const b = rewardSprint(a.state, 5, today);
    expect(b.newBest).toBe(false);
    expect(b.state.bestSprint).toBe(8);
    expect(b.xp).toBe(sprintBonus(5, false));
  });
});

describe('Laden', () => {
  it('fällt bei Müll auf die Vorgaben zurück', () => {
    expect(parseFlowState(null)).toEqual(DEFAULT_FLOW);
    expect(parseFlowState('x')).toEqual(DEFAULT_FLOW);
    expect(parseFlowState({ xp: 'viel', enabled: 1, combo: NaN })).toEqual(DEFAULT_FLOW);
  });

  it('übernimmt gültige Felder und ergänzt neue', () => {
    const s = parseFlowState({ enabled: true, xp: 321, achievements: ['first', 7], lastGoalDay: '2026-05-10', unbekannt: 1 });
    expect(s).toMatchObject({ enabled: true, xp: 321, achievements: ['first'], lastGoalDay: '2026-05-10', dailyGoal: DEFAULT_FLOW.dailyGoal });
    expect('unbekannt' in s).toBe(false);
  });
});
