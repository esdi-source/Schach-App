import { describe, expect, it } from 'vitest';
import type { Puzzle } from '../../lib/types';
import {
  candidateToPuzzle,
  LichessPuzzleSource,
  parseBucket,
  parseIndex,
  pickCandidate,
  bucketOrder,
  type PuzzleTuple,
} from './lichessData';
import { isMateTheme, themeLabel } from './themes';
import {
  applyResult,
  evaluateMove,
  expectedScore,
  hintSquare,
  initialPlayer,
  matchesFilter,
  positionAt,
  solverColor,
  startPosition,
  updateRating,
} from './trainer';
import { parseUci } from '../../lib/chess';

// Puzzle im Format von public/puzzles/r{bucket}.json: [id, fen, moves, rating, themes, popularity]
const TUPLE: PuzzleTuple = [
  '00008',
  'r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24',
  'f2g3 e6e7 b2b1 b3c1 b1c1 h6c1',
  1913,
  'crushing hangingPiece long middlegame',
  95,
];

// Matt in 1 mit zwei mattsetzenden Zügen (Ta8# laut Lösung, Dd8# als Alternative).
const MATE_TUPLE: PuzzleTuple = ['mate1', '6k1/1p3ppp/8/8/8/8/5PPP/R2Q2K1 b - - 0 1', 'b7b6 a1a8', 900, 'backRankMate mate mateIn1 oneMove', 80];

function puzzleOf(t: PuzzleTuple): Puzzle {
  const [c] = parseBucket([t]);
  const p = candidateToPuzzle(c);
  if (!p) throw new Error('ungültiges Puzzle');
  return p;
}

describe('Puzzle-Ablauf', () => {
  const p = puzzleOf(TUPLE);

  it('liest das Tupel-Format', () => {
    expect(p).toMatchObject({ id: '00008', rating: 1913, popularity: 95 });
    expect(p.moves).toHaveLength(6);
    expect(p.themes).toEqual(['crushing', 'hangingPiece', 'long', 'middlegame']);
  });

  it('der erste Zug ist der Gegnerzug, danach ist der Löser am Zug', () => {
    expect(solverColor(p)).toBe('w');
    const start = startPosition(p);
    expect(start.step).toBe(1);
    expect(start.lastMove).toMatchObject({ from: 'f2', to: 'g3' });
    expect(start.fen.split(' ')[1]).toBe('w');
    expect(hintSquare(p, start.step)).toBe('e6');
  });

  it('richtiger Zug führt die Gegnerantwort automatisch aus', () => {
    const r = evaluateMove(p, startPosition(p), parseUci('e6e7'));
    expect(r.kind).toBe('correct');
    if (r.kind !== 'correct') return;
    expect(r.solved).toBe(false);
    expect(r.reply?.step).toBe(3);
    expect(r.reply?.lastMove).toMatchObject({ from: 'b2', to: 'b1' });
  });

  it('falscher Zug wird erkannt, illegaler abgelehnt', () => {
    const start = startPosition(p);
    expect(evaluateMove(p, start, parseUci('h6h7')).kind).toBe('wrong');
    expect(evaluateMove(p, start, parseUci('a2a5')).kind).toBe('illegal');
  });

  it('die komplette Lösung löst das Puzzle', () => {
    let pos = startPosition(p);
    for (;;) {
      const r = evaluateMove(p, pos, parseUci(p.moves[pos.step]));
      expect(r.kind).toBe('correct');
      if (r.kind !== 'correct') return;
      if (r.solved) break;
      pos = r.reply!;
    }
    expect(positionAt(p, p.moves.length).step).toBe(6);
  });

  it('ein anderer sofort mattsetzender Zug zählt als richtig', () => {
    const m = puzzleOf(MATE_TUPLE);
    const start = startPosition(m);
    const expected = evaluateMove(m, start, parseUci('a1a8'));
    const alternative = evaluateMove(m, start, parseUci('d1d8'));
    expect(expected).toMatchObject({ kind: 'correct', solved: true });
    expect(alternative).toMatchObject({ kind: 'correct', solved: true });
    expect(evaluateMove(m, start, parseUci('d1d7')).kind).toBe('wrong');
  });

  it('Puzzles mit illegalen Zügen werden verworfen', () => {
    const [c] = parseBucket([['bad', TUPLE[1], 'f2g3 a1a8', 1500, '', 0]]);
    expect(candidateToPuzzle(c)).toBeNull();
  });
});

describe('Wertung', () => {
  it('Elo mit K=32', () => {
    expect(expectedScore(1200, 1200)).toBeCloseTo(0.5);
    expect(updateRating(1200, 1200, true)).toBe(1216);
    expect(updateRating(1200, 1200, false)).toBe(1184);
    expect(updateRating(1200, 1600, true)).toBe(1229);
    expect(updateRating(1200, 800, false)).toBe(1171);
  });

  it('Ergebnis aktualisiert Rating, Streak und Verlauf', () => {
    let s = initialPlayer();
    expect(s.rating).toBe(1200);
    s = applyResult(s, { id: 'a', rating: 1200 }, true, 1);
    s = applyResult(s, { id: 'b', rating: 1200 }, true, 2);
    expect(s.streak).toBe(2);
    s = applyResult(s, { id: 'c', rating: 1500 }, false, 3);
    expect(s.streak).toBe(0);
    expect(s.bestStreak).toBe(2);
    expect(s.history.map((h) => h.id)).toEqual(['a', 'b', 'c']);
    expect(s.history[2].ratingBefore).toBe(s.history[1].ratingAfter);
    expect(s.rating).toBe(s.history[2].ratingAfter);
  });
});

