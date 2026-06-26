/**
 * Z Context Switcher — Preview Before Inject (M6)
 *
 * Lets the user review and edit a summary before it gets injected into a
 * new AI session. Mirrors the architecture of warning.js: a single class
 * mounts a CustomEvent listener on `window`, then injects/removes its own
 * DOM node directly into the host page.
 *
 * Responsibilities of this module:
 *   - Listen for the 'zcs:preview' CustomEvent (dispatched by content-main.js
 *     either right after a summarize completes, or when the popup asks the
 *     background to SHOW_PREVIEW an existing history entry)
 *   - Render summary text, token stats, compression ratio, and a kept/dropped
 *     diff view
 *   - Toggle between read-only and editable (textarea) views
 *   - Auto-save edits to chrome.storage.local, debounced, keyed by summary id
 *   - Restore an unsaved draft if one exists when the modal reopens
 *   - [Regenerate] — re-requests a fresh summary via the existing
 *     'zcs:summarize-requested' bridge (content-main.js handles the round trip
 *     and re-dispatches 'zcs:preview' with the new result)
 *   - [Inject Now] — dispatches 'zcs:inject-requested' with the (possibly
 *     edited) summary text; content-main.js forwards it to the background
 *
 * Usage (called from content-main.js after platform is detected):
 *   import { PreviewModal } from './preview.js';
 *   const pm = new PreviewModal();
 *   pm.mount();   // attach the 'zcs:preview' listener
 *   pm.unmount(); // detach + remove DOM (cleanup)
 */

import { formatTokenCount, formatTimestamp, debounce } from '../utils/helpers.js';
import { PLATFORM_LABELS }                              from '../utils/constants.js';
import { savePreviewDraft, getPreviewDraft, clearPreviewDraft } from '../utils/storage.js';

// ─── DOM IDs — unique prefixes prevent clashes with host page ─────────────────

const OVERLAY_ID    = 'zcs-preview-overlay';
const READONLY_ID    = 'zcs-preview-readonly';
const TEXTAREA_ID    = 'zcs-preview-textarea';
const DRAFT_BADGE_ID = 'zcs-draft-badge';
const EDIT_BTN_ID    = 'zcs-btn-edit';
const REGEN_BTN_ID   = 'zcs-btn-regenerate';
const INJECT_BTN_ID  = 'zcs-btn-inject';
const CANCEL_BTN_ID  = 'zcs-btn-cancel';
const CLOSE_BTN_ID   = 'zcs-preview-close';
const STATUS_ID       = 'zcs-preview-status';

// Debounce delay for auto-saving edits (ms)
const DRAFT_SAVE_DEBOUNCE_MS = 600;

// ─────────────────────────────────────────────────────────────────────────────

export class PreviewModal {
  constructor() {
    /** @type {object|null} Current SummaryResult being previewed */
    this._result      = null;

    /** True while in edit mode (textarea visible) */
    this._editing      = false;

    /** Current text — original summary, or the user's edited version */
    this._text         = '';

    /** True once the current text differs from the original summary */
    this._dirty        = false;

    /** True while a regenerate request is in flight */
    this._regenerating  = false;

    /** True while an inject request is in flight */
    this._injecting    = false;

    /** Bound debounced auto-save — created once so debounce timer persists */
    this._debouncedSave = debounce((id, text) => this._saveDraft(id, text), DRAFT_SAVE_DEBOUNCE_MS);

    this._onPreviewEvent      = this._onPreviewEvent.bind(this);
    this._onInjectResponse    = this._onInjectResponse.bind(this);
    this._onKeyDown           = this._onKeyDown.bind(this);
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  mount() {
    window.addEventListener('zcs:preview', this._onPreviewEvent);
    console.log('[ZCS Preview] Listening for preview events');
  }

  unmount() {
    window.removeEventListener('zcs:preview', this._onPreviewEvent);
    this._close();
  }

  // ── Event entry point ───────────────────────────────────────────────────────

  /**
   * @param {CustomEvent<{ result: object, trigger?: string }>} e
   */
  async _onPreviewEvent(e) {
    const { result, trigger } = e.detail ?? {};
    if (!result) return;

    // A regenerate response replaces the result on an already-open modal
    // rather than popping a second one.
    this._regenerating = trigger === 'regenerate' ? false : this._regenerating;
    this._result = result;
    this._text   = result.summary ?? '';
    this._dirty  = false;
    this._editing = false;

    // Restore an unsaved draft, if one exists for this exact summary id.
    if (result.id) {
      try {
        const draft = await getPreviewDraft(result.id);
        if (draft?.text && draft.text !== this._text) {
          this._text  = draft.text;
          this._dirty = true;
        }
      } catch (_) { /* no draft, or storage unavailable — fine */ }
    }

    this._render();
  }

  // ── Rendering ────────────────────────────────────────────────────────────────

  _render() {
    this._removeNode(); // always start clean — simplest way to avoid stale listeners

    const overlay = document.createElement('div');
    overlay.id        = OVERLAY_ID;
    overlay.className = 'zcs-root zcs-preview-overlay';

    overlay.innerHTML = _buildModalHTML(this._result, this._text, this._editing, this._dirty);
    document.body.appendChild(overlay);

    this._bindEvents(overlay);
    document.addEventListener('keydown', this._onKeyDown);

    // Autofocus the textarea if we're already in edit mode (e.g. re-render
    // after regenerate while user had edit mode open)
    if (this._editing) overlay.querySelector(`#${TEXTAREA_ID}`)?.focus();
  }

  _bindEvents(overlay) {
    overlay.querySelector(`#${CLOSE_BTN_ID}`)?.addEventListener('click', () => this._close());
    overlay.querySelector(`#${CANCEL_BTN_ID}`)?.addEventListener('click', () => this._close());

    // Clicking the dimmed backdrop (not the modal itself) also closes
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this._close();
    });

