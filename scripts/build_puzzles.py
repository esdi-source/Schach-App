#!/usr/bin/env python3
"""Baut die Puzzle-Dateien der App aus der Lichess-Puzzle-Datenbank (CC0).

Eingabe:  lichess_db_puzzle.csv (entpackt aus lichess_db_puzzle.csv.zst,
          https://database.lichess.org/#puzzles)
Ausgabe:  public/puzzles/r{bucket}.json  – ein Bucket je 100 Ratingpunkte
                                           (r1200.json = 1200–1299)
          public/puzzles/index.json      – Übersicht

Jede Bucket-Datei ist ein Array von Arrays:
    [id, fen, moves, rating, themes, popularity]
moves und themes sind Leerzeichen-getrennte Strings. Wie bei Lichess ist fen
die Stellung VOR dem ersten Zug (dem Zug des Gegners).

Aufruf:
    python3 scripts/build_puzzles.py lichess_db_puzzle.csv [--out public/puzzles]
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import sys
from collections import Counter
from pathlib import Path

MIN_POPULARITY = 85
MIN_PLAYS = 500
MAX_RATING_DEVIATION = 85
MIN_RATING = 400
MAX_RATING = 3000  # exklusiv
BUCKET_SIZE = 100
MAX_PUZZLES = 150_000

SOURCE = "Lichess puzzle database, CC0"


def bucket_of(rating: int) -> int:
    return rating // BUCKET_SIZE * BUCKET_SIZE


def read_candidates(csv_path: Path) -> dict[int, list[tuple]]:
    """Liest die CSV und gibt die gefilterten Puzzles je Bucket zurück."""
    buckets: dict[int, list[tuple]] = {
        b: [] for b in range(MIN_RATING, MAX_RATING, BUCKET_SIZE)
    }
    total = kept = 0
    csv.field_size_limit(10_000_000)
    with csv_path.open(newline="", encoding="utf-8") as f:
        reader = csv.reader(f)
        header = next(reader)
        col = {name: i for i, name in enumerate(header)}
        needed = ["PuzzleId", "FEN", "Moves", "Rating", "RatingDeviation",
                  "Popularity", "NbPlays", "Themes"]
        missing = [n for n in needed if n not in col]
        if missing:
            sys.exit(f"Spalten fehlen in {csv_path}: {missing}")
        i_id, i_fen, i_moves, i_rating, i_rd, i_pop, i_plays, i_themes = (
            col[n] for n in needed)

        for row in reader:
            total += 1
            try:
                rating = int(row[i_rating])
                rd = int(row[i_rd])
                pop = int(row[i_pop])
                plays = int(row[i_plays])
            except (ValueError, IndexError):
                continue
            if pop < MIN_POPULARITY or plays < MIN_PLAYS or rd > MAX_RATING_DEVIATION:
                continue
            if not (MIN_RATING <= rating < MAX_RATING):
                continue
            moves = " ".join(row[i_moves].split())
            if len(moves.split()) < 2:
                continue
            kept += 1
            buckets[bucket_of(rating)].append((
                pop, plays, row[i_id], row[i_fen].strip(), moves, rating,
                " ".join(sorted(row[i_themes].split())),
            ))
    print(f"{total} Puzzles gelesen, {kept} erfüllen die Filter", file=sys.stderr)
    return buckets


def quotas(sizes: dict[int, int], limit: int) -> dict[int, int]:
    """Verteilt limit möglichst gleichmäßig auf die Buckets (Water-Filling):
    Buckets mit weniger Kandidaten bekommen alle, der Rest wird auf die
    übrigen Buckets verteilt."""
    quota = {b: 0 for b in sizes}
    open_buckets = sorted(b for b, n in sizes.items() if n > 0)
    remaining = limit
    while open_buckets and remaining > 0:
        share, extra = divmod(remaining, len(open_buckets))
        if share == 0:
            # Weniger Plätze als Buckets: Rest von der Mitte aus verteilen,
            # damit nicht systematisch niedrige Ratings bevorzugt werden.
            mid = (MIN_RATING + MAX_RATING) / 2
            for b in sorted(open_buckets, key=lambda b: abs(b - mid))[:remaining]:
                quota[b] += 1
            break
        still_open = []
        for idx, b in enumerate(open_buckets):
            want = share + (1 if idx < extra else 0)
            free = sizes[b] - quota[b]
            take = min(want, free)
            quota[b] += take
            remaining -= take
            if quota[b] < sizes[b]:
                still_open.append(b)
        if len(still_open) == len(open_buckets):
            break  # alle haben ihren vollen Anteil bekommen
        open_buckets = still_open
    return quota


def write_json(path: Path, data) -> bool:
    """Schreibt kompaktes JSON; gibt True zurück, wenn sich der Inhalt ändert."""
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return False
    path.write_text(text, encoding="utf-8")
    return True


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("csv", type=Path, help="Pfad zu lichess_db_puzzle.csv")
    ap.add_argument("--out", type=Path,
                    default=Path(__file__).resolve().parent.parent / "public" / "puzzles")
    ap.add_argument("--max", type=int, default=MAX_PUZZLES,
                    help=f"maximale Gesamtzahl (Standard {MAX_PUZZLES})")
    args = ap.parse_args()

    candidates = read_candidates(args.csv)
    quota = quotas({b: len(v) for b, v in candidates.items()}, args.max)

    args.out.mkdir(parents=True, exist_ok=True)
    changed = False
    bucket_counts: dict[str, int] = {}
    theme_counts: Counter[str] = Counter()
    written: set[str] = set()

    for b in sorted(candidates):
        n = quota[b]
        if n == 0:
            continue
        # beliebteste zuerst: Popularity, dann Anzahl Spiele, dann Id (stabil)
        best = sorted(candidates[b], key=lambda p: (-p[0], -p[1], p[2]))[:n]
        best.sort(key=lambda p: (p[5], p[2]))  # in der Datei nach Rating sortiert
        rows = [[pid, fen, moves, rating, themes, pop]
                for pop, _plays, pid, fen, moves, rating, themes in best]
        for row in rows:
            theme_counts.update(row[4].split())
        name = f"r{b}.json"
        written.add(name)
        changed |= write_json(args.out / name, rows)
        bucket_counts[str(b)] = len(rows)

    # veraltete Bucket-Dateien entfernen
    for old in args.out.glob("r*.json"):
        if old.name not in written:
            old.unlink()
            changed = True

    themes = [[t, c] for t, c in sorted(theme_counts.items(), key=lambda x: (-x[1], x[0]))]
    total = sum(bucket_counts.values())
    index_path = args.out / "index.json"

    # Datum nur erneuern, wenn sich die Daten tatsächlich geändert haben –
    # sonst entstünde bei jedem Lauf ein leerer Commit.
    built = dt.date.today().isoformat()
    if not changed and index_path.exists():
        try:
            old = json.loads(index_path.read_text(encoding="utf-8"))
            if (old.get("buckets") == bucket_counts and old.get("themes") == themes
                    and old.get("total") == total and old.get("source") == SOURCE):
                built = old.get("built", built)
        except (ValueError, AttributeError):
            pass

    write_json(index_path, {
        "buckets": bucket_counts,
        "themes": themes,
        "total": total,
        "source": SOURCE,
        "built": built,
    })
    print(f"{total} Puzzles in {len(bucket_counts)} Buckets nach {args.out} geschrieben",
          file=sys.stderr)


if __name__ == "__main__":
    main()
