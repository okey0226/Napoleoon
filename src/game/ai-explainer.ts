// ai-explainer.ts — Deterministic AI Lead Decision Explainer for StrategyLabView
// Uses the real grandmasterChooseCard + filterDominatedBlunders + Same-2 vulnerability engine
// to explain WHY a specific suit was led, specifically detailing weak-suit attacks and strong-Ace decisions.

import {
  SUITS,
  RANKS,
  FACE,
  cardById,
  sameColorSuitOf,
  type BidSuit,
  type Card,
  type Contract,
  type Suit,
} from './constants.ts';
import {
  filterDominatedBlunders,
  grandmasterChooseCard,
  isAceVulnerableToSameTwo,
} from './ai-superhuman.ts';
import {
  computeSuitDistributionCombos,
  computeSuitEstablishmentCombos,
  computeHandRunoutSummary,
  computeSuitLeadOrderCombos,
  type SuitEstablishmentAnalysis,
  type SuitRunoutAnalysis,
  type SuitLeadOrderAnalysis,
} from './ai-combinatorics.ts';

export type DecisionCategory =
  | 'weak_suit_attack'
  | 'void_forcing'
  | 'strong_ace_cash'
  | 'suit_establishment'
  | 'same_two_flush'
  | 'trump_extraction'
  | 'nt_tempo_concede'
  | 'safe_side_lead';

export interface ExplainLeadScenario {
  id: string;
  title: string;
  shortLabel: string;
  subtitle: string;
  seat: number;
  contract: Contract;
  trickNo: number;
  hand: Card[];
  playedCards: Card[];
  voids: Array<Record<string, boolean>>;
  points: number[];
  allianceKittyPoints: number;
}

export interface CandidateExplanation {
  card: Card;
  isChosen: boolean;
  blocked: boolean;
  blockedCode: 'same_two_suicide' | 'alliance_no_trump_lead' | null;
  statusLabel: string;
  suitRole: string;
  reason: string;
}

export interface LeadCombinatoricsSummary {
  chosenSuitSameTwoProb: number;
  chosenSuitSecondRoundSameTwoProb: number;
  chosenSuitRuffRiskProb: number;
  chosenSuitAnyEnemyVoidProb: number;
  chosenSuitUnseenCount: number;
  suitEstablishment: SuitEstablishmentAnalysis | null;
  suitRunouts: SuitRunoutAnalysis[];
  leadOrderAnalysis: SuitLeadOrderAnalysis | null;
}

export interface LeadDecisionExplanation {
  chosenCard: Card;
  decisionCategory: DecisionCategory;
  categoryLabel: string;
  headline: string;
  suitRationale: string;
  weakSuitFeedback: string;
  strongAceFeedback: string;
  keyFactors: string[];
  candidates: CandidateExplanation[];
  combinatorics: LeadCombinatoricsSummary;
  meta: {
    roleLabel: string;
    trumpLabel: string;
    sameColorSuit: Suit | null;
    trickNumberDisplay: number;
    sameTwoActive: boolean;
    unseenTrumps: number;
    myTrumps: number;
    napRelativeOrder: number | null;
    napVoidSuits: Suit[];
  };
}

const SUIT_NAMES: Record<Suit, string> = {
  '♠': 'スペード（♠）',
  '♥': 'ハート（♥）',
  '♦': 'ダイヤ（♦）',
  '♣': 'クラブ（♣）',
};

function cards(ids: string[]): Card[] {
  return ids.map(cardById);
}

function isTrumpJack(c: Card, contract: Contract): boolean {
  return contract.suit !== 'NT' && c.suit === contract.suit && c.rank === 'J';
}

function isBackJack(c: Card, contract: Contract): boolean {
  return contract.suit !== 'NT' && c.suit === sameColorSuitOf(contract.suit) && c.rank === 'J';
}

function isRoleCard(c: Card, contract: Contract): boolean {
  return c.id === '♠A' || c.id === '♥Q' || isTrumpJack(c, contract) || isBackJack(c, contract);
}

function isHighestUnseenInSuit(c: Card, hand: Card[], seenIds: Set<string>): boolean {
  const idx = RANKS.indexOf(c.rank);
  for (let i = RANKS.length - 1; i > idx; i--) {
    const id = `${c.suit}${RANKS[i]}`;
    if (seenIds.has(id)) continue;
    if (hand.some(h => h.id === id)) continue;
    return false;
  }
  return true;
}

function countUnseenInSuit(suit: Suit, hand: Card[], seenIds: Set<string>): number {
  let count = 0;
  for (const r of RANKS) {
    const id = `${suit}${r}`;
    if (!seenIds.has(id) && !hand.some(h => h.id === id)) count++;
  }
  return count;
}

function countUnseenFacesInSuit(suit: Suit, hand: Card[], seenIds: Set<string>): number {
  let count = 0;
  for (const r of FACE) {
    const id = `${suit}${r}`;
    if (!seenIds.has(id) && !hand.some(h => h.id === id)) count++;
  }
  return count;
}