    overlay.querySelector(`#${EDIT_BTN_ID}`)?.addEventListener('click', () => this._toggleEdit(overlay));

    overlay.querySelector(`#${TEXTAREA_ID}`)?.addEventListener('input', (e) => {
      this._text  = e.target.value;
      this._dirty = this._text !== (this._result?.summary ?? '');
      this._updateDraftBadge(overlay);
      if (this._result?.id) this._debouncedSave(this._result.id, this._text);
    });

    overlay.querySelector(`#${REGEN_BTN_ID}`)?.addEventListener('click', () => this._onRegenerate(overlay));
    overlay.querySelector(`#${INJECT_BTN_ID}`)?.addEventListener('click', () => this._onInjectNow(overlay));
  }

  /**
   * Flip between the read-only <pre> view and the editable <textarea>.
   */
  _toggleEdit(overlay) {
    this._editing = !this._editing;

    const readonly = overlay.querySelector(`#${READONLY_ID}`);
    const textarea = overlay.querySelector(`#${TEXTAREA_ID}`);
    const editBtn  = overlay.querySelector(`#${EDIT_BTN_ID}`);

    if (this._editing) {
      readonly?.setAttribute('hidden', '');
      textarea?.removeAttribute('hidden');
      textarea.value = this._text;
      textarea.focus();
      if (editBtn) editBtn.textContent = 'Done Editing';
    } else {
      // Leaving edit mode — sync the readonly view to whatever was typed
      if (readonly) readonly.textContent = this._text;
      textarea?.setAttribute('hidden', '');
      readonly?.removeAttribute('hidden');
      if (editBtn) editBtn.textContent = 'Edit';
    }
  }

  _updateDraftBadge(overlay) {
    const badge = overlay.querySelector(`#${DRAFT_BADGE_ID}`);
    if (!badge) return;
    badge.toggleAttribute('hidden', !this._dirty);
  }

  // ── Actions ──────────────────────────────────────────────────────────────────

  async _onRegenerate(overlay) {
    if (this._regenerating) return;
    this._regenerating = true;

    const btn = overlay.querySelector(`#${REGEN_BTN_ID}`);
    if (btn) { btn.disabled = true; btn.textContent = 'Regenerating…'; }
    this._setStatus(overlay, 'Re-running summarizer…');

    // Clear any draft for the *old* summary id — a regenerate produces a new
    // id, and the stale draft would otherwise never be cleaned up.
    if (this._result?.id) {
      try { await clearPreviewDraft(this._result.id); } catch (_) {}
    }

    window.dispatchEvent(new CustomEvent('zcs:summarize-requested', {
      detail: { trigger: 'regenerate', platform: this._result?.platform },
    }));

    // _onPreviewEvent() will fire again with the fresh result and re-render;
    // if something goes wrong upstream, don't leave the button stuck forever.
    setTimeout(() => {
      if (!this._regenerating) return;
      this._regenerating = false;
      const stillThere = document.getElementById(REGEN_BTN_ID);
      if (stillThere) { stillThere.disabled = false; stillThere.textContent = 'Regenerate'; }
      this._setStatus(overlay, 'Regeneration timed out — try again.', true);
    }, 20_000);
  }

  async _onInjectNow(overlay) {
    if (this._injecting) return;
    this._injecting = true;

    const btn = overlay.querySelector(`#${INJECT_BTN_ID}`);
    if (btn) { btn.disabled = true; btn.textContent = 'Opening new tab…'; }
    this._setStatus(overlay, 'Injecting summary…');

    const onResponse = (e) => {
      window.removeEventListener('zcs:inject-response', onResponse);
      this._injecting = false;

      if (e.detail?.success) {
        this._setStatus(overlay, 'Injected! Opening in a new tab.');
        if (this._result?.id) clearPreviewDraft(this._result.id).catch(() => {});
        setTimeout(() => this._close(), 900);
      } else {
        if (btn) { btn.disabled = false; btn.textContent = 'Inject Now'; }
        this._setStatus(overlay, `Injection failed: ${e.detail?.error ?? 'unknown error'}`, true);
      }
    };
    window.addEventListener('zcs:inject-response', onResponse);
    this._onInjectResponse = onResponse; // keep a ref for cleanup on close

    window.dispatchEvent(new CustomEvent('zcs:inject-requested', {
      detail: { summary: this._text, platform: this._result?.platform },
    }));
  }

  _setStatus(overlay, text, isError = false) {
    const el = overlay.querySelector(`#${STATUS_ID}`);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('zcs-preview-status--error', isError);
    el.removeAttribute('hidden');
  }

  // ── Draft persistence ────────────────────────────────────────────────────────

  async _saveDraft(id, text) {
    try {
      await savePreviewDraft(id, text);
    } catch (err) {
      console.warn('[ZCS Preview] Could not save draft:', err.message);
    }
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────────

  _onKeyDown(e) {
    if (e.key === 'Escape') this._close();
  }

  _close() {
    document.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('zcs:inject-response', this._onInjectResponse);
    this._removeNode();
    this._editing = false;
    this._regenerating = false;
    this._injecting = false;
  }

  _removeNode() {
    document.getElementById(OVERLAY_ID)?.remove();
  }
}

