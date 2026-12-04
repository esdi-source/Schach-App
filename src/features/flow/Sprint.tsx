import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Heart, Timer, Trophy } from 'lucide-react';
import { useFlow } from './FlowContext';

export const SPRINT_MS = 180_000;
export const SPRINT_LIVES = 3;

export interface SprintState {
  phase: 'idle' | 'running' | 'over';
  /** Verbleibende Zeit in ms. */
  remaining: number;
  lives: number;
  score: number;
  result: { xp: number; newBest: boolean } | null;
}

const IDLE: SprintState = { phase: 'idle', remaining: SPRINT_MS, lives: SPRINT_LIVES, score: 0, result: null };

/**
 * Sprint: 3 Minuten, 3 Leben, so viele Puzzles wie möglich.
 * Die Zeit wird gegen die Uhr gemessen, nicht gezählt, und läuft daher auch bei gedrosselten Timern richtig.
 */
export function useSprint(onEnd: (score: number) => { xp: number; newBest: boolean }) {
  const [state, setState] = useState<SprintState>(IDLE);
  const ref = useRef<SprintState>(IDLE);
  const endAt = useRef(0);
  const lastSecond = useRef(-1);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const flow = useFlow();
  const flowRef = useRef(flow);
  flowRef.current = flow;

  const set = useCallback((next: SprintState) => {
    ref.current = next;
    setState(next);
  }, []);

  const finish = useCallback(() => {
    const cur = ref.current;
    if (cur.phase !== 'running') return;
    const result = onEndRef.current(cur.score);
    set({ ...cur, phase: 'over', remaining: Math.max(0, endAt.current - Date.now()), result });
  }, [set]);

  const start = useCallback(() => {
    endAt.current = Date.now() + SPRINT_MS;
    lastSecond.current = -1;
    set({ ...IDLE, phase: 'running' });
    flowRef.current.sound('start');
    flowRef.current.buzz(30);
  }, [set]);

  const hit = useCallback(() => {
    const cur = ref.current;
    if (cur.phase === 'running') set({ ...cur, score: cur.score + 1 });
  }, [set]);

  /** Gibt die übrigen Leben zurück; bei 0 endet der Sprint sofort. */
  const miss = useCallback((): number => {
    const cur = ref.current;
    if (cur.phase !== 'running') return cur.lives;
    const lives = cur.lives - 1;
    set({ ...cur, lives });
    if (lives <= 0) finish();
    return lives;
  }, [set, finish]);

  const reset = useCallback(() => set(IDLE), [set]);

  const running = state.phase === 'running';
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      const left = endAt.current - Date.now();
      if (left <= 0) {
        finish();
        return;
      }
      const sec = Math.ceil(left / 1000);
      if (sec <= 5 && sec !== lastSecond.current) flowRef.current.sound('tick');
      lastSecond.current = sec;
      set({ ...ref.current, remaining: left });
    }, 200);
    return () => window.clearInterval(id);
  }, [running, finish, set]);

  return { state, start, hit, miss, reset };
}

function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function SprintStart({ best, onStart }: { best: number; onStart: () => void }) {
  return (
    <button type="button" className="sprint-start" onClick={onStart}>
      <span className="sprint-start-icon">
        <Timer size={20} aria-hidden="true" />
      </span>
      <span className="sprint-start-text">
        <strong>Sprint starten</strong>
        <span>3 Minuten, 3 Leben{best > 0 ? ` · Bestwert ${best}` : ''}</span>
      </span>
      <ChevronRight size={20} aria-hidden="true" />
    </button>
  );
}

export function SprintBar({ sprint }: { sprint: SprintState }) {
  const low = sprint.remaining <= 10_000;
  return (
    <div className="sprint-bar" role="group" aria-label="Sprint">
      <div className="sprint-row">
        <span className={`sprint-time num${low ? ' low' : ''}`} role="timer" aria-label={`Noch ${clock(sprint.remaining)}`}>
          {clock(sprint.remaining)}
        </span>
        <span className="sprint-lives" role="img" aria-label={`${sprint.lives} von ${SPRINT_LIVES} Leben`}>
          {Array.from({ length: SPRINT_LIVES }, (_, i) => (
            <Heart key={i} size={22} className={i < sprint.lives ? '' : 'lost'} fill="currentColor" aria-hidden="true" />
          ))}
        </span>
        <span className="sprint-score num">
          {sprint.score}
          <small>gelöst</small>
        </span>
      </div>
      <div className={`sprint-meter${low ? ' low' : ''}`} aria-hidden="true">
        <i style={{ transform: `scaleX(${sprint.remaining / SPRINT_MS})` }} />
      </div>
    </div>
  );
}

export function SprintResult({ sprint, best, onAgain, onBack }: { sprint: SprintState; best: number; onAgain: () => void; onBack: () => void }) {
  const flow = useFlow();
  const newBest = !!sprint.result?.newBest;
  const timeUp = sprint.lives > 0;
  useEffect(() => {
    if (newBest) flow.sound('goal');
    // nur beim Anzeigen des Ergebnisses
  }, []);
  return (
    <div className="sprint-result" role="status">
      <h2>{timeUp ? 'Zeit abgelaufen' : 'Keine Leben mehr'}</h2>
      <span className="sprint-result-score num">{sprint.score}</span>
      <span className="muted">{sprint.score === 1 ? 'Puzzle gelöst' : 'Puzzles gelöst'}</span>
      {newBest ? (
        <span className="chip">
          <Trophy size={14} aria-hidden="true" /> Neuer Bestwert
        </span>
      ) : (
        <span className="chip">Bestwert {best}</span>
      )}
      {!!sprint.result && sprint.result.xp > 0 && <span className="muted num">+{sprint.result.xp} Bonus-XP</span>}
      <div className="controls">
        <button type="button" className="btn primary" onClick={onAgain}>
          Nochmal
        </button>
        <button type="button" className="btn" onClick={onBack}>
          Zurück zum Training
        </button>
      </div>
    </div>
  );
}
