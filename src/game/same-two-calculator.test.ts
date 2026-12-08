import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAllFourFollowProb } from './ai-precision.ts';
import {
  SAME_TWO_PRESETS,
  calculateSameTwoSituation,
  getApplicableSameTwoKillers,
  type SameTwoCalcInput,
} from './same-two-calculator.ts';

function baseInput(overrides: Partial<SameTwoCalcInput> = {}): SameTwoCalcInput {
  return {
    suit: '♦',
    contractSuit: '♠',
    trickNo: 1,
    seatPosition: 1,
    unseenInSuit: 11,
    knownVoidBehind: 0,
    unknownKittyCount: 0,
    priorSuitBroken: false,
    unseenMighty: false,
    unseenTrumpJ: false,
    unseenUraJ: false,
    ...overrides,
  };
}

test('Lead position (remainingFollowers=4) matches computeAllFourFollowProb to 12+ decimals', () => {
  for (const trickNo of [1, 2, 4, 7]) {
    const handSize = 10 - trickNo;
    for (const kitty of [0, 1, 2] as const) {
      for (const unseen of [3, 4, 7, 10, 12]) {
        if (unseen > 4 * handSize + kitty) continue;
        const expected = computeAllFourFollowProb(unseen, handSize, 0, kitty);
        const res = calculateSameTwoSituation(
          baseInput({
            trickNo,
            seatPosition: 1,
            unseenInSuit: unseen,
            unknownKittyCount: kitty,
          }),
        );
        assert.ok(
          Math.abs(res.allFollowProb - expected) < 1e-11,
          `Mismatch at trickNo=${trickNo}, kitty=${kitty}, unseen=${unseen}: got ${res.allFollowProb}, expected ${expected}`,
        );
        assert.equal(res.sameTwoActivateProb, res.allFollowProb);
      }
    }
  }
});

test('Trick 0 marks Same-2 rule inactive (0%) while still reporting exact allFollowProb', () => {
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 0,
      seatPosition: 1,
      unseenInSuit: 12,
      unknownKittyCount: 2,
    }),
  );
  const expectedFollow = computeAllFourFollowProb(12, 10, 0, 2);
  assert.equal(res.sameTwoRuleActive, false);
  assert.equal(res.sameTwoActivateProb, 0);
  assert.equal(res.cleanWinProb, 0);
  assert.equal(res.verdictCode, 'RULE_OFF_TRICK0');
  assert.ok(Math.abs(res.allFollowProb - expectedFollow) < 1e-11);
});

test('Void distribution sums strictly to 1.0 and reflects known voids / suit broken', () => {
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 3,
      seatPosition: 2,
      unseenInSuit: 7,
      unknownKittyCount: 2,
    }),
  );
  const sum = res.voidBreakdown.reduce((acc, row) => acc + row.prob, 0);
  assert.ok(Math.abs(sum - 1) < 1e-11, `Expected void breakdown sum = 1, got ${sum}`);
  assert.ok(Math.abs(res.anyFollowerVoidProb - (1 - res.allFollowProb)) < 1e-11);

  const knownVoid = calculateSameTwoSituation(baseInput({ knownVoidBehind: 1 }));
  assert.equal(knownVoid.allFollowProb, 0);
  assert.equal(knownVoid.cleanWinProb, 0);
  assert.equal(knownVoid.verdictCode, 'BROKEN_OR_VOID');

  const broken = calculateSameTwoSituation(baseInput({ seatPosition: 3, priorSuitBroken: true }));
  assert.equal(broken.allFollowProb, 0);
  assert.equal(broken.cleanWinProb, 0);
  assert.equal(broken.verdictCode, 'BROKEN_OR_VOID');
});

test('5th seat with all prior seats following guarantees 100% Same-2', () => {
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 1,
      seatPosition: 5,
      unseenInSuit: 6,
      unknownKittyCount: 2,
      priorSuitBroken: false,
    }),
  );
  assert.equal(res.remainingFollowers, 0);
  assert.equal(res.allFollowProb, 1);
  assert.equal(res.cleanWinProb, 1);
  assert.equal(res.verdictCode, 'GUARANTEED');
});

test('Exact endgame pigeonhole: 10th trick (1 card left) with 4 unseen & kitty=0 gives 100%', () => {
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 9,
      seatPosition: 1,
      unseenInSuit: 4,
      unknownKittyCount: 0,
    }),
  );
  assert.equal(res.handSize, 1);
  assert.equal(res.allFollowProb, 1);
  assert.equal(res.cleanWinProb, 1);
});

test('Exact endgame 10th trick with 4 unseen & kitty=2 gives C(4,4)/C(6,4) = 1/15', () => {
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 9,
      seatPosition: 1,
      unseenInSuit: 4,
      unknownKittyCount: 2,
    }),
  );
  assert.ok(Math.abs(res.allFollowProb - 1 / 15) < 1e-11);
});