// ─── HTML builder ─────────────────────────────────────────────────────────────

/**
 * @param {object} result  SummaryResult (+ id, originalMessageCount from M6 wiring)
 * @param {string} text    Current text in the editor (may differ from result.summary)
 * @param {boolean} editing
 * @param {boolean} dirty
 * @returns {string}
 */
function _buildModalHTML(result, text, editing, dirty) {
  const platformLabel = PLATFORM_LABELS[result?.platform] ?? 'Unknown';
  const modeLabel      = result?.mode === 'online' ? 'Online (Gemini)' : 'Offline';
  const styleLabel     = _capitalize(result?.style ?? 'detailed');

  const tokensBefore = result?.tokensBefore ?? 0;
  const tokensAfter  = result?.tokensAfter  ?? 0;
  const savedPct     = tokensBefore > 0
    ? Math.round((1 - tokensAfter / tokensBefore) * 100)
    : 0;
  const msgCount     = result?.originalMessageCount;

  const draftBadge = dirty
    ? `<span class="zcs-draft-badge" id="${DRAFT_BADGE_ID}">Edited (auto-saved)</span>`
    : `<span class="zcs-draft-badge" id="${DRAFT_BADGE_ID}" hidden>Edited (auto-saved)</span>`;

  return `
    <div class="zcs-preview-modal" role="dialog" aria-modal="true" aria-labelledby="zcs-preview-title">

      <div class="zcs-preview-header">
        <div class="zcs-preview-header-text">
          <h2 id="zcs-preview-title">Preview Summary</h2>
          <span class="zcs-preview-subtitle">
            ${platformLabel} · ${modeLabel} · ${styleLabel}${result?.createdAt ? ` · ${formatTimestamp(result.createdAt)}` : ''}
          </span>
        </div>
        <button class="zcs-btn zcs-btn-icon" id="${CLOSE_BTN_ID}" aria-label="Close preview">✕</button>
      </div>

      <div class="zcs-preview-stats">
        <div class="zcs-stat">
          <span class="zcs-stat-label">Original</span>
          <span class="zcs-stat-value">${formatTokenCount(tokensBefore)} tok${msgCount ? ` · ${msgCount} msgs` : ''}</span>
        </div>
        <div class="zcs-stat">
          <span class="zcs-stat-label">Summary</span>
          <span class="zcs-stat-value">${formatTokenCount(tokensAfter)} tok</span>
        </div>
        <div class="zcs-stat zcs-stat-highlight">
          <span class="zcs-stat-label">Compression</span>
          <span class="zcs-stat-value">${savedPct}% smaller</span>
        </div>
      </div>

      <div class="zcs-preview-body">

        <div class="zcs-preview-col zcs-preview-summary-col">
          <div class="zcs-preview-col-header">
            <span>Summary</span>
            ${draftBadge}
          </div>

          <pre class="zcs-preview-readonly" id="${READONLY_ID}" ${editing ? 'hidden' : ''}>${_escapeHtml(text)}</pre>
          <textarea class="zcs-preview-textarea" id="${TEXTAREA_ID}" ${editing ? '' : 'hidden'}
            spellcheck="false">${_escapeHtml(text)}</textarea>
        </div>

        <div class="zcs-preview-col zcs-preview-diff-col">
          <div class="zcs-preview-col-header"><span>What's Kept vs. Dropped</span></div>

          ${_buildDiffHTML(result)}
        </div>

      </div>

      <div class="zcs-preview-footer">
        <span class="zcs-preview-status" id="${STATUS_ID}" hidden></span>

        <div class="zcs-preview-footer-btns">
          <button class="zcs-btn zcs-btn-secondary" id="${EDIT_BTN_ID}">${editing ? 'Done Editing' : 'Edit'}</button>
          <button class="zcs-btn zcs-btn-secondary" id="${REGEN_BTN_ID}">Regenerate</button>
          <button class="zcs-btn zcs-btn-secondary" id="${CANCEL_BTN_ID}">Cancel</button>
          <button class="zcs-btn zcs-btn-primary" id="${INJECT_BTN_ID}">Inject Now</button>
        </div>
      </div>

    </div>
  `.trim();
}

