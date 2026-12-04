import type { ReactNode } from 'react';
import { CircleAlert, LoaderCircle, type LucideIcon } from 'lucide-react';

/** Platzhalter in Brettgröße, solange eine Stellung lädt. */
export function BoardSkeleton({ label }: { label: string }) {
  return (
    <div className="board-skeleton" role="status" aria-live="polite">
      <div className="board-skeleton-grid" aria-hidden="true" />
      <span className="board-skeleton-label">
        <Spinner /> {label}
      </span>
    </div>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle className="spin" size={size} aria-hidden="true" />;
}

/** Leerer Zustand: sagt, was fehlt, und bietet die nächste Aktion an. */
export function EmptyState({ icon: Icon, title, children, actions }: { icon: LucideIcon; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon className="empty-state-icon" size={28} strokeWidth={1.5} aria-hidden="true" />
      <h2>{title}</h2>
      {children && <div className="empty-state-text">{children}</div>}
      {actions && <div className="controls">{actions}</div>}
    </div>
  );
}

/** Fehlermeldung mit Symbol; role="alert", damit Screenreader sie vorlesen. */
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p className="error" role="alert">
      <CircleAlert size={16} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
