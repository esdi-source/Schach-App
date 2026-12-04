# Schach-PWA

Mobile-first Schach-App als Progressive Web App: **Puzzles**, **Partien** und **Analyse** – mit Stockfish direkt im Browser, offline nutzbar.

**Stack:** Vite · React · TypeScript · [chess.js](https://github.com/jhlywa/chess.js) · [react-chessboard](https://github.com/Clariity/react-chessboard) · [stockfish](https://www.npmjs.com/package/stockfish) (Lite, single-threaded WASM) · [idb-keyval](https://github.com/jakearchibald/idb-keyval) · vite-plugin-pwa

## Funktionen

- **Puzzles** – Import einer CSV im Format der [Lichess-Puzzle-Datenbank](https://database.lichess.org/#puzzles) (vorher mit `unzstd` entpacken) oder einer JSON-Liste von `Puzzle`-Objekten. Die App bringt **keine** eigenen Puzzles mit. Filter nach Wertung, Tipp, Lösung anzeigen, Fortschritt in IndexedDB.
- **Partien** – gegen Stockfish (8 Stufen, Farbwahl) oder zu zweit am Gerät. Laufende Partie wird automatisch gesichert; beendete Partien landen in der Liste und lassen sich in der Analyse öffnen.
- **Analyse** – freie Züge für beide Seiten, Bewertungsbalken, bester Zug als Pfeil, Hauptvariante, Zugnavigation, FEN/PGN laden.
  - **Partie-Analyse:** Stockfish bewertet jede Stellung (Tiefe 10–20, Standard 14) mit Fortschritt und Abbrechen; Ergebnisse werden pro Partie in IndexedDB gespeichert. Zugbewertung wie bei Lichess (Gewinnwahrscheinlichkeit, ?! ≥ 10, ? ≥ 20, ?? ≥ 30 Prozentpunkte, ★ = bester Zug), Genauigkeit pro Spieler, Eval-Graph, Schlüsselmomente, Wischgesten, Varianten mit „Zurück zur Partie“, „Meine Fehler üben“.
  - **KI-Erklärung:** „Für Claude kopieren“ erzeugt einen Prompt mit PGN, FEN, Zügen, Bewertungen und Hauptvariante (Teilen bzw. Zwischenablage). Optional mit eigenem Anthropic-API-Key (nur lokal gespeichert) direkt in der App erklären lassen.
- **Flow-Modus (optional, Schalter „Flow“ oben rechts)** – belohnende Zusatzebene, standardmäßig aus; im ausgeschalteten Zustand ändert sich nichts. Eingeschaltet gibt es: XP und Level (Ring und Linie in der Kopfzeile), Kombo für Puzzles ohne Fehler und Tipp (steigende Tonhöhe, Ausrufe, glühendes Brett), Tagesziel mit Serie und Bonus, Erfolge, Sprint (3 Minuten, 3 Leben), automatisch nächstes Puzzle, Klänge (live per WebAudio erzeugt), Vibration, Konfetti, XP für Partien und Analyse sowie die „Pop-Pause“ zum Abschalten (ohne XP). Fehler setzen nur die Kombo zurück; XP, Level und Erfolge gehen nie verloren. Der Stand liegt lokal in `localStorage` (`schach-pwa:flow`). Die Spielmechanik ist reine, getestete Logik in `src/features/flow/progress.ts`. Vibration: Android per `navigator.vibrate`; iOS-Safari kennt das nicht, dort gibt es nur einen Behelf über `<input switch>` (ab iOS 17.4, ohne Garantie).
- Gemeinsame Board-Komponente (`src/components/Board.tsx`) mit Tippen-zum-Ziehen, Drag & Drop und Umwandlungsauswahl.

## Struktur

```
src/
  components/Board.tsx        gemeinsames Brett
  features/puzzles/           Puzzle-Tab + Import
  features/games/             Partien-Tab
  features/analysis/          Analyse-Tab
  features/flow/              Flow-Modus (XP, Kombo, Sprint, Klänge, Konfetti)
  lib/types.ts                Puzzle, EngineResult, SavedGame, …
  lib/engine.ts               Stockfish-Worker: analyse(fen, depth) → {cp|mate, bestMove, pv}
  lib/storage.ts              IndexedDB-Helfer (idb-keyval)
  lib/chess.ts                UCI/SAN-Helfer, Bewertungsformatierung
scripts/copy-stockfish.mjs    kopiert die Engine nach public/stockfish/
```

### Puzzle-Format

```ts
interface Puzzle { id: string; fen: string; moves: string[] /* UCI */; rating: number; themes: string[]; popularity: number }
```

Wie bei Lichess ist `fen` die Stellung **vor** dem Gegnerzug `moves[0]`; der Löser spielt `moves[1]`, `moves[3]`, …

### Puzzles: Lichess puzzle database (database.lichess.org), CC0

Die mitgelieferten Puzzles stammen aus der [Lichess-Puzzle-Datenbank](https://database.lichess.org/#puzzles) (Lizenz: [CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

- **Erzeugung:** Die Action `.github/workflows/build-puzzles.yml` (manuell oder bei Änderungen in `scripts/**`) lädt `lichess_db_puzzle.csv.zst`, entpackt sie und ruft `scripts/build_puzzles.py` auf; das Ergebnis wird nach `main` committet und danach der Pages-Deploy gestartet.
- **Auswahl:** Popularity ≥ 85, NbPlays ≥ 500, RatingDeviation ≤ 85; höchstens 150.000 Puzzles, möglichst gleichmäßig über die Ratings 400–2999 verteilt, je Bucket die beliebtesten.
- **Dateien:** `public/puzzles/r{bucket}.json` je 100er-Bucket (`r1200.json` = 1200–1299), ein Array von Arrays `[id, fen, moves, rating, themes, popularity]`; `moves` (UCI) und `themes` sind Leerzeichen-getrennte Strings. `public/puzzles/index.json`: `{ buckets: { "1200": anzahl, … }, themes: [[theme, anzahl], …], total, source, built }`.
- **Wichtig:** Der erste Zug in `moves` ist der Zug des Gegners. `fen` ist die Stellung davor; dem Spieler wird die Stellung **nach** diesem ersten Zug gezeigt, er löst mit `moves[1]`, `moves[3]`, …

Lokal: `unzstd lichess_db_puzzle.csv.zst && python3 scripts/build_puzzles.py lichess_db_puzzle.csv`

### Engine

`analyse(fen, depth, { onInfo?, skillLevel? })` liefert ein Promise mit `{ cp } | { mate }` (aus Sicht von Weiß), `bestMove`, `pv` (UCI) und `depth`. Eine neue Anfrage bricht die laufende ab. Verwendet wird `stockfish-*-lite-single` – braucht keinen `SharedArrayBuffer` und damit keine COOP/COEP-Header, läuft also auf GitHub Pages.

## Entwicklung

```bash
npm install
npm run dev        # kopiert Stockfish nach public/stockfish und startet Vite
npm run build      # Typecheck + Produktionsbuild nach dist/
npm run preview
npm test           # vitest
```

Für einen Build unter einem Unterpfad: `BASE_PATH=/schach-pwa/ npm run build`.

## Deployment (GitHub Pages)

`.github/workflows/deploy.yml` baut bei jedem Push auf `main` und veröffentlicht `dist/`. Der Base-Path kommt aus `actions/configure-pages` (`/<repo>` für Projektseiten, leer für `<user>.github.io` oder eigene Domain).

Einmalig im Repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Lizenz

Stockfish ist unter der GPL-3.0 lizenziert; da die Engine mit ausgeliefert wird, steht dieses Projekt ebenfalls unter GPL-3.0-or-later.
