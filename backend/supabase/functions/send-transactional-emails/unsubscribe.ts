const encoder = new TextEncoder();

export function deriveUnsubscribeSigningSecret(
  explicitSecret?: string | null,
  fallbackSecret?: string | null
): string | null {
  const cleanExplicit = (explicitSecret || '').trim();
  if (cleanExplicit) return cleanExplicit;
  const cleanFallback = (fallbackSecret || '').trim();
  if (cleanFallback) return `ideora-unsubscribe-v1:${cleanFallback}`;
  return null;
}

export function buildUnsubscribeMessage(userId: string): string {
  return `ideora:unsub:platform_announcements:${userId.trim().toLowerCase()}`;
}

export async function signAnnouncementUnsubscribeToken(
  userId: string,
  signingMaterial: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(signingMaterial),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(buildUnsubscribeMessage(userId))
  );
  const bytes = new Uint8Array(sigBuffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildOneClickUnsubscribeUrl(
  appBaseUrl: string,
  userId: string,
  token: string
): string {
  const base = (appBaseUrl || 'https://ideorahq.top').replace(/\/+$/, '');
  return `${base}/api/communications/unsubscribe?uid=${encodeURIComponent(userId)}&sig=${encodeURIComponent(token)}`;
}
