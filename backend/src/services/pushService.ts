import { generateKeyPairSync, createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db } from '../db/estate';
import { sessionRelease } from './sessions';

export async function pushConfig() {
  const existing = await db.setting.findUnique({ where: { id: 'web-push' } });
  if (existing) return existing;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const publicValue = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  return db.transaction(async (tx) => {
    const current = await tx.setting.findUnique({ where: { id: 'web-push' } });
    return current || tx.setting.create({ data: { id: 'web-push', publicKey: publicValue, privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() } });
  });
}

export function validPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
      (['fcm.googleapis.com', 'web.push.apple.com', 'push.services.mozilla.com', 'updates.push.services.mozilla.com'].includes(url.hostname) || url.hostname.endsWith('.push.services.mozilla.com') || url.hostname.endsWith('.notify.windows.com'));
  } catch { return false; }
}

export const subscriptionId = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

// Empty Web Push messages need VAPID authentication but contain no private estate data.
// The service worker displays a generic update notification, including on mobile.
export async function notifyDevices(userId?: string, allowedUserIds?: ReadonlySet<string>) {
  const subscriptions = (await db.pushSubscription.findMany(userId ? { where: { user_id: userId } } : {}))
    .filter(subscription => !allowedUserIds || allowedUserIds.has(String(subscription.user_id)));
  if (!subscriptions.length) return { sent: 0 };
  const config = await pushConfig();
  let sent = 0;
  const users = await db.user.findByIds(subscriptions.map((item) => String(item.user_id)));
  for (const subscription of subscriptions) {
    const account = users.get(String(subscription.user_id));
    const endpoint = String(subscription.endpoint);
    if (!account || Number(account.updated_at) !== Number(subscription.revision) || subscription.release !== sessionRelease() || Number(subscription.expires_at || 0) <= Date.now() ||
        (account.account_type === 'time_bound' && account.expires_at && account.expires_at <= Date.now())) continue;
    if (!validPushEndpoint(endpoint)) continue;
    const token = jwt.sign({ aud: new URL(endpoint).origin, sub: 'mailto:anmaynayak712@gmail.com' }, String(config.privateKey), { algorithm: 'ES256', expiresIn: '1h' });
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `vapid t=${token}, k=${config.publicKey}`, TTL: '86400', Urgency: 'normal' }, body: new Uint8Array(0), signal: AbortSignal.timeout(10_000) });
      if (response.status === 404 || response.status === 410) await db.pushSubscription.remove([subscription]);
      else if (response.ok) sent++;
      else console.warn('Push provider rejected delivery', response.status);
    } catch { console.warn('Push provider is temporarily unavailable'); }
  }
  return { sent };
}
