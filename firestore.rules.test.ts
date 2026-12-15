import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'));

test('firestore.rules starts with rules_version 2 and default-deny safety net', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2'/);
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('every collection in firebase-blueprint.json has an explicit match block in firestore.rules', () => {
  const paths = Object.keys(blueprint.firestore || {});
  assert.ok(paths.length >= 3);
  assert.match(rulesText, /match \/users\/\{uid\}/);
  assert.match(rulesText, /match \/pastGames\/\{gameId\}/);
  assert.match(rulesText, /match \/leaderboard\/\{uid\}/);
});

test('Dirty Dozen guards: verified email, strict hasOnly, no blanket user list, immutable pastGames, atomic leaderboard sync', () => {
  // Email verified guard
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  // Private users collection blocks list scraping
  assert.match(rulesText, /match \/users\/\{uid\}[\s\S]*?allow list: if false;/);
  // Public leaderboard never allows email field and enforces isPublic == true on list
  const lbBlock = rulesText.slice(rulesText.indexOf('function isValidLeaderboardEntry'));
  assert.doesNotMatch(lbBlock.slice(0, 700), /'email'/);
  assert.match(rulesText, /allow list: if resource\.data\.isPublic == true;/);
  // PastGames forbids update (terminal state locking) and enforces parent existence
  assert.match(rulesText, /match \/pastGames\/\{gameId\}[\s\S]*?allow update: if false;/);
  // Atomic leaderboard sync uses existsAfter and getAfter
  assert.match(rulesText, /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(uid\)\)/);
  assert.match(rulesText, /getAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(uid\)\)\.data\.rating == incoming\(\)\.rating/);
  // Timestamp enforcement uses request.time
  assert.match(rulesText, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt == request\.time/);
  // ID poisoning regex guard
  assert.match(rulesText, /id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/);
});

test('COM rating season reset Action 4 enforces one-time monotonic upgrade to 1000/0/0 without affecting ranked stats', () => {
  assert.match(rulesText, /'comRating', 'comGames', 'comWins', 'comRatingSeason', 'updatedAt'/);
  assert.match(rulesText, /existing\(\)\.comRatingSeason < incoming\(\)\.comRatingSeason/);
  assert.match(rulesText, /incoming\(\)\.comRatingSeason == 2/);
  assert.match(rulesText, /incoming\(\)\.comRating == 1000/);
  assert.match(rulesText, /incoming\(\)\.comGames == 0/);
  assert.match(rulesText, /incoming\(\)\.comWins == 0/);
  assert.match(rulesText, /t\.axisValue >= 13 && t\.axisValue <= 34/);
});

test('pastGames eliteTrophies validates bounded list <= 15 and declaration == 20 or solo >= 15', () => {
  assert.match(rulesText, /'peakTrophy', 'eliteTrophies'/);
  assert.match(rulesText, /function isValidElitePeakTrophy\(t\)/);
  assert.match(rulesText, /t\.declaration == 20 \|\| \(t\.solo == true && t\.declaration >= 15\)/);
  assert.match(rulesText, /data\.eliteTrophies\.size\(\) <= 15/);
  assert.match(rulesText, /isValidElitePeakTrophy\(data\.eliteTrophies\[0\]\)/);
});

test('stampWallet enforces owner-only access, max +300pt reward delta, gacha-only -100pt pulls (no direct buy), and 4-slot loadout cap', () => {
  assert.ok(blueprint.firestore['/users/{uid}/stampWallet/{walletId}']);
  const walletSection = rulesText.slice(rulesText.indexOf('match /stampWallet/{walletId}'));
  assert.match(rulesText, /match \/stampWallet\/\{walletId\}/);
  assert.match(walletSection, /allow get: if isOwner\(uid\)/);
  assert.match(walletSection, /allow list: if false;/);
  assert.match(walletSection, /walletId == 'wallet'/);
  assert.match(rulesText, /function isValidStampWallet\(data, uid\)/);
  assert.match(rulesText, /data\.stampLoadoutIds\.size\(\) <= 4/);
  assert.match(rulesText, /data\.ownedItemIds\.size\(\) <= 362/);
  assert.match(rulesText, /data\.ownedStampIds\.size\(\) <= 36/);
  assert.match(rulesText, /data\.ownedStampIds\.hasAll\(\['hello', 'thanks', 'yoroshiku', 'otsukare'\]\)/);
  assert.match(rulesText, /incoming\(\)\.points <= existing\(\)\.points \+ 300/);
  assert.doesNotMatch(rulesText, /incoming\(\)\.points <= existing\(\)\.points \+ 100\b/);
  assert.doesNotMatch(rulesText, /incoming\(\)\.points <= existing\(\)\.points \+ 301\b/);
  assert.doesNotMatch(rulesText, /incoming\(\)\.points == existing\(\)\.points - 300/);
  assert.match(rulesText, /incoming\(\)\.points == existing\(\)\.points - 100/);
});
