/**
 * Z Context Switcher — Perplexity Platform Config
 * DOM selectors for perplexity.ai
 *
 * Perplexity structures conversations as alternating question/answer blocks.
 * The user query sits in a [data-testid="user-query-bubble"] element,
 * and the answer in [data-testid="answer"].
 */

/** @type {import('./types.js').PlatformConfig} */
export const perplexityConfig = {
  id: 'perplexity',

  // ── Selectors ──────────────────────────────────────────────────────────────

  turnSelector: '[data-testid="user-query-bubble"], [data-testid="answer"]',

  userTurnSelector: '[data-testid="user-query-bubble"]',
  assistantTurnSelector: '[data-testid="answer"]',

  /**
   * Perplexity wraps answer text in .prose (Tailwind Typography).
   * User queries are plain text nodes within the bubble.
   */
  messageBodySelector: '.prose, .whitespace-pre-line',

  codeBlockSelector: 'pre code, code',

  inputSelector: 'textarea[placeholder]',

  // ── Role detection ─────────────────────────────────────────────────────────

  /**
   * @param {Element} el
   * @returns {'user'|'assistant'}
   */
  getRoleFromElement(el) {
    const testId = el.getAttribute('data-testid') || '';
    if (testId === 'user-query-bubble') return 'user';
    if (testId === 'answer')            return 'assistant';
    return 'assistant';
  },

  // ── Scroll / lazy load ─────────────────────────────────────────────────────

  hasLazyLoading: false,
  scrollContainerSelector: null,
};
