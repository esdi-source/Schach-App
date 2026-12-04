/**
 * KI-Erklärungen: kompakte Prompts mit allen Engine-Daten, Teilen/Kopieren und
 * optionaler direkter Aufruf der Anthropic-API mit eigenem Schlüssel.
 */
import { formatLine, formatScore, uciLineToSan } from '../../lib/chess';
import type { Score, Side } from '../../lib/types';
import { JUDGEMENT_LABEL, JUDGEMENT_SYMBOL, type MoveReview, type PositionEval } from './review';

export const CLAUDE_MODEL = 'claude-sonnet-5-5';
const API_URL = 'https://api.anthropic.com/v1/messages';

export const SYSTEM_PROMPT =
  'Du bist ein erfahrener Schachtrainer und erklärst Vereinsspielern (ca. 1200–1800 Elo) ihre Partien auf Deutsch. ' +
  'Stütze dich ausschließlich auf die mitgelieferten Engine-Daten (Bewertungen, beste Züge, Hauptvarianten) und die Stellung. ' +
  'Erfinde keine Züge oder Varianten, die nicht legal sind oder den Engine-Daten widersprechen; wenn du unsicher bist, sag es. ' +
  'Erkläre konkret und verständlich: Was übersieht der Zug, welche Drohung oder Taktik folgt, welcher Plan wäre besser gewesen. ' +
  'Nutze Standard-Notation mit deutschen Figurenbuchstaben (K, D, T, L, S) und halte dich kurz (höchstens ca. 250 Wörter).';

function toScore(ev: PositionEval): Score {
  return ev.mate !== undefined ? { mate: ev.mate } : { cp: ev.cp ?? 0 };
}

export function evalText(ev: PositionEval | null | undefined): string {
  if (!ev) return '?';
  if (ev.mate === 0) return 'Matt';
  return formatScore(toScore(ev));
}

export function moveLabel(fenBefore: string, san: string): string {
  const parts = fenBefore.split(' ');
  const no = Number(parts[5]) || 1;
  return parts[1] === 'b' ? `${no}… ${san}` : `${no}. ${san}`;
}

const sideName = (s: Side) => (s === 'w' ? 'Weiß' : 'Schwarz');

export interface MoveContext {
  pgn: string;
  fenBefore: string;
  fenAfter: string;
  san: string;
  review: MoveReview;
  before: PositionEval;
  after: PositionEval | null;
}

function lineSan(fen: string, pv: string[], n = 8): string {
  const sans = uciLineToSan(fen, pv.slice(0, n));
  return sans.length ? formatLine(fen, sans) : '–';
}

