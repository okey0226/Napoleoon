import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  writeBatch,
  runTransaction,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { LeaderboardEntry, PastGameRecord, UserProfile } from './types/app.ts';
import {
  COM_RATING_SEASON,
  sanitizeDisplayName,
  sanitizeDorm,
  sanitizePastGameForFirestore,
  computeNextProfileStats,
  MAX_PAST_GAMES,
} from './utils/profileHelpers.ts';
import { normalizeEliteTrophies, normalizePeakTrophy } from './game/constants.ts';
import type { CosmeticSlot, GachaCatalogItem } from './utils/stampShop.ts';
import {
  applyGachaPull,
  applyMatchReward,
  applyStampPurchase,
  createInitialStampWallet,
  equipCosmetic,
  normalizeStampWallet,
  updateStampLoadout,
  type ComputeMatchRewardInput,
  type StampWallet,
} from './utils/stampWallet.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export const firebaseApp = initializeApp(firebaseConfig);
function createFirestoreInstance(): Firestore {
  if (typeof window !== 'undefined') {
    try {
      return initializeFirestore(
        firebaseApp,
        { experimentalForceLongPolling: true },
        firebaseConfig.firestoreDatabaseId,
      );
    } catch {
      return getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
    }
  }
  return getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
}
export const db = createFirestoreInstance();
export const auth = getAuth(firebaseApp);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && navigator.onLine === false) {
    await new Promise<void>(resolve => {
      const onOnline = () => {
        window.removeEventListener('online', onOnline);
        resolve();
      };
      window.addEventListener('online', onOnline, { once: true });
    });
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await getDocFromServer(doc(db, 'test', 'connection'));
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes('the client is offline')) {
        return;
      }
      if (attempt === 0) {
        await new Promise(resolve => setTimeout(resolve, 2500));
        continue;
      }
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutGoogle(): Promise<void> {
  await signOut(auth);
}

export function subscribeAuthState(cb: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, cb);
}

function mapUserDocToProfile(uid: string, data: Record<string, any>): UserProfile {
  return {
    internalUserId: uid,
    id: sanitizeDisplayName(data.displayName, 'プレイヤー'),
    email: typeof data.email === 'string' ? data.email : '',
    photoURL: typeof data.photoURL === 'string' ? data.photoURL : '',
    dorm: typeof data.dorm === 'string' ? data.dorm : '',
    rating: Number(data.rating) || 1000,
    games: Number(data.games) || 0,
    wins: Number(data.wins) || 0,
    comRating: Number(data.comRating) || 1000,
    comGames: Number(data.comGames) || 0,
    comWins: Number(data.comWins) || 0,
    comRatingSeason: Number(data.comRatingSeason) || 1,
  };
}

