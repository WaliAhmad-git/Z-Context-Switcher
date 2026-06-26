/**
 * Z Context Switcher — Token Counter (M3)
 *
 * Offline token estimation — no external API calls, no network.
 *
 * Strategy:
 *   Base estimate  : chars / 4  (the industry-standard rough approximation)
 *   Refinements    :
 *     - Code blocks are tokenized more densely (~3 chars/token) because
 *       identifiers, operators, and punctuation each tend to be their own token.
 *     - CJK / Arabic / Devanagari characters count as 1–2 tokens each
 *       (they're multi-byte in UTF-8 and most tokenizers give them individual tokens).
 *     - Markdown punctuation (**, __, ##, ```) adds a small overhead since
 *       the formatting characters are separate tokens.
 *     - Whitespace runs are cheap — collapsed to near zero.
 *
 * The resulting estimate is intentionally conservative (slightly over-counts)
 * so warnings fire before the user actually hits the limit.
 *
 * Public API:
 *   const counter = new TokenCounter(platform);
 *   counter.addMessage(message);           // add one ConversationMessage
 *   counter.loadMessages(messages);        // bulk-load an array
 *   counter.getUsage();                    // → TokenUsage object
 *   counter.reset();                       // clear all messages
 *   TokenCounter.estimateText(str);        // static — estimate any string
 */

import { TOKEN_LIMITS, PLATFORMS, CHARS_PER_TOKEN } from '../utils/constants.js';

// ─── Tuning constants ─────────────────────────────────────────────────────────

/** Code content tokenizes denser than prose */
const CODE_CHARS_PER_TOKEN = 3;

/** CJK / Arabic / Indic scripts: each char ≈ 1.5 tokens on average */
const CJK_TOKEN_MULTIPLIER = 1.5;

/** Markdown syntax overhead factor — mild upward correction */
const MARKDOWN_OVERHEAD = 1.05;

/** System-prompt overhead to reserve at the top of every context window.
 *  Platforms inject hidden system instructions that consume tokens we can't see.
 *  Conservative reserve: 2 000 tokens. */
const SYSTEM_PROMPT_RESERVE = 2_000;

// Unicode ranges for scripts that tokenize as individual tokens
const CJK_REGEX    = /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;
const ARABIC_REGEX = /[\u0600-\u06ff\u0750-\u077f]/g;
const INDIC_REGEX  = /[\u0900-\u097f\u0980-\u09ff]/g;

// ─────────────────────────────────────────────────────────────────────────────

export class TokenCounter {
  /**
   * @param {string} platformId - One of the PLATFORMS constant values
   */
  constructor(platformId = PLATFORMS.UNKNOWN) {
    this.platformId = platformId;
    this.limit      = TOKEN_LIMITS[platformId] ?? TOKEN_LIMITS[PLATFORMS.UNKNOWN];

    /** @type {Array<{ role: string, tokens: number, index: number }>} */
    this._messageCounts = [];
  }

  // ── Public API ─────────────────────────────────────────────────────────────

  /**
   * Add a single ConversationMessage and compute its token count.
   *
   * @param {import('../content/platforms/types.js').ConversationMessage} message
   * @returns {number} Token count for this message
   */
  addMessage(message) {
    const tokens = TokenCounter.estimateMessage(message);
    this._messageCounts.push({ role: message.role, tokens, index: message.index });
    return tokens;
  }

  /**
   * Bulk-load an array of messages, replacing any existing state.
   *
   * @param {import('../content/platforms/types.js').ConversationMessage[]} messages
   * @returns {TokenUsage}
   */
  loadMessages(messages) {
    this.reset();
    messages.forEach(m => this.addMessage(m));
    return this.getUsage();
  }

  /**
   * Get the current token usage snapshot.
   *
   * @returns {TokenUsage}
   */
  getUsage() {
    const messageTokens = this._messageCounts.reduce((sum, m) => sum + m.tokens, 0);
    const used          = messageTokens + SYSTEM_PROMPT_RESERVE;
    const effectiveUsed = Math.min(used, this.limit); // never exceed 100%
    const percentage    = Math.round((effectiveUsed / this.limit) * 100);

    return {
      platform:      this.platformId,
      used:          effectiveUsed,
      messageTokens,
      systemReserve: SYSTEM_PROMPT_RESERVE,
      limit:         this.limit,
      remaining:     Math.max(0, this.limit - effectiveUsed),
      percentage,
      messagesCount: this._messageCounts.length,
      perMessage:    this._messageCounts.map(m => ({ ...m })), // defensive copy
    };
  }

