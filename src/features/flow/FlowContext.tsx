import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Award, CalendarCheck, Flame, Sparkles, Star, Swords, Target, Timer, Trophy, Zap, type LucideIcon } from 'lucide-react';
import {
  breakCombo,
  comboTier,
  dayKey,
  DAILY_BONUS_XP,
  DEFAULT_FLOW,
  normalizeDay,
  parseFlowState,
  rewardAnalysis,
  rewardGame,
  rewardMistakeFixed,
  rewardSolve,
  rewardSprint,
  type AchievementIcon,
  type FlowState,
  type GameResult,
  type Reward,
  type Tier,
} from './progress';
import { buzz as hapticBuzz, setHapticsEnabled } from './haptics';
import { playSound, setSoundEnabled, unlockAudio, type SoundName, type SoundOptions } from './sfx';
import { burst, shower } from './confetti';

const STORAGE_KEY = 'schach-pwa:flow';

export const ACHIEVEMENT_ICONS: Record<AchievementIcon, LucideIcon> = {
  target: Target,
  flame: Flame,
  zap: Zap,
  star: Star,
  trophy: Trophy,
  calendar: CalendarCheck,
  timer: Timer,
  swords: Swords,
};

function load(): FlowState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeDay(parseFlowState(raw ? JSON.parse(raw) : null), dayKey());
  } catch {
    return { ...DEFAULT_FLOW };
  }
}

const CLAIM_KEY = 'schach-pwa:flow-claimed';

/** Belohnungen für Partien und Analysen gibt es je Eintrag nur einmal, auch nach einem Neuladen. */
export function claimOnce(id: string): boolean {
  try {
    const list: string[] = JSON.parse(localStorage.getItem(CLAIM_KEY) ?? '[]');
    if (list.includes(id)) return false;
    localStorage.setItem(CLAIM_KEY, JSON.stringify([...list.slice(-199), id]));
  } catch {
    /* Speicher gesperrt: lieber einmal doppelt belohnen als gar nicht */
  }
  return true;
}

export type FlowOptions = Pick<FlowState, 'sound' | 'haptics' | 'autoNext' | 'dailyGoal'>;

export interface FlowApi {
  enabled: boolean;
  state: FlowState;
  setEnabled: (on: boolean) => void;
  setOptions: (patch: Partial<FlowOptions>) => void;
  resetProgress: () => void;
  /** Puzzle gelöst. `clean` = ohne Fehlversuch und Tipp. Gibt die gutgeschriebenen XP zurück. */
  puzzleSolved: (o: { rating: number; clean: boolean; anchor?: HTMLElement | null }) => number;
  /** Falscher Zug: beendet nur die Kombo. */
  puzzleFailed: (quiet?: boolean) => void;
  gameFinished: (result: GameResult, engineLevel?: number, anchor?: HTMLElement | null) => void;
  mistakeFixed: (anchor?: HTMLElement | null) => void;
  analysisDone: (anchor?: HTMLElement | null) => void;
  sprintFinished: (score: number) => { xp: number; newBest: boolean };
  sound: (name: SoundName, opts?: SoundOptions) => void;
  buzz: (pattern: number | number[]) => void;
}

const NOOP_API: FlowApi = {
  enabled: false,
  state: DEFAULT_FLOW,
  setEnabled: () => {},
  setOptions: () => {},
  resetProgress: () => {},
  puzzleSolved: () => 0,
  puzzleFailed: () => {},
  gameFinished: () => {},
  mistakeFixed: () => {},
  analysisDone: () => {},
  sprintFinished: () => ({ xp: 0, newBest: false }),
  sound: () => {},
  buzz: () => {},
};

const FlowContext = createContext<FlowApi>(NOOP_API);

export function useFlow(): FlowApi {
  return useContext(FlowContext);
}

// ---------- Ebene für Schwebe-Zahlen, Meldungen und Levelaufstieg ----------

interface Floater {
  id: number;
  text: string;
  kind: 'xp' | 'callout' | 'bonus';
  x: number;
  y: number;
  tier: Tier;
}

interface Toast {
  id: number;
  title: string;
  body: string;
  icon: LucideIcon;
}

const CALLOUTS: Record<number, string> = {
  3: 'Läuft!',
  5: 'Heiß gelaufen!',
  8: 'Unaufhaltsam!',
  10: 'Legendär!',
  15: 'Wahnsinn!',
  20: 'Meisterhaft!',
  30: 'Nicht von dieser Welt!',
};

const SOLVE_BUZZ: Record<Tier, number[]> = {
  0: [30],
  1: [30, 40, 50],
  2: [30, 40, 50, 40, 80],
  3: [30, 40, 50, 40, 80, 40, 140],
};