/**
 * Build the "kept vs dropped" diff column.
 * We don't carry the full original conversation through every message hop
 * (that would bloat storage and every relay message), so the diff is framed
 * at the level of data we *do* have: which structured fields the summarizer
 * extracted (kept) vs. how much raw conversation got condensed away (dropped).
 *
 * @param {object} result
 * @returns {string}
 */
function _buildDiffHTML(result) {
  const kept = [];
  if (result?.keyDecisions?.length) kept.push(`${result.keyDecisions.length} key decision${result.keyDecisions.length === 1 ? '' : 's'}`);
  if (result?.pendingTasks?.length) kept.push(`${result.pendingTasks.length} pending task${result.pendingTasks.length === 1 ? '' : 's'}`);
  kept.push('Code blocks & technical terms (verbatim)');
  if (!result?.keyDecisions?.length && !result?.pendingTasks?.length) {
    kept.unshift('Core topic and conversation flow');
  }

  const tokensBefore = result?.tokensBefore ?? 0;
  const tokensAfter  = result?.tokensAfter  ?? 0;
  const droppedTokens = Math.max(tokensBefore - tokensAfter, 0);
  const msgCount       = result?.originalMessageCount;

  const droppedText = tokensBefore > 0
    ? `${formatTokenCount(droppedTokens)} tokens of back-and-forth${msgCount ? ` across ${msgCount} messages` : ''} were condensed into the summary on the left.`
    : `Nothing to condense — this conversation was already short.`;

  const keptList = kept.map((k) => `<li>${_escapeHtml(k)}</li>`).join('');

  return `
    <div class="zcs-diff-kept">
      <div class="zcs-diff-label zcs-diff-label--kept">✓ Kept</div>
      <ul>${keptList}</ul>
    </div>
    <div class="zcs-diff-dropped">
      <div class="zcs-diff-label zcs-diff-label--dropped">– Condensed away</div>
      <p>${_escapeHtml(droppedText)}</p>
    </div>
  `;
}

function _capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * Escape HTML special characters before interpolating user/AI-originated
 * text into innerHTML. Summary text ultimately derives from scraped AI
 * conversation content, so this is not optional.
 * @param {string} str
 * @returns {string}
 */
function _escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
