import { runtimeValue } from './runtime';

export const ENV = {
  get PORT() { return Number(runtimeValue('PORT') || 5000); },
  get JWT_SECRET() {
    const secret = runtimeValue('JWT_SECRET')?.trim();
    if (!secret || secret.length < 32) throw new Error('Configure JWT_SECRET with at least 32 characters');
    return secret;
  },
  get GEMINI_API_KEY() { return runtimeValue('GEMINI_API_KEY') || ''; },
  get GEMINI_API_KEYS() { return runtimeValue('GEMINI_API_KEYS') || ''; },
  get GEMINI_MODEL() { return runtimeValue('GEMINI_MODEL') || 'gemini-3.5-flash-lite'; },
};
