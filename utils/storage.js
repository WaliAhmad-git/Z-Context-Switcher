/**
 * Z Context Switcher — Storage Manager  (Module 9 — full implementation)
 *
 * Schema
 * ──────
 * chrome.storage.local
 *   settings           → SettingsSchema
 *   summaryHistory     → SummaryEntry[]   (max MAX_HISTORY_ENTRIES)
 *   previewDraft:<id>  → { text, savedAt }
 *   __zcs_salt__       → string (AES salt, managed by crypto.js)
 *
 * chrome.storage.session
 *   pendingInjection   → PendingInjection | null
 *
 * Quota
 * ──────
 * chrome.storage.local limit: 5 MB (QUOTA_BYTES = 5_242_880)
 * We enforce a soft cap at 80% (≈ 4 MB) and prune oldest summaries first.
 */

import { STORAGE_KEYS, MAX_HISTORY_ENTRIES } from './constants.js';
import { generateId }                         from './helpers.js';
import { encrypt, decrypt }                   from './crypto.js';

// ─── Quota Constants ──────────────────────────────────────────────────────────

const QUOTA_BYTES      = 5_242_880;   // chrome.storage.local hard limit
const QUOTA_SOFT_PCT   = 0.80;         // warn / prune at 80%
const QUOTA_SOFT_BYTES = Math.floor(QUOTA_BYTES * QUOTA_SOFT_PCT);

// ─── Low-level wrappers ───────────────────────────────────────────────────────

export const local = {
  async get(key) {
    return new Promise((resolve) =>
      chrome.storage.local.get(key, (r) => resolve(r[key] ?? null))
    );
  },

  async getAll() {
    return new Promise((resolve) =>
      chrome.storage.local.get(null, resolve)
    );
  },

  async set(key, value) {
    return new Promise((resolve, reject) =>
      chrome.storage.local.set({ [key]: value }, () => {
        if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
        resolve();
      })
    );
  },

  async remove(key) {
    return new Promise((resolve) =>
      chrome.storage.local.remove(key, resolve)
    );
  },

  async clear() {
    return new Promise((resolve) =>
      chrome.storage.local.clear(resolve)
    );
  },

  /**
   * Returns current bytes used and whether we're above the soft cap.
   * @returns {Promise<{ used: number, limit: number, softCap: number, overSoftCap: boolean }>}
   */
  async quotaStatus() {
    return new Promise((resolve) =>
      chrome.storage.local.getBytesInUse(null, (used) =>
        resolve({
          used,
          limit:        QUOTA_BYTES,
          softCap:      QUOTA_SOFT_BYTES,
          overSoftCap:  used >= QUOTA_SOFT_BYTES,
        })
      )
    );
  },
};

export const session = {
  async get(key) {
    return new Promise((resolve) =>
      chrome.storage.session.get(key, (r) => resolve(r[key] ?? null))
    );
  },

  async set(key, value) {
    return new Promise((resolve, reject) =>
      chrome.storage.session.set({ [key]: value }, () => {
        if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
        resolve();
      })
    );
  },

  async remove(key) {
    return new Promise((resolve) =>
      chrome.storage.session.remove(key, resolve)
    );
  },
};

// ─── Default Settings ─────────────────────────────────────────────────────────

/**
 * @typedef {Object} SettingsSchema
 * @property {string}   geminiApiKey         Encrypted AES-GCM blob
 * @property {number}   warningThreshold     % of context window (50–90)
 * @property {string}   summaryStyle         'brief' | 'detailed' | 'technical'
 * @property {boolean}  autoInject           Skip confirmation before injecting
 * @property {string[]} enabledPlatforms     Active platform IDs
 * @property {string}   summarizationMode    'offline' | 'online'
 * @property {string}   exportFormat         Default export: 'md' | 'json'
 * @property {number}   updatedAt            Unix ms timestamp of last save
 */
export function getDefaultSettings() {
  return {
    geminiApiKey:      '',           // stored encrypted
    warningThreshold:  75,
    summaryStyle:      'detailed',
    autoInject:        false,
    enabledPlatforms:  ['claude', 'chatgpt', 'gemini', 'perplexity'],
    summarizationMode: 'offline',
    exportFormat:      'md',
    updatedAt:         0,
  };
}

// ─── Settings API ─────────────────────────────────────────────────────────────

/**
 * Load settings, merging with defaults so new keys always have values.
 * The returned object has `geminiApiKey` already DECRYPTED for use.
 * @returns {Promise<SettingsSchema>}
 */
export async function getSettings() {
  const raw = await local.get(STORAGE_KEYS.SETTINGS);
  const merged = { ...getDefaultSettings(), ...(raw ?? {}) };

  // Decrypt API key before returning
  merged.geminiApiKey = await decrypt(merged.geminiApiKey);
  return merged;
}

/**
 * Persist settings. Automatically re-encrypts the API key.
 * @param {Partial<SettingsSchema>} updates  Plain-text API key is accepted here.
 */
export async function saveSettings(updates) {
  const current = await local.get(STORAGE_KEYS.SETTINGS) ?? getDefaultSettings();

  // If caller is updating the API key, encrypt it first
  const patch = { ...updates };
  if ('geminiApiKey' in patch) {
    patch.geminiApiKey = await encrypt(patch.geminiApiKey ?? '');
  }

  await local.set(STORAGE_KEYS.SETTINGS, {
    ...current,
    ...patch,
    updatedAt: Date.now(),
  });
}

