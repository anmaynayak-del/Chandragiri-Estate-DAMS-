import { request } from './api';

export async function refreshNotificationSubscription() {
  if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) await request('/notifications/subscribe', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
}

export async function enableNotifications() {
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) {
    throw new Error('Use HTTPS in a supported browser. On iPhone or iPad, add Chandragiri to the Home Screen and open it there to enable notifications.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'Notifications are blocked. Allow them in your browser or device settings, then try again.' : 'Notification permission was not granted.');
  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  const { publicKey } = await request<{ publicKey: string }>('/notifications/key');
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && subscription.options.applicationServerKey &&
      btoa(String.fromCharCode(...new Uint8Array(subscription.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== publicKey) {
    await subscription.unsubscribe(); subscription = null;
  }
  subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await request('/notifications/subscribe', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
  await request('/notifications/test', { method: 'POST', body: '{}' });
}
