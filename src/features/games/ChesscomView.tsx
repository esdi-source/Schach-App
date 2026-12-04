import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChartSpline, Search, Save, SearchX, UserRound } from 'lucide-react';
import { EmptyState, ErrorNote, Spinner } from '../../components/ui';
import { getGames, getSetting, saveGames, setSetting } from '../../lib/storage';
import type { SavedGame, Side, TimeClass } from '../../lib/types';
import { ChesscomError, fetchArchives, fetchMonth, isPastMonth, monthLabel, outcomeFor, parseChesscomGame, parsePastedPgn, TIME_CLASS_LABEL } from './chesscom';

const USERNAME_SETTING = 'chesscom-username';
const monthsSetting = (user: string) => `chesscom-months:${user}`;
/** Anzahl Monate pro Ladevorgang. */
const MONTHS_PER_STEP = 2;
const PAGE_SIZE = 30;

type Outcome = 'win' | 'draw' | 'loss';
const OUTCOME_LABEL: Record<Outcome, string> = {
  win: 'Sieg',
  draw: 'Remis',
  loss: 'Niederlage',
};

interface Filters {
  timeClass: TimeClass | 'all';
  outcome: Outcome | 'all';
  color: Side | 'all';
  query: string;
}

const NO_FILTERS: Filters = {
  timeClass: 'all',
  outcome: 'all',
  color: 'all',
  query: '',
};

function isImported(g: SavedGame): boolean {
  return g.mode === 'import' && !!g.imported;
}

