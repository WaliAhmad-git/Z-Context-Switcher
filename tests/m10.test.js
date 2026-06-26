/**
 * Z Context Switcher — M10 Integration Tests
 *
 * Tests platform detection, DOM fingerprinting, edge case classification,
 * and selector resilience across all supported platforms.
 *
 * Run with: npx jest tests/m10.test.js
 * (requires @jest-environment jsdom in jest config)
 */

// ─── Imports ──────────────────────────────────────────────────────────────────

import { detectPlatform, detectPlatformFromUrl } from '../utils/platformDetector.js';
import { classifyConversation, edgeCasePrefix }  from '../utils/edgeCases.js';
import { PLATFORMS }                              from '../utils/constants.js';
import { getPlatformConfig }                      from '../content/platforms/index.js';

// ─── URL Detection Tests ──────────────────────────────────────────────────────

describe('detectPlatformFromUrl', () => {
  const cases = [
    ['https://claude.ai/chat/abc123',                    PLATFORMS.CLAUDE],
    ['https://claude.ai/new',                            PLATFORMS.CLAUDE],
    ['https://chat.openai.com/c/xyz',                    PLATFORMS.CHATGPT],
    ['https://chatgpt.com/c/xyz',                        PLATFORMS.CHATGPT],
    ['https://gemini.google.com/app',                    PLATFORMS.GEMINI],
    ['https://www.perplexity.ai/search/something',       PLATFORMS.PERPLEXITY],
    ['https://example.com',                              PLATFORMS.UNKNOWN],
    ['',                                                 PLATFORMS.UNKNOWN],
    ['https://notanaiplatform.io',                       PLATFORMS.UNKNOWN],
  ];

  test.each(cases)('"%s" → %s', (url, expected) => {
    expect(detectPlatformFromUrl(url)).toBe(expected);
  });
});

// ─── DOM Fingerprint Detection ────────────────────────────────────────────────

