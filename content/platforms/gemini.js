/**
 * Z Context Switcher — Gemini Platform Config
 * DOM selectors for gemini.google.com
 *
 * Gemini's DOM uses Angular-style custom elements (message-content,
 * user-query, model-response). These are more stable than class names.
 */

/** @type {import('./types.js').PlatformConfig} */
export const geminiConfig = {
  id: 'gemini',

  // ── Selectors ──────────────────────────────────────────────────────────────

  /**
   * Gemini wraps each exchange in a <conversation-turn> custom element.
   * Both user and model turns live inside it.
   */
  turnSelector: 'user-query, model-response',

  userTurnSelector: 'user-query',
  assistantTurnSelector: 'model-response',

  /**
   * Text content lives inside .query-text for user turns,
   * and .response-content / .markdown for model turns.
   */
  messageBodySelector: '.query-text, .response-content, .markdown',

  codeBlockSelector: 'pre code, code',

  /** Gemini uses a contenteditable rich input */
  inputSelector: '.ql-editor[contenteditable="true"], [contenteditable="true"]',

  // ── Role detection ─────────────────────────────────────────────────────────

  /**
   * @param {Element} el
   * @returns {'user'|'assistant'}
   */
  getRoleFromElement(el) {
    const tag = el.tagName?.toLowerCase();
    if (tag === 'user-query')    return 'user';
    if (tag === 'model-response') return 'assistant';

    // Fallback: check for user-query inside
    if (el.querySelector('user-query')) return 'user';
    return 'assistant';
  },

  // ── Scroll / lazy load ─────────────────────────────────────────────────────

  /**
   * Gemini loads all messages in the current conversation eagerly.
   */
  hasLazyLoading: false,
  scrollContainerSelector: null,
};
