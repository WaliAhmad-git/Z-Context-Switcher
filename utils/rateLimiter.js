/**
 * Z Context Switcher — API Rate Limiter (M10)
 *
 * Token bucket rate limiter for Gemini API calls.
 * Gemini Flash free tier: 15 requests/minute, 1M tokens/minute.
 *
 * Used by the Summarizer when in online mode to avoid 429 errors
 * and surface friendly error messages instead of silent failures.
 *
 * Usage:
 *   const limiter = new RateLimiter();
 *   const ok = await limiter.tryAcquire();
 *   if (!ok) throw new Error('Rate limit reached — try again in a moment.');
 */

const REQUESTS_PER_MINUTE = 14;        // 14 to give a 1-request safety margin
const WINDOW_MS            = 60_000;   // 1 minute sliding window

export class RateLimiter {
  constructor() {
    /** @type {number[]} timestamps of recent requests */
    this._timestamps = [];
  }

  /**
   * Check if a new request can be made right now.
   * Prunes expired timestamps, then checks against the limit.
   *
   * @returns {boolean}
   */
  canAcquire() {
    this._prune();
    return this._timestamps.length < REQUESTS_PER_MINUTE;
  }

  /**
   * Mark a request as made (record timestamp).
   * Call this right before firing the API request.
   */
  record() {
    this._timestamps.push(Date.now());
  }

  /**
   * Combined check + record. Returns false if the limit is hit.
   *
   * @returns {boolean}
   */
  tryAcquire() {
    if (!this.canAcquire()) return false;
    this.record();
    return true;
  }

  /**
   * How many ms until the oldest request expires and a slot frees up.
   * Returns 0 if a slot is already available.
   *
   * @returns {number}
   */
  msUntilNextSlot() {
    this._prune();
    if (this._timestamps.length < REQUESTS_PER_MINUTE) return 0;
    const oldest = this._timestamps[0];
    return Math.max(0, WINDOW_MS - (Date.now() - oldest));
  }

  /**
   * Format the wait time as a human-readable string, e.g. "in 8s".
   * @returns {string}
   */
  formattedWait() {
    const ms = this.msUntilNextSlot();
    if (ms === 0) return 'now';
    return `in ${Math.ceil(ms / 1000)}s`;
  }

  /** Remove timestamps older than the window. */
  _prune() {
    const cutoff = Date.now() - WINDOW_MS;
    this._timestamps = this._timestamps.filter(t => t > cutoff);
  }
}

/** Singleton shared across the Summarizer so chunked calls share the limiter */
export const sharedGeminiLimiter = new RateLimiter();
