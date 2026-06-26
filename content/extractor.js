/**
 * Z Context Switcher — Conversation Extractor (M2)
 *
 * Extracts conversation history from the current AI platform page.
 * Returns a normalized array of { role, content, index, timestamp, hasCode }
 * objects regardless of which platform is active.
 *
 * Usage (from content-main.js):
 *   import { ConversationExtractor } from './extractor.js';
 *   const extractor = new ConversationExtractor(platform);
 *   const result = await extractor.extract();
 */

import { getPlatformConfig } from './platforms/index.js';
import { PLATFORMS }         from '../utils/constants.js';

// Max time to wait for lazy-loaded messages to appear (ms)
const LAZY_LOAD_TIMEOUT_MS = 8_000;

// How long to wait after scroll before checking for new messages (ms)
const SCROLL_SETTLE_MS = 600;

// ─────────────────────────────────────────────────────────────────────────────

export class ConversationExtractor {
  /**
   * @param {string} platformId - One of the PLATFORMS constant values
   */
  constructor(platformId) {
    this.platformId = platformId;
    this.config = getPlatformConfig(platformId);

    if (!this.config) {
      console.warn(`[ZCS Extractor] No config for platform: ${platformId}`);
    }
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Extract the full conversation from the current page.
   *
   * @returns {Promise<import('./platforms/types.js').ExtractionResult>}
   */
  async extract() {
    if (!this.config) {
      return this._emptyResult('unsupported platform');
    }

    let wasScrolled = false;

    // For platforms with virtual/lazy-loaded message lists, scroll to top
    // first so all messages are rendered in the DOM before we read them.
    if (this.config.hasLazyLoading) {
      wasScrolled = await this._scrollToLoadAll();
    }

    const turnElements = this._queryTurns();
    const messages     = turnElements.map((el, idx) => this._extractMessage(el, idx));

    // Filter out any empty messages (loading spinners, empty UI slots, etc.)
    const validMessages = messages.filter(m => m.content.trim().length > 0);

    const totalChars = validMessages.reduce((sum, m) => sum + m.content.length, 0);

    return {
      platform:    this.platformId,
      messages:    validMessages,
      totalChars,
      extractedAt: Date.now(),
      meta: {
        messageCount:   validMessages.length,
        userCount:      validMessages.filter(m => m.role === 'user').length,
        assistantCount: validMessages.filter(m => m.role === 'assistant').length,
        wasScrolled,
        isPartial:  false,
        warning:    null,
      },
    };
  }

  // ── DOM Querying ───────────────────────────────────────────────────────────

  /**
   * Query all turn elements from the page using the platform's turnSelector.
   * Returns them in DOM order (top → bottom = oldest → newest).
   *
   * @returns {Element[]}
   */
  _queryTurns() {
    const selector = this.config.turnSelector;
    const elements = Array.from(document.querySelectorAll(selector));

    if (elements.length === 0) {
      console.warn(`[ZCS Extractor] No turns found with selector: "${selector}"`);
    }

    return elements;
  }

  // ── Message Extraction ─────────────────────────────────────────────────────

  /**
   * Extract a single ConversationMessage from a turn element.
   *
   * @param {Element} el
   * @param {number}  index
   * @returns {import('./platforms/types.js').ConversationMessage}
   */
  _extractMessage(el, index) {
    const role      = this.config.getRoleFromElement(el);
    const content   = this._extractText(el);
    const timestamp = this._extractTimestamp(el);
    const hasCode   = this._hasCodeContent(el);

    return { role, content, index, timestamp, hasCode };
  }

  /**
   * Extract clean text from a turn element.
   *
   * Strategy:
   * 1. Try the platform's messageBodySelector first (cleanest output).
   * 2. Fall back to the turn element itself.
   * 3. Normalize whitespace while preserving code block structure.
   *
   * @param {Element} el
   * @returns {string}
   */
  _extractText(el) {
    // Find the body container first
    const bodyEl = el.querySelector(this.config.messageBodySelector) ?? el;

    // Clone so we can manipulate without affecting the live DOM
    const clone = bodyEl.cloneNode(true);

    // Replace <br> tags with newlines before innerText flattens them
    clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));

    // Add newlines around block-level elements so paragraphs don't run together
    const blockTags = ['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote'];
    blockTags.forEach(tag => {
      clone.querySelectorAll(tag).forEach(block => {
        block.prepend('\n');
        block.append('\n');
      });
    });

