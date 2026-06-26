/**
 * Z Context Switcher — Platform Detector (M10)
 *
 * Centralized platform detection with version-resilient fallbacks.
 * Replaces and expands the simple URL-based detection in helpers.js
 * by adding DOM-fingerprint detection as a secondary strategy.
 *
 * detectPlatform()  → { id, confidence, selectors }
 * detectPlatformFromUrl()  (re-exported for backward compat)
 */

import { PLATFORMS, PLATFORM_URL_PATTERNS } from './constants.js';

// ─── Fingerprint Definitions ──────────────────────────────────────────────────

/**
 * DOM fingerprints for each platform.
 * Used when URL detection is ambiguous (e.g. embedded iframes, proxies).
 * Each fingerprint has a selector that must match AND an optional
 * attribute/value pair to confirm identity.
 *
 * @type {Record<string, Array<{ selector: string, attr?: string, value?: RegExp|string }>>}
 */
const DOM_FINGERPRINTS = {
  [PLATFORMS.CLAUDE]: [
    // Primary: Claude's custom human/ai turn attributes
    { selector: '[data-testid^="human-turn"]' },
    { selector: '[data-testid^="ai-turn"]' },
    // Secondary: Claude's input element
    { selector: '[data-placeholder][contenteditable="true"]' },
  ],
  [PLATFORMS.CHATGPT]: [
    // Primary: article with role attribute — very stable
    { selector: 'article[data-message-author-role]' },
    // Secondary: the prompt textarea ID hasn't changed in years
    { selector: '#prompt-textarea' },
  ],
  [PLATFORMS.GEMINI]: [
    // Primary: Angular custom elements
    { selector: 'model-response' },
    { selector: 'user-query' },
    // Secondary: Gemini's Quill editor
    { selector: '.ql-editor[contenteditable="true"]' },
  ],
  [PLATFORMS.PERPLEXITY]: [
    // Primary: testid attributes on answer blocks
    { selector: '[data-testid="answer"]' },
    { selector: '[data-testid="user-query-bubble"]' },
  ],
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Detect the current platform using URL first, then DOM fingerprinting as
 * a fallback. Returns a result object with a confidence level so callers
 * can decide how to handle uncertain matches.
 *
 * @param {string} [url]  - Defaults to window.location.href
 * @returns {{ id: string, confidence: 'high'|'medium'|'low'|'none', method: string }}
 */
export function detectPlatform(url = window?.location?.href ?? '') {
  // ── Strategy 1: URL pattern (fast, high confidence) ──────────────────────
  for (const [platform, pattern] of Object.entries(PLATFORM_URL_PATTERNS)) {
    if (pattern.test(url)) {
      return { id: platform, confidence: 'high', method: 'url' };
    }
  }

  // ── Strategy 2: DOM fingerprinting (slower, medium confidence) ────────────
  if (typeof document !== 'undefined') {
    const scores = _scoreDomFingerprints();
    const best   = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];

    if (best && best[1] > 0) {
      const confidence = best[1] >= 2 ? 'medium' : 'low';
      console.warn(`[ZCS Detector] URL detection failed; DOM fingerprint matched "${best[0]}" (score ${best[1]})`);
      return { id: best[0], confidence, method: 'dom-fingerprint' };
    }
  }

  return { id: PLATFORMS.UNKNOWN, confidence: 'none', method: 'none' };
}

/**
 * Simple URL-only detection — kept for backward compatibility with helpers.js.
 * @param {string} url
 * @returns {string}
 */
export function detectPlatformFromUrl(url = '') {
  return detectPlatform(url).id;
}

// ─── Private ──────────────────────────────────────────────────────────────────

/**
 * Score each platform's DOM fingerprints against the current document.
 * Returns a map of { platformId → matchCount }.
 *
 * @returns {Record<string, number>}
 */
function _scoreDomFingerprints() {
  const scores = {};

  for (const [platform, fingerprints] of Object.entries(DOM_FINGERPRINTS)) {
    scores[platform] = fingerprints.reduce((count, fp) => {
      const el = document.querySelector(fp.selector);
      if (!el) return count;

      // Optional attribute check for additional specificity
      if (fp.attr && fp.value) {
        const attrVal = el.getAttribute(fp.attr) ?? '';
        const matches  = fp.value instanceof RegExp
          ? fp.value.test(attrVal)
          : attrVal === fp.value;
        return count + (matches ? 1 : 0);
      }

      return count + 1;
    }, 0);
  }

  return scores;
}
