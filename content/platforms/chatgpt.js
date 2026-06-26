/**
 * Z Context Switcher — ChatGPT Platform Config
 * DOM selectors and extraction logic for chat.openai.com / chatgpt.com
 *
 * ChatGPT uses data-message-author-role attributes on article elements,
 * making role detection reliable even across UI redesigns.
 */

/** @type {import('./types.js').PlatformConfig} */
export const chatgptConfig = {
  id: 'chatgpt',

  // ── Selectors ──────────────────────────────────────────────────────────────

  /**
   * Each message is an <article> with data-message-author-role.
   * This is the most stable selector — OpenAI has kept it consistent
   * through multiple redesigns.
   */
  turnSelector: 'article[data-message-author-role]',

  userTurnSelector: 'article[data-message-author-role="user"]',
  assistantTurnSelector: 'article[data-message-author-role="assistant"]',

  /**
   * Prose content is inside .markdown for assistant turns.
   * User turns typically have a plain div.
   */
  messageBodySelector: '.markdown, .whitespace-pre-wrap',

  codeBlockSelector: 'pre code, code',

  /** The main textarea for message input */
  inputSelector: '#prompt-textarea',

  // ── Role detection ─────────────────────────────────────────────────────────

  /**
   * @param {Element} el
   * @returns {'user'|'assistant'}
   */
  getRoleFromElement(el) {
    const role = el.getAttribute('data-message-author-role');
    if (role === 'user')      return 'user';
    if (role === 'assistant') return 'assistant';

    // Fallback for tool / system messages — treat as assistant
    return 'assistant';
  },

  // ── Scroll / lazy load ─────────────────────────────────────────────────────

  /**
   * Very long ChatGPT conversations virtualize the message list.
   * Messages outside the viewport may not be in the DOM.
   */
  hasLazyLoading: true,
  scrollContainerSelector: '[class*="conversation"]',
};
