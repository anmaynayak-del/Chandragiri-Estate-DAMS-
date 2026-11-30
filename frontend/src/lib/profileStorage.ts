export type PersonalProfile = {
  fullName: string;
  phoneNumber: string;
  bankName: string;
  accountNumber: string;
  ifscCode: string;
};
type ProfileStorage = Pick<Storage, 'getItem' | 'setItem'>;
const fields = ['fullName', 'phoneNumber', 'bankName', 'accountNumber', 'ifscCode'] as const;
const key = (userId: string) => {
  if (!userId) throw new Error('Sign in before saving your profile');
  return `chandragiri_profile:${userId}`;
};

export function readPersonalProfile(userId: string, storage: ProfileStorage): PersonalProfile {
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(storage.getItem(key(userId)) || '{}') || {}; } catch {}
  // Legacy shared keys have no owner and must never be shown to another account.
  return Object.fromEntries(fields.map((field) => [field, typeof saved[field] === 'string' ? saved[field] : ''])) as PersonalProfile;
}

export function savePersonalProfile(userId: string, profile: PersonalProfile, storage: ProfileStorage) {
  storage.setItem(key(userId), JSON.stringify(Object.fromEntries(fields.map((field) => [field, profile[field].trim()]))));
}