export const EXPLAIN_LEAD_PRESETS: ExplainLeadScenario[] = [
  {
    id: 'alliance-weak-suit',
    title: '連合軍：反対色の弱スート攻撃（切り札回し回避）',
    shortLabel: '連合・弱スート攻撃',
    subtitle: '色立ち（切札♠）で連合軍がリード権を獲得。切り札を回さず反対色の弱点スートから攻める判断。',
    seat: 1,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♠',
      num: 14,
      call: cardById('♠A'),
      revealedCall: true,
    },
    trickNo: 1,
    hand: cards(['♠4', '♠7', '♣5', '♣8', '♥4', '♥6', '♥K', '♦5', '♦Q']),
    playedCards: cards(['♦A', '♦3', '♦6', '♦7', '♦8']),
    voids: [{}, {}, {}, {}, {}],
    points: [0, 1, 0, 0, 0],
    allianceKittyPoints: 0,
  },
  {
    id: 'alliance-nap-void',
    title: '連合軍：ナポレオンのボイド攻め（切り札削り）',
    shortLabel: '連合・ボイド切り札削り',
    subtitle: 'ナポレオンの直前（上家）からボイド確定スートへ低い数札を回し、0点で切り札を消費させる判断。',
    seat: 4,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♠',
      num: 14,
      call: cardById('♠A'),
      revealedCall: true,
    },
    trickNo: 1,
    hand: cards(['♠5', '♠9', '♦4', '♦K', '♣6', '♣8', '♥7', '♥10', '♦9']),
    playedCards: cards(['♦A', '♦3', '♦6', '♦7', '♦8']),
    voids: [{ '♦': true }, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 1],
    allianceKittyPoints: 0,
  },
  {
    id: 'same-two-ace-boundary',
    title: '強A先切り vs 弱札回し（1T目・2T目のセイム2境界）',
    shortLabel: '強A vs セイム2警戒',
    subtitle: '1T目（セイム2無効）なら横Aを安全回収、2T目（セイム2有効）に切り替えると弱札で2を炙り出す判断。',
    seat: 0,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♥',
      num: 14,
      call: cardById('♠A'),
      revealedCall: false,
    },
    trickNo: 0,
    hand: cards(['♦A', '♦4', '♥9', '♥6', '♥5', '♣7', '♣5', '♠8', '♠4']),
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  },
  {
    id: 'nap-phase1-trump-hunt',
    title: 'ナポレオン序盤：切り札A・Jで連合軍の切り札狩り',
    shortLabel: 'ナポ・切り札狩り(P1)',
    subtitle: '色立ちナポレオンが5枚の切り札を握る序盤。1T目はセイム2無効を活かして切り札Aで一気に剥がす判断。',
    seat: 0,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♥',
      num: 15,
      call: cardById('♠A'),
      revealedCall: false,
    },
    trickNo: 0,
    hand: cards(['♥J', '♥A', '♥K', '♥9', '♥6', '♦A', '♦2', '♦4', '♣K', '♣5']),
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  },
  {
    id: 'nap-phase2-side-ace',
    title: 'ナポレオン中終盤：切り札枯渇後の横A確定回収',
    shortLabel: 'ナポ・横A回収(P2)',
    subtitle: '連合軍の切り札が全滅し♦2も既出の局面。残り切り札を使わず横スートの強Aから安全に連取する判断。',
    seat: 0,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♥',
      num: 15,
      call: cardById('♠A'),
      revealedCall: true,
    },
    trickNo: 5,
    hand: cards(['♥8', '♦A', '♦K', '♣4', '♠5']),
    playedCards: cards([
      '♥2', '♥3', '♥4', '♥5', '♥6', '♥7', '♥9', '♥10', '♥J', '♥Q', '♥K', '♥A',
      '♦2', '♣A', '♣K', '♣Q', '♣J', '♣10', '♠K', '♠Q', '♠J', '♠10', '♠9', '♠8', '♠7',
    ]),
    voids: [{}, {}, {}, {}, {}],
    points: [9, 2, 0, 1, 0],
    allianceKittyPoints: 0,
  },
  {
    id: 'nt-ak10-drop',
    title: 'NT：♣A,K,10,7,4 の Q・J ドロップ確立分析（コンボ計算）',
    shortLabel: 'NT・AK10ドロップ分析',
    subtitle: 'ノートランプで♣A,K,10,7,4を保有。♣A→♣Kの2巡で連合軍の♣Q・♣Jが落ち♣10がハイカード化する厳密コンボ確率と2巡目セイム2リスクを分析。',
    seat: 0,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: 'NT',
      num: 14,
      call: cardById('♠A'),
      revealedCall: false,
    },
    trickNo: 0,
    hand: cards(['♣A', '♣K', '♣10', '♣7', '♣4', '♦9', '♦5', '♥8', '♥4', '♠6']),
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  },
  {
    id: 'nt-lead-order-aq10853',
    title: 'NT切り順分析：♣A,Q,10,8,5,3（ハイ先出し vs 1巡ハイ→2巡ロー vs ロー先出し）',
    shortLabel: 'NT・切り順(AQ10853)',
    subtitle: '♣K・♣Jが抜けた6枚スート。1T目は1巡ハイ→2巡ロー（♣A→♣3）、2T目以降はロー先出し（♣3）でセイム2と♣Q献上を回避する期待値比較。',
    seat: 0,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: 'NT',
      num: 14,
      call: cardById('♠A'),
      revealedCall: false,
    },
    trickNo: 0,
    hand: cards(['♣A', '♣Q', '♣10', '♣8', '♣5', '♣3', '♦A', '♦6', '♥A', '♥4']),
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  },
  {
    id: 'nt-lead-order-kqj95',
    title: 'NT上位欠け切り順：♣K,Q,J,9,5（ロー先出し vs 連番絵札1手抜き vs ハイ先出し）',
    shortLabel: 'NT・切り順(KQJ95)',
    subtitle: '♣Aが未出の5枚連番スート。絵札献上を避けるロー先出し（♣5）と、1手で♣Aを落とす連番絵札（♣J）の期待値・絵札収支を比較。',
    seat: 0,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: 'NT',
      num: 14,
      call: cardById('♠A'),
      revealedCall: false,
    },
    trickNo: 1,
    hand: cards(['♣K', '♣Q', '♣J', '♣9', '♣5', '♦A', '♦6', '♥A', '♥4']),
    playedCards: cards(['♠K', '♠9', '♠8', '♠7', '♠6']),
    voids: [{}, {}, {}, {}, {}],
    points: [1, 0, 0, 0, 0],
    allianceKittyPoints: 0,
  },
];