interface PresentOptions {
  anchor?: HTMLElement | null;
  /** Art des Ereignisses: bestimmt Klang und Konfetti. */
  kind: 'solve' | 'solve-unclean' | 'minor' | 'game-win' | 'game' | 'analysis' | 'sprint';
}

export function FlowProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<FlowState>(load);
  const ref = useRef(state);
  const ids = useRef(0);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [levelUp, setLevelUp] = useState<number | null>(null);
  const timers = useRef<number[]>([]);

  const commit = useCallback((next: FlowState) => {
    ref.current = next;
    setState(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* Speicher voll oder gesperrt: der Stand gilt dann nur für diese Sitzung */
    }
  }, []);

  useEffect(() => {
    setSoundEnabled(state.enabled && state.sound);
    setHapticsEnabled(state.enabled && state.haptics);
    document.documentElement.dataset.flow = state.enabled ? 'on' : 'off';
  }, [state.enabled, state.sound, state.haptics]);

  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  // Klänge brauchen auf iOS eine vorherige Berührung; so ist der Audio-Kontext beim ersten Zug schon wach.
  useEffect(() => {
    if (!state.enabled || !state.sound) return;
    const unlock = () => unlockAudio();
    window.addEventListener('touchend', unlock, { passive: true });
    window.addEventListener('click', unlock, { passive: true });
    return () => {
      window.removeEventListener('touchend', unlock);
      window.removeEventListener('click', unlock);
    };
  }, [state.enabled, state.sound]);

  const after = useCallback((ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  const addFloater = useCallback((text: string, kind: Floater['kind'], anchor: HTMLElement | null | undefined, tier: Tier = 0) => {
    const id = ++ids.current;
    const rect = anchor?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect
      ? rect.top + rect.height * (kind === 'callout' ? 0.28 : kind === 'bonus' ? 0.86 : 0.8)
      : window.innerHeight * (kind === 'callout' ? 0.38 : 0.45);
    setFloaters((f) => [...f.slice(-5), { id, text, kind, x, y, tier }]);
    window.setTimeout(() => setFloaters((f) => f.filter((i) => i.id !== id)), kind === 'callout' ? 1500 : 1300);
  }, []);

  const addToast = useCallback((title: string, body: string, icon: LucideIcon) => {
    const id = ++ids.current;
    setToasts((t) => [...t.slice(-2), { id, title, body, icon }]);
    window.setTimeout(() => setToasts((t) => t.filter((i) => i.id !== id)), 4200);
  }, []);

  const present = useCallback(
    (r: Reward, { anchor, kind }: PresentOptions) => {
      const tier = comboTier(r.combo);
      const rect = anchor?.getBoundingClientRect();
      const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
      const cy = rect ? rect.top + rect.height * 0.5 : window.innerHeight * 0.4;
      const base = r.xp - (r.goalReached ? DAILY_BONUS_XP : 0);

      switch (kind) {
        case 'solve':
          playSound('correct', { combo: r.combo });
          hapticBuzz(SOLVE_BUZZ[tier]);
          burst(cx, cy, Math.max(1, tier));
          if (CALLOUTS[r.combo]) addFloater(CALLOUTS[r.combo], 'callout', anchor, tier);
          break;
        case 'solve-unclean':
          playSound('correct', { combo: 1 });
          hapticBuzz([30, 40, 50]);
          break;
        case 'minor':
          playSound('correct', { combo: 2 });
          hapticBuzz(30);
          burst(cx, cy, 1);
          break;
        case 'game-win':
          playSound('goal');
          hapticBuzz([40, 40, 40, 40, 120]);
          shower(80);
          break;
        case 'game':
          playSound('correct', { combo: 2 });
          hapticBuzz(30);
          break;
        case 'analysis':
          playSound('achievement');
          hapticBuzz([30, 40, 80]);
          burst(cx, cy, 2);
          break;
        case 'sprint':
          playSound('end');
          break;
      }
      if (base > 0) addFloater(`+${base} XP`, 'xp', anchor, tier);

      // Weitere Ereignisse nacheinander, damit jedes einzeln ankommt.
      let t = 550;
      if (r.goalReached) {
        after(t, () => {
          playSound('goal');
          hapticBuzz([40, 40, 40, 40, 120]);
          shower(110);
          addFloater(`+${DAILY_BONUS_XP} Bonus`, 'bonus', anchor, 2);
          addToast('Tagesziel erreicht', `Bonus: ${DAILY_BONUS_XP} XP`, CalendarCheck);
        });
        t += 900;
      }
      if (r.levelUps.length) {
        const level = r.levelUps[r.levelUps.length - 1];
        after(t, () => {
          setLevelUp(level);
          playSound('levelUp');
          hapticBuzz([50, 40, 50, 40, 160]);
          shower(140);
        });
        t += 1100;
      }
      for (const a of r.unlocked) {
        const Icon = ACHIEVEMENT_ICONS[a.icon] ?? Award;
        after(t, () => {
          playSound('achievement');
          addToast(`Erfolg: ${a.title}`, a.how, Icon);
        });
        t += 700;
      }
    },
    [addFloater, addToast, after],
  );

  const run = useCallback(
    (fn: (s: FlowState, today: string) => Reward, o: PresentOptions): Reward | null => {
      if (!ref.current.enabled) return null;
      const r = fn(ref.current, dayKey());
      commit(r.state);
      present(r, o);
      return r;
    },
    [commit, present],
  );

  const api = useMemo<FlowApi>(
    () => ({
      enabled: state.enabled,
      state,
      setEnabled: (on) => {
        // Klang- und Haptikschalter sofort setzen, damit schon der Einschalt-Klang zu hören ist.
        setSoundEnabled(on && ref.current.sound);
        setHapticsEnabled(on && ref.current.haptics);
        commit({ ...normalizeDay(ref.current, dayKey()), enabled: on });
        playSound(on ? 'on' : 'off');
        if (on) {
          hapticBuzz([25, 30, 45]);
          burst(window.innerWidth - 60, 40, 1);
        }
      },
      setOptions: (patch) => commit({ ...ref.current, ...patch }),
      resetProgress: () =>
        commit({
          ...DEFAULT_FLOW,
          enabled: ref.current.enabled,
          sound: ref.current.sound,
          haptics: ref.current.haptics,
          autoNext: ref.current.autoNext,
          dailyGoal: ref.current.dailyGoal,
          day: dayKey(),
        }),
      puzzleSolved: ({ rating, clean, anchor }) =>
        run((s, today) => rewardSolve(s, { rating, clean }, today), { anchor, kind: clean ? 'solve' : 'solve-unclean' })?.xp ?? 0,
      puzzleFailed: (quiet = false) => {
        if (!ref.current.enabled) return;
        if (ref.current.combo > 0) commit(breakCombo(ref.current));
        if (quiet) return;
        playSound('wrong');
        hapticBuzz([90, 60, 90]);
      },
      gameFinished: (result, engineLevel = 1, anchor) => {
        run((s, today) => rewardGame(s, result, engineLevel, today), { anchor, kind: result === 'win' ? 'game-win' : 'game' });
      },
      mistakeFixed: (anchor) => {
        run((s, today) => rewardMistakeFixed(s, today), { anchor, kind: 'minor' });
      },
      analysisDone: (anchor) => {
        run((s, today) => rewardAnalysis(s, today), { anchor, kind: 'analysis' });
      },
      sprintFinished: (score) => {
        const r = run((s, today) => rewardSprint(s, score, today), { kind: 'sprint' }) as (Reward & { newBest: boolean }) | null;
        return { xp: r?.xp ?? 0, newBest: r?.newBest ?? false };
      },
      sound: (name, opts) => playSound(name, opts),
      buzz: (pattern) => hapticBuzz(pattern),
    }),
    [state, commit, run],
  );

  return (
    <FlowContext.Provider value={api}>
      {children}
      {state.enabled && (
        <div className="flow-layer" aria-hidden="true">
          {floaters.map((f) => (
            <span key={f.id} className={`flow-floater ${f.kind} tier-${f.tier}`} style={{ left: f.x, top: f.y }}>
              {f.text}
            </span>
          ))}
        </div>
      )}
      {state.enabled && toasts.length > 0 && (
        <div className="flow-toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="flow-toast">
              <span className="flow-toast-icon">
                <t.icon size={20} aria-hidden="true" />
              </span>
              <span className="flow-toast-text">
                <strong>{t.title}</strong>
                <span>{t.body}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {state.enabled && levelUp !== null && <LevelUpOverlay level={levelUp} onClose={() => setLevelUp(null)} />}
    </FlowContext.Provider>
  );
}

function LevelUpOverlay({ level, onClose }: { level: number; onClose: () => void }) {
  useEffect(() => {
    const t = window.setTimeout(onClose, 3200);
    return () => window.clearTimeout(t);
  }, [level, onClose]);
  return (
    <div className="flow-levelup" role="dialog" aria-label={`Level ${level} erreicht`} onClick={onClose}>
      <div className="flow-levelup-card">
        <div className="flow-levelup-disc">
          <Sparkles size={22} aria-hidden="true" className="flow-levelup-spark" />
          <span className="flow-levelup-label">Level</span>
          <span key={level} className="flow-levelup-num num">
            {level}
          </span>
        </div>
        <span className="flow-levelup-sub">Neues Level erreicht</span>
      </div>
    </div>
  );
}
