// src/game/rematch.ts — Pure post-match rematch & matching retention logic

export const REMATCH_GROUP_TTL_MS = 10 * 60 * 1000; // 10 minutes

export type RematchMemberStatus = 'pending' | 'ready' | 'left';

export interface RematchMember {
  seat: number;
  connId: string | null;
  authUserId: string | null;
  clientId?: string | null;
  username: string;
  rating: number;
  status: RematchMemberStatus;
  inLobby: boolean;
}

export interface RematchGroup {
  groupId: string;
  sourceMatchId: string;
  mode: 'ranked' | 'friend';
  code: string | null;
  chatGroupId?: string | null;
  hostSeat: number;
  members: RematchMember[];
  createdAt: number;
  expiresAt: number;
}

export interface RematchPublicMember {
  seat: number;
  username: string;
  rating: number;
  status: RematchMemberStatus;
  inLobby: boolean;
  connected: boolean;
  isHost: boolean;
}

export interface RematchPublicView {
  groupId: string;
  mode: 'ranked' | 'friend';
  code: string | null;
  mySeat: number;
  myStatus: RematchMemberStatus;
  myInLobby: boolean;
  isHost: boolean;
  readyCount: number;
  activeCount: number;
  totalHumanCount: number;
  canStartNow: boolean;
  canRequeueGroup: boolean;
  members: RematchPublicMember[];
}

export interface CreateRematchGroupInput {
  groupId: string;
  sourceMatchId: string;
  mode: 'ranked' | 'friend';
  code: string | null;
  chatGroupId?: string | null;
  seats: Array<{
    seat: number;
    connId: string | null;
    authUserId: string | null;
    clientId?: string | null;
    username: string;
    rating: number;
    bot: boolean;
    abandoned?: boolean;
  }>;
  now?: number;
}

export function createRematchGroup(input: CreateRematchGroupInput): RematchGroup | null {
  const now = input.now ?? Date.now();
  const members: RematchMember[] = input.seats
    .filter(s => !s.bot && !s.abandoned && (s.connId || s.authUserId))
    .map(s => ({
      seat: s.seat,
      connId: s.connId,
      authUserId: s.authUserId,
      clientId: s.clientId || null,
      username: s.username,
      rating: s.rating,
      status: 'pending' as RematchMemberStatus,
      inLobby: false,
    }));

  if (members.length === 0) return null;

  const firstConnected = members.find(m => !!m.connId) ?? members[0];
  return {
    groupId: input.groupId,
    sourceMatchId: input.sourceMatchId,
    mode: input.mode,
    code: input.code || null,
    chatGroupId: input.mode === 'friend' ? (input.chatGroupId ?? null) : null,
    hostSeat: firstConnected.seat,
    members,
    createdAt: now,
    expiresAt: now + REMATCH_GROUP_TTL_MS,
  };
}

export function findRematchMember(
  group: RematchGroup,
  key: { connId?: string | null; uid?: string | null },
): RematchMember | null {
  if (key.connId) {
    const byConn = group.members.find(m => m.connId === key.connId);
    if (byConn) return byConn;
  }
  if (key.uid) {
    const byUid = group.members.find(m => m.authUserId && m.authUserId === key.uid);
    if (byUid) return byUid;
  }
  return null;
}

function refreshHostSeat(group: RematchGroup): void {
  const currentHost = group.members.find(m => m.seat === group.hostSeat && m.status !== 'left' && !!m.connId);
  if (currentHost) return;
  const nextHost =
    group.members.find(m => m.status !== 'left' && !!m.connId) ??
    group.members.find(m => m.status !== 'left');
  if (nextHost) {
    group.hostSeat = nextHost.seat;
  }
}

export function setMemberRematchStatus(
  group: RematchGroup,
  key: { connId?: string | null; uid?: string | null },
  status: RematchMemberStatus,
  now = Date.now(),
): { updated: boolean; member: RematchMember | null; activeRemaining: number } {
  const member = findRematchMember(group, key);
  if (!member) {
    return {
      updated: false,
      member: null,
      activeRemaining: group.members.filter(m => m.status !== 'left').length,
    };
  }
  if (member.status === 'left' && status !== 'left') {
    return {
      updated: false,
      member,
      activeRemaining: group.members.filter(m => m.status !== 'left').length,
    };
  }
  const changed = member.status !== status;
  member.status = status;
  if (status === 'left') {
    member.connId = null;
  }
  group.expiresAt = Math.max(group.expiresAt, now + REMATCH_GROUP_TTL_MS);
  refreshHostSeat(group);
  return {
    updated: changed,
    member,
    activeRemaining: group.members.filter(m => m.status !== 'left').length,
  };
}

