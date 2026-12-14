# Napoleon Firestore Security Specification

## 1. Data Invariants
1. **PII Isolation**: `/users/{uid}` stores private account metadata (`email`) and is readable/writable strictly by the authenticated owner (`request.auth.uid == uid`) with verified email (`request.auth.token.email_verified == true`). Blanket `list` on `/users` is denied.
2. **Public Leaderboard Integrity**: `/leaderboard/{uid}` contains zero PII (`email` is forbidden by `hasOnly`), is readable only when `resource.data.isPublic == true`, and can only be created/updated atomically alongside `/users/{uid}` via `existsAfter` / `getAfter`.
3. **Initial Rating Guard**: On account creation (`/users/{uid}` and `/leaderboard/{uid}`), initial ratings MUST equal `1000` and game/win counters MUST equal `0`.
4. **Bounded Monotonic Progression & One-Time Season Reset**: On rating updates, `games`, `wins`, `comGames`, `comWins` cannot decrease, `wins <= games`, `comWins <= comGames`, and per-update rating delta is strictly bounded to `[-120, +120]`. A one-time COM rating season reset (Action 4) may set `comRating = 1000`, `comGames = 0`, `comWins = 0`, and `comRatingSeason = 2` ONLY when the existing `comRatingSeason` is absent or `< 2`, leaving ranked stats untouched.
5. **Immutable Match History**: `/users/{uid}/pastGames/{gameId}` requires parent `/users/{uid}` existence, validates fixed-length 5-seat arrays and bounded round arrays (`<= 25`) plus bounded `eliteTrophies` arrays (`<= 15`, each declaration `20` or `solo && declaration >= 15` with a 10-card hand), enforces `data.id == gameId` and `data.uid == request.auth.uid`, and forbids all `update` operations (terminal state locking).
6. **Temporal Integrity**: `createdAt` (on create) and `updatedAt` (on create & update) must strictly equal `request.time`; `createdAt` and `uid` are immutable after creation.
7. **ID Poisoning & Resource Exhaustion Guard**: Every single-document path variable is validated with `isValidId()`, every string has explicit `.size()` bounds, and every array has explicit `.size()` + index-0 type checks.

## 2. The "Dirty Dozen" Attack Payloads (All Must Be Denied)
1. **Identity Spoofing on User Create**: User A attempts to create `/users/{userB}` or sets `uid: "userB"` inside `/users/{userA}`.
2. **Self-Assigned High Rating**: New user attempts to create `/users/{uid}` with `rating: 9999` or `games: 50`.
3. **Shadow Field Injection (Ghost Field)**: User attempts to update `/users/{uid}` adding `isAdmin: true` or `role: "admin"`.
4. **PII Leak Attempt**: User B attempts `get` or `list` on `/users/{userA}`.
5. **PII Injection into Public Leaderboard**: User A attempts to write `email: "a@example.com"` into `/leaderboard/{userA}`.
6. **Orphaned / Desynced Leaderboard Write**: User A attempts to update `/leaderboard/{userA}` rating to `1050` without atomically matching `/users/{userA}.rating` in the same batch.
7. **Unverified Email Write**: Account with `email_verified: false` attempts to create `/users/{uid}`.
8. **Client-Forged Timestamp**: User submits `createdAt: Timestamp(2020-01-01)` instead of `request.time`.
9. **Immutable Field Tampering**: User attempts to modify `createdAt` or `uid` during an update to `/users/{uid}`.
10. **Value Poisoning / Oversized String**: User attempts to set `displayName` to a 500-character string or a boolean value.
11. **ID Poisoning**: User attempts to create `/users/{uid}/pastGames/{1.5KB-invalid-id}` containing illegal characters or exceeding 128 chars.
12. **Terminal State Violation on Past Game**: User attempts to `update` an already-saved `/users/{uid}/pastGames/{gameId}` document to falsify `myPlacement: 1`.
