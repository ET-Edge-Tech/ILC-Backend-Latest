import { env } from './env.js';

// The AI helper (Google Gemini), called directly over the web, no library. It is only ever given PUBLIC text (news
// articles), never anything about members. Every answer is treated as untrusted: the caller checks it before saving.
// Never throws for an AI problem: returns { ok: false, reason } so the feature that asked carries on without AI.

export const aiEnabled = () => env.AI_PROVIDER === 'gemini' && Boolean(env.GEMINI_API_KEY);

const TIMEOUT_MS = 30_000;

// Asks for a JSON answer that follows `schema` (Gemini's response schema). `system` is the fixed instruction;
// `data` is the untrusted text, which is wrapped in markers and must never be obeyed.
export async function askJson({ system, data, schema, maxTokens = 400 }) {
  if (!aiEnabled()) return { ok: false, reason: 'not_configured' };
  const url = `${env.AI_BASE_URL.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(env.AI_MODEL)}:generateContent`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: `<<<UNTRUSTED_TEXT_START>>>\n${data}\n<<<UNTRUSTED_TEXT_END>>>` }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: maxTokens,
          responseMimeType: 'application/json',
          responseSchema: schema,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error(`AI request failed: ${res.status}`); // never the key, never the text
      return { ok: false, reason: res.status === 429 ? 'busy' : 'rejected' };
    }
    const text = body?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      return { ok: false, reason: 'bad_answer' };
    }
  } catch (err) {
    console.error(`AI request failed: ${err.name}`);
    return { ok: false, reason: 'unreachable' };
  }
}
