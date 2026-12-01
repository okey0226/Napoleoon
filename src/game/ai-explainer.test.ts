import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPLAIN_LEAD_PRESETS,
  buildInteractiveScenario,
  explainAiLeadDecision,
} from './ai-explainer.ts';

test('All StrategyLab Explain presets produce complete grounded Japanese explanations', () => {
  assert.ok(EXPLAIN_LEAD_PRESETS.length >= 5, 'Should provide at least 5 curated presets');
  for (const preset of EXPLAIN_LEAD_PRESETS) {
    const exp = explainAiLeadDecision(preset);
    assert.ok(preset.hand.some(c => c.id === exp.chosenCard.id), `Chosen card ${exp.chosenCard.id} must be in hand`);
    assert.ok(exp.headline.length > 10, `Headline must be meaningful for ${preset.id}`);
    assert.ok(exp.suitRationale.length > 10, `Suit rationale must be meaningful for ${preset.id}`);
    assert.ok(exp.weakSuitFeedback.length > 10, `Weak suit feedback must be meaningful for ${preset.id}`);
    assert.ok(exp.strongAceFeedback.length > 10, `Strong ace feedback must be meaningful for ${preset.id}`);
    assert.equal(exp.candidates.length, preset.hand.length, `Must explain every card in hand for ${preset.id}`);
    assert.equal(exp.candidates[0].isChosen, true, 'First candidate must be the chosen lead card');
  }
});

test('Preset 1 (Alliance Weak Suit): avoids leading trumps and explains opposite-color weak suit attack', () => {
  const preset = EXPLAIN_LEAD_PRESETS.find(p => p.id === 'alliance-weak-suit')!;
  const exp = explainAiLeadDecision(preset);

  assert.equal(exp.decisionCategory, 'weak_suit_attack');
  assert.ok(
    (exp.chosenCard.suit === '♥' || exp.chosenCard.suit === '♦') && !['10', 'J', 'Q', 'K', 'A'].includes(exp.chosenCard.rank),
    `Expected low opposite-color weak suit lead, got ${exp.chosenCard.id}`,
  );
  const spade4 = exp.candidates.find(c => c.card.id === '♠4');
  assert.ok(spade4?.blocked && spade4.blockedCode === 'alliance_no_trump_lead', 'Trump ♠4 must be marked guard-blocked for Alliance');
  assert.match(exp.weakSuitFeedback, /反対色|切り札/);
});

test('Preset 2 (Alliance Nap Void): leads low card into Nap void and rejects face card & trumps', () => {
  const preset = EXPLAIN_LEAD_PRESETS.find(p => p.id === 'alliance-nap-void')!;
  const exp = explainAiLeadDecision(preset);

  assert.equal(exp.decisionCategory, 'void_forcing');
  assert.equal(exp.chosenCard.suit, '♦');
  assert.ok(['4', '9'].includes(exp.chosenCard.rank), `Expected low ♦ into Nap void, got ${exp.chosenCard.id}`);
  assert.match(exp.suitRationale, /切り札削り|ボイド/);
  const diamondK = exp.candidates.find(c => c.card.id === '♦K');
  assert.ok(diamondK && !diamondK.isChosen && diamondK.reason.includes('ボイド'));
});

test('Preset 3 (Same-2 Boundary): cashes strong ♦A on Trick 0, switches to weak ♦4 flush on Trick 1', () => {
  const base = EXPLAIN_LEAD_PRESETS.find(p => p.id === 'same-two-ace-boundary')!;

  // Trick 0 (Same-2 OFF) -> strong ♦A cash!
  const expT0 = explainAiLeadDecision(base);
  assert.equal(expT0.chosenCard.id, '♦A', `Expected Trick 0 to cash strong ♦A, got ${expT0.chosenCard.id}`);
  assert.equal(expT0.decisionCategory, 'strong_ace_cash');
  assert.match(expT0.strongAceFeedback, /セイム2/);
  assert.match(expT0.strongAceFeedback, /1トリック目/);

  // Toggle to Trick 1 (Same-2 ON) -> switches away from ♦A to weak ♦4 (2-flush) and blocks ♦A!
  const t1Scenario = buildInteractiveScenario(base, { trickNo: 1 });
  const expT1 = explainAiLeadDecision(t1Scenario);
  assert.notEqual(expT1.chosenCard.id, '♦A', 'Must NOT lead ♦A on Trick 1 when ♦2 is unseen');
  assert.equal(expT1.chosenCard.id, '♦4', `Expected weak ♦4 to flush unseen ♦2, got ${expT1.chosenCard.id}`);
  assert.equal(expT1.decisionCategory, 'same_two_flush');
  const aceCand = expT1.candidates.find(c => c.card.id === '♦A');
  assert.ok(aceCand?.blocked && aceCand.blockedCode === 'same_two_suicide', '♦A must be marked guard-blocked on Trick 1');
  assert.match(expT1.strongAceFeedback, /セイム2|温存/);
  assert.match(expT1.weakSuitFeedback, /♦2/);
});

