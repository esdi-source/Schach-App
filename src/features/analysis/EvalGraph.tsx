import type { PointerEvent } from 'react';
import type { MoveReview } from './review';

interface Props {
  /** Gewinnwahrscheinlichkeit für Weiß je Stellung (0–100), null = noch nicht analysiert. */
  wins: (number | null)[];
  reviews: (MoveReview | null)[];
  /** Aktuelle Stellung (0 = Start). */
  cursor: number;
  onSelect: (position: number) => void;
}

const H = 100;

/** Bewertungsverlauf der Partie; Antippen springt zur Stellung. */
export function EvalGraph({ wins, reviews, cursor, onSelect }: Props) {
  const n = Math.max(1, wins.length - 1);
  const x = (i: number) => (i / n) * 1000;
  const y = (w: number) => H - (w / 100) * H;

  // Fläche für Weiß: von unten bis zur Kurve (Lücken = 50 %).
  const pts = wins.map((w, i) => `${x(i).toFixed(1)},${y(w ?? 50).toFixed(1)}`);
  const area = `M0,${H} L${pts.join(' L')} L${x(wins.length - 1)},${H} Z`;

  function handle(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSelect(Math.round(rel * n));
  }

  return (
    <svg className="eval-graph" viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" onPointerDown={handle} role="img" aria-label="Bewertungsverlauf – antippen springt zum Zug">
      <rect x="0" y="0" width="1000" height={H} className="eval-graph-bg" />
      <path d={area} className="eval-graph-area" />
      <line x1="0" x2="1000" y1={H / 2} y2={H / 2} className="eval-graph-mid" />
      {reviews.map((r) =>
        r && (r.judgement === 'mistake' || r.judgement === 'blunder' || r.judgement === 'inaccuracy') ? (
          <line key={r.ply} x1={x(r.ply + 1)} x2={x(r.ply + 1)} y1="0" y2={H} className={`eval-graph-mark j-${r.judgement}`} vectorEffect="non-scaling-stroke" />
        ) : null,
      )}
      <line x1={x(cursor)} x2={x(cursor)} y1="0" y2={H} className="eval-graph-cursor" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
