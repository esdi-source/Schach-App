import { describe, expect, it } from 'vitest';
import { gameAccuracy, judge, keyMoments, moveAccuracy, reviewMoves, scoreToCp, winPercent, winPercentFromCp, type PositionEval } from './review';

const ev = (cp: number, best = ''): PositionEval => ({ cp, best, pv: best ? [best] : [], depth: 14 });

describe('winPercentFromCp', () => {
  it('ist 50 bei ausgeglichener Stellung', () => {
    expect(winPercentFromCp(0)).toBe(50);
  });
  it('entspricht der Lichess-Formel', () => {
    const cp = 150;
    const expected = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
    expect(winPercentFromCp(cp)).toBeCloseTo(expected, 10);
    expect(winPercentFromCp(100)).toBeCloseTo(59.1, 1);
    expect(winPercentFromCp(300)).toBeCloseTo(75.1, 1);
  });
  it('ist symmetrisch', () => {
    expect(winPercentFromCp(-250)).toBeCloseTo(100 - winPercentFromCp(250), 10);
  });
  it('begrenzt auf ±1000 cp', () => {
    expect(winPercentFromCp(5000)).toBeCloseTo(winPercentFromCp(1000), 10);
    expect(winPercentFromCp(1000)).toBeGreaterThan(97);
  });
});

describe('scoreToCp / winPercent mit Matt', () => {
  it('Matt für Weiß = +1000, für Schwarz = −1000', () => {
    expect(scoreToCp({ mate: 3 })).toBe(1000);
    expect(scoreToCp({ mate: -2 })).toBe(-1000);
  });
  it('mate 0 hängt von der Seite am Zug ab', () => {
    expect(scoreToCp({ mate: 0 }, true)).toBe(-1000); // Weiß am Zug ist matt
    expect(scoreToCp({ mate: 0 }, false)).toBe(1000);
    expect(winPercent({ mate: 0 }, false)).toBeGreaterThan(97);
  });
});

describe('moveAccuracy', () => {
  it('ist 100 ohne Verlust', () => {
    expect(moveAccuracy(60, 60)).toBe(100);
    expect(moveAccuracy(40, 55)).toBe(100);
  });
  it('fällt mit größerem Verlust', () => {
    const a = moveAccuracy(60, 50);
    const b = moveAccuracy(60, 30);
    expect(a).toBeLessThan(100);
    expect(b).toBeLessThan(a);
    expect(moveAccuracy(100, 0)).toBe(0);
  });
});

describe('judge', () => {
  it('verwendet die Lichess-Schwellen', () => {
    expect(judge(9.9, false)).toBe('good');
    expect(judge(9.9, true)).toBe('best');
    expect(judge(10, false)).toBe('inaccuracy');
    expect(judge(20, false)).toBe('mistake');
    expect(judge(30, true)).toBe('blunder');
  });
});

describe('reviewMoves', () => {
  it('rechnet den Verlust aus Sicht des Ziehenden', () => {
    // Weiß spielt den besten Zug, Schwarz patzt, Weiß ungenau.
    const evals = [ev(20, 'e2e4'), ev(30, 'e7e5'), ev(800, 'g1f3'), ev(400, 'b8c6')];
    const moves = ['e2e4', 'd8h4', 'a2a3'];
    const r = reviewMoves(evals, moves, 'w');
    expect(r.map((x) => x.color)).toEqual(['w', 'b', 'w']);
    expect(r[0].judgement).toBe('best');
    expect(r[1].judgement).toBe('blunder');
    expect(r[1].loss).toBeCloseTo(winPercentFromCp(800) - winPercentFromCp(30), 8);
    expect(r[2].loss).toBeCloseTo(winPercentFromCp(800) - winPercentFromCp(400), 8);
    expect(r[2].judgement).toBe('inaccuracy');
    expect(keyMoments(r).map((x) => x.ply)).toEqual([1]);
  });

  it('beginnt mit Schwarz, wenn die Startstellung Schwarz am Zug hat', () => {
    const r = reviewMoves([ev(0), ev(-400)], ['e7e5'], 'b');
    expect(r[0].color).toBe('b');
    expect(r[0].loss).toBe(0);
    expect(r[0].accuracy).toBe(100);
  });

  it('behandelt Matt nach dem Zug korrekt (kein Verlust für den Mattsetzenden)', () => {
    const evals: PositionEval[] = [{ mate: 1, best: 'd8h4', pv: ['d8h4'], depth: 1 }, { mate: 0, best: '', pv: [], depth: 0 }];
    // Weiß hat Matt in 1 und setzt matt.
    const r = reviewMoves(evals, ['d8h4'], 'w');
    // Nach dem Zug ist Schwarz am Zug und matt -> Weiß gewinnt -> kein Verlust für Weiß.
    expect(r[0].loss).toBe(0);
    expect(r[0].judgement).toBe('best');
  });
});

describe('gameAccuracy', () => {
  it('ist 100 für fehlerfreies Spiel', () => {
    const evals = Array.from({ length: 21 }, () => ev(20));
    const moves = Array.from({ length: 20 }, () => 'a1a1');
    const acc = gameAccuracy(reviewMoves(evals, moves, 'w'));
    expect(acc.w).toBeCloseTo(100, 6);
    expect(acc.b).toBeCloseTo(100, 6);
  });

  it('bestraft den Spieler mit Fehlern', () => {
    const cps = [20, 20, 20, 20, 300, 300, 300, 300, 900, 900, 900];
    const evals = cps.map((c) => ev(c));
    const moves = cps.slice(1).map(() => 'a1a1');
    const acc = gameAccuracy(reviewMoves(evals, moves, 'w'));
    expect(acc.w).toBeCloseTo(100, 6);
    expect(acc.b!).toBeLessThan(80);
    expect(acc.b!).toBeGreaterThan(0);
  });

  it('liefert null ohne Züge', () => {
    expect(gameAccuracy([])).toEqual({ w: null, b: null });
  });
});