/** Engine-Daten zu einem Zug als kompakter Textblock. */
export function moveFacts(ctx: MoveContext): string {
  const { fenBefore, fenAfter, san, review, before, after } = ctx;
  const bestSan = before.best ? uciLineToSan(fenBefore, [before.best])[0] ?? before.best : '–';
  return [
    `Zug: ${moveLabel(fenBefore, san)} (${sideName(review.color)}) – ${JUDGEMENT_LABEL[review.judgement]}${JUDGEMENT_SYMBOL[review.judgement] ? ` ${JUDGEMENT_SYMBOL[review.judgement]}` : ''}`,
    `FEN vor dem Zug: ${fenBefore}`,
    `Gespielter Zug: ${san}`,
    `Bester Zug laut Engine: ${bestSan}`,
    `Bewertung vor dem Zug (aus Sicht von Weiß, Tiefe ${before.depth}): ${evalText(before)}`,
    `Bewertung nach dem Zug (aus Sicht von Weiß${after ? `, Tiefe ${after.depth}` : ''}): ${evalText(after)}`,
    `Gewinnwahrscheinlichkeit für ${sideName(review.color)}: ${moverWin(review.winBefore, review.color).toFixed(0)} % → ${moverWin(review.winAfter, review.color).toFixed(0)} %`,
    `Hauptvariante mit dem besten Zug: ${lineSan(fenBefore, before.pv)}`,
    after && after.pv.length ? `Beste Fortsetzung nach dem gespielten Zug: ${lineSan(fenAfter, after.pv)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function moverWin(whiteWin: number, color: Side): number {
  return color === 'w' ? whiteWin : 100 - whiteWin;
}

export function buildMovePrompt(ctx: MoveContext): string {
  return [
    'Analysiere diesen Zug aus meiner Schachpartie (Engine: Stockfish).',
    '',
    `PGN:\n${ctx.pgn}`,
    '',
    moveFacts(ctx),
    '',
    'Bitte erkläre auf Deutsch, verständlich für einen Vereinsspieler:',
    '1. Warum war der gespielte Zug schlecht (bzw. was war daran gut)? Was wird übersehen?',
    '2. Was ist die Idee hinter dem besten Zug, und welcher Plan wäre besser gewesen?',
    '3. Eine kurze Merkregel für ähnliche Stellungen.',
    'Halte dich an die Engine-Daten und erfinde keine Varianten.',
  ].join('\n');
}

export interface GameContext {
  pgn: string;
  accuracy: { w: number | null; b: number | null };
  moments: MoveContext[];
  counts: Record<Side, { inaccuracy: number; mistake: number; blunder: number }>;
}

export function buildGamePrompt(ctx: GameContext): string {
  const acc = (v: number | null) => (v === null ? '–' : `${v.toFixed(0)} %`);
  const c = ctx.counts;
  return [
    'Analysiere meine Schachpartie (Engine-Auswertung mit Stockfish).',
    '',
    `PGN:\n${ctx.pgn}`,
    '',
    `Genauigkeit: Weiß ${acc(ctx.accuracy.w)}, Schwarz ${acc(ctx.accuracy.b)}`,
    `Weiß: ${c.w.inaccuracy} Ungenauigkeiten, ${c.w.mistake} Fehler, ${c.w.blunder} Patzer`,
    `Schwarz: ${c.b.inaccuracy} Ungenauigkeiten, ${c.b.mistake} Fehler, ${c.b.blunder} Patzer`,
    '',
    ctx.moments.length ? 'Schlüsselmomente (Fehler und Patzer):' : 'Keine Fehler oder Patzer laut Engine.',
    ...ctx.moments.map((m, i) => `\n[${i + 1}]\n${moveFacts(m)}`),
    '',
    'Bitte erkläre auf Deutsch, verständlich für einen Vereinsspieler:',
    '1. Den Verlauf der Partie in wenigen Sätzen (Eröffnung, Mittelspiel, Endspiel).',
    '2. Die entscheidenden Wendepunkte: warum waren die Züge schlecht und welcher Plan wäre besser gewesen?',
    '3. Zwei bis drei konkrete Trainingstipps.',
    'Halte dich an die Engine-Daten und erfinde keine Varianten.',
  ].join('\n');
}

/** Teilen per Web Share API, sonst Zwischenablage. Liefert eine kurze Rückmeldung. */
export async function shareText(text: string, title = 'Schach-Analyse'): Promise<string> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'Geteilt';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return '';
      // sonst auf Zwischenablage ausweichen
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return 'In die Zwischenablage kopiert';
  } catch {
    // Fallback für ältere Browser
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok ? 'In die Zwischenablage kopiert' : 'Kopieren nicht möglich';
  }
}

interface ApiContentBlock {
  type: string;
  text?: string;
}

interface ApiResponse {
  content?: ApiContentBlock[];
  stop_reason?: string;
  error?: { type?: string; message?: string };
}

/**
 * Ruft die Anthropic-API direkt aus dem Browser auf (eigener API-Key des Nutzers).
 * Bei einer Ablehnung aus Sicherheitsgründen springt serverseitig automatisch ein
 * Ersatzmodell ein ("fallbacks": "default").
 */
export async function askClaude(apiKey: string, prompt: string, signal?: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 8000,
        system: SYSTEM_PROMPT,
        output_config: { effort: 'medium' },
        fallbacks: 'default',
        messages: [{ role: 'user', content: prompt }],
      }),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new Error('Keine Verbindung zur Anthropic-API (offline?).');
  }
  let data: ApiResponse = {};
  try {
    data = (await res.json()) as ApiResponse;
  } catch {
    // leerer/ungültiger Body
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error('API-Key ungültig (401). Bitte in den Einstellungen prüfen.');
    if (res.status === 429) throw new Error('Zu viele Anfragen (429). Bitte später erneut versuchen.');
    if (res.status === 529 || res.status >= 500) throw new Error(`Anthropic-API überlastet oder gestört (${res.status}). Bitte später erneut versuchen.`);
    throw new Error(data.error?.message ? `API-Fehler ${res.status}: ${data.error.message}` : `API-Fehler ${res.status}`);
  }
  if (data.stop_reason === 'refusal') throw new Error('Die KI hat die Anfrage abgelehnt.');
  const text = (data.content ?? [])
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('Leere Antwort der KI.');
  return data.stop_reason === 'max_tokens' ? `${text}\n\n(Antwort gekürzt)` : text;
}
