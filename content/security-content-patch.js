/**
 * ZCS v14 — Content Script Security Patch (ZCS-001)
 * ==================================================
 * Adds DOMPurify sanitization to extractNodeText() and Injector._writeEditable().
 *
 * BEFORE (v13):
 *   return (c.innerText ?? c.textContent ?? '').trim();
 *
 * AFTER (v14):
 *   The cloned element is sanitized with DOMPurify before any text extraction.
 *   Any injected HTML is also sanitized before being written to a contenteditable field.
 *
 * DOMPurify is loaded via the content_scripts declaration in manifest.json
 * (lib/purify.min.js runs before content-main.js) and is available as window.DOMPurify.
 *
 * Patched locations in content-main.js:
 *
 * 1. extractNodeText(el):
 *    BEFORE: let c = el.cloneNode(true);
 *    AFTER:  let sanitizedHtml = (typeof DOMPurify !== 'undefined')
 *                ? DOMPurify.sanitize(el.outerHTML, { RETURN_DOM: false })
 *                : el.outerHTML;
 *            let wrapper = document.createElement('div');
 *            wrapper.innerHTML = sanitizedHtml;
 *            let c = wrapper.firstElementChild ?? wrapper;
 *
 * 2. Injector._writeEditable(el, text):
 *    BEFORE: el.textContent = '';
 *            text.split('\n').forEach(...)
 *    AFTER:  let safeText = (typeof DOMPurify !== 'undefined')
 *                ? DOMPurify.sanitize(text, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] })
 *                : text;
 *            el.textContent = '';
 *            safeText.split('\n').forEach(...)
 *
 * The ALLOWED_TAGS: [] config strips ALL HTML, leaving only plain text.
 * This is intentional — the injected summary should be plain text only.
 */

// Runtime guard — log a warning if DOMPurify failed to load
if (typeof DOMPurify === 'undefined') {
  console.error('[ZCS v14] DOMPurify not loaded — XSS protection is inactive. ' +
    'Ensure lib/purify.min.js is listed before content-main.js in manifest content_scripts.');
}
