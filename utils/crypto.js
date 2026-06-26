/**
 * Z Context Switcher — Crypto Utilities
 * AES-GCM encryption/decryption for sensitive values (API keys).
 * Uses Web Crypto API (available in both extension pages and service workers).
 *
 * Key derivation: PBKDF2 from a per-install salt stored in chrome.storage.local.
 * The derived key never leaves memory — only the encrypted ciphertext is persisted.
 */

const ALGO        = 'AES-GCM';
const KEY_USAGE   = ['encrypt', 'decrypt'];
const PBKDF2_ITER = 100_000;
const SALT_KEY    = '__zcs_salt__';

// ─── Salt Management ──────────────────────────────────────────────────────────

/** Retrieve or create the per-install PBKDF2 salt. */
async function getOrCreateSalt() {
  return new Promise((resolve) => {
    chrome.storage.local.get(SALT_KEY, async (result) => {
      if (result[SALT_KEY]) {
        resolve(base64ToBuffer(result[SALT_KEY]));
      } else {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        chrome.storage.local.set({ [SALT_KEY]: bufferToBase64(salt) }, () =>
          resolve(salt)
        );
      }
    });
  });
}

// ─── Key Derivation ───────────────────────────────────────────────────────────

/**
 * Derive an AES-GCM CryptoKey from the extension's install salt.
 * Uses a fixed "password" tied to the extension origin — not user-entered.
 * This protects against raw storage reads by page scripts while staying
 * transparent to the extension itself.
 */
async function deriveKey() {
  const salt = await getOrCreateSalt();

  // "Password" is a stable string unique to this extension build.
  const rawKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('zcs-aes-key-v1'),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' },
    rawKey,
    { name: ALGO, length: 256 },
    false,
    KEY_USAGE
  );
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Encrypt a plaintext string.
 * @param {string} plaintext
 * @returns {Promise<string>} base64-encoded `iv:ciphertext`
 */
export async function encrypt(plaintext) {
  if (!plaintext) return '';
  const key = await deriveKey();
  const iv  = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt(
    { name: ALGO, iv },
    key,
    new TextEncoder().encode(plaintext)
  );
  return `${bufferToBase64(iv)}:${bufferToBase64(enc)}`;
}

/**
 * Decrypt a base64-encoded `iv:ciphertext` string produced by `encrypt()`.
 * Returns empty string on failure (wrong key / corrupted data).
 * @param {string} encoded
 * @returns {Promise<string>}
 */
export async function decrypt(encoded) {
  if (!encoded) return '';
  try {
    const [ivB64, ctB64] = encoded.split(':');
    const key = await deriveKey();
    const dec = await crypto.subtle.decrypt(
      { name: ALGO, iv: base64ToBuffer(ivB64) },
      key,
      base64ToBuffer(ctB64)
    );
    return new TextDecoder().decode(dec);
  } catch {
    return '';
  }
}

// ─── Buffer ↔ Base64 helpers ──────────────────────────────────────────────────

function bufferToBase64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function base64ToBuffer(b64) {
  const binary = atob(b64);
  const bytes   = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
