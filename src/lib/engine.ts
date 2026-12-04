/**
 * Stockfish (npm-Paket "stockfish", single-threaded Lite-WASM, ohne SharedArrayBuffer)
 * als klassischer Web Worker. Die Dateien werden vor dev/build durch
 * scripts/copy-stockfish.mjs nach public/stockfish/ kopiert.
 *
 * Anfragen werden nacheinander abgearbeitet. Eine neue Anfrage bricht eine laufende ab
 * ("stop"); deren Promise liefert dann das bis dahin beste Ergebnis.
 */
import type { EngineResult, Score } from './types';

const ENGINE_URL = `${import.meta.env.BASE_URL}stockfish/stockfish.js`;

export interface AnalyseOptions {
  /** Wird bei jeder neuen Suchtiefe mit dem Zwischenergebnis aufgerufen. */
  onInfo?: (result: EngineResult) => void;
  /** Stockfish "Skill Level" 0–20 (Standard 20 = volle Stärke). */
  skillLevel?: number;
}

type LineListener = (line: string) => void;

interface Job {
  fen: string;
  depth: number;
  opts: AnalyseOptions;
  resolve: (r: EngineResult) => void;
  reject: (e: Error) => void;
}

let worker: Worker | null = null;
let readyPromise: Promise<void> | null = null;
const listeners = new Set<LineListener>();
const queue: Job[] = [];
let running: Job | null = null;
let currentSkill = 20;

function send(cmd: string) {
  worker?.postMessage(cmd);
}

function waitFor(prefix: string): Promise<string> {
  return new Promise((resolve) => {
    const fn: LineListener = (line) => {
      if (line.startsWith(prefix)) {
        listeners.delete(fn);
        resolve(line);
      }
    };
    listeners.add(fn);
  });
}

function failAll(err: Error) {
  const jobs = running ? [running, ...queue] : [...queue];
  queue.length = 0;
  running = null;
  listeners.clear();
  worker?.terminate();
  worker = null;
  readyPromise = null;
  currentSkill = 20;
  for (const j of jobs) j.reject(err);
}

function ensureEngine(): Promise<void> {
  if (readyPromise) return readyPromise;
  worker = new Worker(ENGINE_URL);
  worker.onmessage = (e: MessageEvent) => {
    const text = typeof e.data === 'string' ? e.data : String(e.data);
    for (const line of text.split('\n')) {
      const l = line.trim();
      if (!l) continue;
      for (const fn of [...listeners]) fn(l);
    }
  };
  worker.onerror = (e) => {
    e.preventDefault();
    failAll(new Error(`Stockfish konnte nicht geladen werden: ${e.message || 'unbekannter Fehler'}`));
  };
  readyPromise = (async () => {
    const uciOk = waitFor('uciok');
    send('uci');
    await uciOk;
    const ready = waitFor('readyok');
    send('isready');
    await ready;
  })();
  return readyPromise;
}

function parseInfo(line: string, whiteToMove: boolean): EngineResult | null {
  // z. B. "info depth 12 seldepth 18 multipv 1 score cp 34 nodes ... pv e2e4 e7e5"
  const tokens = line.split(' ');
  const depthIdx = tokens.indexOf('depth');
  const scoreIdx = tokens.indexOf('score');
  const pvIdx = tokens.indexOf('pv');
  if (depthIdx < 0 || scoreIdx < 0) return null;
  const kind = tokens[scoreIdx + 1];
  const raw = Number(tokens[scoreIdx + 2]);
  if (!Number.isFinite(raw)) return null;
  const sign = whiteToMove ? 1 : -1;
  let score: Score;
  if (kind === 'cp') score = { cp: raw * sign };
  else if (kind === 'mate') score = { mate: raw === 0 ? 0 : raw * sign };
  else return null;
  const pv = pvIdx >= 0 ? tokens.slice(pvIdx + 1) : [];
  return { ...score, bestMove: pv[0] ?? '', pv, depth: Number(tokens[depthIdx + 1]) || 0 };
}

async function runJob(job: Job): Promise<void> {
  await ensureEngine();
  const whiteToMove = job.fen.split(' ')[1] !== 'b';
  const skill = Math.max(0, Math.min(20, Math.round(job.opts.skillLevel ?? 20)));
  if (skill !== currentSkill) {
    send(`setoption name Skill Level value ${skill}`);
    currentSkill = skill;
  }
  let last: EngineResult | null = null;

  await new Promise<void>((done) => {
    const fn: LineListener = (line) => {
      if (line.startsWith('info ') && line.includes(' score ')) {
        // Mehrdeutige Bound-Ausgaben ignorieren, sofern schon ein exaktes Ergebnis vorliegt.
        if (last && (line.includes('lowerbound') || line.includes('upperbound'))) return;
        const r = parseInfo(line, whiteToMove);
        if (r) {
          last = r;
          job.opts.onInfo?.(r);
        }
      } else if (line.startsWith('bestmove')) {
        listeners.delete(fn);
        const best = line.split(' ')[1] ?? '';
        const bestMove = best === '(none)' ? '' : best;
        const base: EngineResult = last ?? { cp: 0, bestMove: '', pv: [], depth: 0 };
        const pv = bestMove && base.pv[0] !== bestMove ? [bestMove] : base.pv;
        job.resolve({ ...base, bestMove, pv });
        done();
      }
    };
    listeners.add(fn);
    send(`position fen ${job.fen}`);
    send(`go depth ${Math.max(1, Math.round(job.depth))}`);
  });
}

async function pump() {
  if (running) return;
  const job = queue.shift();
  if (!job) return;
  running = job;
  try {
    await runJob(job);
  } catch (e) {
    job.reject(e instanceof Error ? e : new Error(String(e)));
  } finally {
    if (running === job) running = null;
    void pump();
  }
}

/**
 * Analysiert eine Stellung bis zur angegebenen Tiefe.
 * Bewertungen sind immer aus Sicht von Weiß angegeben.
 */
export function analyse(fen: string, depth: number, opts: AnalyseOptions = {}): Promise<EngineResult> {
  return new Promise<EngineResult>((resolve, reject) => {
    // Neuere Anfragen ersetzen wartende und brechen die laufende ab.
    for (const stale of queue.splice(0)) stale.reject(new EngineCancelled());
    queue.push({ fen, depth, opts, resolve, reject });
    if (running) send('stop');
    void pump();
  });
}

/** Bricht laufende und wartende Analysen ab. */
export function stopAnalysis(): void {
  for (const stale of queue.splice(0)) stale.reject(new EngineCancelled());
  if (running) send('stop');
}

/** Startet eine neue Partie (leert die Hash-Tabelle). */
export function newGame(): void {
  if (worker) send('ucinewgame');
}

export class EngineCancelled extends Error {
  constructor() {
    super('Analyse abgebrochen');
    this.name = 'EngineCancelled';
  }
}
