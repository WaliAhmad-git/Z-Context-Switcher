/**
 * Z Context Switcher — Claude Platform Config
 * DOM selectors and extraction logic for claude.ai
 *
 * Tested against: claude.ai/chat/* (Sonnet / Opus / Haiku)
 * Claude uses a custom React renderer — messages live inside
 * [data-testid^="human-turn"] / [data-testid^="ai-turn"] wrappers.
 */

/** @type {import('./types.js').PlatformConfig} */
export const claudeConfig = {
  id: 'claude',

  // ── Selectors ──────────────────────────────────────────────────────────────

  /**
   * Each conversation turn (user + assistant alternating).
   * data-testid is more resilient than class names which change on deploy.
   * Fallback: the role-specific selectors below.
   */
  turnSelector: '[data-testid^="human-turn"], [data-testid^="ai-turn"]',

  /** Explicit selectors for role detection when iterating all turns */
  userTurnSelector: '[data-testid^="human-turn"]',
  assistantTurnSelector: '[data-testid^="ai-turn"]',

  /**
   * The prose container inside each turn.
   * Claude wraps body text in .font-claude-message on user side,
   * and uses .prose on the assistant side.
   */
  messageBodySelector: '.font-claude-message, .prose',

  /** Code blocks — preserve verbatim */
  codeBlockSelector: 'pre code, code',

  /** Input field — used by M7 injector */
  inputSelector: '[contenteditable="true"][data-placeholder]',

  // ── Role detection ─────────────────────────────────────────────────────────

  /**
   * Given a turn element, return 'user' or 'assistant'.
   * @param {Element} el
   * @returns {'user'|'assistant'}
   */
  getRoleFromElement(el) {
    const testId = el.getAttribute('data-testid') || '';
    if (testId.startsWith('human-turn')) return 'user';
    if (testId.startsWith('ai-turn'))    return 'assistant';

    // Fallback: look for inner role indicator
    if (el.querySelector('[data-testid="user-message"]')) return 'user';
    return 'assistant';
  },

  // ── Scroll / lazy load ─────────────────────────────────────────────────────

  /**
   * Claude loads all messages in the current session eagerly.
   * No infinite scroll pagination — return false.
   */
  hasLazyLoading: false,
  scrollContainerSelector: null,
};
