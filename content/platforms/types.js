/**
 * Z Context Switcher — Type Definitions (JSDoc)
 *
 * Central type reference used across M2 and later modules.
 * No runtime code — import with @typedef in JSDoc comments.
 */

/**
 * A single extracted conversation message.
 *
 * @typedef {Object} ConversationMessage
 * @property {'user'|'assistant'} role   - Who sent this message
 * @property {string}             content - Full text content (markdown preserved)
 * @property {number}             index   - Position in the conversation (0-based)
 * @property {number|null}        timestamp - Unix ms timestamp if available, else null
 * @property {boolean}            hasCode   - True if the message contains code blocks
 */

/**
 * The full extraction result returned by ConversationExtractor.extract().
 *
 * @typedef {Object} ExtractionResult
 * @property {string}               platform    - Platform ID (e.g. 'claude')
 * @property {ConversationMessage[]} messages   - All extracted messages in order
 * @property {number}               totalChars  - Sum of content.length across all messages
 * @property {number}               extractedAt - Unix ms timestamp of extraction
 * @property {ExtractionMeta}       meta        - Additional extraction metadata
 */

/**
 * @typedef {Object} ExtractionMeta
 * @property {number}  messageCount   - Total messages extracted
 * @property {number}  userCount      - User messages only
 * @property {number}  assistantCount - Assistant messages only
 * @property {boolean} wasScrolled    - True if the extractor scrolled to load messages
 * @property {boolean} isPartial      - True if extraction may be incomplete
 * @property {string|null} warning    - Human-readable warning if isPartial is true
 */

/**
 * Per-platform extraction configuration.
 *
 * @typedef {Object} PlatformConfig
 * @property {string}   id                     - Platform ID matching PLATFORMS constant
 * @property {string}   turnSelector           - CSS selector for all turn elements
 * @property {string}   userTurnSelector       - CSS selector for user turns only
 * @property {string}   assistantTurnSelector  - CSS selector for assistant turns only
 * @property {string}   messageBodySelector    - CSS selector for the text body inside a turn
 * @property {string}   codeBlockSelector      - CSS selector for code blocks
 * @property {string}   inputSelector          - CSS selector for the chat input field (M7 use)
 * @property {boolean}  hasLazyLoading         - Whether messages may be virtualized / lazy-loaded
 * @property {string|null} scrollContainerSelector - Container to scroll for lazy-load platforms
 * @property {(el: Element) => 'user'|'assistant'} getRoleFromElement - Role detector
 */
