import { afterEach, describe, expect, it, vi } from 'vitest';
import { askClaude, buildMovePrompt, CLAUDE_MODEL } from './aiExplain';
import { reviewMoves } from './review';

const fenBefore = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const fenAfter = 'rnbqkbnr/pppppppp/8/8/8/7P/PPPPPPP1/RNBQKBNR b KQkq - 0 1';

describe('buildMovePrompt', () => {
  it('enthält PGN, FEN, Züge, Bewertungen und Hauptvariante', () => {
    const before = { cp: 30, best: 'e2e4', pv: ['e2e4', 'e7e5', 'g1f3'], depth: 14 };
    const after = { cp: -400, best: 'd7d5', pv: ['d7d5'], depth: 14 };
    const [review] = reviewMoves([before, after], ['h2h3'], 'w');
    const text = buildMovePrompt({ pgn: '1. h3 *', fenBefore, fenAfter, san: 'h3', review, before, after });
    expect(text).toContain('1. h3 *');
    expect(text).toContain(`FEN vor dem Zug: ${fenBefore}`);
    expect(text).toContain('Gespielter Zug: h3');
    expect(text).toContain('Bester Zug laut Engine: e4');
    expect(text).toContain('+0.30');
    expect(text).toContain('-4.00');
    expect(text).toContain('1. e4 e5 2. Nf3');
    expect(text).toContain('Patzer');
  });
});

describe('askClaude', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ruft die Messages-API mit den nötigen Headern auf und liefert den Text', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'Erklärung' }], stop_reason: 'end_turn' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(askClaude('sk-test', 'Prompt')).resolves.toBe('Erklärung');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(CLAUDE_MODEL);
    expect(body.messages[0].content).toBe('Prompt');
  });

  it('meldet einen ungültigen Schlüssel verständlich', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    await expect(askClaude('falsch', 'x')).rejects.toThrow(/API-Key ungültig/);
  });
});
