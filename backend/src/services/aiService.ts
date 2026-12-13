import { ENV } from '../config/env';
import type { AuthenticatedUser } from '../middleware/auth';
import { estateContext } from './aiContext';
import { formatEstateAnswer } from './aiAnswer';
import type { Selection } from './aiQuestion';

let nextKey = 0;

export function geminiKeys(): string[] {
  const raw = ENV.GEMINI_API_KEYS.trim();
  let configured: unknown = [];
  if (raw) {
    try { configured = raw.startsWith('[') ? JSON.parse(raw) : raw.split(/[,\n]+/); }
    catch { configured = []; }
  }
  const keys = Array.isArray(configured) ? configured.filter((key): key is string => typeof key === 'string') : [];
  if (ENV.GEMINI_API_KEY.trim()) keys.push(ENV.GEMINI_API_KEY.trim());
  return [...new Set(keys.map((key) => key.trim()).filter(Boolean))];
}

type GeminiResponse = { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
export async function generateGemini(prompt: string, audio?: { mimeType: string; data: string }): Promise<string> {
  const keys = geminiKeys();
  if (!keys.length) throw new Error('The AI assistant is not configured yet.');
  const start = nextKey++ % keys.length;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ENV.GEMINI_MODEL)}:generateContent`;
  for (let attempt = 0; attempt < keys.length; attempt++) {
    const key = keys[(start + attempt) % keys.length];
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }, ...(audio ? [{ inlineData: audio }] : [])] }], generationConfig: { maxOutputTokens: audio ? 512 : 1200 } }),
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        const data = await response.json() as GeminiResponse;
        const reply = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim();
        if (reply) return reply;
      } else {
        console.warn('Gemini request failed', { status: response.status, attempt: attempt + 1 });
        // A malformed prompt or unknown model is not repaired by changing the API key.
        if ([400, 404].includes(response.status)) break;
      }
    } catch {
      console.warn('Gemini request timed out or could not connect', { attempt: attempt + 1 });
    }
  }
  throw new Error('The AI service is busy or unavailable. Please try again shortly.');
}

export async function askGeminiAssistant(userPrompt: string, user: AuthenticatedUser, previous = ''):
  Promise<{ reply: string; selection?: Selection }> {
  let context: Awaited<ReturnType<typeof estateContext>>;
  try {
    context = await estateContext(userPrompt, user, previous);
    if (context.data) return { reply: formatEstateAnswer(context.data), selection: context.selection };
    if ('clarification' in context) return { reply: context.clarification };
  } catch {
    throw new Error('Verified estate data could not be read or validated. Please try again. If the issue persists, ask the administrator to review the source records.');
  }
  if (!geminiKeys().length) return { reply: 'General AI is currently unavailable. You can still ask about estate attendance, wages or payments.' };
  // General assistance gets the current question only. Estate data and recent
  // dialogue stay on the server, and provider text cannot reach the fact path.
  const reply = await generateGemini('Answer this general question. You have no access to any estate records or actions. Do not claim any estate-specific facts or completed actions.\n\n' + userPrompt);
  if (/\bchandragiri\b|\b(?:I|we)\s+(?:have\s+)?(?:saved|recorded|deleted|changed|updated|paid)\b/i.test(reply)) {
    return { reply: 'I could not verify that answer. Ask a specific estate question to check the recorded facts.' };
  }
  return { reply };
}
