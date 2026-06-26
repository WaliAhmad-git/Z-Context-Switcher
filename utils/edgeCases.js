/**
 * Z Context Switcher — Edge Case Handler (M10)
 *
 * Inspects a conversation's messages and returns a classification of any
 * edge cases present. Results are used by the extractor, summarizer, and
 * warning system to adjust their behavior gracefully.
 *
 * Usage:
 *   const edge = classifyConversation(messages, platform);
 *   if (edge.isEmpty)   → show "nothing to summarize" notice
 *   if (edge.tooShort)  → skip warning thresholds, still summarize
 *   if (edge.codeHeavy) → use technical summary style
 *   if (edge.multilingual) → note languages in the summary header
 */

// ─── Thresholds ───────────────────────────────────────────────────────────────

/** Minimum message count to treat as a "real" conversation */
const MIN_MESSAGES_FOR_SUMMARY = 4;

/** Ratio of code-containing messages to classify as code-heavy */
const CODE_HEAVY_RATIO = 0.35;

/** Ratio of non-ASCII characters to suspect multilingual content */
const MULTILINGUAL_CHAR_RATIO = 0.08;

/** Minimum chars to treat a message as having substantive text */
const MIN_SUBSTANTIVE_CHARS = 20;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * @typedef {Object} EdgeCaseResult
 * @property {boolean} isEmpty          - No messages at all
 * @property {boolean} tooShort         - Under MIN_MESSAGES_FOR_SUMMARY
 * @property {boolean} mediaOnly        - All messages appear to be file/image stubs
 * @property {boolean} codeHeavy        - Over CODE_HEAVY_RATIO of turns have code
 * @property {boolean} multilingual     - Conversation appears to contain multiple languages
 * @property {string[]} warnings        - Human-readable descriptions of each flag
 * @property {string[]} languages       - ISO 639-1 codes detected (best-effort)
 * @property {number} substantiveCount  - Messages with real text content
 */

/**
 * Classify a conversation's messages for edge cases.
 *
 * @param {Array<{ role: string, content: string, hasCode?: boolean }>} messages
 * @param {string} [platform]
 * @returns {EdgeCaseResult}
 */
export function classifyConversation(messages = [], platform = 'unknown') {
  /** @type {EdgeCaseResult} */
  const result = {
    isEmpty:         false,
    tooShort:        false,
    mediaOnly:       false,
    codeHeavy:       false,
    multilingual:    false,
    warnings:        [],
    languages:       [],
    substantiveCount: 0,
  };

  // ── Empty ─────────────────────────────────────────────────────────────────
  if (!messages || messages.length === 0) {
    result.isEmpty = true;
    result.warnings.push('No messages found — nothing to summarize.');
    return result;
  }

  // ── Media-only ────────────────────────────────────────────────────────────
  // If every message has no meaningful text (just whitespace or very short
  // stubs like "[image]" or "[file]"), the conversation is media-only.
  const substantive = messages.filter(m =>
    (m.content ?? '').trim().length >= MIN_SUBSTANTIVE_CHARS
  );
  result.substantiveCount = substantive.length;

  if (substantive.length === 0) {
    result.mediaOnly = true;
    result.warnings.push(
      'Conversation contains no readable text (images/files only). ' +
      'Summary may be incomplete.'
    );
  }

  // ── Too short ─────────────────────────────────────────────────────────────
  if (messages.length < MIN_MESSAGES_FOR_SUMMARY) {
    result.tooShort = true;
    result.warnings.push(
      `Conversation has only ${messages.length} message(s). ` +
      'Summary will be brief.'
    );
  }

  // ── Code-heavy ────────────────────────────────────────────────────────────
  const codeMessages = messages.filter(m => m.hasCode || _looksLikeCode(m.content));
  const codeRatio    = codeMessages.length / messages.length;

  if (codeRatio >= CODE_HEAVY_RATIO) {
    result.codeHeavy = true;
    result.warnings.push(
      `${Math.round(codeRatio * 100)}% of messages contain code. ` +
      'Technical summary style recommended.'
    );
  }

  // ── Multilingual ──────────────────────────────────────────────────────────
  const allText  = messages.map(m => m.content ?? '').join(' ');
  const detected = _detectLanguages(allText);

  if (detected.length > 1) {
    result.multilingual = true;
    result.languages    = detected;
    result.warnings.push(
      `Multiple languages detected: ${detected.join(', ')}. ` +
      'Context summary includes a language note.'
    );
  } else {
    result.languages = detected;
  }

  return result;
}

