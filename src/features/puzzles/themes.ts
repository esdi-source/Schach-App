/** Deutsche Namen der Lichess-Puzzle-Themen. */
const THEME_LABELS: Record<string, string> = {
  advancedPawn: 'Fortgeschrittener Bauer',
  advantage: 'Vorteil',
  anastasiaMate: 'Anastasia-Matt',
  arabianMate: 'Arabisches Matt',
  attackingF2F7: 'Angriff auf f2/f7',
  attraction: 'Hinlenkung',
  backRankMate: 'Grundreihenmatt',
  bishopEndgame: 'Läuferendspiel',
  bodenMate: 'Boden-Matt',
  capturingDefender: 'Verteidiger schlagen',
  castling: 'Rochade',
  clearance: 'Räumung',
  crushing: 'Vernichtend',
  defensiveMove: 'Verteidigungszug',
  deflection: 'Ablenkung',
  discoveredAttack: 'Abzugsangriff',
  discoveredCheck: 'Abzugsschach',
  doubleBishopMate: 'Matt mit zwei Läufern',
  doubleCheck: 'Doppelschach',
  dovetailMate: 'Schwalbenschwanzmatt',
  enPassant: 'En passant',
  endgame: 'Endspiel',
  equality: 'Ausgleich',
  exposedKing: 'Ungeschützter König',
  fork: 'Gabel',
  hangingPiece: 'Hängende Figur',
  hookMate: 'Hakenmatt',
  interference: 'Unterbrechung',
  intermezzo: 'Zwischenzug',
  killBoxMate: 'Kill-Box-Matt',
  kingsideAttack: 'Königsangriff',
  knightEndgame: 'Springerendspiel',
  long: 'Lange Aufgabe',
  master: 'Meisterpartie',
  masterVsMaster: 'Meister gegen Meister',
  mate: 'Matt',
  mateIn1: 'Matt in 1',
  mateIn2: 'Matt in 2',
  mateIn3: 'Matt in 3',
  mateIn4: 'Matt in 4',
  mateIn5: 'Matt in 5 oder mehr',
  middlegame: 'Mittelspiel',
  oneMove: 'Ein Zug',
  opening: 'Eröffnung',
  pawnEndgame: 'Bauernendspiel',
  pin: 'Fesselung',
  promotion: 'Umwandlung',
  queenEndgame: 'Damenendspiel',
  queenRookEndgame: 'Dame-und-Turm-Endspiel',
  queensideAttack: 'Damenflügelangriff',
  quietMove: 'Stiller Zug',
  rookEndgame: 'Turmendspiel',
  sacrifice: 'Opfer',
  short: 'Kurze Aufgabe',
  skewer: 'Spieß',
  smotheredMate: 'Ersticktes Matt',
  superGM: 'Super-GM-Partie',
  trappedPiece: 'Gefangene Figur',
  triangleMate: 'Dreiecksmatt',
  underPromotion: 'Unterverwandlung',
  veryLong: 'Sehr lange Aufgabe',
  vukovicMate: 'Vuković-Matt',
  xRayAttack: 'Röntgenangriff',
  zugzwang: 'Zugzwang',
  healthyMix: 'Gemischt',
  playerGames: 'Eigene Partien',
};

/** Deutscher Name eines Themas; unbekannte Themen werden lesbar gemacht ("fooBar" → "Foo bar"). */
export function themeLabel(theme: string): string {
  const known = THEME_LABELS[theme];
  if (known) return known;
  const m = /^mateIn(\d+)$/.exec(theme);
  if (m) return `Matt in ${m[1]}`;
  const spaced = theme.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Themen, die für den Spieler wenig aussagen und in der Anzeige ausgeblendet werden. */
const HIDDEN_THEMES = new Set(['short', 'long', 'veryLong', 'oneMove', 'master', 'masterVsMaster', 'superGM', 'advantage', 'crushing', 'equality']);

export function isDisplayTheme(theme: string): boolean {
  return !HIDDEN_THEMES.has(theme);
}

export function isMateTheme(theme: string): boolean {
  return theme === 'mate' || /^mateIn\d+$/.test(theme) || /Mate$/.test(theme);
}
