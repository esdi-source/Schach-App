/**
 * Flow-Modus: Haptik.
 * Android/Chrome: navigator.vibrate. iOS-Safari kennt das nicht; ab iOS 17.4 löst das
 * Umschalten eines `<input type="checkbox" switch>` einen leichten Taptic-Impuls aus.
 * Das ist ein Behelf (nur innerhalb einer Nutzeraktion, ohne Garantie), daher: Best Effort.
 */

let enabled = false;
let label: HTMLLabelElement | null = null;

export function setHapticsEnabled(on: boolean) {
  enabled = on;
}

function iosTick() {
  if (typeof document === 'undefined') return;
  if (!label) {
    label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText = 'position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.appendChild(input);
    document.body.appendChild(label);
  }
  label.click();
}

/** Muster wie bei navigator.vibrate: Impuls, Pause, Impuls, … (ms). */
export function buzz(pattern: number | number[]) {
  if (!enabled || typeof navigator === 'undefined') return;
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
      return;
    }
  } catch {
    /* nicht unterstützt */
  }
  const list = Array.isArray(pattern) ? pattern : [pattern];
  let t = 0;
  list.forEach((ms, i) => {
    if (i % 2 === 0) window.setTimeout(iosTick, t);
    t += ms;
  });
}