export async function ensureUserProfile(user: User): Promise<UserProfile> {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const lbPath = `leaderboard/${uid}`;
  const userRef = doc(db, 'users', uid);
  const lbRef = doc(db, 'leaderboard', uid);

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const fallbackName = sanitizeDisplayName(
    user.displayName || (user.email ? user.email.split('@')[0] : ''),
    'プレイヤー',
  );
  const safePhoto = String(user.photoURL || '').slice(0, 512);
  const safeEmail = String(user.email || '').slice(0, 128);

  if (!snap.exists()) {
    const batch = writeBatch(db);
    batch.set(userRef, {
      uid,
      displayName: fallbackName,
      photoURL: safePhoto,
      email: safeEmail,
      dorm: '',
      rating: 1000,
      games: 0,
      wins: 0,
      comRating: 1000,
      comGames: 0,
      comWins: 0,
      comRatingSeason: COM_RATING_SEASON,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(lbRef, {
      uid,
      displayName: fallbackName,
      photoURL: safePhoto,
      dorm: '',
      rating: 1000,
      games: 0,
      wins: 0,
      isPublic: true,
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
    return {
      internalUserId: uid,
      id: fallbackName,
      email: safeEmail,
      photoURL: safePhoto,
      dorm: '',
      rating: 1000,
      games: 0,
      wins: 0,
      comRating: 1000,
      comGames: 0,
      comWins: 0,
      comRatingSeason: COM_RATING_SEASON,
    };
  }

  let existingProfile = mapUserDocToProfile(uid, snap.data());

  // One-time COM rating season reset when migrating from pre-v2 rating formula
  if ((existingProfile.comRatingSeason ?? 1) < COM_RATING_SEASON) {
    try {
      await updateDoc(userRef, {
        comRating: 1000,
        comGames: 0,
        comWins: 0,
        comRatingSeason: COM_RATING_SEASON,
        updatedAt: serverTimestamp(),
      });
      existingProfile = {
        ...existingProfile,
        comRating: 1000,
        comGames: 0,
        comWins: 0,
        comRatingSeason: COM_RATING_SEASON,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }
  }

  // Ensure matching public leaderboard entry exists
  try {
    const lbSnap = await getDoc(lbRef);
    if (!lbSnap.exists()) {
      await setDoc(lbRef, {
        uid,
        displayName: existingProfile.id,
        photoURL: existingProfile.photoURL || safePhoto,
        dorm: existingProfile.dorm || '',
        rating: 1000,
        games: 0,
        wins: 0,
        isPublic: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, lbPath);
  }

  return existingProfile;
}

export async function updateUserProfileInfo(
  uid: string,
  current: UserProfile,
  updates: { displayName: string; dorm: string },
): Promise<UserProfile> {
  const displayName = sanitizeDisplayName(updates.displayName, current.id);
  const dorm = sanitizeDorm(updates.dorm);
  const photoURL = String(current.photoURL || '').slice(0, 512);
  const userRef = doc(db, 'users', uid);
  const lbRef = doc(db, 'leaderboard', uid);

  const batch = writeBatch(db);
  batch.update(userRef, {
    displayName,
    dorm,
    photoURL,
    updatedAt: serverTimestamp(),
  });
  batch.update(lbRef, {
    displayName,
    dorm,
    photoURL,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }

  return {
    ...current,
    id: displayName,
    dorm,
    photoURL,
  };
}

export async function recordMatchOutcomeToFirestore(
  uid: string,
  current: UserProfile,
  outcome: { mode: 'com' | 'ranked' | 'friend'; placement: number; delta: number },
): Promise<UserProfile> {
  if (outcome.mode === 'friend') return current;
  const userRef = doc(db, 'users', uid);
  const lbRef = doc(db, 'leaderboard', uid);

  try {
    if ((current.comRatingSeason ?? 1) < COM_RATING_SEASON) {
      const preSnap = await getDoc(userRef);
      if (preSnap.exists()) {
        const preSeason = Number(preSnap.data()?.comRatingSeason) || 1;
        if (preSeason < COM_RATING_SEASON) {
          await updateDoc(userRef, {
            comRating: 1000,
            comGames: 0,
            comWins: 0,
            comRatingSeason: COM_RATING_SEASON,
            updatedAt: serverTimestamp(),
          });
        }
      }
    }
    if (outcome.mode === 'ranked') {
      const lbInitSnap = await getDoc(lbRef);
      if (!lbInitSnap.exists()) {
        await setDoc(lbRef, {
          uid,
          displayName: current.id,
          photoURL: String(current.photoURL || '').slice(0, 512),
          dorm: String(current.dorm || '').slice(0, 24),
          rating: 1000,
          games: 0,
          wins: 0,
          isPublic: true,
          updatedAt: serverTimestamp(),
        });
      }
    }
    return await runTransaction(db, async tx => {
      const userSnap = await tx.get(userRef);
      const lbSnap = outcome.mode === 'ranked' ? await tx.get(lbRef) : null;
      const baseProfile = userSnap.exists()
        ? mapUserDocToProfile(uid, userSnap.data() as Record<string, any>)
        : current;
      const next = computeNextProfileStats(baseProfile, outcome);
      tx.update(userRef, {
        rating: next.rating,
        games: next.games,
        wins: next.wins,
        comRating: next.comRating,
        comGames: next.comGames,
        comWins: next.comWins,
        updatedAt: serverTimestamp(),
      });
      if (outcome.mode === 'ranked' && lbSnap?.exists()) {
        tx.update(lbRef, {
          rating: next.rating,
          games: next.games,
          wins: next.wins,
          updatedAt: serverTimestamp(),
        });
      }
      return next;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

export async function savePastGameToFirestore(uid: string, rec: PastGameRecord): Promise<void> {
  const payload = sanitizePastGameForFirestore(uid, rec);
  const path = `users/${uid}/pastGames/${payload.id}`;
  const docRef = doc(db, 'users', uid, 'pastGames', payload.id);
  try {
    // /users/{uid}/pastGames has `allow update: if false;` in firestore.rules,
    // so skip if already persisted instead of failing with PERMISSION_DENIED on retry.
    const existing = await getDoc(docRef);
    if (existing.exists()) return;
    await setDoc(docRef, {
      ...payload,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchUserPastGames(uid: string): Promise<PastGameRecord[]> {
  const path = `users/${uid}/pastGames`;
  try {
    const q = query(collection(db, 'users', uid, 'pastGames'), where('uid', '==', uid), limit(MAX_PAST_GAMES));
    const snap = await getDocs(q);
    const items: PastGameRecord[] = [];
    snap.forEach(d => {
      const data = d.data();
      const mode: 'com' | 'ranked' | 'friend' =
        data.mode === 'ranked' || data.mode === 'friend' ? data.mode : 'com';
      const item: PastGameRecord = {
        id: String(data.id || d.id),
        endedAt: Number(data.endedAt) || 0,
        mode,
        scores: Array.isArray(data.scores) ? data.scores.map(Number) : [0, 0, 0, 0, 0],
        playerNames: Array.isArray(data.playerNames) ? data.playerNames.map(String) : ['P1', 'P2', 'P3', 'P4', 'P5'],
        mySeat: Number(data.mySeat) || 0,
        myPlacement: Number(data.myPlacement) || 1,
        ratingDelta: Number(data.ratingDelta) || 0,
        rounds: Array.isArray(data.rounds) ? data.rounds : [],
        ownerUid: uid,
      };
      if (data.peakDeclaration !== undefined && Number.isFinite(Number(data.peakDeclaration))) {
        const val = Math.round(Number(data.peakDeclaration) * 10) / 10;
        if (val >= 0 && val <= 30) item.peakDeclaration = val;
      }
      if (data.peakDelta !== undefined && Number.isFinite(Number(data.peakDelta))) {
        const val = Math.round(Number(data.peakDelta) * 10) / 10;
        if (val >= -50 && val <= 50) item.peakDelta = val;
      }
      if (data.ratingFormulaVersion !== undefined && Number.isInteger(Number(data.ratingFormulaVersion))) {
        const ver = Number(data.ratingFormulaVersion);
        if (ver >= 1 && ver <= 10) item.ratingFormulaVersion = ver;
      }
      const normalizedTrophy = normalizePeakTrophy(data.peakTrophy, mode);
      if (normalizedTrophy) {
        item.peakTrophy = normalizedTrophy;
      }
      const normalizedElites = normalizeEliteTrophies(data.eliteTrophies, mode);
      if (normalizedElites.length > 0) {
        item.eliteTrophies = normalizedElites;
      }
      items.push(item);
    });
    return items.sort((a, b) => b.endedAt - a.endedAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeLeaderboard(
  onData: (entries: LeaderboardEntry[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const path = 'leaderboard';
  const q = query(collection(db, 'leaderboard'), where('isPublic', '==', true), limit(50));
  return onSnapshot(
    q,
    snap => {
      const rows: LeaderboardEntry[] = [];
      snap.forEach(d => {
        const data = d.data();
        rows.push({
          uid: String(data.uid || d.id),
          displayName: String(data.displayName || 'プレイヤー'),
          photoURL: String(data.photoURL || ''),
          dorm: String(data.dorm || ''),
          rating: Number(data.rating) || 1000,
          games: Number(data.games) || 0,
          wins: Number(data.wins) || 0,
        });
      });
      rows.sort((a, b) => b.rating - a.rating || b.wins - a.wins);
      onData(rows);
    },
    error => {
      if (onError) {
        try {
          handleFirestoreError(error, OperationType.LIST, path);
        } catch (wrapped) {
          onError(wrapped as Error);
        }
      } else {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    },
  );
}

export async function ensureStampWallet(uid: string): Promise<StampWallet> {
  const walletRef = doc(db, 'users', uid, 'stampWallet', 'wallet');
  const path = `users/${uid}/stampWallet/wallet`;
  try {
    const snap = await getDoc(walletRef);
    if (snap.exists()) {
      return normalizeStampWallet(snap.data() as Partial<StampWallet>, uid);
    }
    const initial = createInitialStampWallet(uid);
    await setDoc(walletRef, {
      uid: initial.uid,
      points: 0,
      ownedStampIds: initial.ownedStampIds,
      stampLoadoutIds: initial.stampLoadoutIds,
      ownedItemIds: [],
      equippedCardSurfaceId: null,
      equippedCardBackId: null,
      equippedVictoryMotionId: null,
      equippedBidCutinId: null,
      equippedDeputyRevealId: null,
      equippedRoleCardEffectId: null,
      claimedMatchIds: [],
      totalEarnedPoints: 0,
      totalGachaPulls: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return initial;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function claimMatchPointsTx(
  uid: string,
  input: ComputeMatchRewardInput & { matchKey: string },
): Promise<{ wallet: StampWallet; grantedPoints: number; alreadyClaimed: boolean }> {
  const walletRef = doc(db, 'users', uid, 'stampWallet', 'wallet');
  const path = `users/${uid}/stampWallet/wallet`;
  try {
    await ensureStampWallet(uid);
    return await runTransaction(db, async tx => {
      const snap = await tx.get(walletRef);
      const current = snap.exists()
        ? normalizeStampWallet(snap.data() as Partial<StampWallet>, uid)
        : createInitialStampWallet(uid);
      const outcome = applyMatchReward(current, input);
      if (outcome.grantedPoints > 0) {
        tx.update(walletRef, {
          points: outcome.nextWallet.points,
          totalEarnedPoints: outcome.nextWallet.totalEarnedPoints,
          claimedMatchIds: outcome.nextWallet.claimedMatchIds,
          updatedAt: serverTimestamp(),
        });
      }
      return {
        wallet: outcome.nextWallet,
        grantedPoints: outcome.grantedPoints,
        alreadyClaimed: outcome.alreadyClaimed,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function purchaseStampTx(uid: string, stampId: string): Promise<StampWallet> {
  const walletRef = doc(db, 'users', uid, 'stampWallet', 'wallet');
  const path = `users/${uid}/stampWallet/wallet`;
  try {
    await ensureStampWallet(uid);
    return await runTransaction(db, async tx => {
      const snap = await tx.get(walletRef);
      const current = snap.exists()
        ? normalizeStampWallet(snap.data() as Partial<StampWallet>, uid)
        : createInitialStampWallet(uid);
      const res = applyStampPurchase(current, stampId);
      if (!res.ok) {
        throw new Error(`stamp_purchase_failed:${res.reason}`);
      }
      tx.update(walletRef, {
        points: res.nextWallet.points,
        ownedStampIds: res.nextWallet.ownedStampIds,
        updatedAt: serverTimestamp(),
      });
      return res.nextWallet;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function pullGachaTx(
  uid: string,
): Promise<{ wallet: StampWallet; drawnItem: GachaCatalogItem }> {
  const walletRef = doc(db, 'users', uid, 'stampWallet', 'wallet');
  const path = `users/${uid}/stampWallet/wallet`;
  try {
    await ensureStampWallet(uid);
    return await runTransaction(db, async tx => {
      const snap = await tx.get(walletRef);
      const current = snap.exists()
        ? normalizeStampWallet(snap.data() as Partial<StampWallet>, uid)
        : createInitialStampWallet(uid);
      const res = applyGachaPull(current);
      if (!res.ok) {
        throw new Error(`gacha_pull_failed:${res.reason}`);
      }
      tx.update(walletRef, {
        points: res.nextWallet.points,
        ownedItemIds: res.nextWallet.ownedItemIds,
        totalGachaPulls: res.nextWallet.totalGachaPulls,
        updatedAt: serverTimestamp(),
      });
      return {
        wallet: res.nextWallet,
        drawnItem: res.drawnItem,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateStampLoadoutTx(
  uid: string,
  nextLoadoutIds: string[],
  isMatchActive = false,
): Promise<StampWallet> {
  const walletRef = doc(db, 'users', uid, 'stampWallet', 'wallet');
  const path = `users/${uid}/stampWallet/wallet`;
  try {
    await ensureStampWallet(uid);
    return await runTransaction(db, async tx => {
      const snap = await tx.get(walletRef);
      const current = snap.exists()
        ? normalizeStampWallet(snap.data() as Partial<StampWallet>, uid)
        : createInitialStampWallet(uid);
      const res = updateStampLoadout(current, nextLoadoutIds, { isMatchActive });
      if (!res.ok) {
        throw new Error(`loadout_update_failed:${res.reason}`);
      }
      tx.update(walletRef, {
        stampLoadoutIds: res.nextWallet.stampLoadoutIds,
        updatedAt: serverTimestamp(),
      });
      return res.nextWallet;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function equipCosmeticTx(
  uid: string,
  slot: CosmeticSlot,
  itemId: string | null,
): Promise<StampWallet> {
  const walletRef = doc(db, 'users', uid, 'stampWallet', 'wallet');
  const path = `users/${uid}/stampWallet/wallet`;
  try {
    await ensureStampWallet(uid);
    return await runTransaction(db, async tx => {
      const snap = await tx.get(walletRef);
      const current = snap.exists()
        ? normalizeStampWallet(snap.data() as Partial<StampWallet>, uid)
        : createInitialStampWallet(uid);
      const res = equipCosmetic(current, slot, itemId);
      if (!res.ok) {
        throw new Error(`equip_cosmetic_failed:${res.reason}`);
      }
      const fieldBySlot: Record<CosmeticSlot, string> = {
        card_surface: 'equippedCardSurfaceId',
        card_back: 'equippedCardBackId',
        victory_motion: 'equippedVictoryMotionId',
        bid_cutin: 'equippedBidCutinId',
        deputy_reveal: 'equippedDeputyRevealId',
        role_card: 'equippedRoleCardEffectId',
      };
      tx.update(walletRef, {
        [fieldBySlot[slot]]: itemId,
        updatedAt: serverTimestamp(),
      });
      return res.nextWallet;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
