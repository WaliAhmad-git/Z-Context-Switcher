/**
 * Z Context Switcher — Warning System (M5)
 *
 * Monitors token usage in real time via MutationObserver and injects a
 * floating warning banner into the page DOM when the user approaches the
 * context limit. No polling — the observer fires only when the conversation
 * DOM actually changes, keeping CPU overhead negligible.
 *
 * Warning levels:
 *   ≥ threshold% (default 75%) — WARNING banner, dismissable
 *   ≥ 90%                      — CRITICAL banner, non-dismissable
 *   = 100%                     — FULL banner, non-dismissable, auto-triggers summarize
 *
 * Responsibilities of this module:
 *   - Mount / unmount the banner DOM node
 *   - Re-render the banner when level changes (warn → critical → full)
 *   - Persist dismissed state for the session so re-navigation doesn't re-show
 *   - Fire MESSAGES.TOKEN_USAGE_UPDATED to the service worker on every change
 *   - Fire MESSAGES.WARNING_DISMISSED to the service worker when user dismisses
 *   - Emit a 'zcs:summarize-requested' CustomEvent when [Summarize Now] is clicked
 *     (content-main.js forwards this to the popup / service worker)
 *
 * Usage (called from content-main.js after platform is detected):
 *   import { WarningSystem } from './warning.js';
 *   const ws = new WarningSystem(platform, platformConfig);
 *   ws.start();   // attach MutationObserver
 *   ws.stop();    // detach observer (cleanup)
 */

import { TokenCounter }                         from '../utils/tokenCounter.js';
import { MESSAGES, WARNING_THRESHOLDS }         from '../utils/constants.js';

// ─── DOM IDs — unique prefixes prevent clashes with host page ─────────────────

const BANNER_ID       = 'zcs-warning-banner';
const PROGRESS_BAR_ID = 'zcs-warning-progress';
const LABEL_ID        = 'zcs-warning-label';
const MSG_ID          = 'zcs-warning-msg';
const BTN_ROW_ID      = 'zcs-warning-btns';

// How long to debounce DOM mutations before re-counting tokens (ms)
const DEBOUNCE_MS = 800;

// Session storage key for dismissed state
const SESSION_KEY = 'zcs_warning_dismissed_pct';

// ─────────────────────────────────────────────────────────────────────────────

export class WarningSystem {
  /**
   * @param {string} platformId        - PLATFORMS constant value
   * @param {object} platformConfig    - Config from getPlatformConfig()
   *   Must contain `conversationSelector` — CSS selector for the
   *   scrollable conversation container / message list root.
   */
  constructor(platformId, platformConfig) {
    this.platformId     = platformId;
    this.config         = platformConfig;

    /** @type {TokenCounter} */
    this.counter        = new TokenCounter(platformId);

    /** @type {MutationObserver|null} */
    this._observer      = null;

    /** @type {ReturnType<setTimeout>|null} */
    this._debounceTimer = null;

    /** Current warning level: null | 'warn' | 'critical' | 'full' */
    this._level         = null;

    /** True once user has dismissed the warning banner this session */
    this._dismissed     = false;

    /** Last token usage snapshot */
    this._lastUsage     = null;
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  /**
   * Attach the MutationObserver to the conversation container and run an
   * initial token count so the banner appears immediately if already near limit.
   */
  start() {
    this._restoreDismissedState();

    const root = this._findObservationRoot();
    if (!root) {
      console.warn('[ZCS Warning] Could not find conversation root — retrying in 3s');
      setTimeout(() => this.start(), 3000);
      return;
    }

    this._observer = new MutationObserver(() => this._scheduleRecount());
    this._observer.observe(root, {
      childList: true,
      subtree:   true,
      // characterData: true would fire on every keystroke; we don't need that
    });

    // Run immediately on mount so we catch already-long conversations
    this._recount();

    console.log(`[ZCS Warning] Observer attached on ${this.platformId}`);
  }

  /**
   * Detach the MutationObserver and remove the banner from the DOM.
   */
  stop() {
    this._observer?.disconnect();
    this._observer = null;
    clearTimeout(this._debounceTimer);
    this._removeBanner();
    console.log('[ZCS Warning] Observer detached');
  }

  // ── Private — Observer & Recount ─────────────────────────────────────────────

  /**
   * Find the DOM node to observe.
   * Tries the platform-specific conversation selector first, then falls back
   * to document.body so we never silently fail to observe.
   *
   * @returns {Element}
   */
  _findObservationRoot() {
    const sel = this.config?.conversationSelector;
    if (sel) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    // Fallback: observe <main> or <body>
    return document.querySelector('main') ?? document.body;
  }

  /**
   * Schedule a recount after DEBOUNCE_MS of silence.
   * Rapid DOM mutations (streaming responses) collapse into one count.
   */
  _scheduleRecount() {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => this._recount(), DEBOUNCE_MS);
  }