describe('Filter und Themen', () => {
  it('Themenfilter (mindestens eins) und Nur-Matt-Modus', () => {
    expect(matchesFilter(['fork', 'middlegame'], { themes: [], mateOnly: false })).toBe(true);
    expect(matchesFilter(['fork', 'middlegame'], { themes: ['pin', 'fork'], mateOnly: false })).toBe(true);
    expect(matchesFilter(['fork'], { themes: ['pin'], mateOnly: false })).toBe(false);
    expect(matchesFilter(['fork'], { themes: [], mateOnly: true })).toBe(false);
    expect(matchesFilter(['mateIn2', 'mate'], { themes: [], mateOnly: true })).toBe(true);
  });

  it('deutsche Themennamen', () => {
    expect(themeLabel('fork')).toBe('Gabel');
    expect(themeLabel('pin')).toBe('Fesselung');
    expect(themeLabel('mateIn2')).toBe('Matt in 2');
    expect(themeLabel('somethingNew')).toBe('Something new');
    expect(isMateTheme('backRankMate')).toBe(true);
    expect(isMateTheme('fork')).toBe(false);
  });
});

describe('Lichess-Daten', () => {
  it('liest verschiedene Index-Varianten', () => {
    const a = parseIndex({ buckets: [{ bucket: 1200, count: 10 }, { bucket: 1300, file: 'r1300.json', count: 5 }], themes: { fork: 3, pin: 7 } });
    expect(a?.buckets.map((b) => b.file)).toEqual(['r1200.json', 'r1300.json']);
    expect(a?.themes.map((t) => t.name)).toEqual(['pin', 'fork']);
    const b = parseIndex({ buckets: { '800': 4, '900': 0 }, themes: ['fork'] });
    expect(b?.buckets).toEqual([{ rating: 800, file: 'r800.json', count: 4 }]);
    expect(parseIndex({ buckets: [] })).toBeNull();
    expect(parseIndex('<html>')).toBeNull();
  });

  it('sortiert Buckets nach Nähe zur Wertung', () => {
    const idx = parseIndex({ buckets: [600, 1200, 1300, 1900] })!;
    expect(bucketOrder(idx.buckets, 1320).map((b) => b.rating)).toEqual([1300, 1200, 1900, 600]);
  });

  it('wählt kein bereits gespieltes Puzzle und beachtet den Filter', () => {
    const cands = parseBucket([TUPLE, MATE_TUPLE]);
    const opts = { rating: 1200, filter: { themes: [], mateOnly: false }, random: () => 0 };
    expect(pickCandidate(cands, { ...opts, played: new Set() })?.id).toBe('mate1');
    expect(pickCandidate(cands, { ...opts, played: new Set(['mate1']) })?.id).toBe('00008');
    expect(pickCandidate(cands, { ...opts, played: new Set(['mate1', '00008']) })).toBeNull();
    expect(pickCandidate(cands, { ...opts, played: new Set(), filter: { themes: ['hangingPiece'], mateOnly: false } })?.id).toBe('00008');
  });

  it('lädt Index und Buckets relativ zur BASE_URL', async () => {
    const requested: string[] = [];
    const files: Record<string, unknown> = {
      '/Schach-App/puzzles/index.json': { buckets: [{ bucket: 900, count: 1 }, { bucket: 1900, count: 1 }], themes: ['mate'] },
      '/Schach-App/puzzles/r900.json': [MATE_TUPLE],
      '/Schach-App/puzzles/r1900.json': [TUPLE],
    };
    const src = new LichessPuzzleSource({
      baseUrl: '/Schach-App/',
      cache: false,
      fetcher: async (url) => {
        requested.push(url);
        if (!(url in files)) throw new Error('404');
        return files[url];
      },
    });
    const p = await src.pick({ rating: 1850, played: new Set(), filter: { themes: [], mateOnly: false } });
    expect(p?.id).toBe('00008');
    expect(requested).toEqual(['/Schach-App/puzzles/index.json', '/Schach-App/puzzles/r1900.json']);
    const q = await src.pick({ rating: 1850, played: new Set(['00008']), filter: { themes: [], mateOnly: false } });
    expect(q?.id).toBe('mate1');
  });

  it('meldet fehlende Daten, statt Puzzles zu erfinden', async () => {
    const src = new LichessPuzzleSource({ baseUrl: '/', cache: false, fetcher: async () => Promise.reject(new Error('404')) });
    expect(await src.loadIndex()).toBeNull();
    expect(await src.pick({ rating: 1200, played: new Set(), filter: { themes: [], mateOnly: false } })).toBeNull();
  });
});