export function markMemberReturnedToLobby(
  group: RematchGroup,
  key: { connId?: string | null; uid?: string | null },
  now = Date.now(),
): boolean {
  const member = findRematchMember(group, key);
  if (!member || member.status === 'left') return false;
  member.inLobby = true;
  group.expiresAt = Math.max(group.expiresAt, now + REMATCH_GROUP_TTL_MS);
  return true;
}

export function markRematchMemberDisconnected(group: RematchGroup, connId: string): boolean {
  const member = group.members.find(m => m.connId === connId);
  if (!member) return false;
  member.connId = null;
  if (member.status === 'ready' && !member.authUserId) {
    member.status = 'left';
  }
  refreshHostSeat(group);
  return true;
}

export function reattachRematchMemberByUid(
  group: RematchGroup,
  uid: string,
  connId: string,
  now = Date.now(),
): RematchMember | null {
  const member = group.members.find(m => m.authUserId === uid && m.status !== 'left');
  if (!member) return null;
  member.connId = connId;
  group.expiresAt = Math.max(group.expiresAt, now + REMATCH_GROUP_TTL_MS);
  refreshHostSeat(group);
  return member;
}

export function getReadyConnectedMembers(group: RematchGroup): RematchMember[] {
  return group.members.filter(m => m.status === 'ready' && !!m.connId);
}

export function shouldAutoStartRematch(group: RematchGroup): boolean {
  const active = group.members.filter(m => m.status !== 'left');
  const readyConnected = getReadyConnectedMembers(group);
  if (group.mode === 'ranked') {
    return readyConnected.length === 5;
  }
  // Friend mode: auto-start when >= 2 active humans and all active humans are ready & connected
  return active.length >= 2 && readyConnected.length === active.length;
}

export function canHostForceStartFriendRematch(group: RematchGroup, seat: number): boolean {
  if (group.mode !== 'friend') return false;
  if (group.hostSeat !== seat) return false;
  return getReadyConnectedMembers(group).length >= 1;
}

export function canGroupRequeueRanked(group: RematchGroup, seat: number): boolean {
  if (group.mode !== 'ranked') return false;
  const active = group.members.filter(m => m.status !== 'left');
  const readyConnected = getReadyConnectedMembers(group);
  if (readyConnected.length === 0 || readyConnected.length >= 5) return false;
  // Allow host or any ready member to move the ready group into the ranked queue once fewer than 5 active remain
  return active.length < 5 && (group.hostSeat === seat || readyConnected.some(m => m.seat === seat));
}

export function serializeRematchView(
  group: RematchGroup,
  key: { connId?: string | null; uid?: string | null },
): RematchPublicView | null {
  const me = findRematchMember(group, key);
  if (!me || me.status === 'left') return null;
  const active = group.members.filter(m => m.status !== 'left');
  const readyConnected = getReadyConnectedMembers(group);
  return {
    groupId: group.groupId,
    mode: group.mode,
    code: group.code,
    mySeat: me.seat,
    myStatus: me.status,
    myInLobby: me.inLobby,
    isHost: group.hostSeat === me.seat,
    readyCount: readyConnected.length,
    activeCount: active.length,
    totalHumanCount: group.members.length,
    canStartNow: canHostForceStartFriendRematch(group, me.seat),
    canRequeueGroup: canGroupRequeueRanked(group, me.seat),
    members: group.members.map(m => ({
      seat: m.seat,
      username: m.username,
      rating: m.rating,
      status: m.status,
      inLobby: m.inLobby,
      connected: !!m.connId,
      isHost: m.seat === group.hostSeat && m.status !== 'left',
    })),
  };
}

export function pruneExpiredRematchGroups(
  groups: Map<string, RematchGroup>,
  now = Date.now(),
): string[] {
  const removed: string[] = [];
  for (const [id, group] of groups.entries()) {
    const activeConnectedOrAuth = group.members.filter(m => m.status !== 'left' && (m.connId || m.authUserId));
    if (now >= group.expiresAt || activeConnectedOrAuth.length === 0) {
      groups.delete(id);
      removed.push(id);
    }
  }
  return removed;
}