  /**
   * Extract current messages, count tokens, update banner.
   * This is the hot path — called every time the conversation changes.
   */
  async _recount() {
    try {
      // Ask content-main's extractor via a local CustomEvent so we don't need
      // to duplicate extraction logic here. content-main listens for this event
      // and resolves the promise with extraction results.
      const messages = await _requestExtraction();
      if (!messages) return;

      this.counter.loadMessages(messages);
      const usage = this.counter.getUsage();
      this._lastUsage = usage;

      // Tell the service worker about the updated usage (popup reads this)
      chrome.runtime.sendMessage({
        type:    MESSAGES.TOKEN_USAGE_UPDATED,
        payload: usage,
      }).catch(() => {}); // silently ignore if service worker is not ready

      this._evaluateAndRender(usage);

    } catch (err) {
      console.warn('[ZCS Warning] Recount error:', err.message);
    }
  }

  // ── Private — Level Logic ────────────────────────────────────────────────────

  /**
   * Decide which warning level applies and update the UI accordingly.
   *
   * @param {import('../utils/tokenCounter.js').TokenUsage} usage
   */
  _evaluateAndRender(usage) {
    const pct       = usage.percentage;
    const settings  = this._getCachedSettings();
    const threshold = settings?.warningThreshold ?? WARNING_THRESHOLDS.DEFAULT;

    let newLevel = null;

    if (pct >= WARNING_THRESHOLDS.FULL)     newLevel = 'full';
    else if (pct >= WARNING_THRESHOLDS.CRITICAL) newLevel = 'critical';
    else if (pct >= threshold)              newLevel = 'warn';

    // If the user dismissed the warning banner and level hasn't escalated, don't re-show.
    // Level escalation (warn → critical, critical → full) always overrides dismissal.
    if (this._dismissed && newLevel === 'warn') {
      this._removeBanner();
      return;
    }

    if (newLevel === null) {
      // Below threshold — remove banner if present
      if (this._level !== null) this._removeBanner();
      this._level = null;
      return;
    }

    // Re-render if level changed or banner is missing (e.g. page navigation removed it)
    if (newLevel !== this._level || !document.getElementById(BANNER_ID)) {
      this._level = newLevel;
      this._renderBanner(usage, newLevel);

      // Auto-trigger summarization at 100% — user is already out of context
      if (newLevel === 'full') {
        this._emitSummarizeRequest('auto');
      }
    } else {
      // Same level — just update the progress numbers without a full re-render
      this._updateProgressBar(usage);
    }
  }

  // ── Private — Banner DOM ────────────────────────────────────────────────────

  /**
   * Inject (or replace) the warning banner into the page.
   *
   * @param {import('../utils/tokenCounter.js').TokenUsage} usage
   * @param {'warn'|'critical'|'full'} level
   */
  _renderBanner(usage, level) {
    this._removeBanner(); // always start clean

    const banner = document.createElement('div');
    banner.id        = BANNER_ID;
    banner.className = `zcs-root zcs-warning-banner zcs-warning--${level}`;
    banner.setAttribute('role', 'alert');
    banner.setAttribute('aria-live', 'assertive');

    banner.innerHTML = _buildBannerHTML(usage, level);

    // Inject at the very top of <body> so it's always visible regardless of
    // which platform's layout we're sitting inside.
    document.body.prepend(banner);

    // Wire up buttons after the element is in the DOM
    this._bindBannerEvents(banner, level);
  }

