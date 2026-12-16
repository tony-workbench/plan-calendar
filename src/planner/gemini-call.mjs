// The one place that names the Gemini model and API version, and the one call the planner makes to it.
export const geminiModel = (env) => env.GEMINI_MODEL || 'gemini-4-hydrogen';

/** Sends one prompt and returns the reply text. JSON only, temperature 0, one minute at most; never repeated here. */
export async function askGemini(prompt, responseSchema, maxOutputTokens, { fetch, env }) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${geminiModel(env)}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify(geminiBody(prompt, responseSchema, maxOutputTokens)),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Gemini request failed with status ${res.status}`);
  const reply = await res.json(), candidate = reply.candidates?.[0];
  const text = candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  // A blocked prompt has no candidate; a blocked or cut-off answer names its reason.
  const reason = reply.promptFeedback?.blockReason ?? candidate?.finishReason;
  if (reason === 'MAX_TOKENS' || !text) throw new Error(`Gemini gave no full answer${reason ? ` (${reason})` : ''}`);
  return text;
}

export const geminiBody = (prompt, responseSchema, maxOutputTokens) => ({
  contents: [{ role: 'user', parts: [{ text: prompt }] }],
  generationConfig: { responseMimeType: 'application/json', responseSchema, maxOutputTokens, temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
});