describe('detectPlatform DOM fingerprinting', () => {
  function injectDOM(html) {
    document.body.innerHTML = html;
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('detects Claude via DOM when URL is unknown', () => {
    // URL won't match anything
    injectDOM('<div data-testid="human-turn-0"><p>Hello</p></div>');
    const result = detectPlatform('https://example.com');
    expect(result.id).toBe(PLATFORMS.CLAUDE);
    expect(result.method).toBe('dom-fingerprint');
  });

  test('detects ChatGPT via article[data-message-author-role]', () => {
    injectDOM('<article data-message-author-role="user">msg</article>');
    const result = detectPlatform('https://unknown.com');
    expect(result.id).toBe(PLATFORMS.CHATGPT);
  });

  test('detects Gemini via model-response custom element', () => {
    injectDOM('<model-response><div class="response-content">answer</div></model-response>');
    const result = detectPlatform('https://unknown.com');
    expect(result.id).toBe(PLATFORMS.GEMINI);
  });

  test('detects Perplexity via data-testid="answer"', () => {
    injectDOM('<div data-testid="answer"><div class="prose">answer text</div></div>');
    const result = detectPlatform('https://unknown.com');
    expect(result.id).toBe(PLATFORMS.PERPLEXITY);
  });

  test('returns UNKNOWN when DOM has no matching fingerprints', () => {
    injectDOM('<div class="nothing-special">hello</div>');
    const result = detectPlatform('https://example.com');
    expect(result.id).toBe(PLATFORMS.UNKNOWN);
    expect(result.confidence).toBe('none');
  });

  test('URL detection takes precedence over DOM fingerprint', () => {
    // Inject Gemini DOM but use Claude URL — URL should win
    injectDOM('<model-response>foo</model-response>');
    const result = detectPlatform('https://claude.ai/chat');
    expect(result.id).toBe(PLATFORMS.CLAUDE);
    expect(result.method).toBe('url');
  });
});

// ─── Platform Config Selectors ────────────────────────────────────────────────

describe('Platform config completeness', () => {
  const platforms = [PLATFORMS.CLAUDE, PLATFORMS.CHATGPT, PLATFORMS.GEMINI, PLATFORMS.PERPLEXITY];

  test.each(platforms)('%s config has all required fields', (platform) => {
    const config = getPlatformConfig(platform);
    expect(config).toBeTruthy();
    expect(config.id).toBe(platform);
    expect(config.turnSelector).toBeTruthy();
    expect(config.userTurnSelector).toBeTruthy();
    expect(config.assistantTurnSelector).toBeTruthy();
    expect(config.messageBodySelector).toBeTruthy();
    expect(config.codeBlockSelector).toBeTruthy();
    expect(config.inputSelector).toBeTruthy();
    expect(typeof config.getRoleFromElement).toBe('function');
    expect(typeof config.hasLazyLoading).toBe('boolean');
  });
});

describe('Platform getRoleFromElement', () => {
  // Claude
  test('Claude: human-turn element returns user', () => {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'human-turn-0');
    expect(getPlatformConfig(PLATFORMS.CLAUDE).getRoleFromElement(el)).toBe('user');
  });

  test('Claude: ai-turn element returns assistant', () => {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'ai-turn-0');
    expect(getPlatformConfig(PLATFORMS.CLAUDE).getRoleFromElement(el)).toBe('assistant');
  });

  // ChatGPT
  test('ChatGPT: article[data-message-author-role="user"] returns user', () => {
    const el = document.createElement('article');
    el.setAttribute('data-message-author-role', 'user');
    expect(getPlatformConfig(PLATFORMS.CHATGPT).getRoleFromElement(el)).toBe('user');
  });

  test('ChatGPT: article[data-message-author-role="tool"] returns assistant (fallback)', () => {
    const el = document.createElement('article');
    el.setAttribute('data-message-author-role', 'tool');
    expect(getPlatformConfig(PLATFORMS.CHATGPT).getRoleFromElement(el)).toBe('assistant');
  });

  // Gemini
  test('Gemini: user-query tag returns user', () => {
    const el = document.createElement('user-query');
    expect(getPlatformConfig(PLATFORMS.GEMINI).getRoleFromElement(el)).toBe('user');
  });

  test('Gemini: model-response tag returns assistant', () => {
    const el = document.createElement('model-response');
    expect(getPlatformConfig(PLATFORMS.GEMINI).getRoleFromElement(el)).toBe('assistant');
  });

  // Perplexity
  test('Perplexity: data-testid="user-query-bubble" returns user', () => {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'user-query-bubble');
    expect(getPlatformConfig(PLATFORMS.PERPLEXITY).getRoleFromElement(el)).toBe('user');
  });

  test('Perplexity: data-testid="answer" returns assistant', () => {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'answer');
    expect(getPlatformConfig(PLATFORMS.PERPLEXITY).getRoleFromElement(el)).toBe('assistant');
  });
});

// ─── Edge Case Classification ─────────────────────────────────────────────────

