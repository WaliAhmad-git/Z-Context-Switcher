/**
 * Z Context Switcher — Dual Summarization Engine (M4)
 *
 * Two summarization modes:
 *
 *   1. OFFLINE — Purely algorithmic, no network calls.
 *      Uses extractive summarization: scores every sentence by keyword
 *      frequency, structural position, and length, then assembles the
 *      top-scoring sentences into a structured output.
 *      Code blocks and technical terms are always preserved verbatim.
 *
 *   2. ONLINE — Gemini API (gemini-1.5-flash).
 *      Sends the conversation in chunks to Gemini with a structured prompt,
 *      then merges the per-chunk outputs into a single summary.
 *      Automatically falls back to offline if:
 *        - No API key is configured
 *        - The API request fails for any reason
 *        - The response cannot be parsed
 *
 * Public API:
 *   const s = new Summarizer(messages, platform, style);
 *   const result = await s.summarize();           // auto-picks online/offline
 *   const result = await s.summarizeOffline();    // force offline
 *   const result = await s.summarizeOnline(key);  // force online (throws on fail)
 *
 * Result shape:
 *   {
 *     summary: string,          // full summary text ready to inject
 *     mode: 'offline'|'online', // which engine was used
 *     tokensBefore: number,     // estimated tokens in original conversation
 *     tokensAfter: number,      // estimated tokens in summary
 *     compressionRatio: number, // e.g. 0.12 means 12% of original size
 *     keyDecisions: string[],   // bullet list of decisions/conclusions
 *     pendingTasks: string[],   // bullet list of open action items
 *     style: string,            // brief | detailed | technical
 *     platform: string,
 *     createdAt: number,        // Date.now()
 *   }
 */

import { TokenCounter }              from './tokenCounter.js';
import { getSettings }               from './storage.js';
import { generateId, truncate }      from './helpers.js';
import { SUMMARY_STYLES, PLATFORMS } from './constants.js';
// M10: edge case classification
import { classifyConversation, edgeCasePrefix } from './edgeCases.js';
// M10: Gemini rate limiting
import { sharedGeminiLimiter } from './rateLimiter.js';

// ─── Gemini config ─────────────────────────────────────────────────────────────

/** Max tokens to send per Gemini API chunk (stay safely under 30k output limit) */
const GEMINI_CHUNK_TOKEN_LIMIT = 80_000;

/** Gemini model — flash is fast and cheap, enough for summarization */
const GEMINI_MODEL = 'gemini-1.5-flash-latest';

/** Gemini API endpoint */
const GEMINI_ENDPOINT =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

// ─── Offline config ─────────────────────────────────────────────────────────────

/** Number of top sentences to retain in Brief mode */
const BRIEF_SENTENCE_COUNT    = 8;

/** Number of top sentences to retain in Detailed mode */
const DETAILED_SENTENCE_COUNT = 20;

/** Sentence position bonus: sentences near the start/end of a message score higher */
const POSITION_WEIGHT = 1.3;

/** Minimum sentence length (chars) to be considered a candidate */
const MIN_SENTENCE_CHARS = 30;

// ─────────────────────────────────────────────────────────────────────────────