    // Preserve code blocks verbatim — wrap with triple backticks
    clone.querySelectorAll(this.config.codeBlockSelector).forEach(code => {
      // Determine if it's inline (<code> not inside <pre>) or block (<pre><code>)
      const isBlock = code.closest('pre') !== null;
      if (isBlock) {
        // Get language hint from class (e.g. "language-python")
        const lang = Array.from(code.classList)
          .find(c => c.startsWith('language-'))
          ?.replace('language-', '') ?? '';
        code.prepend(`\n\`\`\`${lang}\n`);
        code.append('\n```\n');
      } else {
        code.prepend('`');
        code.append('`');
      }
    });

    // innerText respects CSS display, giving us semantic whitespace
    const raw = clone.innerText ?? clone.textContent ?? '';

    return this._normalizeWhitespace(raw);
  }

  /**
   * Normalize extracted text:
   * - Collapse runs of 3+ blank lines to 2
   * - Trim leading/trailing whitespace
   * - Preserve intentional single/double newlines within text
   *
   * @param {string} text
   * @returns {string}
   */
  _normalizeWhitespace(text) {
    return text
      .replace(/\r\n/g, '\n')           // normalize CRLF
      .replace(/\r/g, '\n')             // normalize CR
      .replace(/\n{3,}/g, '\n\n')       // collapse excess blank lines
      .replace(/[ \t]+$/gm, '')         // trim trailing spaces on each line
      .trim();
  }

  /**
   * Attempt to extract a timestamp from the turn element.
   * Most platforms don't expose timestamps in the DOM for every message,
   * so this returns null in most cases. M9 may enhance this.
   *
   * @param {Element} el
   * @returns {number|null}
   */
  _extractTimestamp(el) {
    // Look for a <time> element with a datetime attribute
    const timeEl = el.querySelector('time[datetime]');
    if (timeEl) {
      const parsed = Date.parse(timeEl.getAttribute('datetime'));
      if (!isNaN(parsed)) return parsed;
    }

    // Look for data-timestamp attributes (some platforms use these)
    const ts = el.getAttribute('data-timestamp') ?? el.querySelector('[data-timestamp]')?.getAttribute('data-timestamp');
    if (ts) {
      const parsed = Number(ts);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }

    return null;
  }

  /**
   * Check whether a turn element contains any code blocks.
   *
   * @param {Element} el
   * @returns {boolean}
   */
  _hasCodeContent(el) {
    return el.querySelector(this.config.codeBlockSelector) !== null;
  }

  // ── Lazy Load Handling ─────────────────────────────────────────────────────

  /**
   * For platforms with virtual scroll (ChatGPT), scroll to the top of the
   * conversation to force all messages to render in the DOM, then wait for
   * them to stabilize.
   *
   * Returns true if scrolling actually occurred.
   *
   * @returns {Promise<boolean>}
   */
  async _scrollToLoadAll() {
    const containerSelector = this.config.scrollContainerSelector;
    const container = containerSelector
      ? document.querySelector(containerSelector)
      : document.scrollingElement ?? document.documentElement;

    if (!container) return false;

    const initialCount = document.querySelectorAll(this.config.turnSelector).length;
    const startTime    = Date.now();
    let   prevCount    = -1;

    // Scroll to the top and keep scrolling until message count stabilizes
    // (meaning no new messages are being loaded) or we hit the timeout.
    while (Date.now() - startTime < LAZY_LOAD_TIMEOUT_MS) {
      container.scrollTop = 0;

      await _sleep(SCROLL_SETTLE_MS);

      const currentCount = document.querySelectorAll(this.config.turnSelector).length;

      if (currentCount === prevCount) break; // stabilized
      prevCount = currentCount;
    }

    const finalCount = document.querySelectorAll(this.config.turnSelector).length;
    const wasScrolled = finalCount !== initialCount;

    if (wasScrolled) {
      console.log(`[ZCS Extractor] Scroll-loaded ${finalCount - initialCount} additional messages`);
    }

    // After loading all messages, scroll back to the bottom so the user
    // doesn't notice the page jumped.
    container.scrollTop = container.scrollHeight;

    return wasScrolled;
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * Build an empty ExtractionResult for error / unsupported cases.
   *
   * @param {string} warningMessage
   * @returns {import('./platforms/types.js').ExtractionResult}
   */
  _emptyResult(warningMessage) {
    return {
      platform:    this.platformId ?? PLATFORMS.UNKNOWN,
      messages:    [],
      totalChars:  0,
      extractedAt: Date.now(),
      meta: {
        messageCount:   0,
        userCount:      0,
        assistantCount: 0,
        wasScrolled:    false,
        isPartial:      true,
        warning:        warningMessage,
      },
    };
  }
}

// ─── Private helpers ──────────────────────────────────────────────────────────

function _sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
