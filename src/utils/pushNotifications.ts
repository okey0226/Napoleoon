// src/utils/pushNotifications.ts — Browser Web Push subscription & notification permission helpers

import { auth } from '../firebase.ts';
import { apiUrl } from './network.ts';

export interface NotificationSettingsState {
  emailNotifyOnRankedJoin: boolean;
  pushSubscribed: boolean;
  pushDeviceCount: number;
  emailDeliveryConfigured: boolean;
  emailProvider: 'resend' | 'smtp' | 'none';
  registeredPlayersCount: number;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getAuthHeaders(): Promise<Record<string, string> | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    const token = await user.getIdToken();
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };
  } catch {
    return null;
  }
}

export async function registerPlayerForNotifications(displayName: string): Promise<NotificationSettingsState | null> {
  const headers = await getAuthHeaders();
  if (!headers) return null;
  try {
    const resp = await fetch(apiUrl('/api/notifications/register'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ displayName }),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return (data?.settings as NotificationSettingsState) || null;
  } catch {
    return null;
  }
}

export async function updateEmailNotificationPreference(
  enabled: boolean,
): Promise<NotificationSettingsState | null> {
  const headers = await getAuthHeaders();
  if (!headers) return null;
  const resp = await fetch(apiUrl('/api/notifications/preferences'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ emailNotifyOnRankedJoin: enabled }),
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  return (data?.settings as NotificationSettingsState) || null;
}

export async function subscribeToWebPush(displayName?: string): Promise<{
  ok: boolean;
  reason?: string;
  settings?: NotificationSettingsState;
}> {
  if (!isPushSupported()) {
    return {
      ok: false,
      reason: 'このブラウザはプッシュ通知に対応していません（iPhoneの場合は「ホーム画面に追加」から開いてください）。',
    };
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();

  if (permission !== 'granted') {
    return {
      ok: false,
      reason: 'ブラウザの通知許可がオフになっています。設定から通知を許可してください。',
    };
  }

  const headers = await getAuthHeaders();
  if (!headers) {
    return { ok: false, reason: '通知登録にはGoogleログインが必要です。' };
  }

  const keyResp = await fetch(apiUrl('/api/notifications/vapid-public-key'));
  const keyData = await keyResp.json().catch(() => null);
  if (!keyResp.ok || !keyData?.publicKey) {
    return { ok: false, reason: 'プッシュ通知キーの取得に失敗しました。' };
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
    });
  }

  const saveResp = await fetch(apiUrl('/api/notifications/push-subscribe'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      subscription: sub.toJSON(),
      displayName,
    }),
  });
  const saveData = await saveResp.json().catch(() => null);
  if (!saveResp.ok || !saveData?.ok) {
    return { ok: false, reason: saveData?.error || 'プッシュ通知の登録に失敗しました。' };
  }

  return { ok: true, settings: saveData.settings as NotificationSettingsState };
}

export async function unsubscribeFromWebPush(): Promise<NotificationSettingsState | null> {
  const headers = await getAuthHeaders();
  let endpoint: string | undefined;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        endpoint = sub.endpoint;
        await sub.unsubscribe();
      }
    }
  } catch {}

  if (!headers) return null;
  try {
    const resp = await fetch(apiUrl('/api/notifications/push-unsubscribe'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ endpoint }),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return (data?.settings as NotificationSettingsState) || null;
  } catch {
    return null;
  }
}

export async function sendTestPushNotification(): Promise<{ ok: boolean; error?: string }> {
  const headers = await getAuthHeaders();
  if (!headers) return { ok: false, error: 'Googleログインが必要です。' };
  const resp = await fetch(apiUrl('/api/notifications/test-push'), {
    method: 'POST',
    headers,
  });
  const data = await resp.json().catch(() => null);
  if (!resp.ok || !data?.ok) {
    return { ok: false, error: data?.error || 'テスト通知の送信に失敗しました。' };
  }
  return { ok: true };
}

export function showLocalMatchFoundNotification(modeLabel = 'レート戦'): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible') return;
  try {
    const n = new Notification(`Napoleon ${modeLabel} マッチ成立！`, {
      body: '5人集まりました！タップして対局を開始してください。',
      icon: '/pwa-192x192.png',
      tag: 'napoleon-ranked-match',
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {}
}
