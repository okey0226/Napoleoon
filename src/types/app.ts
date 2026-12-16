import type { BidSuit, Card } from '../game/constants.ts';

export type ScreenId =
  | 'title'
  | 'hub'
  | 'extra'
  | 'game'
  | 'quiz'
  | 'strategy'
  | 'training'
  | 'nap-lab'
  | 'past-games'
  | 'gacha'
  | 'profile';

export interface UserProfile {
  internalUserId: string;
  id: string;
  email?: string;
  photoURL?: string;
  dorm?: string;
  rating: number;
  games: number;
  wins: number;
  comRating: number;
  comGames: number;
  comWins: number;
  comRatingSeason?: number;
  stats?: Record<string, number>;
}

export interface LeaderboardEntry {
  uid: string;
  displayName: string;
  photoURL: string;
  dorm: string;
  rating: number;
  games: number;
  wins: number;
}

export type RoleKey = 'napoleon' | 'deputy' | 'alliance';

export interface SuitTrickCounts {
  '♠': number;
  '♥': number;
  '♣': number;
  '♦': number;
}

export interface PastGameRoundRecord {
  round: number;
  nap: number;
  deputy: number;
  num: number;
  suit: BidSuit;
  solo: boolean;
  made: boolean;
  points: number;
  myRole?: RoleKey;
  myWon?: boolean;
  myPoints?: number;
  myTricksWon?: number;
  totalTricks?: number;
  myTricksByWinSuit?: SuitTrickCounts;
  myTricksByLeadSuit?: SuitTrickCounts;
}

export interface PeakTrophyRecord {
  axisValue: number;
  label: string;
  declaration: number;
  suit: BidSuit;
  solo: boolean;
  callCardId: string | null;
  hand: string[];
  points: number;
  round: number;
  achievedAt: number;
  mode?: 'com' | 'ranked' | 'friend';
}

export interface PastGameRecord {
  id: string;
  endedAt: number;
  mode: 'com' | 'ranked' | 'friend';
  scores: number[];
  playerNames: string[];
  mySeat: number;
  myPlacement: number;
  ratingDelta: number;
  rounds: PastGameRoundRecord[];
  ownerUid?: string;
  peakDeclaration?: number;
  peakDelta?: number;
  ratingFormulaVersion?: number;
  peakTrophy?: PeakTrophyRecord;
  eliteTrophies?: PeakTrophyRecord[];
}

export interface GameLogItem {
  id: string;
  round: number;
  text: string;
  ts: number;
}

export interface OnlineGameSession {
  matchId: string;
  mode: 'ranked' | 'friend';
  code: string | null;
  mySeat: number;
  reconnectToken?: string | null;
  state: any;
  privateHand: Card[];
  privateLegal: string[];
}
