// src/server/notifications.ts — Firebase ID Token verification, Web Push (VAPID), and Email delivery (Resend / SMTP)

import crypto from 'crypto';
import * as webpushNs from 'web-push';
import * as nodemailerNs from 'nodemailer';
import type {
  RegisteredNotificationPlayer,
  StoredPushSubscription,
} from '../game/ranked-queue.ts';

const webpush = ((webpushNs as any).default ?? webpushNs) as typeof webpushNs;
const nodemailer = ((nodemailerNs as any).default ?? nodemailerNs) as typeof nodemailerNs;

export interface VerifiedFirebaseToken {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

export interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> | null = null;
let cachedCertsExpiry = 0;

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCertsExpiry) {
    return cachedCerts;
  }
  const resp = await fetch(GOOGLE_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase auth certs (${resp.status})`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cc = resp.headers.get('cache-control') || '';
  const match = cc.match(/max-age=(\d+)/i);
  const maxAgeSec = match ? Math.max(60, Math.min(86400, Number(match[1]))) : 3600;
  cachedCerts = certs;
  cachedCertsExpiry = now + maxAgeSec * 1000;
  return certs;
}

export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId: string,
): Promise<VerifiedFirebaseToken | null> {
  if (!idToken || !expectedProjectId) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8')) as Record<string, unknown>;
    const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8')) as Record<string, unknown>;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const exp = Number(payload.exp);
    const iat = Number(payload.iat);
    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    const aud = payload.aud;
    const iss = payload.iss;

    if (!sub || sub.length > 128) return null;
    if (aud !== expectedProjectId) return null;
    if (iss !== `https://securetoken.google.com/${expectedProjectId}`) return null;
    if (!Number.isFinite(exp) || exp <= nowSec) return null;
    if (!Number.isFinite(iat) || iat > nowSec + 300) return null;

    const certs = await fetchGooglePublicCerts();
    const pem = certs[header.kid];
    if (!pem) return null;

    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = base64UrlDecode(parts[2]);
    const valid = crypto.verify('RSA-SHA256', signingInput, pem, signature);
    if (!valid) return null;

    return {
      uid: sub,
      email: typeof payload.email === 'string' ? payload.email : null,
      emailVerified: Boolean(payload.email_verified),
      name: typeof payload.name === 'string' ? payload.name : null,
    };
  } catch {
    return null;
  }
}

export function resolveVapidKeys(stored: VapidKeyPair | null | undefined): {
  keys: VapidKeyPair;
  generated: boolean;
} {
  const envPub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (envPub && envPriv) {
    return { keys: { publicKey: envPub, privateKey: envPriv }, generated: false };
  }
  if (stored?.publicKey && stored?.privateKey) {
    return { keys: stored, generated: false };
  }
  const created = webpush.generateVAPIDKeys();
  return {
    keys: { publicKey: created.publicKey, privateKey: created.privateKey },
    generated: true,
  };
}

export function getVapidSubject(): string {
  const raw = (process.env.VAPID_SUBJECT || '').trim();
  if (raw && (raw.startsWith('mailto:') || raw.startsWith('https://'))) return raw;
  return 'mailto:noreply@napoleon-game.local';
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export async function sendWebPushToSubscriptions(
  subscriptions: StoredPushSubscription[],
  payload: PushNotificationPayload,
  vapid: VapidKeyPair,
): Promise<{ sent: number; expiredEndpoints: string[] }> {
  if (!subscriptions.length || !vapid.publicKey || !vapid.privateKey) {
    return { sent: 0, expiredEndpoints: [] };
  }
  webpush.setVapidDetails(getVapidSubject(), vapid.publicKey, vapid.privateKey);
  const body = JSON.stringify(payload);
  let sent = 0;
  const expiredEndpoints: string[] = [];

  await Promise.all(
    subscriptions.map(async sub => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            expirationTime: sub.expirationTime ?? null,
            keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
          },
          body,
          { TTL: 180, urgency: 'high' },
        );
        sent += 1;
      } catch (err: any) {
        const status = Number(err?.statusCode || 0);
        if (status === 404 || status === 410) {
          expiredEndpoints.push(sub.endpoint);
        } else {
          console.warn('[web-push] send failed:', status, String(err?.message || err).slice(0, 160));
        }
      }
    }),
  );

  return { sent, expiredEndpoints };
}

export type EmailProviderKind = 'resend' | 'smtp' | 'none';

