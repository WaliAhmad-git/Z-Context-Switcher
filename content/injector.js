/**
 * Z Context Switcher — Auto Inject Engine (M7)
 *
 * Takes a (possibly user-edited) summary string and reliably types it into
 * the target platform's chat input field, then leaves it there for the user
 * to review and hit send themselves (we never auto-submit — that's a
 * deliberate safety choice, not an oversight).
 *
 * Why this is harder than `el.value = text`:
 *   - Claude / Gemini use `[contenteditable]` divs, not <textarea>. Setting
 *     `.textContent` doesn't trigger the platform's React state — you need
 *     `document.execCommand('insertText', …)` (still supported in Chromium
 *     for contenteditable) or a synthetic InputEvent.
 *   - ChatGPT's <textarea> is React-controlled. Setting `.value` directly is
 *     silently ignored by React because it bypasses the tracked native
 *     setter. You have to call the *prototype's* setter, then dispatch a
 *     real 'input' event so React's change handler fires.
 *   - The input field can take a moment to mount after navigation, and a
 *     single attempt can land in a half-mounted DOM — hence retries.
 *
 * Usage:
 *   import { Injector } from './injector.js';
 *   const injector = new Injector(platformId);
 *   const result = await injector.inject(summaryText);
 *   // result: { success, attempts, error? }
 */

import { getPlatformConfig }                         from './platforms/index.js';
import { INJECTION_HEADER, INJECT_MAX_RETRIES, INJECT_RETRY_DELAY_MS } from '../utils/constants.js';

export class Injector {
  /**
   * @param {string} platformId - PLATFORMS constant value
   */
  constructor(platformId) {
    this.platformId = platformId;
    this.config     = getPlatformConfig(platformId);
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Inject the summary into the platform's input field.
   * Prepends the standard restoration header. Retries on failure.
   *
   * @param {string} summaryText
   * @param {{ maxRetries?: number, retryDelayMs?: number }} [opts]
   * @returns {Promise<{ success: boolean, attempts: number, error?: string }>}
   */
  async inject(summaryText, opts = {}) {
    const maxRetries  = opts.maxRetries  ?? INJECT_MAX_RETRIES;
    const retryDelayMs = opts.retryDelayMs ?? INJECT_RETRY_DELAY_MS;
    const fullText    = `${INJECTION_HEADER}${summaryText ?? ''}`;

    let lastError = 'Unknown error';

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const field = await this._waitForField(5000);
        if (!field) {
          lastError = 'Input field not found in DOM';
        } else {
          const ok = this._writeToField(field, fullText);
          if (ok) {
            console.log(`[ZCS Injector] Injection succeeded on attempt ${attempt}`);
            return { success: true, attempts: attempt };
          }
          lastError = 'Write to field did not stick (verification failed)';
        }
      } catch (err) {
        lastError = err.message;
      }

      console.warn(`[ZCS Injector] Attempt ${attempt}/${maxRetries} failed: ${lastError}`);
      if (attempt < maxRetries) await _sleep(retryDelayMs);
    }

    return { success: false, attempts: maxRetries, error: lastError };
  }

  // ── Field discovery ─────────────────────────────────────────────────────────

  /**
   * Poll for the platform's input field, since it may not be mounted yet
   * (fresh tab navigation, client-side routing, etc).
   *
   * @param {number} timeoutMs
   * @returns {Promise<Element|null>}
   */
  _waitForField(timeoutMs) {
    const selector = this.config?.inputSelector ?? 'textarea, [contenteditable="true"]';
    const interval = 250;
    let elapsed     = 0;

    return new Promise((resolve) => {
      const tick = () => {
        const el = document.querySelector(selector);
        if (el && _isVisible(el)) return resolve(el);

        elapsed += interval;
        if (elapsed >= timeoutMs) return resolve(null);
        setTimeout(tick, interval);
      };
      tick();
    });
  }

  // ── Writing strategies ──────────────────────────────────────────────────────

  /**
   * Write text into a field, picking the correct strategy for its type,
   * then verify the write actually landed.
   *
   * @param {Element} field
   * @param {string} text
   * @returns {boolean} true if verified
   */
  _writeToField(field, text) {
    field.focus();

    const isContentEditable = field.isContentEditable
      || field.getAttribute('contenteditable') === 'true';

    if (isContentEditable) {
      this._writeContentEditable(field, text);
    } else {
      this._writeNativeInput(field, text);
    }

    return this._verifyWrite(field, text);
  }

  /**
   * contenteditable divs (Claude, Gemini's Quill-based editor).
   * execCommand is deprecated but still functions for this exact case in
   * Chromium and is the only reliable way to make these editors' internal
   * state (and the platform's own change listeners) update correctly.
   */
  _writeContentEditable(field, text) {
    // Clear existing content first
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);

    const inserted = document.execCommand('insertText', false, text);

    if (!inserted) {
      // Fallback: build text nodes with <br> for newlines and dispatch a
      // synthetic input event so any listening framework picks it up.
      field.textContent = '';
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        field.appendChild(document.createTextNode(line));
        if (i < lines.length - 1) field.appendChild(document.createElement('br'));
      });
      field.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
    }

    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * Native <textarea> / <input>, which may be React-controlled (ChatGPT,
   * Perplexity). Bypass the React-shadowed `value` property by calling the
   * prototype's native setter directly, then fire 'input' so React's
   * onChange (and any internal state) updates.
   */
  _writeNativeInput(field, text) {
    const proto = field.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;

    const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;

    if (nativeSetter) {
      nativeSetter.call(field, text);
    } else {
      field.value = text;
    }

    field.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * Confirm the field actually contains (most of) what we wrote. Some
   * platforms trim trailing whitespace or normalize line breaks, so we
   * compare a length-tolerant substring rather than strict equality.
   *
   * @param {Element} field
   * @param {string} text
   * @returns {boolean}
   */
  _verifyWrite(field, text) {
    const current = (field.isContentEditable ? field.innerText : field.value) ?? '';
    const expectedSnippet = text.slice(0, 40).trim();
    return current.length > 0 && current.includes(expectedSnippet.slice(0, 20));
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function _isVisible(el) {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
