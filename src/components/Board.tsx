import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Chess, type Square } from 'chess.js';
import { Chessboard, defaultPieces, type Arrow, type ChessboardOptions } from 'react-chessboard';
import { findKingSquare } from '../lib/chess';
import type { PromotionPiece, Side, UciMove } from '../lib/types';

export interface BoardProps {
  fen: string;
  orientation?: 'white' | 'black';
  /** Welche Farbe(n) der Nutzer ziehen darf. */
  movable?: Side | 'both' | 'none';
  /** Wird mit einem legalen Zug aufgerufen. Rückgabe false = Zug abgelehnt. */
  onMove?: (move: UciMove) => boolean;
  lastMove?: { from: string; to: string } | null;
  arrows?: Arrow[];
  /** Hervorgehobenes Feld (z. B. Tipp im Puzzle). */
  hintSquare?: string | null;
  id?: string;
}

interface PendingPromotion {
  from: string;
  to: string;
  color: Side;
}

const PROMOTION_PIECES: PromotionPiece[] = ['q', 'r', 'b', 'n'];
const PROMOTION_LABELS: Record<PromotionPiece, string> = { q: 'Dame', r: 'Turm', b: 'Läufer', n: 'Springer' };

const COLORS = {
  light: '#d7dde5',
  dark: '#7189a4',
  lastMove: 'rgba(255, 213, 79, 0.45)',
  selected: 'rgba(100, 181, 246, 0.6)',
  hint: 'rgba(129, 199, 132, 0.75)',
};

export function Board({
  fen,
  orientation = 'white',
  movable = 'both',
  onMove,
  lastMove,
  arrows,
  hintSquare,
  id = 'board',
}: BoardProps) {
  const chess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);
  const [selected, setSelected] = useState<string | null>(null);
  const [promotion, setPromotion] = useState<PendingPromotion | null>(null);

  // Auswahl verwerfen, wenn sich die Stellung ändert.
  useEffect(() => {
    setSelected(null);
    setPromotion(null);
  }, [fen]);

  const turn = chess.turn();
  const canMoveSide = (color: Side) =>
    !!onMove && movable !== 'none' && color === turn && (movable === 'both' || movable === color);

  const legalTargets = useMemo(() => {
    if (!selected) return [];
    return chess.moves({ square: selected as Square, verbose: true });
  }, [chess, selected]);

  /** Versucht einen Zug; öffnet ggf. die Umwandlungsauswahl. */
  function attemptMove(from: string, to: string): boolean {
    const moves = chess.moves({ square: from as Square, verbose: true }).filter((m) => m.to === to);
    if (moves.length === 0) return false;
    if (moves.some((m) => m.promotion)) {
      setPromotion({ from, to, color: moves[0].color });
      setSelected(null);
      return false; // Figur springt zurück, bis eine Umwandlung gewählt ist
    }
    setSelected(null);
    return onMove?.({ from, to }) ?? false;
  }

  function choosePromotion(piece: PromotionPiece) {
    if (!promotion) return;
    const { from, to } = promotion;
    setPromotion(null);
    onMove?.({ from, to, promotion: piece });
  }

  const onSquareClick: ChessboardOptions['onSquareClick'] = ({ square }) => {
    if (promotion) return;
    // Figur aus der eigenen Stellung lesen: react-chessboard meldet während einer
    // laufenden Animation noch die alte Belegung.
    const pieceColor = chess.get(square as Square)?.color ?? null;
    if (selected) {
      if (square === selected) {
        setSelected(null);
        return;
      }
      if (legalTargets.some((m) => m.to === square)) {
        attemptMove(selected, square);
        return;
      }
    }
    if (pieceColor && canMoveSide(pieceColor)) setSelected(square);
    else setSelected(null);
  };

  const onPieceDrop: ChessboardOptions['onPieceDrop'] = ({ sourceSquare, targetSquare }) => {
    if (!targetSquare || sourceSquare === targetSquare) return false;
    return attemptMove(sourceSquare, targetSquare);
  };

  const canDragPiece: ChessboardOptions['canDragPiece'] = ({ piece }) =>
    !promotion && canMoveSide(piece.pieceType[0] as Side);

  const squareStyles = useMemo(() => {
    const styles: Record<string, CSSProperties> = {};
    const add = (sq: string, s: CSSProperties) => {
      styles[sq] = { ...styles[sq], ...s };
    };
    if (lastMove) {
      add(lastMove.from, { backgroundColor: COLORS.lastMove });
      add(lastMove.to, { backgroundColor: COLORS.lastMove });
    }
    if (chess.isCheck()) {
      const k = findKingSquare(chess, chess.turn());
      if (k) add(k, { background: 'radial-gradient(circle, rgba(255,40,40,0.9) 0%, rgba(255,40,40,0.45) 45%, transparent 75%)' });
    }
    if (hintSquare) add(hintSquare, { boxShadow: `inset 0 0 0 4px ${COLORS.hint}` });
    if (selected) {
      add(selected, { backgroundColor: COLORS.selected });
      for (const m of legalTargets) {
        const capture = !!chess.get(m.to as Square) || m.flags.includes('e');
        add(m.to, {
          backgroundImage: capture
            ? 'radial-gradient(circle, transparent 58%, rgba(20,30,45,0.45) 60%)'
            : 'radial-gradient(circle, rgba(20,30,45,0.45) 22%, transparent 24%)',
        });
      }
    }
    return styles;
  }, [chess, lastMove, hintSquare, selected, legalTargets]);

  const options: ChessboardOptions = {
    id,
    position: fen,
    boardOrientation: orientation,
    onSquareClick,
    onPieceDrop,
    canDragPiece,
    allowDragging: !!onMove && movable !== 'none',
    dragActivationDistance: 6,
    squareStyles,
    arrows: arrows ?? [],
    allowDrawingArrows: false,
    animationDurationInMs: 180,
    lightSquareStyle: { backgroundColor: COLORS.light },
    darkSquareStyle: { backgroundColor: COLORS.dark },
    boardStyle: { borderRadius: 6, overflow: 'hidden', touchAction: 'none' },
  };

  return (
    <div className="board">
      <Chessboard options={options} />
      {promotion && (
        // Kein Schließen per Tipp auf den Hintergrund: auf Touch-Geräten würde der
        // synthetische click nach touchend das Overlay sofort wieder schließen.
        <div className="promotion-overlay" role="dialog" aria-label="Umwandlung wählen">
          <div className="promotion-picker">
            <span className="promotion-title">Umwandeln in</span>
            <div className="promotion-options">
              {PROMOTION_PIECES.map((p) => {
                const key = `${promotion.color}${p.toUpperCase()}`;
                const Piece = defaultPieces[key];
                return (
                  <button key={p} type="button" className="promotion-option" onClick={() => choosePromotion(p)} aria-label={PROMOTION_LABELS[p]}>
                    {Piece ? <Piece /> : PROMOTION_LABELS[p]}
                  </button>
                );
              })}
            </div>
            <button type="button" className="promotion-cancel" onClick={() => setPromotion(null)}>
              Abbrechen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
