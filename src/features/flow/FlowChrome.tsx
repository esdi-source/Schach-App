import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Flame, Lock, Gamepad2, X, Zap } from 'lucide-react';
import { ACHIEVEMENT_ICONS, useFlow } from './FlowContext';
import { ACHIEVEMENTS, comboMultiplier, comboTier, dayKey, DAILY_GOALS, levelInfo } from './progress';
import { burst } from './confetti';

/** Fortschrittsring (SVG). `pct` 0–1. */
function Ring({ pct, size, stroke = 3, className }: { pct: number; size: number; stroke?: number; className?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`flow-ring ${className ?? ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="flow-ring-track" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={stroke}
        strokeLinecap="round"
        className="flow-ring-fill"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(1, Math.max(0, pct)))}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

/** Rechts in der Kopfzeile: Fortschritt (nur im Flow-Modus) und der Schalter. */
export function FlowHeader() {
  const flow = useFlow();
  const { state } = flow;
  const [open, setOpen] = useState<'none' | 'sheet' | 'pop'>('none');
  const info = levelInfo(state.xp);
  const tier = comboTier(state.combo);
  const today = dayKey();
  const count = state.day === today ? state.dayCount : 0;
  const goalDone = state.lastGoalDay === today;

  return (
    <>
      <div className="flow-controls">
        {state.enabled && (
          <button
            type="button"
            className="flow-hud"
            onClick={() => setOpen('sheet')}
            aria-label={`Flow-Fortschritt öffnen. Level ${info.level}, Kombo ${state.combo}, Tagesziel ${count} von ${state.dailyGoal}`}
          >
            <span className="flow-hud-level" title="Level">
              <Ring pct={info.pct} size={34} stroke={3} />
              <span className="num">{info.level}</span>
            </span>
            <span key={state.combo} className={`flow-hud-combo tier-${tier}${state.combo > 0 ? ' on' : ''}`} title="Kombo">
              <Flame size={16} aria-hidden="true" />
              <span className="num">{state.combo}</span>
            </span>
            <span className={`flow-hud-goal${goalDone ? ' done' : ''}`} title="Tagesziel">
              <Ring pct={goalDone ? 1 : count / state.dailyGoal} size={34} stroke={3} />
              {goalDone ? <Check size={15} strokeWidth={3} aria-hidden="true" /> : <span className="num">{count}</span>}
            </span>
          </button>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={state.enabled}
          className={`flow-switch${state.enabled ? ' on' : ''}`}
          onClick={() => flow.setEnabled(!state.enabled)}
          aria-label="Flow-Modus"
        >
          <span className="flow-switch-pill">
            <Zap size={15} strokeWidth={2.4} aria-hidden="true" />
            <span>Flow</span>
          </span>
        </button>
      </div>
      {state.enabled && (
        <div className="flow-xpline" aria-hidden="true">
          <i style={{ transform: `scaleX(${info.pct})` }} />
          <b key={state.xp} />
        </div>
      )}
      {open === 'sheet' && <FlowSheet onClose={() => setOpen('none')} onPop={() => setOpen('pop')} />}
      {open === 'pop' && <PopPause onClose={() => setOpen('none')} />}
    </>
  );
}

function useSheetBehaviour(onClose: () => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', key);
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', key);
      document.documentElement.style.overflow = prev;
    };
  }, [onClose]);
}

function Sheet({ title, onClose, children, label }: { title: string; onClose: () => void; children: ReactNode; label: string }) {
  useSheetBehaviour(onClose);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  // Per Portal an <body>: die Kopfzeile bildet einen eigenen Stapelkontext und läge sonst unter der Navigation.
  return createPortal(
    <div className="flow-sheet-backdrop" onClick={onClose}>
      <div className="flow-sheet" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <div className="flow-sheet-head">
          <h2>{title}</h2>
          <button ref={closeRef} type="button" className="btn icon" onClick={onClose} aria-label="Schließen">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="flow-sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="flow-row" onClick={() => onChange(!checked)}>
      <span className="flow-row-text">
        <strong>{label}</strong>
        {hint && <span>{hint}</span>}
      </span>
      <span className={`flow-toggle${checked ? ' on' : ''}`} aria-hidden="true">
        <i />
      </span>
    </button>
  );
}

function FlowSheet({ onClose, onPop }: { onClose: () => void; onPop: () => void }) {
  const flow = useFlow();
  const { state } = flow;
  const info = levelInfo(state.xp);
  const today = dayKey();
  const count = state.day === today ? state.dayCount : 0;
  const unlocked = useMemo(() => new Set(state.achievements), [state.achievements]);

  return (
    <Sheet title="Flow-Modus" label="Flow-Modus: Fortschritt und Einstellungen" onClose={onClose}>
      <section className="flow-summary">
        <div className="flow-summary-level">
          <Ring pct={info.pct} size={72} stroke={5} />
          <span className="num">{info.level}</span>
        </div>
        <div className="flow-summary-text">
          <strong>Level {info.level}</strong>
          <span className="num">
            {info.into} / {info.needed} XP bis Level {info.level + 1}
          </span>
          <span className="muted num">{state.xp} XP insgesamt</span>
        </div>
      </section>

      <section className="flow-stats">
        <div>
          <strong className="num">{count}</strong>
          <span>Heute gelöst</span>
        </div>
        <div>
          <strong className="num">{state.dayStreak}</strong>
          <span>Tage in Folge</span>
        </div>
        <div>
          <strong className="num">{state.combo}</strong>
          <span>
            Kombo ×
            {comboMultiplier(state.combo + 1)
              .toFixed(1)
              .replace('.', ',')}
          </span>
        </div>
        <div>
          <strong className="num">{state.bestCombo}</strong>
          <span>Beste Kombo</span>
        </div>
      </section>

      <section>
        <h3>Tagesziel</h3>
        <div className="segmented" role="radiogroup" aria-label="Tagesziel">
          {DAILY_GOALS.map((g) => (
            <button
              key={g}
              type="button"
              role="radio"
              aria-checked={state.dailyGoal === g}
              className={state.dailyGoal === g ? 'active' : ''}
              onClick={() => flow.setOptions({ dailyGoal: g })}
            >
              {g} pro Tag
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>
          Erfolge · {state.achievements.length}/{ACHIEVEMENTS.length}
        </h3>
        <ul className="flow-achievements">
          {ACHIEVEMENTS.map((a) => {
            const got = unlocked.has(a.id);
            const Icon = ACHIEVEMENT_ICONS[a.icon];
            return (
              <li key={a.id} className={got ? 'got' : ''}>
                <span className="flow-ach-icon">{got ? <Icon size={20} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />}</span>
                <span className="flow-ach-text">
                  <strong>{a.title}</strong>
                  <span>{a.how}</span>
                </span>
                {got && <span className="sr-only">freigeschaltet</span>}
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <h3>Einstellungen</h3>
        <div className="flow-rows">
          <Toggle label="Klänge" checked={state.sound} onChange={(v) => flow.setOptions({ sound: v })} />
          <Toggle
            label="Vibration"
            hint="Android und neuere iPhones; auf dem iPhone nur eingeschränkt."
            checked={state.haptics}
            onChange={(v) => flow.setOptions({ haptics: v })}
          />
          <Toggle
            label="Automatisch weiter"
            hint="Nach einem sauber gelösten Puzzle startet das nächste von selbst."
            checked={state.autoNext}
            onChange={(v) => flow.setOptions({ autoNext: v })}
          />
        </div>
      </section>

      <section>
        <h3>Kurz abschalten</h3>
        <button type="button" className="btn block" onClick={onPop}>
          <Gamepad2 size={18} aria-hidden="true" />
          Pop-Pause öffnen
        </button>
        <p className="muted flow-note">Zum Durchatmen zwischendurch. Gibt keine XP und setzt dich nicht unter Druck.</p>
      </section>

      <section className="flow-foot">
        <button
          type="button"
          className="btn block"
          onClick={() => {
            flow.setEnabled(false);
            onClose();
          }}
        >
          Flow-Modus ausschalten
        </button>
        <button
          type="button"
          className="flow-reset"
          onClick={() => {
            if (confirm('Level, XP, Serie und Erfolge wirklich zurücksetzen?')) flow.resetProgress();
          }}
        >
          Fortschritt zurücksetzen
        </button>
      </section>
    </Sheet>
  );
}

const POP_COLS = 6;
const POP_COUNT = POP_COLS * 5;

function PopPause({ onClose }: { onClose: () => void }) {
  const flow = useFlow();
  const [popped, setPopped] = useState<boolean[]>(() => Array(POP_COUNT).fill(false));
  const [total, setTotal] = useState(0);
  const [rounds, setRounds] = useState(0);

  const left = popped.filter((p) => !p).length;

  function pop(i: number, el: HTMLElement) {
    if (popped[i]) return;
    const next = popped.slice();
    next[i] = true;
    setPopped(next);
    setTotal((t) => t + 1);
    flow.sound('pop', { variation: (i % 7) / 7 });
    flow.buzz(8);
    if (next.every(Boolean)) {
      const r = el.getBoundingClientRect();
      burst(r.left + r.width / 2, r.top + r.height / 2, 2);
      flow.sound('goal');
      setRounds((n) => n + 1);
      window.setTimeout(() => setPopped(Array(POP_COUNT).fill(false)), 900);
    }
  }

  return (
    <Sheet title="Pop-Pause" label="Pop-Pause: kleines Entspannungsspiel" onClose={onClose}>
      <p className="muted flow-note">Tippe die Punkte weg. Kein Ziel, keine XP, einfach kurz abschalten.</p>
      <div className="flow-pop-grid" style={{ gridTemplateColumns: `repeat(${POP_COLS}, 1fr)` }}>
        {popped.map((p, i) => (
          <button
            key={i}
            type="button"
            className={`flow-pop${p ? ' popped' : ''}${(Math.floor(i / POP_COLS) + (i % POP_COLS)) % 2 ? ' alt' : ''}`}
            onPointerDown={(e) => pop(i, e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                pop(i, e.currentTarget);
              }
            }}
            aria-label={p ? 'Gepoppt' : 'Punkt wegtippen'}
            aria-pressed={p}
          />
        ))}
      </div>
      <p className="flow-pop-count num" aria-live="polite">
        {total} gepoppt{rounds > 0 ? ` · ${rounds} ${rounds === 1 ? 'Runde' : 'Runden'} geschafft` : left === 0 ? '' : ` · noch ${left}`}
      </p>
    </Sheet>
  );
}