  /**
   * Clear all tracked messages.
   */
  reset() {
    this._messageCounts = [];
  }

  // ── Static estimation helpers ──────────────────────────────────────────────

  /**
   * Estimate tokens for a full ConversationMessage.
   * Applies code-block density correction if message.hasCode is true.
   *
   * @param {import('../content/platforms/types.js').ConversationMessage} message
   * @returns {number}
   */
  static estimateMessage(message) {
    const { content = '', hasCode = false } = message;

    if (!content.trim()) return 0;

    if (hasCode) {
      return TokenCounter._estimateWithCode(content);
    }

    return TokenCounter.estimateText(content);
  }

  /**
   * Estimate tokens for an arbitrary string.
   * Used by M4 (summarizer) to size summaries before injection.
   *
   * @param {string} text
   * @returns {number}
   */
  static estimateText(text = '') {
    if (!text) return 0;

    let tokens = 0;

    // 1. Count dense-tokenizing scripts first, then remove them from text
    const cjkMatches    = (text.match(CJK_REGEX)    || []).length;
    const arabicMatches = (text.match(ARABIC_REGEX)  || []).length;
    const indicMatches  = (text.match(INDIC_REGEX)   || []).length;

    const denseChars = cjkMatches + arabicMatches + indicMatches;
    tokens += Math.ceil(denseChars * CJK_TOKEN_MULTIPLIER);

    // Strip those chars so we don't double-count below
    const asciiText = text
      .replace(CJK_REGEX, '')
      .replace(ARABIC_REGEX, '')
      .replace(INDIC_REGEX, '');

    // 2. Base estimate on remaining characters
    const baseTokens = Math.ceil(asciiText.length / CHARS_PER_TOKEN);
    tokens += baseTokens;

    // 3. Apply markdown overhead if text contains formatting
    if (_hasMarkdown(asciiText)) {
      tokens = Math.ceil(tokens * MARKDOWN_OVERHEAD);
    }

    return tokens;
  }

  /**
   * Estimate tokens for content that contains code blocks.
   * Splits prose and code sections and applies different rates.
   *
   * @param {string} text
   * @returns {number}
   */
  static _estimateWithCode(text) {
    const parts  = _splitCodeBlocks(text);
    let   tokens = 0;

    for (const { content: part, isCode } of parts) {
      if (isCode) {
        tokens += Math.ceil(part.length / CODE_CHARS_PER_TOKEN);
      } else {
        tokens += TokenCounter.estimateText(part);
      }
    }

    return tokens;
  }
}

// ─── Utility functions ────────────────────────────────────────────────────────

/**
 * Split a string into prose and code-block segments.
 * Handles ``` fenced blocks produced by extractor.js.
 *
 * @param {string} text
 * @returns {Array<{ content: string, isCode: boolean }>}
 */
function _splitCodeBlocks(text) {
  const parts  = [];
  const regex  = /```[\w]*\n[\s\S]*?```/g;
  let   lastIdx = 0;
  let   match;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      parts.push({ content: text.slice(lastIdx, match.index), isCode: false });
    }
    parts.push({ content: match[0], isCode: true });
    lastIdx = regex.lastIndex;
  }

  if (lastIdx < text.length) {
    parts.push({ content: text.slice(lastIdx), isCode: false });
  }

  return parts;
}

/**
 * Quick check for markdown formatting characters.
 * We don't parse markdown — just detect it's present.
 *
 * @param {string} text
 * @returns {boolean}
 */
function _hasMarkdown(text) {
  return /[*_#`~>|[\]()]/.test(text);
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} TokenUsage
 * @property {string}   platform       - Platform ID
 * @property {number}   used           - Total estimated tokens used (messages + reserve)
 * @property {number}   messageTokens  - Tokens from conversation messages only
 * @property {number}   systemReserve  - Reserved tokens for platform system prompt
 * @property {number}   limit          - Platform context window limit
 * @property {number}   remaining      - Tokens remaining before hitting limit
 * @property {number}   percentage     - Integer 0–100, percentage of context used
 * @property {number}   messagesCount  - Number of messages counted
 * @property {Array<{role:string, tokens:number, index:number}>} perMessage - Per-message breakdown
 */
