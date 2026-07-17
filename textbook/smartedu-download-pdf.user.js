// ==UserScript==
// @name         smartedu.cn PDF 下载器
// @description  basic.smartedu.cn PDF 页面添加下载按钮
// @match        *://basic.smartedu.cn/*
// @match        *://x-edu-pdfjs.ykt.eduyun.cn/*
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  if (window === window.top) {
    /* ─── 父页面 (basic.smartedu.cn)：把标题通过 postMessage 发到 iframe ─── */
    var iframe = document.querySelector('#pdfPlayerFirefox');
    if (iframe) {
      var originTitle = document.title;
      // 等 iframe 加载完成后发送标题
      iframe.addEventListener('load', function () {
        try {
          iframe.contentWindow.postMessage({ type: 'smartedu-pdf-title', title: originTitle }, '*');
        } catch (e) {}
      });
      // 如果 iframe 已经加载完，立即发送
      try {
        if (iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: 'smartedu-pdf-title', title: originTitle }, '*');
        }
      } catch (e) {}
    }
    return;
  }

  // ─── 在 PDF 查看器 iframe (x-edu-pdfjs.ykt.eduyun.cn) 内部 ───

  if (!document.querySelector('#viewerContainer')) {
    return; // 不是 PDF.js viewer
  }

  var parentTitle = null;

  // 监听父页面发来的标题
  window.addEventListener('message', function (event) {
    if (event.data && event.data.type === 'smartedu-pdf-title') {
      parentTitle = event.data.title;
    }
  });

  // 也从 iframe URL 的 file 参数提取文件名作为备用
  function extractFilenameFromURL() {
    try {
      var params = new URLSearchParams(window.location.search);
      var fileUrl = params.get('file');
      if (fileUrl) {
        var decoded = decodeURIComponent(fileUrl);
        var parts = decoded.split('/');
        var filename = parts[parts.length - 1];
        filename = filename.split('?')[0];
        if (filename.endsWith('.pdf')) {
          filename = filename.slice(0, -4);
        }
        return decodeURIComponent(filename);
      }
    } catch (e) {}
    return null;
  }

  var btn;
  var downloading = false;

  function createButton() {
    btn = document.createElement('button');
    btn.id = 'smartedu-pdf-download-btn';
    btn.textContent = '\u{1F4E5} 下载 PDF';
    btn.style.cssText =
      'position:fixed;top:20px;right:20px;z-index:999999;' +
      'background:#4a90d9;color:#fff;border:none;border-radius:6px;' +
      'padding:10px 18px;font-size:14px;cursor:pointer;' +
      'box-shadow:0 2px 8px rgba(0,0,0,0.25);display:none;';

    btn.addEventListener('mouseenter', function () { btn.style.background = '#3a7bc8'; });
    btn.addEventListener('mouseleave', function () { btn.style.background = '#4a90d9'; });
    document.body.appendChild(btn);
  }

  function setState(text) {
    if (btn) btn.textContent = text;
  }

  function getFilename() {
    // 优先使用父页面标题，其次从 URL 提取，最后 fallback
    if (parentTitle) return parentTitle;
    var urlName = extractFilenameFromURL();
    if (urlName) return urlName;
    return document.title || 'smartedu-pdf';
  }

  function tryGetPDF(maxAttempts) {
    return new Promise(function (resolve) {
      (function poll(i) {
        if (i >= maxAttempts) { resolve(null); return; }
        try {
          var app = window.PDFViewerApplication;
          if (app && app.pdfDocument) {
            app.pdfDocument.getData().then(function (data) { resolve(data); }).catch(function () { resolve(null); });
            return;
          }
        } catch (e) {}
        setTimeout(function () { poll(i + 1); }, 1000);
      })(0);
    });
  }

  function downloadPDF() {
    if (downloading || (btn && btn.disabled)) return;
    downloading = true;
    if (btn) btn.disabled = true;
    setState('⏳ 加载中...');

    tryGetPDF(15).then(function (data) {
      if (!data) {
        setState('❌ 未找到 PDF');
        return;
      }
      var blob = new Blob([data], { type: 'application/pdf' });
      var name = getFilename();
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name + '.pdf';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(a.href);
      setState('✅ 下载成功');
    }).catch(function (err) {
      console.error('[smartedu-pdf]', err);
      setState('❌ 下载失败');
    }).finally(function () {
      downloading = false;
      if (btn) {
        btn.disabled = false;
        setTimeout(function () { setState('\u{1F4E5} 下载 PDF'); }, 3000);
      }
    });
  }

  createButton();
  btn.addEventListener('click', downloadPDF);

  (function waitForApp() {
    try {
      var app = window.PDFViewerApplication;
      if (app && app.pdfDocument) {
        btn.style.display = 'block';
        return;
      }
    } catch (e) {}
    setTimeout(waitForApp, 1000);
  })();

})();