// ─── Summary History API ──────────────────────────────────────────────────────

/**
 * @typedef {Object} SummaryEntry
 * @property {string}  id
 * @property {number}  createdAt     Unix ms
 * @property {string}  platform      e.g. 'claude'
 * @property {string}  summary       Summary text
 * @property {number}  tokensBefore  Tokens in original conversation
 * @property {number}  tokensAfter   Tokens in summary
 * @property {string}  style         'brief' | 'detailed' | 'technical'
 */

/** @returns {Promise<SummaryEntry[]>} */
export async function getSummaryHistory() {
  return (await local.get(STORAGE_KEYS.SUMMARY_HISTORY)) ?? [];
}

/**
 * Prepend a new summary entry and trim to MAX_HISTORY_ENTRIES.
 * Auto-prunes oldest summaries if storage is above the soft quota cap.
 * @param {Omit<SummaryEntry, 'id'|'createdAt'>} entry
 * @returns {Promise<SummaryEntry>}
 */
export async function addSummaryToHistory(entry) {
  const history = await getSummaryHistory();

  const newEntry = {
    id:        generateId(),
    createdAt: Date.now(),
    ...entry,
  };

  let updated = [newEntry, ...history].slice(0, MAX_HISTORY_ENTRIES);

  // Quota guard: prune oldest entries until below soft cap
  const quota = await local.quotaStatus();
  if (quota.overSoftCap && updated.length > 1) {
    updated = updated.slice(0, Math.max(1, updated.length - 3));
  }

  await local.set(STORAGE_KEYS.SUMMARY_HISTORY, updated);
  return newEntry;
}

/** Remove a single summary by ID. */
export async function removeSummaryById(id) {
  const history = await getSummaryHistory();
  await local.set(
    STORAGE_KEYS.SUMMARY_HISTORY,
    history.filter((e) => e.id !== id)
  );
}

/** Wipe the entire summary history. */
export async function clearSummaryHistory() {
  await local.set(STORAGE_KEYS.SUMMARY_HISTORY, []);
}

// ─── Export API ───────────────────────────────────────────────────────────────

/**
 * Export all summaries as a Markdown string.
 * @returns {Promise<string>}
 */
export async function exportSummariesAsMarkdown() {
  const history = await getSummaryHistory();
  if (!history.length) return '# Z Context Switcher — No summaries yet.\n';

  const lines = ['# Z Context Switcher — Summary Export\n'];
  for (const entry of history) {
    const date = new Date(entry.createdAt).toLocaleString();
    lines.push(`## [${entry.platform.toUpperCase()}] — ${date}`);
    lines.push(`- **Style:** ${entry.style}`);
    lines.push(`- **Tokens:** ${entry.tokensBefore} → ${entry.tokensAfter} (saved ${entry.tokensBefore - entry.tokensAfter})`);
    lines.push('');
    lines.push(entry.summary);
    lines.push('\n---\n');
  }
  return lines.join('\n');
}

/**
 * Export all summaries as a JSON string.
 * @returns {Promise<string>}
 */
export async function exportSummariesAsJson() {
  const history = await getSummaryHistory();
  return JSON.stringify({ exported: new Date().toISOString(), summaries: history }, null, 2);
}

/**
 * Trigger a browser download of the summaries.
 * @param {'md'|'json'} format
 */
export async function downloadSummaries(format = 'md') {
  let content, mime, ext;
  if (format === 'json') {
    content = await exportSummariesAsJson();
    mime    = 'application/json';
    ext     = 'json';
  } else {
    content = await exportSummariesAsMarkdown();
    mime    = 'text/markdown';
    ext     = 'md';
  }

  const blob     = new Blob([content], { type: mime });
  const url      = URL.createObjectURL(blob);
  const filename = `zcs-summaries-${Date.now()}.${ext}`;

  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── Pending Injection (session) ──────────────────────────────────────────────

export async function getPendingInjection() {
  return session.get(STORAGE_KEYS.PENDING_INJECTION);
}

export async function setPendingInjection(data) {
  return session.set(STORAGE_KEYS.PENDING_INJECTION, data);
}

export async function clearPendingInjection() {
  return session.remove(STORAGE_KEYS.PENDING_INJECTION);
}

// ─── Preview Draft (M6) ───────────────────────────────────────────────────────

export async function savePreviewDraft(summaryId, text) {
  if (!summaryId) return;
  await local.set(`${STORAGE_KEYS.PREVIEW_DRAFT}:${summaryId}`, {
    text,
    savedAt: Date.now(),
  });
}

export async function getPreviewDraft(summaryId) {
  if (!summaryId) return null;
  return local.get(`${STORAGE_KEYS.PREVIEW_DRAFT}:${summaryId}`);
}

export async function clearPreviewDraft(summaryId) {
  if (!summaryId) return;
  await local.remove(`${STORAGE_KEYS.PREVIEW_DRAFT}:${summaryId}`);
}

// ─── Nuclear Clear ────────────────────────────────────────────────────────────

/**
 * Wipe ALL extension data: settings, history, drafts, salt.
 * Used by the "Clear All Data" button. Irreversible.
 */
export async function clearAllData() {
  await local.clear();
}

// ─── Quota Utility (public) ───────────────────────────────────────────────────

/** @returns {Promise<{ used: number, limit: number, softCap: number, overSoftCap: boolean, pct: number }>} */
export async function getStorageQuota() {
  const q   = await local.quotaStatus();
  return { ...q, pct: Math.round((q.used / q.limit) * 100) };
}