describe('classifyConversation', () => {
  const msg = (role, content, hasCode = false) => ({ role, content, hasCode });

  // ── Empty ──────────────────────────────────────────────────────────────────
  test('empty array → isEmpty = true', () => {
    const result = classifyConversation([]);
    expect(result.isEmpty).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  test('null → isEmpty = true', () => {
    const result = classifyConversation(null);
    expect(result.isEmpty).toBe(true);
  });

  // ── Media-only ─────────────────────────────────────────────────────────────
  test('media-only: all messages are tiny stubs', () => {
    const messages = [
      msg('user', '[image]'),
      msg('assistant', 'ok'),
    ];
    const result = classifyConversation(messages);
    expect(result.mediaOnly).toBe(true);
  });

  test('normal text messages do not trigger mediaOnly', () => {
    const messages = [
      msg('user', 'Can you help me refactor this function?'),
      msg('assistant', 'Sure, here is how I would approach it.'),
    ];
    const result = classifyConversation(messages);
    expect(result.mediaOnly).toBe(false);
  });

  // ── Too short ──────────────────────────────────────────────────────────────
  test('3 messages → tooShort = true', () => {
    const messages = [
      msg('user', 'Hello there how are you doing'),
      msg('assistant', 'I am doing well and ready to help'),
      msg('user', 'Great, can you tell me about the weather today'),
    ];
    const result = classifyConversation(messages);
    expect(result.tooShort).toBe(true);
  });

  test('5 messages → tooShort = false', () => {
    const messages = Array.from({ length: 5 }, (_, i) =>
      msg(i % 2 === 0 ? 'user' : 'assistant', 'Some substantive message content here')
    );
    const result = classifyConversation(messages);
    expect(result.tooShort).toBe(false);
  });

  // ── Code-heavy ─────────────────────────────────────────────────────────────
  test('code-heavy when 40% of messages have code', () => {
    const messages = [
      msg('user', 'Write me a function', false),
      msg('assistant', '```python\ndef hello():\n  pass\n```', true),
      msg('user', 'Now make it async', false),
      msg('assistant', '```python\nasync def hello():\n  pass\n```', true),
      msg('user', 'Thanks!', false),
    ];
    const result = classifyConversation(messages);
    expect(result.codeHeavy).toBe(true);
  });

  test('not code-heavy with only 1 code message out of 10', () => {
    const messages = [
      ...Array.from({ length: 9 }, () => msg('user', 'A normal text message with enough chars to count')),
      msg('assistant', '```js\nconsole.log("hi");\n```', true),
    ];
    const result = classifyConversation(messages);
    expect(result.codeHeavy).toBe(false);
  });

  // ── Multilingual ───────────────────────────────────────────────────────────
  test('detects Arabic script as multilingual', () => {
    const text = 'مرحبا كيف حالك يا صديقي هذا نص طويل باللغة العربية لاختبار الكشف';
    const messages = [
      msg('user', text),
      msg('assistant', 'Hello, I can see you are writing in Arabic.'),
    ];
    const result = classifyConversation(messages);
    expect(result.multilingual).toBe(true);
    expect(result.languages).toContain('ar');
  });

  test('English-only text is not multilingual', () => {
    const messages = [
      msg('user', 'What is the capital of France?'),
      msg('assistant', 'The capital of France is Paris.'),
    ];
    const result = classifyConversation(messages);
    expect(result.multilingual).toBe(false);
    expect(result.languages).toEqual(['en']);
  });

  // ── edgeCasePrefix ─────────────────────────────────────────────────────────
  test('edgeCasePrefix returns empty string when no warnings', () => {
    const clean = { warnings: [], multilingual: false, languages: [] };
    expect(edgeCasePrefix(clean)).toBe('');
  });

  test('edgeCasePrefix formats warnings as markdown blockquote', () => {
    const edge = classifyConversation([]);
    const prefix = edgeCasePrefix(edge);
    expect(prefix).toContain('> **⚠ Z Context Switcher');
    expect(prefix).toContain('> -');
  });
});

// ─── Platform Lazy Load Flags ─────────────────────────────────────────────────

describe('Platform lazy loading configuration', () => {
  test('Claude does not have lazy loading', () => {
    expect(getPlatformConfig(PLATFORMS.CLAUDE).hasLazyLoading).toBe(false);
  });

  test('ChatGPT has lazy loading with a scroll container selector', () => {
    const config = getPlatformConfig(PLATFORMS.CHATGPT);
    expect(config.hasLazyLoading).toBe(true);
    expect(config.scrollContainerSelector).toBeTruthy();
  });

  test('Gemini does not have lazy loading', () => {
    expect(getPlatformConfig(PLATFORMS.GEMINI).hasLazyLoading).toBe(false);
  });

  test('Perplexity does not have lazy loading', () => {
    expect(getPlatformConfig(PLATFORMS.PERPLEXITY).hasLazyLoading).toBe(false);
  });
});