test('Preset 4 & 5 (Napoleon Phase 1 -> Phase 2): hunts trumps on Trick 0/1, then cashes side ♦A when trumps are depleted', () => {
  const p1 = EXPLAIN_LEAD_PRESETS.find(p => p.id === 'nap-phase1-trump-hunt')!;
  const expP1T0 = explainAiLeadDecision(p1);
  assert.equal(expP1T0.decisionCategory, 'trump_extraction');
  assert.equal(expP1T0.chosenCard.id, '♥A', `Expected Trick 0 Phase-1 to lead safe Trump Ace ♥A, got ${expP1T0.chosenCard.id}`);
  assert.match(expP1T0.strongAceFeedback, /切り札A|1トリック目/);

  const expP1T1 = explainAiLeadDecision(buildInteractiveScenario(p1, { trickNo: 1 }));
  assert.equal(expP1T1.decisionCategory, 'trump_extraction');
  assert.ok(
    expP1T1.chosenCard.suit === '♥' && expP1T1.chosenCard.rank !== 'A',
    `Expected Trick 1 Phase-1 to lead non-Ace trump (protecting ♥A from ♥2), got ${expP1T1.chosenCard.id}`,
  );
  assert.match(expP1T1.suitRationale, /♥2|炙り出し|表J/);

  const p2 = EXPLAIN_LEAD_PRESETS.find(p => p.id === 'nap-phase2-side-ace')!;
  const expP2 = explainAiLeadDecision(p2);
  assert.equal(expP2.decisionCategory, 'strong_ace_cash');
  assert.equal(expP2.chosenCard.id, '♦A', `Expected Phase 2 (0 unseen trumps) to cash ♦A, got ${expP2.chosenCard.id}`);
  assert.match(expP2.strongAceFeedback, /枯渇/);
});

test('Preset 6 (NT ♣A,K,10,7,4 Drop Analysis): leads ♣A on Trick 0 with exact Q+J drop combinatorics, flushes ♣4 on Trick 1', () => {
  const ak10 = EXPLAIN_LEAD_PRESETS.find(p => p.id === 'nt-ak10-drop')!;
  const expT0 = explainAiLeadDecision(ak10);

  assert.equal(expT0.chosenCard.id, '♣A', `Expected NT Trick 0 ♣A,K,10,7,4 to cash ♣A, got ${expT0.chosenCard.id}`);
  assert.equal(expT0.decisionCategory, 'suit_establishment');
  assert.ok(expT0.combinatorics.suitEstablishment, 'Must populate suitEstablishment combinatorics');
  assert.equal(expT0.combinatorics.suitEstablishment!.targetCard?.id, '♣10');
  assert.deepEqual(expT0.combinatorics.suitEstablishment!.missingThreats.map(c => c.id), ['♣Q', '♣J']);
  assert.ok(
    expT0.combinatorics.suitEstablishment!.exactDropProb > 0.24 && expT0.combinatorics.suitEstablishment!.exactDropProb < 0.26,
    `Expected exact ~24.8% Q+J drop prob, got ${expT0.combinatorics.suitEstablishment!.exactDropProb}`,
  );
  assert.equal(expT0.combinatorics.suitEstablishment!.round1SameTwoRisk, 0);
  assert.ok(
    expT0.combinatorics.suitEstablishment!.round2SameTwoRisk > 0.05 && expT0.combinatorics.suitEstablishment!.round2SameTwoRisk < 0.06,
    `Expected exact ~5.33% 2-2-2-2 round-2 Same-2 risk, got ${expT0.combinatorics.suitEstablishment!.round2SameTwoRisk}`,
  );
  assert.match(expT0.headline, /♣10/);

  // Toggle to Trick 1 (Same-2 ON): ♣A is guard-blocked because ♣2 is unseen -> flushes low ♣4!
  const expT1 = explainAiLeadDecision(buildInteractiveScenario(ak10, { trickNo: 1 }));
  assert.notEqual(expT1.chosenCard.id, '♣A', 'Must protect ♣A from unseen ♣2 on Trick 1');
  assert.equal(expT1.decisionCategory, 'same_two_flush');
  assert.ok(expT1.chosenCard.suit === '♣' && ['4', '7'].includes(expT1.chosenCard.rank));
});