test('Applicable killers and cleanWinProb reflect ♠A, 正J, and 裏J accurately', () => {
  // Trump ♠, suit ♣ -> 裏J is ♣J only
  const uraOnly = getApplicableSameTwoKillers('♣', '♠');
  assert.deepEqual(
    uraOnly.map(k => k.id),
    ['♣J'],
  );

  // Trump ♠, suit ♠ -> both ♠A and ♠J
  const spadeTrump = getApplicableSameTwoKillers('♠', '♠');
  assert.deepEqual(
    spadeTrump.map(k => k.id),
    ['♠A', '♠J'],
  );

  // Trump ♥, suit ♦ -> ♥'s same color is ♦ -> ♦J is 裏J
  const redUra = getApplicableSameTwoKillers('♦', '♥');
  assert.deepEqual(
    redUra.map(k => k.id),
    ['♦J'],
  );

  // NT, suit ♥ -> NO killer cards at all (only ♠ has ♠A!)
  assert.equal(getApplicableSameTwoKillers('♥', 'NT').length, 0);
  assert.deepEqual(
    getApplicableSameTwoKillers('♠', 'NT').map(k => k.id),
    ['♠A'],
  );

  // Lead on trick 1 with kitty=0 and 裏J unseen -> 0% cleanWinProb (all followers hold the 裏J among them!)
  const leadUraTrap = calculateSameTwoSituation(
    baseInput({
      suit: '♣',
      contractSuit: '♠',
      trickNo: 1,
      seatPosition: 1,
      unseenInSuit: 11,
      unknownKittyCount: 0,
      unseenUraJ: true,
    }),
  );
  assert.ok(leadUraTrap.allFollowProb > 0.7);
  assert.equal(leadUraTrap.cleanWinProb, 0);
  assert.equal(leadUraTrap.verdictCode, 'KILLER_WARNING');

  // With kitty=2, 裏J can sit inside the 2-card kitty -> cleanWinProb > 0 (specifically C(2, 1)/... weighted)
  const leadUraWithKitty = calculateSameTwoSituation(
    baseInput({
      suit: '♣',
      contractSuit: '♠',
      trickNo: 1,
      seatPosition: 1,
      unseenInSuit: 11,
      unknownKittyCount: 2,
      unseenUraJ: true,
    }),
  );
  assert.ok(leadUraWithKitty.cleanWinProb > 0 && leadUraWithKitty.cleanWinProb < leadUraWithKitty.allFollowProb);
});

test('3rd seat (alreadyPlayed=2) properly accounts for already-played seats soaking remaining unseen cards', () => {
  // Trick 1 (handSize=9), pos=3 => 2 followers (9 each), 2 already-played (8 each), kitty=0
  // unseenInSuit = 2 -> impossible for 2 followers if both could go to already-played seats:
  // Total slots = 18 + 16 = 34. Each follower gets 1 when 1 each out of 2: 9*9 / C(34, 2) = 81 / 561
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 1,
      seatPosition: 3,
      unseenInSuit: 2,
      unknownKittyCount: 0,
    }),
  );
  const expected = (9 * 9) / ((34 * 33) / 2);
  assert.ok(Math.abs(res.allFollowProb - expected) < 1e-11);
});

test('All built-in presets produce valid finite results and consistent card accounting', () => {
  for (const preset of SAME_TWO_PRESETS) {
    assert.equal(preset.mySuitLength + preset.playedInSuit + preset.input.unseenInSuit, 13);
    const res = calculateSameTwoSituation(preset.input);
    assert.ok(Number.isFinite(res.allFollowProb) && res.allFollowProb >= 0 && res.allFollowProb <= 1);
    assert.ok(Number.isFinite(res.cleanWinProb) && res.cleanWinProb >= 0 && res.cleanWinProb <= res.allFollowProb + 1e-12);
    assert.ok(res.seatComparison.length === 5);
    assert.ok(res.curveByUnseen.length >= 1);
    assert.ok(res.suitLengthDistributions.length >= 1);
  }
});

test('Opponent suit-length distribution sums strictly to 1.0 and matches allFollowProb across all scenarios', () => {
  for (const trickNo of [0, 1, 3, 7]) {
    for (const seatPosition of [1, 2, 3, 5] as const) {
      for (const kitty of [0, 2] as const) {
        const res = calculateSameTwoSituation(
          baseInput({
            trickNo,
            seatPosition,
            unseenInSuit: trickNo === 7 ? 5 : 9,
            unknownKittyCount: kitty,
          }),
        );
        const probSum = res.suitLengthDistributions.reduce((s, d) => s + d.prob, 0);
        const followSum = res.suitLengthDistributions.reduce((s, d) => s + d.followSurviveProb, 0);
        assert.ok(
          Math.abs(probSum - 1) < 1e-10,
          `Expected shape probSum=1 at T${trickNo} pos${seatPosition} kitty=${kitty}, got ${probSum}`,
        );
        assert.ok(
          Math.abs(followSum - res.allFollowProb) < 1e-10,
          `Expected shape followSum=${res.allFollowProb} at T${trickNo} pos${seatPosition} kitty=${kitty}, got ${followSum}`,
        );
      }
    }
  }
});

test('Exact spot check for surrounding suit-length combinations (4-3-3-2 & 3-3-3-3 on myLength=1, kitty=0)', () => {
  const nCrLocal = (n: number, r: number): number => {
    let ans = 1;
    for (let i = 1; i <= r; i++) ans = (ans * (n - r + i)) / i;
    return ans;
  };
  const res = calculateSameTwoSituation(
    baseInput({
      trickNo: 0,
      seatPosition: 1,
      unseenInSuit: 12,
      unknownKittyCount: 0,
    }),
  );
  const denom = nCrLocal(40, 12);
  const expected3333 = Math.pow(nCrLocal(10, 3), 4) / denom;
  const expected4332 = (12 * nCrLocal(10, 4) * Math.pow(nCrLocal(10, 3), 2) * nCrLocal(10, 2)) / denom;

  const entry3333 = res.suitLengthDistributions.find(d => d.shape === '3-3-3-3');
  const entry4332 = res.suitLengthDistributions.find(d => d.shape === '4-3-3-2');
  assert.ok(entry3333 && entry4332);
  assert.ok(Math.abs(entry3333.prob - expected3333) < 1e-11);
  assert.ok(Math.abs(entry4332.prob - expected4332) < 1e-11);
  assert.equal(entry4332.hasAnyZero, false);
  assert.equal(entry4332.followSurviveProb, entry4332.prob);
});