export function buildInteractiveScenario(
  base: ExplainLeadScenario,
  overrides: {
    trickNo?: number;
    napVoidSuits?: Suit[];
    trumpSuit?: BidSuit;
    seat?: number;
    hand?: Card[];
  },
): ExplainLeadScenario {
  const nextTrickNo = overrides.trickNo ?? base.trickNo;
  const nextContract: Contract = {
    ...base.contract,
    suit: overrides.trumpSuit ?? base.contract.suit,
  };
  const nextVoids = base.voids.map(v => ({ ...v }));
  if (overrides.napVoidSuits) {
    const napVoidMap: Record<string, boolean> = {};
    for (const s of overrides.napVoidSuits) napVoidMap[s] = true;
    nextVoids[nextContract.nap] = napVoidMap;
  }
  return {
    ...base,
    seat: overrides.seat ?? base.seat,
    trickNo: nextTrickNo,
    contract: nextContract,
    voids: nextVoids,
    hand: overrides.hand ? overrides.hand.slice() : base.hand.slice(),
  };
}

export function explainAiLeadDecision(scenario: ExplainLeadScenario): LeadDecisionExplanation {
  const { seat, contract, trickNo, hand, playedCards, voids, points, allianceKittyPoints } = scenario;
  const isNT = contract.suit === 'NT';
  const trump: Suit | null = isNT ? null : (contract.suit as Suit);
  const sameColor: Suit | null = trump ? (sameColorSuitOf(trump) as Suit) : null;

  const isNap = seat === contract.nap;
  const isDeputy = !contract.solo && (
    (contract.revealedCall && seat === contract.deputy) ||
    (seat === contract.deputy && contract.deputy >= 0) ||
    (!!contract.call && hand.some(c => c.id === contract.call!.id))
  );
  const onNapSide = isNap || isDeputy;

  const seenIds = new Set<string>(playedCards.map(c => c.id));
  const myTrumps = trump ? hand.filter(c => c.suit === trump).length : 0;
  const unseenTrumps = trump ? countUnseenInSuit(trump, hand, seenIds) : 0;
  const napVoidSuits = SUITS.filter(s => !!voids[contract.nap]?.[s]);
  const napRelativeOrder = isNap ? null : ((contract.nap - seat + 5) % 5); // 1 = Nap plays 2nd, 4 = Nap plays 5th

  const ctx = {
    seat,
    hand,
    legal: hand,
    trick: [],
    trickNo,
    contract,
    playedCards,
    discardedKitty: [],
    voids,
    points,
    allianceKittyPoints,
  };

  // 1) Run the real Blunder Guard filter
  const filteredLegal = filterDominatedBlunders(ctx, hand);
  const allowedIds = new Set(filteredLegal.map(c => c.id));

  // 2) Run the real Grandmaster tactical engine on the filtered pool
  const chosenCard = grandmasterChooseCard(
    seat,
    hand,
    filteredLegal,
    [],
    trickNo,
    contract,
    points,
    allianceKittyPoints,
    voids,
    null,
    seenIds,
  );

  const chosenIsTrump = !!trump && (chosenCard.suit === trump || isBackJack(chosenCard, contract));
  const chosenIsFace = FACE.includes(chosenCard.rank);
  const chosenIsNonMightyAce = chosenCard.rank === 'A' && chosenCard.id !== '♠A';
  const chosenSuitIsNapVoid = !!voids[contract.nap]?.[chosenCard.suit];
  const chosenSuitIsOppositeColor = !!trump && chosenCard.suit !== trump && chosenCard.suit !== sameColor;

  // Analyze all non-♠A Aces in hand for explicit Strong-Ace feedback
  const nonMightyAces = hand.filter(c => c.rank === 'A' && c.id !== '♠A').map(ace => {
    const vuln = isAceVulnerableToSameTwo(ace, seat, hand, [], trickNo, voids, seenIds);
    const holdsTwo = hand.some(h => h.suit === ace.suit && h.rank === '2');
    const twoPlayed = seenIds.has(`${ace.suit}2`);
    const isT = !!trump && ace.suit === trump;
    const napVoidHere = !!voids[contract.nap]?.[ace.suit];
    return { ace, vuln, holdsTwo, twoPlayed, isT, napVoidHere };
  });

  // Check if chosen card is flushing enemy `2` for a vulnerable Ace in the same suit
  const chosenFlushesTwoForAce = nonMightyAces.find(
    a => a.ace.suit === chosenCard.suit && a.ace.id !== chosenCard.id && a.vuln.vulnerable && !chosenIsFace && chosenCard.rank !== '2',
  );

  // Exact Combinatorics Analysis for chosen suit + best suit-establishment opportunity in hand
  const seatHandCounts = [hand.length, hand.length, hand.length, hand.length, hand.length];
  const enemyMask: boolean[] = [0, 1, 2, 3, 4].map(s => {
    if (s === seat) return false;
    const sIsNap = s === contract.nap || (!contract.solo && Boolean(contract.revealedCall) && s === contract.deputy);
    return onNapSide ? !sIsNap : sIsNap;
  });
  const kittyUnseenCount = isNap ? 0 : (trickNo <= 3 ? 2 : 0);

  const chosenSuitDist = computeSuitDistributionCombos({
    suit: chosenCard.suit,
    mySeat: seat,
    hand,
    seenIds,
    voids,
    seatHandCounts,
    enemyMask,
    kittyUnseenCount,
    trumpSuit: trump,
    unseenTrumps,
  });

  // General Suit-Runout Expected Trick-Winning Combinatorics across ALL suits in hand (any length & card mix!)
  const handRunout = computeHandRunoutSummary({
    mySeat: seat,
    hand,
    seenIds,
    voids,
    seatHandCounts,
    trickNo,
    isNT,
    enemyMask,
    kittyUnseenCount,
    trumpSuit: trump,
    unseenTrumps,
  });
  const suitRunouts = SUITS
    .map(s => handRunout.bySuit[s])
    .filter(r => r.myLength >= 2 || (r.myLength === 1 && r.effectiveRunoutWins >= 0.6))
    .sort((a, b) => b.effectiveRunoutWins - a.effectiveRunoutWins || b.myLength - a.myLength);

  // Optimal Intra-Suit Card Lead-Order Combinatorics (HIGH_FIRST vs LOW_FIRST vs CASH_THEN_DUCK vs HONOR_PRESSURE)
  const leadOrderTargetSuit: Suit | null =
    handRunout.bySuit[chosenCard.suit].myLength >= 2
      ? chosenCard.suit
      : (suitRunouts.find(r => r.myLength >= 2)?.suit ?? null);
  const leadOrderAnalysis: SuitLeadOrderAnalysis | null = leadOrderTargetSuit
    ? computeSuitLeadOrderCombos({
        suit: leadOrderTargetSuit,
        mySeat: seat,
        hand,
        seenIds,
        voids,
        seatHandCounts,
        trickNo,
        isNT,
        enemyMask,
        kittyUnseenCount,
        trumpSuit: trump,
        unseenTrumps,
      })
    : null;

  // Scan suits in hand for promotable high-card drop analysis (prefer chosen suit if applicable)
  let suitEstablishment: SuitEstablishmentAnalysis | null = null;
  for (const s of SUITS) {
    if (hand.filter(c => c.suit === s).length < 3) continue;
    const est = computeSuitEstablishmentCombos({
      suit: s,
      mySeat: seat,
      hand,
      seenIds,
      voids,
      seatHandCounts,
      trickNo,
      isNT,
      kittyUnseenCount,
    });
    if (est.targetCard && est.missingThreats.length > 0 && est.cashRounds >= 1) {
      if (s === chosenCard.suit || !suitEstablishment || est.exactDropProb > suitEstablishment.exactDropProb) {
        suitEstablishment = est;
        if (s === chosenCard.suit) break;
      }
    }
  }

  const chosenIsSuitEstablishment = Boolean(
    suitEstablishment &&
    (isNT || unseenTrumps === 0) &&
    suitEstablishment.suit === chosenCard.suit &&
    suitEstablishment.topCashers[0]?.id === chosenCard.id &&
    suitEstablishment.exactDropProb >= 0.18,
  );

  // Determine decision category
  let decisionCategory: DecisionCategory = 'safe_side_lead';
  let categoryLabel = '安全スートのリード';

  if (isNap && chosenIsTrump && unseenTrumps >= 1) {
    decisionCategory = 'trump_extraction';
    categoryLabel = '切り札狩り（フェーズ1）';
  } else if (chosenIsSuitEstablishment) {
    decisionCategory = 'suit_establishment';
    categoryLabel = 'スート確立・ドロップ狙い（コンボ分析）';
  } else if (chosenIsNonMightyAce) {
    decisionCategory = 'strong_ace_cash';
    categoryLabel = trickNo === 0 ? '強Aの1T目安全回収' : '強Aの確定勝ち回収';
  } else if (!onNapSide && !chosenIsTrump && chosenSuitIsNapVoid && !chosenIsFace) {
    decisionCategory = 'void_forcing';
    categoryLabel = 'ナポレオンのボイド攻め';
  } else if (chosenFlushesTwoForAce) {
    decisionCategory = 'same_two_flush';
    categoryLabel = '弱札による2炙り出し（セイム2対策）';
  } else if (!onNapSide && chosenSuitIsOppositeColor && !chosenIsFace) {
    decisionCategory = 'weak_suit_attack';
    categoryLabel = '弱点スート攻撃（反対色）';
  } else if (isNT && hand.some(c => c.id === '♠A') && !chosenIsFace) {
    decisionCategory = 'nt_tempo_concede';
    categoryLabel = 'NTテンポ制御（負け札消化）';
  } else if (!chosenIsFace && !chosenIsTrump) {
    decisionCategory = 'weak_suit_attack';
    categoryLabel = '安全数札での盤面展開';
  }

  // Build Headline & Suit Rationale
  let headline = '';
  let suitRationale = '';

  if (decisionCategory === 'trump_extraction') {
    const vulnTrumpAce = nonMightyAces.find(a => a.isT && a.vuln.vulnerable);
    const trumpNote = chosenIsNonMightyAce && trickNo === 0
      ? '1トリック目はセイム2が無効なため、切り札Aを安全に通しながら連合軍の切り札を一気に3〜4枚剥がせます。'
      : isTrumpJack(chosenCard, contract)
        ? '表Jはセイム2に狩られない絶対強札であり、確実にリード権を維持しつつ連合軍の切り札を回収できます。'
        : vulnTrumpAce
          ? `未出の切り札が残り${unseenTrumps}枚あり、かつ${vulnTrumpAce.ace.id}が${vulnTrumpAce.ace.suit}2に狙われるため、非Aの切り札（${chosenCard.id}）で「連合軍の切り札狩り」と「${vulnTrumpAce.ace.suit}2の炙り出し」を同時にこなします。`
          : `未出の切り札が残り${unseenTrumps}枚あるため、切り札を先に枯らして後半の横スート絵札をラッフされない盤面を作ります。`;
    headline = `ナポレオンの序盤戦略（フェーズ1）として ${chosenCard.id} をリードし、連合軍の切り札を削りにいきます。`;
    suitRationale = `${SUIT_NAMES[chosenCard.suit]}（切り札）を選択：${trumpNote}`;
  } else if (decisionCategory === 'void_forcing') {
    const orderNote = napRelativeOrder !== null && napRelativeOrder <= 2
      ? `ナポレオンは直後の${napRelativeOrder + 1}番手（先出し側）に座っているため、`
      : '絵札を与えない低い数札で攻めることで、';
    headline = `ナポレオンのボイド確定スートへ低い ${chosenCard.id} をリードし、切り札消費を強制します。`;
    suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：${orderNote}ナポレオンに0点の場へ切り札を切らせる（あるいは手札を崩させる）強力な切り札削りになります。連合軍から切り札を回してナポレオンを助ける悪手も回避しています。`;
  } else if (decisionCategory === 'suit_establishment' && suitEstablishment) {
    const cashLabel = suitEstablishment.topCashers.map(c => c.id).join('→');
    const threatLabel = suitEstablishment.missingThreats.map(c => c.id).join('・');
    const dropPct = (suitEstablishment.exactDropProb * 100).toFixed(1);
    const r2Pct = (suitEstablishment.round2SameTwoRisk * 100).toFixed(1);
    headline = `${cashLabel} の連打で未出の ${threatLabel} を落とし、${suitEstablishment.targetCard?.id} のハイカード昇格（厳密コンボ率 ${dropPct}%）を狙います。`;
    suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：${suitEstablishment.summaryJa} 上位キャッシュで確実に点数を取りつつ、2巡目セイム2被弾率（${r2Pct}%）を大きく上回るスート確立リターンが期待できます。`;
  } else if (decisionCategory === 'strong_ace_cash') {
    const aceInfo = nonMightyAces.find(a => a.ace.id === chosenCard.id);
    if (trickNo === 0) {
      headline = `1トリック目（セイム2無効）の安全期間を活かし、強い ${chosenCard.id} を先切りして確定回収します。`;
      suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：1トリック目は「同スート2」の逆転ルールが発動しないため、${chosenCard.suit}2を持たない${chosenCard.id}を今回収しておくのが最も期待値が高く、リード権も維持できます。`;
    } else if (trump && unseenTrumps === 0) {
      headline = `敵の切り札が全滅（残り0枚）したため、フェーズ2へ移行し強い ${chosenCard.id} を確定回収します。`;
      suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：未出の切り札が0枚でラッフの心配がなく、${aceInfo?.twoPlayed || aceInfo?.holdsTwo ? `${chosenCard.suit}2も安全確認済み` : 'セイム2のリスクも消滅済み'}のため、確実に1トリックと点数を確保できます。`;
    } else {
      headline = `セイム2とラッフの危険が低い ${chosenCard.id} を今リードし、高価値なAを確実に得点化します。`;
      suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：${aceInfo?.holdsTwo ? '同スートの2を自前で保持' : aceInfo?.twoPlayed ? `${chosenCard.suit}2は既出` : 'セイム2不成立'}であり、ナポレオンのボイドも確認されていないため安全に勝ち切れるスートです。`;
    }
  } else if (decisionCategory === 'same_two_flush') {
    const targetAce = chosenFlushesTwoForAce!.ace;
    headline = `強い ${targetAce.id} をセイム2から守るため、同スートの弱い ${chosenCard.id} を先に回して ${targetAce.suit}2 を炙り出します。`;
    suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：2トリック目以降はセイム2が有効なため、${targetAce.suit}2が未出の1周目で${targetAce.id}を切ると狩られます。まず数札の${chosenCard.id}を回すことで2を消費させ、次巡以降の${targetAce.id}を無敵化します。`;
  } else if (decisionCategory === 'weak_suit_attack') {
    const oppositeDesc = chosenSuitIsOppositeColor && trump && sameColor
      ? `切り札（${trump}）および同色スート（${sameColor}）を避けた反対色スート`
      : '安全な横スート';
    headline = `切り札回しを避け、ナポレオンの弱点になりやすい ${chosenCard.id}（${oppositeDesc}の低札）から攻めます。`;
    suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：色立ちではナポレオンは切り札や同色（裏J絡み）を厚く持つ傾向があるため、連合軍は切り札を回さず反対色の弱いスートへ数札を打ち込み、ナポレオンの弱点を突きつつ味方のラッフ機会を作ります。`;
  } else {
    headline = `リスクを抑えつつ盤面主導権を保つため、${chosenCard.id} をリードします。`;
    suitRationale = `${SUIT_NAMES[chosenCard.suit]}を選択：絵札や役札の無駄な献上を避け、後続トリックでの勝率を最大化するリードです。`;
  }

  // Dedicated Feedback 1: Weak Suit / Low Card Rationale
  let weakSuitFeedback = '';
  if (!chosenIsFace && !chosenIsTrump) {
    if (decisionCategory === 'void_forcing') {
      weakSuitFeedback = `弱い数札 ${chosenCard.id} を選んだ理由：ナポレオンのボイドスートに絵札（例：${chosenCard.suit}K等）を出すとタダで得点とラッフを与えてしまいます。0点の数札を差し出すことで「切れば切り札損・切らなければ連合軍が主導権」の二択を押し付けられます。`;
    } else if (decisionCategory === 'same_two_flush') {
      const targetAce = chosenFlushesTwoForAce!.ace;
      weakSuitFeedback = `弱い数札 ${chosenCard.id} を選んだ理由：手札に強い ${targetAce.id} があるにもかかわらず弱札から入るのは、未出の ${targetAce.suit}2 を先に引きずり出すためです。絵札を失わずに1周目を消化できれば、次の巡目で ${targetAce.id} が安全に通ります。`;
    } else if (!onNapSide && chosenSuitIsOppositeColor && trump) {
      weakSuitFeedback = `弱いスート（${chosenCard.suit}）の数札 ${chosenCard.id} を選んだ理由：連合軍が切り札（${trump}）を回すとナポレオンの切り札狩りを手伝う結果になり大損です。またK/Qなどの単独絵札リードは上位札に回収されるため、ナポレオンが手薄になりやすい反対色スートの低札で安全に主導権を探ります。`;
    } else {
      weakSuitFeedback = `数札 ${chosenCard.id} を選んだ理由：高ランク絵札や役札を温存しながら相手の応手を観測でき、後続の勝負所で勝ち札をぶつけるテンポを整えられます。`;
    }
  } else if (decisionCategory === 'trump_extraction') {
    weakSuitFeedback = `弱い横スートを今は回さない理由：敵の切り札が残り${unseenTrumps}枚ある状態で横スートを回すと、自分の勝ち札や味方の絵札を連合軍にラッフされる危険があります。まず切り札を狩り終えてから横スートを展開するのが定石です。`;
  } else if (decisionCategory === 'suit_establishment' && suitEstablishment) {
    weakSuitFeedback = `弱い横スートへ逃げない理由：この手札の勝ち筋は ${suitEstablishment.suit} のロングスート確立です。弱い他スートで主導権を譲ると相手に先にロングスートを走られるため、上位確定札から仕掛けて ${suitEstablishment.targetCard?.id} の昇格と相手のディフェンス崩壊を狙います。`;
  } else if (decisionCategory === 'strong_ace_cash') {
    weakSuitFeedback = `弱いスートより強A（${chosenCard.id}）を優先した理由：弱札でリード権を敵に渡すと、切り札を温存されたり相手の危険スートを通されたりします。いま確実に勝てる強Aでテンポを維持する方が期待値で明確に上回ります。`;
  } else {
    weakSuitFeedback = `手札の低い数札は後続の負けトリック処理やリード調整用に温存し、今はより直接的な戦術価値が高い ${chosenCard.id} を優先しています。`;
  }

  // Dedicated Feedback 2: Strong Ace Play vs Retention Rationale
  let strongAceFeedback = '';
  if (decisionCategory === 'suit_establishment' && suitEstablishment) {
    const dropPct = (suitEstablishment.exactDropProb * 100).toFixed(1);
    const r2Pct = (suitEstablishment.round2SameTwoRisk * 100).toFixed(1);
    const cashLabel = suitEstablishment.topCashers.map(c => c.id).join('→');
    const threatLabel = suitEstablishment.missingThreats.map(c => c.id).join('・');
    strongAceFeedback = `強い ${chosenCard.id} を今切った理由（コンボ確立計算）：1T目はセイム2無効（0%）で ${chosenCard.id} が安全に通る上、${cashLabel} の2巡で未出の ${threatLabel} が両方落ち ${suitEstablishment.targetCard?.id} がハイカード化する厳密確率は ${dropPct}%。対して2巡目で全員2枚以上残って ${chosenCard.suit}2 に狩られるコンボ率は ${r2Pct}% に留まります。`;
  } else if (chosenIsNonMightyAce) {
    const info = nonMightyAces.find(a => a.ace.id === chosenCard.id)!;
    if (info.isT && trickNo === 0) {
      strongAceFeedback = `強い切り札A（${chosenCard.id}）を今切った理由：1トリック目はセイム2（${chosenCard.suit}2）が無効なため、${info.holdsTwo ? '切り札2と合わせて' : '切り札2を持たない状態でも'}100%安全に通ります。切り札Aの得点回収と「連合軍の切り札3〜4枚同時剥がし」を一手で達成できる最良タイミングです。`;
    } else if (trickNo === 0) {
      strongAceFeedback = `強い横A（${chosenCard.id}）を今切った理由：2トリック目からはセイム2が有効になるため、${chosenCard.suit}2を持たない${chosenCard.id}を温存すると後で2に狩られるリスクが生じます。1トリック目の無敵時間内に確実に1勝とリード権を回収しています。`;
    } else if (trump && unseenTrumps === 0) {
      strongAceFeedback = `強い横A（${chosenCard.id}）を今切った理由：敵の切り札がすでに枯渇しておりラッフの恐れがゼロです。さらに${info.twoPlayed ? `${chosenCard.suit}2が既出` : info.holdsTwo ? `${chosenCard.suit}2を自前保持` : 'セイム2不成立'}のため、いま切り出せば確実にトリックと絵札を連取できます。`;
    } else {
      strongAceFeedback = `強いA（${chosenCard.id}）を今切った理由：${info.twoPlayed ? `${chosenCard.suit}2が既出` : info.holdsTwo ? `${chosenCard.suit}2を自前保持` : 'セイム2非該当'}かつ敵ボイド未確認で安全性が高く、後回しにしてラッフされる前に価値を確定させています。`;
    }
  } else if (nonMightyAces.length > 0) {
    const parts = nonMightyAces.map(info => {
      if (info.vuln.vulnerable && info.vuln.firstRound) {
        return `${info.ace.id}は2トリック目以降かつ${info.ace.suit}2が未出（1周目）のため、今切るとセイム2に狩られる危険が極めて高く温存（ガード除外）しました。Aを残せば終盤のボイド成立後にセイム2が無効化され、相手のK/Q連打を止めるストッパー兼リード奪還札として大きな価値を発揮します。`;
      }
      if (info.napVoidHere && !onNapSide) {
        return `${info.ace.id}はナポレオンが${info.ace.suit}ボイド確定のため、今切ると切り札でラッフされて点数を献上してしまいます。必ず温存します。`;
      }
      if (decisionCategory === 'trump_extraction' && !info.isT) {
        return `${info.ace.id}は${info.holdsTwo ? `${info.ace.suit}2持ちでセイム2耐性がある` : '強力な勝ち札'}ため、先に連合軍の切り札（残り${unseenTrumps}枚）を狩り終えてからフェーズ2で安全に回収する方針です。`;
      }
      return `${info.ace.id}は将来のトリック奪取・リード権確保・敵絵札連打のストッパーとして高い保持価値があるため、ここでは温存して${chosenCard.id}から入っています。`;
    });
    strongAceFeedback = parts.join(' ');
  } else if (hand.some(c => c.id === '♠A')) {
    const shadowOut = seenIds.has('♥Q') || hand.some(c => c.id === '♥Q');
    strongAceFeedback = shadowOut
      ? '手札に通常スートのAはなく、マイティ（♠A）は♥Q既出で安全なため、勝負所のリード奪還・高得点回収に温存しています。'
      : '手札に通常スートのAはありません。マイティ（♠A）はよろめき（♥Q）が未出のため安易に先出しせず温存しています。';
  } else {
    strongAceFeedback = 'この手札にはAが含まれていないため、無理に単独のK/Qを先出しして上位Aに回収されるのを避け、低い数札から安全に展開して相手のAや切り札を消費させる戦略をとっています。';
  }

  // Key quantitative factors
  const keyFactors: string[] = [];
  keyFactors.push(
    trickNo === 0
      ? '1トリック目：セイム2（同スート2の逆転）は無効 — 無防備なAの安全回収チャンス'
      : `${trickNo + 1}トリック目：セイム2有効 — 未出2がある1周目スートのA先切りは厳禁`,
  );
  if (trump) {
    keyFactors.push(
      `切り札 ${trump}：自手 ${myTrumps}枚 ／ 残り未出 ${unseenTrumps}枚（同色スート：${sameColor}）`,
    );
  } else {
    keyFactors.push('ノートランプ（NT）：切り札なし・リード権とセイム2管理が最重要');
  }
  if (!isNap && napRelativeOrder !== null) {
    const seatDesc = napRelativeOrder === 1
      ? '直後（2番手・上家有利）'
      : napRelativeOrder === 4
        ? '最後出し（5番手・下家注意）'
        : `${napRelativeOrder + 1}番手`;
    keyFactors.push(`ナポレオンの席順：自分から見て${seatDesc}`);
  }
  if (napVoidSuits.length > 0) {
    keyFactors.push(`ナポレオン確定ボイド：${napVoidSuits.join(' / ')}`);
  } else if (nonMightyAces.length > 0) {
    const aceSummary = nonMightyAces
      .map(a => `${a.ace.id}（${a.vuln.vulnerable ? '2未出・警戒' : '安全'}）`)
      .join('・');
    keyFactors.push(`保有Aの安全性：${aceSummary}`);
  }
  if (suitEstablishment && suitEstablishment.targetCard) {
    const threatStr = suitEstablishment.missingThreats.map(c => c.id).join('・');
    keyFactors.push(
      `コンボ確立分析（${suitEstablishment.suit}）：${threatStr}全落下 → ${suitEstablishment.targetCard.id}昇格率 ${(suitEstablishment.exactDropProb * 100).toFixed(1)}% ／ 2巡目セイム2率 ${(suitEstablishment.round2SameTwoRisk * 100).toFixed(1)}%`,
    );
  } else if (trump && chosenCard.suit !== trump) {
    keyFactors.push(
      `コンボ配分（${chosenCard.suit}・未出${chosenSuitDist.unseenCount}枚）：敵ラッフ被弾率 ${(chosenSuitDist.ruffRiskProb * 100).toFixed(1)}% ／ セイム2成立コンボ率 ${(chosenSuitDist.sameTwoActiveProb * 100).toFixed(1)}%`,
    );
  }

  // Per-card candidate breakdown
  const candidates: CandidateExplanation[] = hand.map(c => {
    const isChosen = c.id === chosenCard.id;
    const blocked = !allowedIds.has(c.id);
    const isT = !!trump && (c.suit === trump || isBackJack(c, contract));
    const isFace = FACE.includes(c.rank);
    const isAce = c.rank === 'A' && c.id !== '♠A';
    const vuln = isAce ? isAceVulnerableToSameTwo(c, seat, hand, [], trickNo, voids, seenIds) : { vulnerable: false, firstRound: false, unseenSuit: 0 };
    const napVoidHere = !!voids[contract.nap]?.[c.suit];
    const isOppColor = !!trump && c.suit !== trump && c.suit !== sameColor;

    let blockedCode: CandidateExplanation['blockedCode'] = null;
    if (blocked) {
      if (vuln.vulnerable && vuln.firstRound) blockedCode = 'same_two_suicide';
      else if (!isNT && !onNapSide && isT) blockedCode = 'alliance_no_trump_lead';
    }

    const suitRole = isT
      ? (isBackJack(c, contract) ? '裏J（実質切り札）' : '切り札')
      : napVoidHere
        ? 'ナポ確定ボイド'
        : isOppColor
          ? '反対色（弱点候補）'
          : (sameColor && c.suit === sameColor ? '同色スート' : '横スート');

    let statusLabel = '対抗候補';
    if (isChosen) statusLabel = '推奨リード';
    else if (blocked) statusLabel = 'ガード除外';
    else if (isAce || isRoleCard(c, contract)) statusLabel = '温存';
    else if (isFace) statusLabel = '絵札温存';

    let reason = '';
    if (isChosen) {
      reason = headline;
    } else if (blockedCode === 'same_two_suicide') {
      reason = `${c.suit}2が未出かつ全員フォロー可能な1周目のため、セイム2被弾防止ガードで除外。`;
    } else if (blockedCode === 'alliance_no_trump_lead') {
      reason = `色立ち連合軍は残り切り札がある中盤以前、ナポレオンを利する切り札リードを原則禁止。`;
    } else if (napVoidHere && isFace && !onNapSide) {
      reason = `ナポレオンの${c.suit}ボイドへ絵札を献上する悪手（切り札ラッフで得点を与える）ため回避。`;
    } else if (napVoidHere && !isFace && !onNapSide) {
      const remFaces = countUnseenFacesInSuit(c.suit, hand, seenIds);
      reason = remFaces === 0
        ? `${c.suit}の未出絵札が0枚でナポレオンに無料ディスカードを与える恐れがあるため次点。`
        : 'ナポレオンのボイドを突く有力な切り札削り候補。';
    } else if (isAce) {
      if (vuln.vulnerable) {
        reason = `${c.suit}2が未出でセイム2警戒対象。今は温存し、2消化後や終盤の切り札に回す。`;
      } else if (decisionCategory === 'trump_extraction') {
        reason = `切り札狩り完了後（フェーズ2）に安全回収するため、ここでは温存。`;
      } else {
        reason = '将来のトリック確保・ストッパー価値を保つため温存。';
      }
    } else if (c.rank === '2' && trickNo === 0) {
      reason = '1トリック目はセイム2が無効のため、2の先出しは温存が基本。';
    } else if (isFace && !isHighestUnseenInSuit(c, hand, seenIds) && !isRoleCard(c, contract)) {
      reason = '上位札が未出の単独絵札リードは敵に点数を回収されやすいため回避。';
    } else if (isT && !onNapSide) {
      reason = '連合軍からの切り札リードは味方のラッフ力を削ぐため非推奨。';
    } else if (isT && isNap) {
      reason = unseenTrumps === 0
        ? '敵の切り札がすでに枯渇しているため、貴重な切り札をここで消費する必要なし。'
        : '切り札狩り候補だが、より期待値・安全性の高い切り札を優先。';
    } else if (sameColor && c.suit === sameColor && !onNapSide) {
      reason = '同色スートはナポレオン側が裏J等で厚い場合が多く、反対色スート攻撃より優先度低め。';
    } else {
      reason = '安全な数札だが、推奨リードの方が戦術的な期待値で上回る。';
    }

    return {
      card: c,
      isChosen,
      blocked,
      blockedCode,
      statusLabel,
      suitRole,
      reason,
    };
  });

  // Sort: Chosen first -> non-blocked non-aces/contenders -> retained Aces -> guard-blocked last
  candidates.sort((a, b) => {
    if (a.isChosen !== b.isChosen) return a.isChosen ? -1 : 1;
    if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
    const aAce = a.card.rank === 'A' ? 1 : 0;
    const bAce = b.card.rank === 'A' ? 1 : 0;
    if (aAce !== bAce) return bAce - aAce;
    return RANKS.indexOf(a.card.rank) - RANKS.indexOf(b.card.rank);
  });

  const roleLabel = isNap ? 'ナポレオン' : (isDeputy ? '副官' : '連合軍');
  const trumpLabel = isNT ? 'NT（ノートランプ）' : `切札 ${trump}`;

  return {
    chosenCard,
    decisionCategory,
    categoryLabel,
    headline,
    suitRationale,
    weakSuitFeedback,
    strongAceFeedback,
    keyFactors,
    candidates,
    combinatorics: {
      chosenSuitSameTwoProb: chosenSuitDist.sameTwoActiveProb,
      chosenSuitSecondRoundSameTwoProb: chosenSuitDist.secondRoundSameTwoProb,
      chosenSuitRuffRiskProb: chosenSuitDist.ruffRiskProb,
      chosenSuitAnyEnemyVoidProb: chosenSuitDist.anyEnemyVoidProb,
      chosenSuitUnseenCount: chosenSuitDist.unseenCount,
      suitEstablishment,
      suitRunouts,
      leadOrderAnalysis,
    },
    meta: {
      roleLabel,
      trumpLabel,
      sameColorSuit: sameColor,
      trickNumberDisplay: trickNo + 1,
      sameTwoActive: trickNo > 0,
      unseenTrumps,
      myTrumps,
      napRelativeOrder,
      napVoidSuits,
    },
  };
}