export function getEmailDeliveryProvider(): EmailProviderKind {
  if ((process.env.RESEND_API_KEY || '').trim()) return 'resend';
  if ((process.env.SMTP_HOST || '').trim() && (process.env.SMTP_USER || '').trim() && (process.env.SMTP_PASS || '').trim()) {
    return 'smtp';
  }
  return 'none';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getMailFrom(): string {
  const from = (process.env.MAIL_FROM || '').trim();
  if (from) return from;
  const smtpUser = (process.env.SMTP_USER || '').trim();
  if (smtpUser && smtpUser.includes('@')) return `Napoleon <${smtpUser}>`;
  return 'Napoleon <onboarding@resend.dev>';
}

let cachedSmtpTransporter: ReturnType<typeof nodemailer.createTransport> | null = null;

function getSmtpTransporter(): ReturnType<typeof nodemailer.createTransport> {
  if (cachedSmtpTransporter) return cachedSmtpTransporter;
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  cachedSmtpTransporter = nodemailer.createTransport({
    host: (process.env.SMTP_HOST || '').trim(),
    port,
    secure,
    auth: {
      user: (process.env.SMTP_USER || '').trim(),
      pass: (process.env.SMTP_PASS || '').trim(),
    },
  });
  return cachedSmtpTransporter;
}

async function sendSingleEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<boolean> {
  const provider = getEmailDeliveryProvider();
  if (provider === 'none') return false;
  const from = getMailFrom();

  if (provider === 'resend') {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${(process.env.RESEND_API_KEY || '').trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          html: params.html,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        console.warn('[email/resend] failed:', resp.status, errText.slice(0, 160));
        return false;
      }
      return true;
    } catch (err) {
      console.warn('[email/resend] network error:', (err as Error).message);
      return false;
    }
  }

  try {
    const transporter = getSmtpTransporter();
    await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return true;
  } catch (err) {
    console.warn('[email/smtp] send failed:', (err as Error).message);
    return false;
  }
}

export async function sendRankedQueueAlertEmails(params: {
  recipients: RegisteredNotificationPlayer[];
  joinerName: string;
  queueCount: number;
  appUrl: string;
}): Promise<{ sentUids: string[]; provider: EmailProviderKind }> {
  const provider = getEmailDeliveryProvider();
  if (provider === 'none' || params.recipients.length === 0) {
    return { sentUids: [], provider };
  }

  const safeJoiner = escapeHtml(params.joinerName);
  const safeUrl = /^https?:\/\//i.test(params.appUrl) ? params.appUrl : '';
  const remaining = Math.max(0, 5 - params.queueCount);
  const subject = `【Napoleon】${params.joinerName}さんがレート戦に参加しました（現在 ${params.queueCount}/5人）`;
  const text = [
    `${params.joinerName}さんがレート戦のマッチング待機に参加しました。`,
    `現在の待機人数: ${params.queueCount}/5人（あと${remaining}人で開始）`,
    safeUrl ? `\n今すぐ参加する: ${safeUrl}` : '',
    `\n※ このメール通知はアプリ内の「プロフィール > 通知設定」からいつでもOFFにできます。`,
  ]
    .filter(Boolean)
    .join('\n');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#071914;color:#edf4f0;padding:24px;border-radius:12px;max-width:520px;margin:0 auto;border:1px solid #4c3f24;">
      <div style="font-size:12px;letter-spacing:0.12em;color:#e1bc70;font-weight:700;margin-bottom:8px;">NAPOLEON RANKED MATCH</div>
      <h2 style="margin:0 0 12px;font-size:18px;color:#ffffff;">${safeJoiner}さんがレート戦に参加しました</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#c7d8cf;">
        現在の待機人数は <strong style="color:#f4d78e;">${params.queueCount} / 5人</strong>（あと${remaining}人で対局開始）です。
      </p>
      ${
        safeUrl
          ? `<a href="${escapeHtml(safeUrl)}" style="display:inline-block;padding:12px 20px;background:#e1bc70;color:#0a1f18;font-weight:700;text-decoration:none;border-radius:8px;font-size:14px;">レート戦へ参加する</a>`
          : ''
      }
      <p style="margin:20px 0 0;font-size:11px;color:#8ba398;">
        ※ メール通知のON/OFFはアプリ内の「プロフィール」画面からいつでも変更できます。
      </p>
    </div>
  `;

  const sentUids: string[] = [];
  await Promise.all(
    params.recipients.map(async recipient => {
      const ok = await sendSingleEmail({
        to: recipient.email,
        subject,
        text,
        html,
      });
      if (ok) sentUids.push(recipient.uid);
    }),
  );

  return { sentUids, provider };
}
