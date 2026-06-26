/**
 * Z Context Switcher — Shared Constants
 * Single source of truth for message types, platform IDs, token limits, etc.
 */

// ─── Platforms ────────────────────────────────────────────────────────────────

export const PLATFORMS = {
  CLAUDE:     'claude',
  CHATGPT:    'chatgpt',
  GEMINI:     'gemini',
  PERPLEXITY: 'perplexity',
  UNKNOWN:    'unknown',
};

/** Token context window limits per platform (conservative estimates) */
export const TOKEN_LIMITS = {
  [PLATFORMS.CLAUDE]:     200_000,
  [PLATFORMS.CHATGPT]:    128_000,
  [PLATFORMS.GEMINI]:     1_000_000,
  [PLATFORMS.PERPLEXITY]: 128_000,
  [PLATFORMS.UNKNOWN]:    128_000,
};

/** Platform display names for UI */
export const PLATFORM_LABELS = {
  [PLATFORMS.CLAUDE]:     'Claude',
  [PLATFORMS.CHATGPT]:    'ChatGPT',
  [PLATFORMS.GEMINI]:     'Gemini',
  [PLATFORMS.PERPLEXITY]: 'Perplexity',
  [PLATFORMS.UNKNOWN]:    'Unknown Platform',
};

/** URL patterns used for platform detection */
export const PLATFORM_URL_PATTERNS = {
  [PLATFORMS.CLAUDE]:     /claude\.ai/,
  [PLATFORMS.CHATGPT]:    /(chat\.openai\.com|chatgpt\.com)/,
  [PLATFORMS.GEMINI]:     /gemini\.google\.com/,
  // M10: also match www.perplexity.ai and labs.perplexity.ai
  [PLATFORMS.PERPLEXITY]: /(\.|^)perplexity\.ai/,
};

// ─── Message Types ────────────────────────────────────────────────────────────

export const MESSAGES = {
  // Content → Background
  PLATFORM_DETECTED:    'PLATFORM_DETECTED',
  TOKEN_USAGE_UPDATED:  'TOKEN_USAGE_UPDATED',
  WARNING_DISMISSED:    'WARNING_DISMISSED',

  // Popup → Background
  GET_TAB_STATE:        'GET_TAB_STATE',
  GET_TOKEN_USAGE:      'GET_TOKEN_USAGE',
  SUMMARIZE_REQUEST:    'SUMMARIZE_REQUEST',
  INJECT_REQUEST:       'INJECT_REQUEST',

  // Background → Content
  DO_EXTRACT:           'DO_EXTRACT',
  DO_INJECT:            'DO_INJECT',
  SHOW_PREVIEW:         'SHOW_PREVIEW',
};

// ─── Warning Thresholds ───────────────────────────────────────────────────────

export const WARNING_THRESHOLDS = {
  DEFAULT:  75,   // % — first warning, dismissable
  CRITICAL: 90,   // % — critical warning, non-dismissable
  FULL:     100,  // % — context limit hit
};

// ─── Summary Styles ───────────────────────────────────────────────────────────

export const SUMMARY_STYLES = {
  BRIEF:     'brief',
  DETAILED:  'detailed',
  TECHNICAL: 'technical',
};

// ─── Storage Keys ─────────────────────────────────────────────────────────────

export const STORAGE_KEYS = {
  SETTINGS:          'settings',
  SUMMARY_HISTORY:   'summaryHistory',
  PENDING_INJECTION: 'pendingInjection',   // session storage
  PREVIEW_DRAFT:     'previewDraft',       // local storage, suffixed with :<summaryId>
  SUMMARIZATION_MODE: 'summarizationMode',
  EXPORT_FORMAT:      'exportFormat',
};

// ─── Injection Header ─────────────────────────────────────────────────────────

export const INJECTION_HEADER =
  '[Context Restored — Session continued from previous conversation]\n\n';

// ─── Misc ─────────────────────────────────────────────────────────────────────

/** Rough token estimation: chars / 4 */
export const CHARS_PER_TOKEN = 4;

/** Max summaries to keep in history */
export const MAX_HISTORY_ENTRIES = 20;

/** Max retry attempts for injection */
export const INJECT_MAX_RETRIES = 3;

/** Delay between injection retries (ms) */
export const INJECT_RETRY_DELAY_MS = 1500;
