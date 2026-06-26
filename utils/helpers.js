/**
 * Z Context Switcher — Shared Helpers
 */

import { CHARS_PER_TOKEN, PLATFORM_URL_PATTERNS, PLATFORMS } from './constants.js';

/**
 * Estimate token count from a string.
 * Approximation: 1 token ≈ 4 characters.
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text = '') {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Detect the current AI platform from a URL string.
 * @param {string} url
 * @returns {string} platform key from PLATFORMS
 */
export function detectPlatformFromUrl(url = '') {
  for (const [platform, pattern] of Object.entries(PLATFORM_URL_PATTERNS)) {
    if (pattern.test(url)) return platform;
  }
  return PLATFORMS.UNKNOWN;
}

/**
 * Format a token count as a human-readable string.
 * @param {number} count
 * @returns {string} e.g. "12.4K"
 */
export function formatTokenCount(count) {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000)     return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}

/**
 * Clamp a number between min and max.
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Sleep for a given number of milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Truncate a string to maxLength, appending "..." if truncated.
 * @param {string} str
 * @param {number} maxLength
 * @returns {string}
 */
export function truncate(str, maxLength = 100) {
  if (!str || str.length <= maxLength) return str;
  return str.slice(0, maxLength - 3) + '...';
}

/**
 * Format a Date or timestamp as a readable string.
 * @param {number|Date} timestamp
 * @returns {string}
 */
export function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Safely parse JSON — returns null on failure instead of throwing.
 * @param {string} str
 * @returns {any|null}
 */
export function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

/**
 * Generate a simple unique ID (not crypto-grade, just for local use).
 * @returns {string}
 */
export function generateId() {
  return `zcs_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Debounce a function — collapses rapid repeated calls into one,
 * firing only after `wait` ms of silence since the last call.
 * @param {Function} fn
 * @param {number} wait
 * @returns {Function}
 */
export function debounce(fn, wait = 500) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}