export class Summarizer {
  /**
   * @param {import('../content/platforms/types.js').ConversationMessage[]} messages
   *   The full normalized conversation array from M2 extractor.
   * @param {string} platform
   *   One of the PLATFORMS constant values.
   * @param {string} [style]
   *   One of SUMMARY_STYLES values. Defaults to the user's stored preference.
   */
  constructor(messages, platform, style = null) {
    this.messages = messages ?? [];
    this.platform = platform ?? PLATFORMS.UNKNOWN;
    this._style   = style; // null = read from storage at summarize() time
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Summarize using the best available mode.
   * Tries online first if a Gemini API key exists; falls back to offline.
   *
   * @param {'offline'|'online'|null} [forceMode]
   *   M8: lets the popup's Offline/Gemini toggle actually control which
   *   engine runs, instead of always auto-picking based on key presence.
   *   null (default) preserves the original M4 auto-pick behavior.
   * @returns {Promise<SummaryResult>}
   */
  async summarize(forceMode = null) {
    const settings = await getSettings();
    const style    = this._style ?? settings.summaryStyle ?? SUMMARY_STYLES.DETAILED;
    const hasKey   = !!settings.geminiApiKey?.trim();

    if (forceMode === 'offline') {
      return this.summarizeOffline(style);
    }

    if ((forceMode === 'online' || forceMode === null) && hasKey) {
      try {
        return await this.summarizeOnline(settings.geminiApiKey, style);
      } catch (err) {
        console.warn('[ZCS Summarizer] Online mode failed, falling back to offline:', err.message);
      }
    }

    return this.summarizeOffline(style);
  }

  /**
   * Force offline extractive summarization — no network required.
   *
   * @param {string} [style]
   * @returns {Promise<SummaryResult>}
   */
  async summarizeOffline(style = SUMMARY_STYLES.DETAILED) {
    // M10: classify edge cases first — may override style or return early
    const edge = classifyConversation(this.messages, this.platform);

    if (edge.isEmpty || edge.mediaOnly) {
      return this._emptyResult('offline', style, edge.warnings.join(' '));
    }

    // Code-heavy conversations upgrade to technical style unless caller forced brief
    const effectiveStyle = (edge.codeHeavy && style !== SUMMARY_STYLES.BRIEF)
      ? SUMMARY_STYLES.TECHNICAL
      : style;

    const tokensBefore = this._countTokens(this.messages);
    const structured   = _extractOffline(this.messages, effectiveStyle);
    const summaryText  = edgeCasePrefix(edge) + _buildSummaryText(structured, effectiveStyle);
    const tokensAfter  = TokenCounter.estimateText(summaryText);

    return {
      summary:          summaryText,
      mode:             'offline',
      tokensBefore,
      tokensAfter,
      compressionRatio: tokensAfter / Math.max(tokensBefore, 1),
      keyDecisions:     structured.keyDecisions,
      pendingTasks:     structured.pendingTasks,
      style:            effectiveStyle,
      platform:         this.platform,
      createdAt:        Date.now(),
      // M10 additions
      edgeCases:        edge,
      multilingual:     edge.multilingual,
      detectedLanguages: edge.languages,
    };
  }

  /**
   * Force online summarization via Gemini API.
   * Throws if the API call fails so the caller can decide whether to fall back.
   *
   * @param {string} apiKey  — Gemini API key
   * @param {string} [style]
   * @returns {Promise<SummaryResult>}
   */
  async summarizeOnline(apiKey, style = SUMMARY_STYLES.DETAILED) {
    // M10: respect Gemini rate limits before firing any chunk requests
    if (!sharedGeminiLimiter.canAcquire()) {
      const wait = sharedGeminiLimiter.formattedWait();
      throw new Error(`Gemini API rate limit reached. A slot frees up ${wait}. Try again shortly or switch to offline mode.`);
    }
    if (!apiKey?.trim()) {
      throw new Error('Gemini API key is required for online summarization.');
    }

    if (!this.messages.length) {
      return this._emptyResult('online', style);
    }

    const tokensBefore = this._countTokens(this.messages);

    // Split conversation into chunks the API can handle in one request
    const chunks       = _chunkMessages(this.messages, GEMINI_CHUNK_TOKEN_LIMIT);
    const chunkOutputs = [];

    for (const chunk of chunks) {
      const chunkText = _messagesToText(chunk);
      const prompt    = _buildGeminiPrompt(chunkText, style, chunks.length > 1);
      const raw       = await _callGemini(apiKey, prompt);
      chunkOutputs.push(raw);
    }

    // If we had more than one chunk, do a final merge pass
    let finalText;
    if (chunkOutputs.length === 1) {
      finalText = chunkOutputs[0];
    } else {
      const mergePrompt = _buildMergePrompt(chunkOutputs, style);
      finalText = await _callGemini(apiKey, mergePrompt);
    }

    // Parse the structured fields out of Gemini's response
    const structured = _parseGeminiOutput(finalText, style);
    const summaryText = _buildSummaryText(structured, style);
    const tokensAfter = TokenCounter.estimateText(summaryText);

    return {
      summary:          summaryText,
      mode:             'online',
      tokensBefore,
      tokensAfter,
      compressionRatio: tokensAfter / Math.max(tokensBefore, 1),
      keyDecisions:     structured.keyDecisions,
      pendingTasks:     structured.pendingTasks,
      style,
      platform:         this.platform,
      createdAt:        Date.now(),
    };
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /**
   * Count total tokens across an array of messages.
   * @param {import('../content/platforms/types.js').ConversationMessage[]} msgs
   * @returns {number}
   */
  _countTokens(msgs) {
    return msgs.reduce((sum, m) => sum + TokenCounter.estimateMessage(m), 0);
  }

  /**
   * @param {'offline'|'online'} mode
   * @param {string} style
   * @returns {SummaryResult}
   */
  _emptyResult(mode, style) {
    return {
      summary:          '',
      mode,
      tokensBefore:     0,
      tokensAfter:      0,
      compressionRatio: 0,
      keyDecisions:     [],
      pendingTasks:     [],
      style,
      platform:         this.platform,
      createdAt:        Date.now(),
    };
  }
}

// ─── Offline Engine ─────────────────────────────────────────────────────────────

/**
 * Core extractive summarization algorithm.
 * Returns a structured intermediate object — not yet formatted as a string.
 *
 * Steps:
 *   1. Separate code blocks from prose (code is always preserved verbatim)
 *   2. Build a keyword frequency map across the whole conversation
 *   3. Score every prose sentence by: keyword hits + position bonus + length penalty
 *   4. Collect top-N sentences according to style
 *   5. Detect key decisions and pending tasks via lightweight pattern matching
 *
 * @param {import('../content/platforms/types.js').ConversationMessage[]} messages
 * @param {string} style
 * @returns {StructuredSummary}
 */
function _extractOffline(messages, style) {
  // Step 1 — Separate code blocks from prose in each message
  const parsedMessages = messages.map((m) => {
    const { prose, codeBlocks } = _splitMessageContent(m.content);
    return { ...m, prose, codeBlocks };
  });

  // Step 2 — Build keyword frequency map (prose only, lowercased)
  const keywordFreq = _buildKeywordFrequency(parsedMessages.map((m) => m.prose));

  // Step 3 — Score sentences in each message
  // We process assistant messages more heavily — they contain answers,
  // decisions, and explanations which are more summarization-worthy.
  const scoredSentences = [];

  for (const msg of parsedMessages) {
    const sentences = _splitIntoSentences(msg.prose);
    const roleBonus = msg.role === 'assistant' ? 1.2 : 1.0;
    const msgLen    = sentences.length;

    sentences.forEach((sentence, idx) => {
      if (sentence.length < MIN_SENTENCE_CHARS) return;

      const kwScore  = _scoreByKeywords(sentence, keywordFreq);

      // Position bonus: first and last sentences of a message are more likely
      // to contain topic statements or conclusions
      const isEdge   = idx === 0 || idx === msgLen - 1;
      const posScore = isEdge ? POSITION_WEIGHT : 1.0;

      // Mild length penalty — very long sentences are often verbose padding
      const lenPenalty = sentence.length > 400 ? 0.85 : 1.0;

      scoredSentences.push({
        text:  sentence,
        score: kwScore * posScore * lenPenalty * roleBonus,
        role:  msg.role,
      });
    });
  }

  // Step 4 — Pick top-N sentences
  const targetCount =
    style === SUMMARY_STYLES.BRIEF    ? BRIEF_SENTENCE_COUNT    :
    style === SUMMARY_STYLES.DETAILED ? DETAILED_SENTENCE_COUNT :
    /* technical */                      DETAILED_SENTENCE_COUNT;

  const topSentences = [...scoredSentences]
    .sort((a, b) => b.score - a.score)
    .slice(0, targetCount)
    // Re-sort by original order (stable narrative flow)
    .sort((a, b) => scoredSentences.indexOf(a) - scoredSentences.indexOf(b))
    .map((s) => s.text);

  // Step 5 — Extract special items via pattern matching
  const allProse    = parsedMessages.map((m) => m.prose).join('\n');
  const keyDecisions = _extractPatternMatches(allProse, DECISION_PATTERNS);
  const pendingTasks = _extractPatternMatches(allProse, TASK_PATTERNS);

  // Collect all code blocks across messages (deduped by content hash)
  const allCodeBlocks = [];
  const seen = new Set();
  for (const msg of parsedMessages) {
    for (const block of msg.codeBlocks) {
      const key = block.slice(0, 60); // use first 60 chars as identity
      if (!seen.has(key)) {
        seen.add(key);
        allCodeBlocks.push(block);
      }
    }
  }

  return { topSentences, keyDecisions, pendingTasks, codeBlocks: allCodeBlocks };
}

// Regex patterns to detect decision-type statements
const DECISION_PATTERNS = [
  /\bwe (?:decided|agreed|chose|settled on|will use|are going with)\b.{10,120}/gi,
  /\bthe (?:approach|solution|architecture|design|strategy) (?:is|will be|chosen)\b.{10,120}/gi,
  /\bfinal(?:ly)? (?:decided|agreed|settled|going)\b.{10,120}/gi,
  /\bin conclusion\b.{10,120}/gi,
  /\bthe answer is\b.{10,120}/gi,
];

// Regex patterns to detect pending tasks / action items
const TASK_PATTERNS = [
  /\bneed to\b.{10,100}/gi,
  /\btodo:?\b.{10,100}/gi,
  /\baction item:?\b.{10,100}/gi,
  /\bstill (?:need|have|must|should)\b.{10,100}/gi,
  /\bnext steps?\b.{10,100}/gi,
  /\b(?:will|should|must) (?:implement|fix|add|build|write|test|update|refactor)\b.{10,100}/gi,
];

/**
 * Extract and deduplicate pattern matches from text.
 * Returns at most 5 unique matches, truncated to 120 chars each.
 *
 * @param {string} text
 * @param {RegExp[]} patterns
 * @returns {string[]}
 */
function _extractPatternMatches(text, patterns) {
  const matches = new Set();

  for (const pattern of patterns) {
    let m;
    while ((m = pattern.exec(text)) !== null) {
      const cleaned = m[0].trim().replace(/\s+/g, ' ');
      if (cleaned.length >= 20) {
        matches.add(truncate(cleaned, 120));
      }
      if (matches.size >= 5) break;
    }
    if (matches.size >= 5) break;
  }

  return [...matches];
}

/**
 * Split message content into prose segments and fenced code blocks.
 * Code blocks (```...```) are extracted verbatim; the rest is prose.
 *
 * @param {string} content
 * @returns {{ prose: string, codeBlocks: string[] }}
 */
function _splitMessageContent(content) {
  const codeBlocks = [];
  const prose = content.replace(/```[\w]*\n[\s\S]*?```/g, (match) => {
    codeBlocks.push(match);
    return ' '; // replace with a single space so sentence boundaries survive
  });
  return { prose, codeBlocks };
}

/**
 * Build a keyword → frequency map from an array of prose strings.
 * Stop-words are filtered out; only meaningful terms remain.
 *
 * @param {string[]} proseArray
 * @returns {Map<string, number>}
 */
function _buildKeywordFrequency(proseArray) {
  const freq = new Map();
  const allText = proseArray.join(' ').toLowerCase();
  const words   = allText.match(/\b[a-z][a-z0-9_-]{2,}\b/g) ?? [];

  for (const word of words) {
    if (STOP_WORDS.has(word)) continue;
    freq.set(word, (freq.get(word) ?? 0) + 1);
  }

  return freq;
}

/**
 * Score a sentence by how many high-frequency keywords it contains.
 * Normalized by sentence length to avoid bias toward long sentences.
 *
 * @param {string} sentence
 * @param {Map<string, number>} freq
 * @returns {number}
 */
function _scoreByKeywords(sentence, freq) {
  const words  = sentence.toLowerCase().match(/\b[a-z][a-z0-9_-]{2,}\b/g) ?? [];
  if (!words.length) return 0;

  const totalScore = words.reduce((sum, w) => sum + (freq.get(w) ?? 0), 0);
  return totalScore / words.length; // normalize
}

/**
 * Split prose into individual sentences.
 * Handles abbreviations, decimal numbers, and code-style ellipsis reasonably.
 *
 * @param {string} prose
 * @returns {string[]}
 */
function _splitIntoSentences(prose) {
  // Split on ". ", "! ", "? " but not on "e.g.", "i.e.", decimal numbers
  return prose
    .split(/(?<=[.!?])\s+(?=[A-Z"'])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Common English stop-words — excluded from keyword frequency */
const STOP_WORDS = new Set([
  'the','and','for','are','but','not','you','all','can','had','her','was',
  'one','our','out','day','get','has','him','his','how','its','may','new',
  'now','old','see','two','way','who','boy','did','man','men','put','too',
  'any','use','she','they','this','that','with','from','have','been','were',
  'their','what','when','will','your','more','also','than','then','into',
  'some','just','like','well','even','back','good','here','much','said',
  'each','which','there','about','would','these','other','after','first',
  'those','could','where','being','know','very','such','does','only','both',
  'still','should','before','through','between','since','under','while',
]);

// ─── Online Engine (Gemini) ────────────────────────────────────────────────────

/**
 * Split messages into chunks that fit within the Gemini token limit.
 * Each chunk is an array of ConversationMessages.
 *
 * @param {import('../content/platforms/types.js').ConversationMessage[]} messages
 * @param {number} maxTokensPerChunk
 * @returns {import('../content/platforms/types.js').ConversationMessage[][]}
 */
function _chunkMessages(messages, maxTokensPerChunk) {
  const chunks  = [];
  let current   = [];
  let running   = 0;

  for (const msg of messages) {
    const t = TokenCounter.estimateMessage(msg);

    // If a single message is already over the limit, include it alone
    if (t > maxTokensPerChunk) {
      if (current.length) {
        chunks.push(current);
        current = [];
        running = 0;
      }
      chunks.push([msg]);
      continue;
    }

    if (running + t > maxTokensPerChunk && current.length) {
      chunks.push(current);
      current = [];
      running = 0;
    }

    current.push(msg);
    running += t;
  }

  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * Serialize an array of messages to plain text for Gemini input.
 *
 * @param {import('../content/platforms/types.js').ConversationMessage[]} messages
 * @returns {string}
 */
function _messagesToText(messages) {
  return messages
    .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
    .join('\n\n---\n\n');
}

/**
 * Build the Gemini summarization prompt.
 * Adapts verbosity and focus to the requested style.
 *
 * @param {string} conversationText
 * @param {string} style
 * @param {boolean} isChunk  — true when this is a partial chunk, not the full conversation
 * @returns {string}
 */
function _buildGeminiPrompt(conversationText, style, isChunk = false) {
  const chunkNote = isChunk
    ? 'Note: This is a PARTIAL section of a longer conversation. Summarize it on its own; it will be merged with other sections later.\n\n'
    : '';

  const styleInstruction =
    style === SUMMARY_STYLES.BRIEF
      ? 'Keep the summary very concise — 3 to 5 sentences maximum. Focus only on the final outcome or conclusion.'
      : style === SUMMARY_STYLES.TECHNICAL
      ? 'Focus on all technical details: code decisions, architecture, specific libraries/tools used, exact commands, and implementation choices. Preserve technical accuracy above all else. Include all code-related decisions verbatim.'
      : /* detailed */
        'Provide a balanced summary covering the main topic, key decisions, important context, and any unresolved questions or next steps.';

  return `You are summarizing an AI conversation for context restoration in a new session.

${chunkNote}${styleInstruction}

Return your response in EXACTLY this structure, with these exact section headers:

## TOPIC
(1–2 sentences: what was being discussed and why)

## KEY CONTEXT
(bullet list of the most important background facts, constraints, and decisions)

## KEY DECISIONS
(bullet list of conclusions, choices made, solutions agreed on — or "None" if absent)

## PENDING TASKS
(bullet list of open action items, things still to be done — or "None" if absent)

## TECHNICAL DETAILS
(code snippets, commands, filenames, libraries, version numbers that must be preserved — or "None" if absent)

---

CONVERSATION:
${conversationText}`;
}

/**
 * Build a Gemini prompt to merge multiple chunk summaries into one final summary.
 *
 * @param {string[]} chunkSummaries
 * @param {string} style
 * @returns {string}
 */
function _buildMergePrompt(chunkSummaries, style) {
  const combined = chunkSummaries
    .map((s, i) => `### Chunk ${i + 1}\n${s}`)
    .join('\n\n');

  const styleInstruction =
    style === SUMMARY_STYLES.BRIEF      ? 'Keep the merged result concise — 3 to 5 sentences.' :
    style === SUMMARY_STYLES.TECHNICAL  ? 'Preserve all technical details, code, and exact terminology.' :
    /* detailed */                         'Produce a complete, unified summary of the full conversation.';

  return `You are merging multiple section summaries of a single AI conversation into one unified summary.

${styleInstruction}

Use EXACTLY this structure in your response:

## TOPIC
## KEY CONTEXT
## KEY DECISIONS
## PENDING TASKS
## TECHNICAL DETAILS

---

SECTION SUMMARIES TO MERGE:
${combined}`;
}

/**
 * Call the Gemini API with a prompt and return the response text.
 *
 * @param {string} apiKey
 * @param {string} prompt
 * @returns {Promise<string>}
 * @throws {Error} if the HTTP request fails or Gemini returns an error
 */
async function _callGemini(apiKey, prompt) {
  const url = `${GEMINI_ENDPOINT}?key=${apiKey}`;

  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature:     0.2,   // low temperature → deterministic, factual output
      maxOutputTokens: 2048,
      topP:            0.95,
    },
  };

  const response = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    throw new Error(`Gemini API error ${response.status}: ${errorBody.slice(0, 200)}`);
  }

  const data = await response.json();

  // Extract text from the first candidate's content parts
  const text = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? '')
    .join('') ?? '';

  if (!text.trim()) {
    throw new Error('Gemini returned an empty response.');
  }

  return text;
}

/**
 * Parse the structured sections out of a Gemini API response.
 * Falls back gracefully if a section is missing.
 *
 * @param {string} rawText
 * @param {string} style
 * @returns {StructuredSummary}
 */
function _parseGeminiOutput(rawText, style) {
  /**
   * Extract the text content under a given ## HEADER from the raw response.
   * @param {string} header  e.g. 'TOPIC'
   * @returns {string}
   */
  function extractSection(header) {
    const regex = new RegExp(
      `##\\s+${header}\\s*\\n([\\s\\S]*?)(?=\\n##\\s+[A-Z]|$)`,
      'i'
    );
    return (rawText.match(regex)?.[1] ?? '').trim();
  }

  const topic      = extractSection('TOPIC');
  const keyContext = extractSection('KEY CONTEXT');
  const decisions  = extractSection('KEY DECISIONS');
  const tasks      = extractSection('PENDING TASKS');
  const technical  = extractSection('TECHNICAL DETAILS');

  // Parse bullet lists into string arrays for the result object
  const toList = (text) =>
    text
      .split('\n')
      .map((l) => l.replace(/^[-*•]\s*/, '').trim())
      .filter((l) => l && l.toLowerCase() !== 'none');

  return {
    topic,
    keyContext,
    topSentences:  [topic, keyContext].filter(Boolean),
    keyDecisions:  toList(decisions),
    pendingTasks:  toList(tasks),
    technicalText: technical,
    codeBlocks:    _extractFencedCode(technical),
  };
}

/**
 * Extract any fenced code blocks from text.
 * @param {string} text
 * @returns {string[]}
 */
function _extractFencedCode(text) {
  const blocks = [];
  const regex  = /```[\w]*\n[\s\S]*?```/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    blocks.push(match[0]);
  }
  return blocks;
}

// ─── Output Assembly ─────────────────────────────────────────────────────────

/**
 * Take a StructuredSummary (from either offline or online engine) and render
 * it into the final human-readable summary string that gets injected.
 *
 * @param {StructuredSummary} structured
 * @param {string} style
 * @returns {string}
 */
function _buildSummaryText(structured, style) {
  const lines = [];

  // ── Header ──────────────────────────────────────────────────────────────────
  lines.push('## Conversation Summary\n');

  // ── Topic (from online) or extracted sentences (from offline) ───────────────
  if (structured.topic) {
    lines.push(`**Topic:** ${structured.topic}\n`);
  }

  if (structured.keyContext) {
    lines.push(`**Context:**\n${structured.keyContext}\n`);
  }

  if (!structured.topic && structured.topSentences?.length) {
    lines.push('**Key Points:**');
    structured.topSentences.forEach((s) => lines.push(`- ${s}`));
    lines.push('');
  }

  // ── Decisions ───────────────────────────────────────────────────────────────
  if (structured.keyDecisions?.length) {
    lines.push('**Key Decisions:**');
    structured.keyDecisions.forEach((d) => lines.push(`- ${d}`));
    lines.push('');
  }

  // ── Pending Tasks ────────────────────────────────────────────────────────────
  if (structured.pendingTasks?.length) {
    lines.push('**Pending Tasks:**');
    structured.pendingTasks.forEach((t) => lines.push(`- ${t}`));
    lines.push('');
  }

  // ── Technical Details (non-brief modes only) ─────────────────────────────────
  if (style !== SUMMARY_STYLES.BRIEF) {
    // Online: include the technicalText section if present
    if (structured.technicalText && structured.technicalText.toLowerCase() !== 'none') {
      lines.push(`**Technical Details:**\n${structured.technicalText}\n`);
    }

    // Code blocks from either engine
    if (structured.codeBlocks?.length) {
      lines.push('**Preserved Code:**');
      structured.codeBlocks.forEach((block) => {
        lines.push(block);
        lines.push('');
      });
    }
  }

  return lines.join('\n').trim();
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} SummaryResult
 * @property {string}   summary          - Final summary text, ready for injection
 * @property {'offline'|'online'} mode   - Which engine produced the summary
 * @property {number}   tokensBefore     - Estimated tokens in the original conversation
 * @property {number}   tokensAfter      - Estimated tokens in the summary
 * @property {number}   compressionRatio - tokensAfter / tokensBefore (e.g. 0.12 = 88% reduction)
 * @property {string[]} keyDecisions     - Extracted decisions/conclusions
 * @property {string[]} pendingTasks     - Extracted open action items
 * @property {string}   style            - Summary style used
 * @property {string}   platform         - Platform ID
 * @property {number}   createdAt        - Unix timestamp
 */

/**
 * @typedef {Object} StructuredSummary
 * @property {string}   [topic]          - One-line topic (online only)
 * @property {string}   [keyContext]     - Key context block (online only)
 * @property {string[]} topSentences     - Top-scored prose sentences (offline)
 * @property {string[]} keyDecisions     - Decision bullets
 * @property {string[]} pendingTasks     - Task bullets
 * @property {string}   [technicalText]  - Raw technical section (online only)
 * @property {string[]} codeBlocks       - Fenced code blocks to preserve
 */