  /**
   * Update only the progress bar and percentage label in-place.
   * Avoids a full re-render (which would cause a flicker) for same-level updates.
   *
   * @param {import('../utils/tokenCounter.js').TokenUsage} usage
   */
  _updateProgressBar(usage) {
    const bar   = document.getElementById(PROGRESS_BAR_ID);
    const label = document.getElementById(LABEL_ID);
    const msg   = document.getElementById(MSG_ID);

    if (bar)   bar.style.width = `${usage.percentage}%`;
    if (label) label.textContent = `${usage.percentage}%`;
    if (msg)   msg.textContent  = _buildSubtext(usage, this._level);
  }

  /**
   * Remove the banner from the DOM if it exists.
   */
  _removeBanner() {
    document.getElementById(BANNER_ID)?.remove();
  }

  /**
   * Attach click handlers to the banner's action buttons.
   *
   * @param {HTMLElement} banner
   * @param {'warn'|'critical'|'full'} level
   */
  _bindBannerEvents(banner, level) {
    // [Summarize Now] — always present
    banner.querySelector('.zcs-btn-summarize')?.addEventListener('click', () => {
      this._emitSummarizeRequest('manual');
    });

    // [Dismiss] — only present at 'warn' level
    banner.querySelector('.zcs-btn-dismiss')?.addEventListener('click', () => {
      this._dismiss();
    });
  }

  // ── Private — Actions ────────────────────────────────────────────────────────

  /**
   * Mark the banner as dismissed for this session.
   * Persists via sessionStorage so tab navigations don't re-show it.
   */
  _dismiss() {
    this._dismissed = true;
    this._persistDismissedState();
    this._removeBanner();
    this._level = null;

    chrome.runtime.sendMessage({
      type:    MESSAGES.WARNING_DISMISSED,
      payload: { percentage: this._lastUsage?.percentage ?? 0 },
    }).catch(() => {});
  }

  /**
   * Emit a CustomEvent that content-main.js picks up and forwards to the
   * service worker / popup as a SUMMARIZE_REQUEST.
   *
   * @param {'manual'|'auto'} trigger
   */
  _emitSummarizeRequest(trigger) {
    window.dispatchEvent(
      new CustomEvent('zcs:summarize-requested', {
        detail: { trigger, platform: this.platformId },
      })
    );
  }

  // ── Private — Session Persistence ───────────────────────────────────────────

  _persistDismissedState() {
    try {
      chrome.storage.session.set({
        [SESSION_KEY]: this._lastUsage?.percentage ?? 0,
      });
    } catch (_) {}
  }

  _restoreDismissedState() {
    try {
      chrome.storage.session.get(SESSION_KEY, (result) => {
        const pct = result?.[SESSION_KEY];
        // Only restore dismissed state if usage was at warn level (< critical) when dismissed.
        // If user dismissed at 80% and we're now at 91%, show the critical banner again.
        if (pct !== undefined && pct < WARNING_THRESHOLDS.CRITICAL) {
          this._dismissed = true;
        }
      });
    } catch (_) {}
  }

  /**
   * Cached settings accessor — reads from storage once and caches.
   * Full settings are loaded asynchronously in content-main; this is a
   * synchronous fallback using whatever was last stored.
   *
   * @returns {{ warningThreshold: number }|null}
   */
  _getCachedSettings() {
    // We use a module-level cache populated by content-main.js
    return _settingsCache;
  }
}

// ─── Module-level settings cache (populated by content-main.js) ───────────────

/** @type {{ warningThreshold: number }|null} */
let _settingsCache = null;

/**
 * Called by content-main.js when settings are loaded from storage.
 * Allows the warning system to use up-to-date threshold values without
 * having to make async storage calls on every recount.
 *
 * @param {{ warningThreshold: number }} settings
 */
