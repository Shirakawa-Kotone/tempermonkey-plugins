// ==UserScript==
// @name         QR Code Decoder
// @namespace    http://tampermonkey.net/
// @version      1.1.0
// @description  Automatically detect and decode QR codes from images/canvas on any webpage, display decoded content as clickable labels
// @author       You
// @match        *://*/*
// @icon         data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">📷</text></svg>
// @grant        GM_setClipboard
// @grant        GM_notification
// @require      https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------
  const CONFIG = {
    // How often (ms) the MutationObserver batch fires at most
    observerIntervalMs: 600,
    // Max pixel area to decode (avoid hanging on huge images)
    maxDecodeArea: 2048 * 2048,
    // Use IntersectionObserver for lazy scanning
    lazyScan: true,
    // Margin for IntersectionObserver (scan before image enters viewport)
    lazyMargin: '300px',
    // Max elements to process per-batch in MutationObserver
    maxBatchSize: 30,
  };

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const processed  = new WeakSet();
  let labelCounter = 0;
  let scanTimer    = null;      // coalesced scan timer

  // Shared IntersectionObserver — one instead of one-per-element
  let intersectionObserver = null;

  // ---------------------------------------------------------------------------
  // Shared IntersectionObserver
  // ---------------------------------------------------------------------------

  function getIntersectionObserver() {
    if (!intersectionObserver) {
      intersectionObserver = new IntersectionObserver(
        function (entries) {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              intersectionObserver.unobserve(entry.target);
              processElement(entry.target);
            }
          }
        },
        {
          rootMargin: CONFIG.lazyMargin,
          threshold:  0.01,
        }
      );
    }
    return intersectionObserver;
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  /** Wait for an <img> to finish loading. Returns true if dimensions > 0. */
  function waitForImageLoad(img) {
    return new Promise(function (resolve) {
      if (img.complete) { resolve(img.naturalWidth > 0); return; }
      var done = false;
      function cb(ok) { if (done) return; done = true; resolve(ok); }
      img.addEventListener('load',   function () { cb(img.naturalWidth > 0); }, { once: true });
      img.addEventListener('error',  function () { cb(false); }, { once: true });
      setTimeout(function () { cb(false); }, 15000);
    });
  }

  // ---------------------------------------------------------------------------
  // Label creation
  // ---------------------------------------------------------------------------

  function createLabel(text, isUrl) {
    var id = ++labelCounter;
    var wrapper = document.createElement('div');
    wrapper.className = 'qr-decoder-label';
    wrapper.setAttribute('data-qr-label', String(id));

    var styles = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '4px',
      maxWidth: '300px',
      padding: '2px 8px',
      margin: '2px 0 0 0',
      fontSize: '12px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      lineHeight: '20px',
      color: '#fff',
      background: 'rgba(0,0,0,0.70)',
      borderRadius: '4px',
      cursor: isUrl ? 'pointer' : 'default',
      userSelect: 'none',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      position: 'relative',
      zIndex: '9999',
      boxSizing: 'border-box',
      transition: 'background 0.15s ease',
      backdropFilter: 'blur(4px)',
      WebkitBackdropFilter: 'blur(4px)',
    };
    Object.assign(wrapper.style, styles);

    // Icon
    var icon = document.createElement('span');
    icon.textContent = isUrl ? '🔗' : '📄';
    icon.style.flexShrink = '0';
    icon.style.fontSize = '13px';
    wrapper.appendChild(icon);

    // Text
    var displayText = isUrl
      ? 'Open URL'
      : (text.length > 32 ? text.slice(0, 30) + '…' : text);
    var span = document.createElement('span');
    span.textContent = displayText;
    span.style.overflow = 'hidden';
    span.style.textOverflow = 'ellipsis';
    span.style.whiteSpace = 'nowrap';
    span.style.flex = '1 1 auto';
    span.style.minWidth = '0';
    wrapper.appendChild(span);

    wrapper.title = text;  // full text in tooltip

    if (isUrl) {
      wrapper.addEventListener('click', function (e) {
        e.stopPropagation();
        window.open(text, '_blank');
      });
      wrapper.addEventListener('mouseenter', function () {
        wrapper.style.background = 'rgba(0,0,0,0.90)';
      });
      wrapper.addEventListener('mouseleave', function () {
        wrapper.style.background = 'rgba(0,0,0,0.70)';
      });

      // Copy button
      var copyBtn = document.createElement('span');
      copyBtn.textContent = '📋';
      copyBtn.title = 'Copy link';
      copyBtn.style.cursor = 'pointer';
      copyBtn.style.flexShrink = '0';
      copyBtn.style.fontSize = '12px';
      copyBtn.style.padding = '0 2px';
      copyBtn.style.opacity = '0.8';
      copyBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        try {
          if (typeof GM_setClipboard !== 'undefined') GM_setClipboard(text, 'text');
          else navigator.clipboard.writeText(text).catch(function () {});
          this.textContent = '✅';
          this.style.opacity = '1';
          var self = this;
          setTimeout(function () { self.textContent = '📋'; self.style.opacity = '0.8'; }, 1200);
        } catch (_) {}
      });
      wrapper.appendChild(copyBtn);
    }

    return wrapper;
  }

  // ---------------------------------------------------------------------------
  // QR Decoding
  // ---------------------------------------------------------------------------

  function decodeQR(el) {
    return new Promise(function (resolve) {
      var canvas, ctx;

      if (el.tagName === 'CANVAS') {
        canvas = el;
        ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(null);
        try {
          var imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var code = jsQR(imgData.data, imgData.width, imgData.height, {
            inversionAttempts: 'dontInvert',
          });
          return resolve(code ? code.data : null);
        } catch (_) { return resolve(null); }
      }

      // --- <img> ---
      canvas = document.createElement('canvas');
      ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return resolve(null);

      var w = el.naturalWidth;
      var h = el.naturalHeight;

      // Downscale huge images before decoding
      var area = w * h;
      var dw = w, dh = h;
      if (area > CONFIG.maxDecodeArea) {
        var s = Math.sqrt(CONFIG.maxDecodeArea / area);
        dw = Math.round(w * s);
        dh = Math.round(h * s);
      }
      canvas.width  = dw;
      canvas.height = dh;

      try { ctx.drawImage(el, 0, 0, dw, dh); } catch (_) { return resolve(null); }

      var imageData;
      try { imageData = ctx.getImageData(0, 0, dw, dh); } catch (_) { return resolve(null); }

      var decoded = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'dontInvert',
      });
      resolve(decoded ? decoded.data : null);
    });
  }

  function looksLikeUrl(text) {
    if (/^https?:\/\//i.test(text)) return true;
    if (/^[a-z0-9][-a-z0-9]*(\.[-a-z0-9]+)+\//i.test(text)) return true;
    if (/^[a-z0-9][-a-z0-9]*(\.[-a-z0-9]+)+$/i.test(text) && /\.(com|org|net|cn|io|dev|app)/i.test(text)) return true;
    return false;
  }

  function markProcessed(el) {
    processed.add(el);
    el.setAttribute('data-qr-decoded', 'true');
  }

  /** Check basic eligibility WITHOUT calling getBoundingClientRect (expensive) */
  function isCandidate(el) {
    if (!el || !el.parentNode) return false;
    if (processed.has(el)) return false;
    if (el.getAttribute('data-qr-decoded') === 'true') return false;
    var tag = el.tagName;
    return tag === 'IMG' || tag === 'CANVAS';
  }

  /** Quick synchronous check: does the element have non-zero rendered size? */
  function hasSize(el) {
    // Fast path — offsetWidth is much cheaper than getBoundingClientRect
    if (el.offsetWidth > 0 && el.offsetHeight > 0) return true;
    // Fallback for elements with display:none parent
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // ---------------------------------------------------------------------------
  // Main processing for a single element
  // ---------------------------------------------------------------------------

  async function processElement(el) {
    if (!isCandidate(el)) return;

    // Wait for image to finish loading
    if (el.tagName === 'IMG') {
      var loaded = await waitForImageLoad(el);
      if (!loaded) return;
    }

    // Now check visibility (only once, after load)
    if (!hasSize(el)) return;

    // Commit — mark processed before async decode to prevent duplicates
    markProcessed(el);

    var decodedText = await decodeQR(el);
    if (!decodedText) return;

    var isUrl  = looksLikeUrl(decodedText);
    var label  = createLabel(decodedText, isUrl);

    // If wrapped in <a> or <picture>, insert after the wrapper
    var target = el;
    var depth  = 0;
    while (depth < 3) {
      var p = target.parentNode;
      if (p && (p.tagName === 'A' || p.tagName === 'PICTURE')) { target = p; depth++; }
      else break;
    }

    if (target.nextSibling) target.parentNode.insertBefore(label, target.nextSibling);
    else target.parentNode.appendChild(label);
  }

  // ---------------------------------------------------------------------------
  // Scheduling — coalesce scans into batches
  // ---------------------------------------------------------------------------

  function scheduleScan(el) {
    if (!isCandidate(el)) return;

    if (CONFIG.lazyScan && 'IntersectionObserver' in window) {
      getIntersectionObserver().observe(el);
    } else {
      processElement(el);
    }
  }

  /**
   * Scan all candidates from a (possibly large) NodeList.
   * Processed inline for small sets; queued via idle-callback for large ones.
   */
  function scanElements(nodeList) {
    var items = [];
    for (var i = 0; i < nodeList.length; i++) {
      var el = nodeList[i];
      if (isCandidate(el)) items.push(el);
    }
    if (items.length === 0) return;

    // Small batch: process immediately
    if (items.length <= 8) {
      for (var j = 0; j < items.length; j++) scheduleScan(items[j]);
      return;
    }

    // Large batch: spread across idle periods
    var idx = 0;
    function processBatch() {
      var limit = Math.min(idx + CONFIG.maxBatchSize, items.length);
      for (; idx < limit; idx++) scheduleScan(items[idx]);
      if (idx < items.length) {
        if (typeof requestIdleCallback !== 'undefined') {
          requestIdleCallback(processBatch, { timeout: 3000 });
        } else {
          setTimeout(processBatch, 200);
        }
      }
    }
    processBatch();
  }

  // ---------------------------------------------------------------------------
  // Initial scan — only runs once
  // ---------------------------------------------------------------------------

  function initialScan() {
    var all = document.querySelectorAll('img, canvas');
    if (all.length === 0) return;

    scanElements(all);
  }

  // ---------------------------------------------------------------------------
  // MutationObserver — coalesced to avoid thundering-herd
  // ---------------------------------------------------------------------------

  var observer = null;
  var pendingNodes = [];
  var flushTimer  = null;

  function flushPending() {
    flushTimer = null;
    var batch = pendingNodes;
    pendingNodes = [];

    // Collect unique candidates
    var seen = new Set();
    var candidates = [];
    for (var i = 0; i < batch.length; i++) {
      var el = batch[i];
      if (seen.has(el)) continue;
      seen.add(el);
      if (isCandidate(el)) candidates.push(el);
    }

    if (candidates.length > 0) scanElements(candidates);
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(flushPending, CONFIG.observerIntervalMs);
  }

  function setupObserver() {
    if (observer) observer.disconnect();

    observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'childList') {
          var nodes = m.addedNodes;
          for (var j = 0; j < nodes.length; j++) {
            var n = nodes[j];
            if (n.nodeType !== 1) continue; // 1 = ELEMENT_NODE
            // Only collect nodes that could be relevant
            if (n.tagName === 'IMG' || n.tagName === 'CANVAS') {
              pendingNodes.push(n);
            } else if (n.children && n.children.length > 0) {
              // Only check children if there's a reasonable number
              var imgs = n.querySelectorAll('img, canvas');
              if (imgs.length > 0) {
                // If small number, push individually
                if (imgs.length <= 5) {
                  for (var k = 0; k < imgs.length; k++) pendingNodes.push(imgs[k]);
                } else {
                  // Large subtree — push the container and querySelectorAll in flush
                  pendingNodes.push(n);
                }
              }
            }
          }
        } else if (m.type === 'attributes' && m.attributeName === 'src') {
          var t = m.target;
          if (t.tagName === 'IMG') {
            // Reset for re-process
            processed.delete(t);
            t.removeAttribute('data-qr-decoded');
            var nextEl = t.nextElementSibling;
            if (nextEl && nextEl.matches && nextEl.matches('[data-qr-label]')) nextEl.remove();
            pendingNodes.push(t);
          }
        }
      }
      if (pendingNodes.length > 0) scheduleFlush();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  }

  // ---------------------------------------------------------------------------
  // Init
  // ---------------------------------------------------------------------------

  function init() {
    // Phase 1: collect and schedule all existing candidates
    initialScan();

    // Phase 2: set up observer (deferred slightly to let page finish painting)
    if (document.body) {
      // Use requestIdleCallback when available to avoid jank
      var startObserver = function () { setupObserver(); };
      if (typeof requestIdleCallback !== 'undefined') {
        requestIdleCallback(startObserver, { timeout: 2000 });
      } else {
        setTimeout(startObserver, 400);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