/**
 * Format edge case warnings as a markdown prefix for summaries.
 * Injected at the top of the summary when edge cases are found.
 *
 * @param {EdgeCaseResult} edge
 * @returns {string}
 */
export function edgeCasePrefix(edge) {
  if (!edge.warnings.length) return '';

  const lines = ['> **⚠ Z Context Switcher — Notes:**'];
  edge.warnings.forEach(w => lines.push(`> - ${w}`));
  if (edge.multilingual && edge.languages.length) {
    lines.push(`> - Languages in this conversation: ${edge.languages.join(', ')}`);
  }
  lines.push('');
  return lines.join('\n') + '\n';
}

// ─── Private helpers ──────────────────────────────────────────────────────────

/**
 * Heuristic: does this text look like it contains code even without a
 * formal code block? Catches inline snippets that may not be in <pre> tags.
 *
 * @param {string} text
 * @returns {boolean}
 */
function _looksLikeCode(text = '') {
  // Presence of triple backticks (our own extraction adds them)
  if (text.includes('```')) return true;

  // Common code patterns: function/class/const/import keywords at line start
  const codePatterns = [
    /^\s*(function|class|const|let|var|import|export|def|async|await|return)\s/m,
    /^\s*(if|for|while|switch|try|catch)\s*\(/m,
    /[{};]\s*$/m,            // lines ending with braces or semicolons
    /=>\s*{/,                 // arrow functions
    /\w+\.\w+\(.*\)/,        // method calls
  ];
  return codePatterns.some(p => p.test(text));
}

/**
 * Best-effort language detection using Unicode block ranges.
 * Returns an array of detected script/language codes.
 * Not a full NLP solution — just enough for a "multilingual" flag.
 *
 * @param {string} text
 * @returns {string[]}
 */
function _detectLanguages(text = '') {
  const totalChars = text.length;
  if (totalChars < 50) return ['en']; // too short to classify

  const nonAsciiRatio = (text.match(/[^\x00-\x7F]/g) ?? []).length / totalChars;
  if (nonAsciiRatio < MULTILINGUAL_CHAR_RATIO) return ['en'];

  const detected = ['en']; // English is almost always present as a base

  const scriptRanges = [
    { lang: 'ar', pattern: /[\u0600-\u06FF]/ },  // Arabic
    { lang: 'zh', pattern: /[\u4E00-\u9FFF]/ },  // CJK (Chinese/Japanese/Korean)
    { lang: 'ja', pattern: /[\u3040-\u30FF]/ },  // Hiragana / Katakana
    { lang: 'ko', pattern: /[\uAC00-\uD7AF]/ },  // Hangul
    { lang: 'hi', pattern: /[\u0900-\u097F]/ },  // Devanagari (Hindi)
    { lang: 'ru', pattern: /[\u0400-\u04FF]/ },  // Cyrillic (Russian etc.)
    { lang: 'ur', pattern: /[\uFB50-\uFDFF]/ },  // Arabic Presentation Forms (Urdu)
    { lang: 'fa', pattern: /[\u0750-\u077F]/ },  // Arabic Supplement (Persian)
    { lang: 'de', pattern: /[äöüÄÖÜß]/ },         // German-specific chars
    { lang: 'fr', pattern: /[àâçéèêëïîôùûüÿ]/i }, // French-specific chars
    { lang: 'es', pattern: /[áéíóúñ¿¡]/i },        // Spanish-specific chars
  ];

  for (const { lang, pattern } of scriptRanges) {
    if (pattern.test(text) && !detected.includes(lang)) {
      detected.push(lang);
    }
  }

  return detected;
}
