import { describe, expect, it } from 'vitest';
import { isPastMonth, openingFromEcoUrl, outcomeFor, parseChesscomGame, parsePastedPgn, type ChesscomGame } from './chesscom';

const PGN = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2024.05.12"]
[White "Alice"]
[Black "BobTheBuilder"]
[Result "0-1"]
[ECO "C20"]
[ECOUrl "https://www.chess.com/openings/Kings-Pawn-Opening-Wayward-Queen-Attack-2...Nc6"]
[WhiteElo "1210"]
[BlackElo "1254"]
[TimeControl "180+2"]
[UTCDate "2024.05.12"]
[UTCTime "18:03:11"]
[Link "https://www.chess.com/game/live/111"]

1. e4 {[%clk 0:03:01.9]} 1... e5 {[%clk 0:03:01.2]} 2. Qh5 {[%clk 0:03:02.4]} 2... Nc6 {[%clk 0:03:02.1]}
3. Bc4 g6 4. Qf3 Nf6 5. Qb3 Qe7 6. Nc3 Nd4 7. Qa4 c6 8. d3 b5 9. Bxb5 cxb5 10. Nxb5 Nxb5 0-1`;

function apiGame(extra: Partial<ChesscomGame> = {}): ChesscomGame {
  return {
    url: 'https://www.chess.com/game/live/111',
    uuid: 'abc-123',
    pgn: PGN,
    end_time: 1715537000,
    time_class: 'blitz',
    rules: 'chess',
    accuracies: { white: 61.2, black: 83.45 },
    white: { username: 'Alice', rating: 1210, result: 'resigned' },
    black: { username: 'BobTheBuilder', rating: 1254, result: 'win' },
    ...extra,
  };
}

describe('parseChesscomGame', () => {
  it('liest Spieler, Farbe, Ergebnis, Eröffnung und Genauigkeit', () => {
    const r = parseChesscomGame(apiGame(), 'bobthebuilder');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { game } = r;
    expect(game.id).toBe('chesscom:abc-123');
    expect(game.mode).toBe('import');
    expect(game.result).toBe('0-1');
    expect(game.imported).toMatchObject({
      source: 'chesscom',
      username: 'bobthebuilder',
      white: 'Alice',
      black: 'BobTheBuilder',
      whiteRating: 1210,
      blackRating: 1254,
      userColor: 'b',
      timeClass: 'blitz',
      eco: 'C20',
      opening: 'Kings Pawn Opening Wayward Queen Attack',
      accuracyWhite: 61.2,
      accuracyBlack: 83.45,
      endTime: 1715537000 * 1000,
    });
    expect(outcomeFor(game.result, game.imported!.userColor)).toBe('win');
  });

  it('erzeugt dieselbe id für dieselbe Partie (keine Duplikate)', () => {
    const a = parseChesscomGame(apiGame(), 'bobthebuilder');
    const b = parseChesscomGame(apiGame(), 'BobTheBuilder');
    expect(a.ok && b.ok && a.game.id === b.game.id).toBe(true);
  });

  it('überspringt Chess960 und andere Varianten', () => {
    expect(parseChesscomGame(apiGame({ rules: 'chess960' }), 'alice')).toEqual({ ok: false, reason: 'variant' });
    expect(parseChesscomGame(apiGame({ rules: 'threecheck' }), 'alice')).toEqual({ ok: false, reason: 'variant' });
  });

  it('meldet kaputtes PGN als ungültig', () => {
    expect(parseChesscomGame(apiGame({ pgn: '1. e4 e5 2. Ke3 Qxz9' }), 'alice')).toEqual({ ok: false, reason: 'invalid' });
    expect(parseChesscomGame(apiGame({ pgn: undefined }), 'alice')).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('parsePastedPgn', () => {
  it('parst ein eingefügtes PGN und erkennt die eigene Farbe', () => {
    const r = parsePastedPgn(PGN, 'Alice');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.game.id.startsWith('pgn:')).toBe(true);
    expect(r.game.imported).toMatchObject({ source: 'pgn', userColor: 'w', timeClass: 'blitz', whiteRating: 1210 });
    expect(outcomeFor(r.game.result, 'w')).toBe('loss');
    // gleiche Partie → gleiche id
    const again = parsePastedPgn(`  ${PGN}\n`, 'Alice');
    expect(again.ok && again.game.id === r.game.id).toBe(true);
  });

  it('akzeptiert reine Zugfolgen ohne Header', () => {
    const r = parsePastedPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.game.imported).toMatchObject({ white: 'Weiß', black: 'Schwarz', userColor: undefined });
  });

  it('lehnt leere oder ungültige Eingaben ab', () => {
    expect(parsePastedPgn('').ok).toBe(false);
    expect(parsePastedPgn('hallo welt').ok).toBe(false);
    expect(parsePastedPgn('[Variant "Chess960"]\n[FEN "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9"]\n[SetUp "1"]\n\n9. g3 *').ok).toBe(false);
  });
});

describe('Hilfsfunktionen', () => {
  it('macht Eröffnungs-URLs lesbar', () => {
    expect(openingFromEcoUrl('https://www.chess.com/openings/Sicilian-Defense-Najdorf-Variation-6.Be3-e5')).toBe('Sicilian Defense Najdorf Variation');
    expect(openingFromEcoUrl('https://www.chess.com/openings/Queens-Gambit-Declined')).toBe('Queens Gambit Declined');
    expect(openingFromEcoUrl(undefined)).toBeUndefined();
  });

  it('erkennt abgeschlossene Monate', () => {
    const now = new Date(Date.UTC(2024, 4, 15)); // Mai 2024
    expect(isPastMonth('https://api.chess.com/pub/player/x/games/2024/04', now)).toBe(true);
    expect(isPastMonth('https://api.chess.com/pub/player/x/games/2024/05', now)).toBe(false);
  });
});