export function updateWarningSettings(settings) {
  _settingsCache = settings;
}

// ─── Extraction bridge ────────────────────────────────────────────────────────

/**
 * Request message extraction from the ConversationExtractor that lives in
 * content-main.js. Uses a one-shot CustomEvent + Promise so warning.js
 * doesn't need to import extractor.js directly (avoiding duplicate class
 * instantiation and keeping the module dependency graph clean).
 *
 * content-main.js must listen for 'zcs:extract-request' and respond with
 * a 'zcs:extract-response' CustomEvent on window.
 *
 * @returns {Promise<import('../content/platforms/types.js').ConversationMessage[]|null>}
 */
function _requestExtraction() {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 5000);

    window.addEventListener('zcs:extract-response', (e) => {
      clearTimeout(timeout);
      resolve(e.detail?.messages ?? null);
    }, { once: true });

    window.dispatchEvent(new CustomEvent('zcs:extract-request'));
  });
}

// ─── HTML builder ─────────────────────────────────────────────────────────────

/**
 * Build the inner HTML string for the banner.
 * Keeps all HTML in JS (no separate template file) so the content script
 * remains a single loadable module with no additional fetches.
 *
 * @param {import('../utils/tokenCounter.js').TokenUsage} usage
 * @param {'warn'|'critical'|'full'} level
 * @returns {string}
 */
function _buildBannerHTML(usage, level) {
  const icon    = level === 'full' ? '⛔' : level === 'critical' ? '🔴' : '⚠️';
  const title   = level === 'full'
    ? 'CONTEXT LIMIT REACHED'
    : level === 'critical'
    ? 'CRITICAL — Context Almost Full'
    : 'WARNING — Context Window Filling Up';
  const subtext = _buildSubtext(usage, level);

  // Dismiss button only shown at warn level
  const dismissBtn = level === 'warn'
    ? `<button class="zcs-btn zcs-btn-dismiss" aria-label="Dismiss warning">Dismiss</button>`
    : '';

  return `
    <div class="zcs-warning-inner">
      <div class="zcs-warning-left">
        <span class="zcs-warning-icon" aria-hidden="true">${icon}</span>
        <div class="zcs-warning-text">
          <span class="zcs-warning-title">${title}</span>
          <span class="zcs-warning-subtext" id="${MSG_ID}">${subtext}</span>
        </div>
      </div>

      <div class="zcs-warning-center">
        <div class="zcs-progress-track" role="progressbar"
             aria-valuenow="${usage.percentage}" aria-valuemin="0" aria-valuemax="100"
             aria-label="Context window usage">
          <div class="zcs-progress-fill" id="${PROGRESS_BAR_ID}"
               style="width: ${usage.percentage}%"></div>
        </div>
        <span class="zcs-warning-pct" id="${LABEL_ID}">${usage.percentage}%</span>
      </div>

      <div class="zcs-warning-right" id="${BTN_ROW_ID}">
        <button class="zcs-btn zcs-btn-summarize" aria-label="Summarize conversation now">
          Summarize Now
        </button>
        ${dismissBtn}
      </div>
    </div>
  `.trim();
}

/**
 * Build the descriptive subtext line shown below the title.
 *
 * @param {import('../utils/tokenCounter.js').TokenUsage} usage
 * @param {'warn'|'critical'|'full'} level
 * @returns {string}
 */
function _buildSubtext(usage, level) {
  const used      = _fmt(usage.used);
  const limit     = _fmt(usage.limit);
  const remaining = _fmt(usage.remaining);

  if (level === 'full') {
    return `${used} / ${limit} tokens used — summarize and start a new session to continue.`;
  }
  if (level === 'critical') {
    return `${used} / ${limit} tokens used — only ~${remaining} remaining. Summarize before context is lost.`;
  }
  return `${used} / ${limit} tokens used — ${remaining} remaining. Consider summarizing soon.`;
}

/**
 * Format a token count to "12.4K" or "1.2M" style.
 * @param {number} n
 * @returns {string}
 */
function _fmt(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000)     return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}