export function ChesscomView({ onAnalyse }: { onAnalyse: (pgn: string) => void }) {
  const [input, setInput] = useState('');
  const [user, setUser] = useState(''); // aktiver Benutzer (klein geschrieben)
  const [stored, setStored] = useState<SavedGame[]>([]);
  const [ready, setReady] = useState(false);
  const [archives, setArchives] = useState<string[] | null>(null);
  const [nextMonth, setNextMonth] = useState(0);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [paste, setPaste] = useState('');
  const [pasteMsg, setPasteMsg] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refreshStored = useCallback(async () => {
    setStored((await getGames()).filter(isImported));
  }, []);

  /** Lädt die Monate archives[from, to) NACHEINANDER (parallel fehlt bei Chess.com oft der CORS-Header). */
  const loadMonths = useCallback(
    async (username: string, list: string[], from: number, signal: AbortSignal) => {
      const to = Math.min(list.length, from + MONTHS_PER_STEP);
      const done = new Set(await getSetting<string[]>(monthsSetting(username), []));
      let skippedNow = 0;
      for (let i = from; i < to; i++) {
        const url = list[i];
        if (done.has(url)) continue; // abgeschlossener Monat ist schon gespeichert
        setProgress(`Lade ${monthLabel(url)} …`);
        const raw = await fetchMonth(url, signal);
        if (signal.aborted) return;
        const games: SavedGame[] = [];
        for (const g of raw) {
          const r = parseChesscomGame(g, username);
          if (r.ok) games.push(r.game);
          else skippedNow++;
        }
        await saveGames(games);
        if (isPastMonth(url)) {
          done.add(url);
          await setSetting(monthsSetting(username), [...done]);
        }
        await refreshStored();
      }
      setSkipped((s) => s + skippedNow);
      setNextMonth(to);
    },
    [refreshStored],
  );

  const run = useCallback(async (task: (signal: AbortSignal) => Promise<void>) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setError(null);
    setProgress('Lade …');
    try {
      await task(ctrl.signal);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof ChesscomError) {
        setError(e.kind === 'offline' ? 'Offline – Chess.com ist nicht erreichbar. Bereits gespeicherte Partien werden angezeigt.' : e.message);
      } else {
        setError('Unerwarteter Fehler beim Laden von Chess.com.');
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setProgress(null);
      }
    }
  }, []);

  const loadUser = useCallback(
    (username: string) =>
      run(async (signal) => {
        setArchives(null);
        setNextMonth(0);
        setSkipped(0);
        setProgress('Suche Benutzer …');
        const list = await fetchArchives(username, signal);
        if (signal.aborted) return;
        setArchives(list);
        await loadMonths(username, list, 0, signal);
      }),
    [run, loadMonths],
  );

  // Gespeicherten Benutzernamen und Partien laden, dann automatisch aktualisieren.
  useEffect(() => {
    void (async () => {
      const name = await getSetting<string>(USERNAME_SETTING, '');
      await refreshStored();
      setInput(name);
      setUser(name.toLowerCase());
      setReady(true);
      if (name) void loadUser(name.toLowerCase());
    })();
    return () => abortRef.current?.abort();
  }, [refreshStored, loadUser]);

  function submitUser(e: FormEvent) {
    e.preventDefault();
    const name = input.trim();
    if (!name) return;
    if (!/^[A-Za-z0-9_-]{2,30}$/.test(name)) {
      setError('Ungültiger Benutzername.');
      return;
    }
    void setSetting(USERNAME_SETTING, name);
    setUser(name.toLowerCase());
    setFilters(NO_FILTERS);
    setVisible(PAGE_SIZE);
    void loadUser(name.toLowerCase());
  }

  function loadOlder() {
    if (!archives) return;
    const from = nextMonth;
    void run((signal) => loadMonths(user, archives, from, signal));
  }

  async function importPaste() {
    const r = parsePastedPgn(paste, user || undefined);
    if (!r.ok) {
      setPasteMsg({
        ok: false,
        text: r.reason === 'variant' ? 'Varianten (z. B. Chess960) werden nicht unterstützt.' : 'PGN konnte nicht gelesen werden.',
      });
      return;
    }
    const exists = stored.some((g) => g.id === r.game.id);
    await saveGames([
      exists
        ? {
            ...r.game,
            createdAt: stored.find((g) => g.id === r.game.id)!.createdAt,
          }
        : r.game,
    ]);
    await refreshStored();
    setPaste('');
    setPasteMsg({
      ok: true,
      text: exists ? 'Diese Partie war schon gespeichert.' : 'Partie gespeichert.',
    });
  }

  const loading = progress !== null;

  // Partien des aktiven Kontos plus eingefügte PGNs, neueste zuerst.
  const relevant = useMemo(
    () =>
      stored
        .filter((g) => g.imported!.source === 'pgn' || g.imported!.username === user)
        .sort((a, b) => (b.imported!.endTime ?? b.createdAt) - (a.imported!.endTime ?? a.createdAt)),
    [stored, user],
  );

  const filtered = useMemo(() => {
    const q = filters.query.trim().toLowerCase();
    return relevant.filter((g) => {
      const info = g.imported!;
      if (filters.timeClass !== 'all' && info.timeClass !== filters.timeClass) return false;
      if (filters.color !== 'all' && info.userColor !== filters.color) return false;
      if (filters.outcome !== 'all' && outcomeFor(g.result, info.userColor) !== filters.outcome) return false;
      if (q) {
        const opp = info.userColor ? (info.userColor === 'w' ? info.black : info.white) : `${info.white} ${info.black}`;
        if (!opp.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [relevant, filters]);

  const filtersActive = filters.timeClass !== 'all' || filters.outcome !== 'all' || filters.color !== 'all' || filters.query.trim() !== '';
  const hasMore = archives !== null && nextMonth < archives.length;

  return (
    <>
      <form className="card" onSubmit={submitUser}>
        <h2>Chess.com-Konto</h2>
        <div className="input-row">
          <span className="input-icon">
            <UserRound size={18} aria-hidden="true" />
          </span>
          <input
            type="text"
            className="text-input"
            placeholder="Benutzername"
            aria-label="Chess.com-Benutzername"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="btn primary" disabled={loading || !input.trim()}>
            Laden
          </button>
        </div>
        {progress && (
          <p className="muted loading-line" role="status">
            <Spinner /> {progress}
          </p>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        {skipped > 0 && <p className="muted small-text">{skipped} Partie(n) übersprungen (Chess960 bzw. andere Varianten).</p>}
      </form>

      {relevant.length > 0 && (
        <div className="card filter-card">
          <div className="input-row">
            <span className="input-icon">
              <Search size={18} aria-hidden="true" />
            </span>
            <input
              type="search"
              className="text-input"
              placeholder="Gegner suchen"
              aria-label="Gegner suchen"
              value={filters.query}
              onChange={(e) => {
                setFilters({ ...filters, query: e.target.value });
                setVisible(PAGE_SIZE);
              }}
            />
          </div>
          <div className="filter-row">
            <label className="select">
              <select
                value={filters.timeClass}
                aria-label="Zeitklasse"
                onChange={(e) =>
                  setFilters({
                    ...filters,
                    timeClass: e.target.value as Filters['timeClass'],
                  })
                }
              >
                <option value="all">Zeitklasse</option>
                {(Object.keys(TIME_CLASS_LABEL) as TimeClass[]).map((t) => (
                  <option key={t} value={t}>
                    {TIME_CLASS_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="select">
              <select
                value={filters.outcome}
                aria-label="Ergebnis"
                onChange={(e) =>
                  setFilters({
                    ...filters,
                    outcome: e.target.value as Filters['outcome'],
                  })
                }
              >
                <option value="all">Ergebnis</option>
                <option value="win">Siege</option>
                <option value="draw">Remis</option>
                <option value="loss">Niederlagen</option>
              </select>
            </label>
            <label className="select">
              <select
                value={filters.color}
                aria-label="Farbe"
                onChange={(e) =>
                  setFilters({
                    ...filters,
                    color: e.target.value as Filters['color'],
                  })
                }
              >
                <option value="all">Farbe</option>
                <option value="w">Mit Weiß</option>
                <option value="b">Mit Schwarz</option>
              </select>
            </label>
          </div>
          <p className="muted small-text filter-summary">
            <span className="num">
              {filtered.length} von {relevant.length} Partien
            </span>
            {filtersActive && (
              <button type="button" className="link-btn" onClick={() => setFilters(NO_FILTERS)}>
                Filter zurücksetzen
              </button>
            )}
          </p>
        </div>
      )}

      {ready && relevant.length === 0 && !loading && (
        <EmptyState icon={UserRound} title={!user ? 'Deine Partien von Chess.com' : 'Keine Partien gefunden'}>
          <p>
            {!user
              ? 'Gib deinen Chess.com-Benutzernamen ein. Die Partien werden geladen und lassen sich dann mit Stockfish analysieren.'
              : archives && archives.length === 0
                ? 'Für dieses Konto gibt es noch keine Partien.'
                : error
                  ? 'Es sind noch keine Partien auf diesem Gerät gespeichert. Prüfe die Verbindung und lade erneut.'
                  : 'In den geladenen Monaten wurden keine Partien gefunden.'}
          </p>
        </EmptyState>
      )}
      {relevant.length > 0 && filtered.length === 0 && (
        <EmptyState
          icon={SearchX}
          title="Keine Partien passen zu den Filtern"
          actions={
            <button type="button" className="btn" onClick={() => setFilters(NO_FILTERS)}>
              Filter zurücksetzen
            </button>
          }
        />
      )}

      {filtered.length > 0 && (
        <ul className="cc-list">
          {filtered.slice(0, visible).map((g) => (
            <GameCard key={g.id} game={g} onOpen={() => onAnalyse(g.pgn)} />
          ))}
        </ul>
      )}
      {filtered.length > visible && (
        <button type="button" className="btn block" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
          Mehr anzeigen ({filtered.length - visible} weitere)
        </button>
      )}
      {user && hasMore && (
        <button type="button" className="btn block" onClick={loadOlder} disabled={loading}>
          {loading ? (
            <>
              <Spinner /> Lade…
            </>
          ) : (
            `Ältere laden (${monthLabel(archives![nextMonth])})`
          )}
        </button>
      )}
      {user && archives && !hasMore && archives.length > 0 && !loading && <p className="muted center small-text">Alle Monate geladen.</p>}

      <details className="card">
        <summary>
          <span>PGN einfügen</span>
        </summary>
        <p className="muted small-text">Falls der Abruf nicht klappt: Partie bei Chess.com als PGN kopieren und hier einfügen.</p>
        <textarea
          className="text-input pgn-input"
          rows={6}
          placeholder={'[Event "…"]\n1. e4 e5 2. Nf3 …'}
          aria-label="PGN"
          value={paste}
          onChange={(e) => {
            setPaste(e.target.value);
            setPasteMsg(null);
          }}
        />
        <div className="controls">
          <button type="button" className="btn" disabled={!paste.trim()} onClick={() => void importPaste()}>
            <Save size={18} aria-hidden="true" />
            Speichern
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!paste.trim()}
            onClick={() => {
              const r = parsePastedPgn(paste, user || undefined);
              if (r.ok) onAnalyse(r.game.pgn);
              else
                setPasteMsg({
                  ok: false,
                  text: 'PGN konnte nicht gelesen werden.',
                });
            }}
          >
            <ChartSpline size={18} aria-hidden="true" />
            Analysieren
          </button>
        </div>
        {pasteMsg && (pasteMsg.ok ? <p className="status-solved">{pasteMsg.text}</p> : <ErrorNote>{pasteMsg.text}</ErrorNote>)}
      </details>
    </>
  );
}

function fmtAcc(v: number | undefined): string | null {
  return v === undefined ? null : `${v.toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`;
}

function GameCard({ game, onOpen }: { game: SavedGame; onOpen: () => void }) {
  const info = game.imported!;
  const color = info.userColor;
  const outcome = outcomeFor(game.result, color);
  const rating = (r?: number) => (r ? ` (${r})` : '');
  const title = color
    ? `${color === 'w' ? info.black : info.white}${rating(color === 'w' ? info.blackRating : info.whiteRating)}`
    : `${info.white}${rating(info.whiteRating)} – ${info.black}${rating(info.blackRating)}`;
  const ownAcc = color ? fmtAcc(color === 'w' ? info.accuracyWhite : info.accuracyBlack) : null;
  const oppAcc = color ? fmtAcc(color === 'w' ? info.accuracyBlack : info.accuracyWhite) : null;
  const date = info.endTime
    ? new Date(info.endTime).toLocaleDateString('de-DE', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      })
    : null;

  return (
    <li>
      <button type="button" className={`cc-card outcome-${outcome ?? 'unknown'}`} onClick={onOpen} aria-label={`Partie gegen ${title} analysieren`}>
        <div className="cc-top">
          <span className="cc-opponent">
            {color && <span className={`color-dot ${color === 'w' ? 'white' : 'black'}`} title={color === 'w' ? 'Mit Weiß' : 'Mit Schwarz'} />}
            <strong>{title}</strong>
          </span>
          <span className={`result-badge ${outcome ?? 'unknown'}`}>{outcome ? OUTCOME_LABEL[outcome] : game.result === '*' ? 'Offen' : game.result}</span>
        </div>
        {info.opening && (
          <div className="cc-opening">
            {info.eco && <span className="eco num">{info.eco}</span>}
            {info.opening}
          </div>
        )}
        <div className="cc-meta muted">
          {info.timeClass && <span className="chip small">{TIME_CLASS_LABEL[info.timeClass]}</span>}
          {color && <span>Mit {color === 'w' ? 'Weiß' : 'Schwarz'}</span>}
          {date && <span className="num">{date}</span>}
          {info.source === 'pgn' && <span>eingefügt</span>}
          {ownAcc && (
            <span className="num">
              Genauigkeit {ownAcc}
              {oppAcc ? ` / ${oppAcc}` : ''}
            </span>
          )}
          {!color && (info.accuracyWhite !== undefined || info.accuracyBlack !== undefined) && (
            <span>
              Genauigkeit {fmtAcc(info.accuracyWhite) ?? '–'} / {fmtAcc(info.accuracyBlack) ?? '–'}
            </span>
          )}
        </div>
      </button>
    </li>
  );
}
