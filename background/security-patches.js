/**
 * ZCS v14 — Security Patch Module
 * Imported by service-worker.js before any sensitive operations.
 *
 * Covers: ZCS-002, ZCS-003, ZCS-004, ZCS-006, ZCS-007, ZCS-008
 */

// ── ZCS-002: Hardened key derivation ─────────────────────────────────────────
// BEFORE: password = 'zcs-aes-key-v1'  (hardcoded, trivially reversible)
// AFTER:  password = chrome.runtime.id + 'zcs-v14'  (bound to installed instance)
//         iterations: 100,000 → 310,000  (OWASP 2023)

export async function deriveKey_v14() {
  const salt = await getSalt();
  // Bind to this specific installed extension instance
  const password = (chrome.runtime.id ?? 'zcs-unknown') + 'zcs-v14';
  const raw = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 310_000, hash: 'SHA-256' },
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function getSalt() {
  return new Promise(resolve => {
    chrome.storage.local.get('__zcs_salt__', async result => {
      if (result['__zcs_salt__']) {
        resolve(b64ToBuffer(result['__zcs_salt__']));
      } else {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        chrome.storage.local.set({ '__zcs_salt__': bufToB64(salt) }, () => resolve(salt));
      }
    });
  });
}

// ── ZCS-003: Sender origin validation ────────────────────────────────────────
// Validates that messages come from legitimate ZCS contexts.
const HOST_PATTERNS = [
  /^https:\/\/claude\.ai\//,
  /^https:\/\/(chat\.openai\.com|chatgpt\.com)\//,
  /^https:\/\/gemini\.google\.com\//,
  /^https:\/\/(www\.)?perplexity\.ai\//,
  /^https:\/\/labs\.perplexity\.ai\//,
];

export function isLegitimateContentScriptSender(sender) {
  if (!sender.tab || !sender.url) return false;
  return HOST_PATTERNS.some(pat => pat.test(sender.url));
}

export function isLegitimateExtensionSender(sender) {
  return sender.id === chrome.runtime.id;
}

// ── ZCS-004: Summary integrity hash ──────────────────────────────────────────
// Stores SHA-256 of the original messages with each summary.
// Verified before injection to detect summary poisoning.

export async function hashMessages(messages) {
  const str = JSON.stringify(messages.map(m => ({ role: m.role, content: m.content })));
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return bufToB64(buf);
}

export async function verifySummaryIntegrity(storedHash, messages) {
  if (!storedHash) return true; // Legacy summaries without hash — pass through
  const computed = await hashMessages(messages);
  return computed === storedHash;
}

// Sentence deduplication cap — ZCS-004 fix
// Prevents repetition-based score inflation in extractive summarizer
export function deduplicateSentences(sentences, maxOccurrences = 1) {
  const seen = new Map();
  return sentences.filter(s => {
    const key = s.trim().toLowerCase();
    const count = seen.get(key) ?? 0;
    if (count >= maxOccurrences) return false;
    seen.set(key, count + 1);
    return true;
  });
}

// ── ZCS-006: Pending injection HMAC ──────────────────────────────────────────
// In-memory session key generated once per service-worker lifecycle.
// NOT stored anywhere — prevents replay attacks across sessions.
let _sessionHmacKey = null;

async function getSessionHmacKey() {
  if (_sessionHmacKey) return _sessionHmacKey;
  const raw = crypto.getRandomValues(new Uint8Array(32));
  _sessionHmacKey = await crypto.subtle.importKey(
    'raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']
  );
  return _sessionHmacKey;
}

export async function signInjectionPayload(payload) {
  const key = await getSessionHmacKey();
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return bufToB64(sig);
}

export async function verifyInjectionPayload(payload, signature) {
  try {
    const key = await getSessionHmacKey();
    const data = new TextEncoder().encode(JSON.stringify(payload));
    const sigBuf = b64ToBuffer(signature);
    return await crypto.subtle.verify('HMAC', key, sigBuf, data);
  } catch {
    return false;
  }
}

// ── ZCS-007: Summary size cap ─────────────────────────────────────────────────
export const MAX_SUMMARY_BYTES = 50 * 1024; // 50KB
export const STORAGE_QUOTA_HARD_CAP = 5 * 1024 * 1024; // 5MB
export const STORAGE_QUOTA_WARN = 0.90; // 90%

export function truncateSummaryIfNeeded(summaryText) {
  const bytes = new TextEncoder().encode(summaryText).length;
  if (bytes <= MAX_SUMMARY_BYTES) return summaryText;
  // Binary search for the truncation point
  let lo = 0, hi = summaryText.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (new TextEncoder().encode(summaryText.slice(0, mid)).length <= MAX_SUMMARY_BYTES - 80)
      lo = mid;
    else
      hi = mid - 1;
  }
  return summaryText.slice(0, lo) + '\n\n[truncated — summary exceeded 50KB]';
}

export async function checkStorageQuota() {
  return new Promise(resolve => {
    chrome.storage.local.getBytesInUse(null, used => {
      resolve({
        used,
        limit: STORAGE_QUOTA_HARD_CAP,
        pct: used / STORAGE_QUOTA_HARD_CAP,
        overWarn: used / STORAGE_QUOTA_HARD_CAP >= STORAGE_QUOTA_WARN,
      });
    });
  });
}

// ── ZCS-008: API key via header, not URL param ────────────────────────────────
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent';

export async function callGemini_v14(apiKey, prompt) {
  // BEFORE: fetch(`${url}?key=${apiKey}`, ...)
  // AFTER:  key in x-goog-api-key header — never in URL, never in logs
  const response = await fetch(GEMINI_BASE, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,  // ← ZCS-008 fix
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 2048, topP: 0.95 },
    }),
  });

  if (!response.ok) {
    const err = await response.text().catch(() => '');
    throw new Error(`Gemini API error ${response.status}: ${err.slice(0, 200)}`);
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text ?? '').join('') ?? '';
  if (!text.trim()) throw new Error('Gemini returned an empty response.');
  return text;
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function bufToB64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

function b64ToBuffer(b64) {
  const str = atob(b64);
  const buf = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) buf[i] = str.charCodeAt(i);
  return buf.buffer;
}
