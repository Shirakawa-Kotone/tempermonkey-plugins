// ==UserScript==
// @name               AI Sidebar Assistant
// @namespace          https://github.com/chen/ai-sidebar-assistant
// @version            1.0.0
// @description        为任意网页注入侧边栏 AI 助手。捕获网页内容、上传纯文本文件，以类 RAG 方式合并上下文，与 LLM 对话。API Key 经 AES-GCM 加密存储，使用主密码保护。
// @author             Shirakawa-Kotone
// @match              *://*/*
// @connect            *
// @grant              GM_setValue
// @grant              GM_getValue
// @grant              GM_deleteValue
// @grant              GM_addStyle
// @grant              GM_xmlhttpRequest
// @grant              GM_registerMenuCommand
// @run-at             document-end
// @license            MIT
// ==/UserScript==

/**
 * ─────────────────────────────────────────────────────────────
 *  AI Sidebar Assistant — 完整用户脚本
 *
 *  架构概览：
 *    加密模块 → 存储模块 → 网页内容提取 → 文件上传处理
 *    → API 通信（流式 SSE） → UI 构建 → 初始化
 * ─────────────────────────────────────────────────────────────
 */
(function () {
  'use strict';

  // ================================================================
  // 1. 常量与默认值
  // ================================================================

  const STORAGE_KEY_ENCRYPTED   = 'ai_sidebar_encrypted';    // 加密后的 API Key
  const STORAGE_KEY_CONFIG     = 'ai_sidebar_config';        // 明文配置（无 Key）
  const STORAGE_KEY_QUIZ_HISTORY = 'ai_sidebar_quiz_history'; // 问卷记录
  const STORAGE_KEY_FILE_SUMMARIES = 'ai_sidebar_file_summaries'; // 文件概括持久缓存（刷新不掉）
  const MAX_CONTEXT_CHARS    = 262144;                   // 上下文总截断上限（256k 字符）
  const QUIZ_CONTEXT_CHARS   = 60000;                     // 问卷模式上下文上限（60k，约 15-20k tokens）
  const MAX_FILE_CHUNK_CHARS = 2000;                     // 文件单块字符数
  const MAX_HISTORY_MSGS     = 20;                       // 保留最近 N 条对话
  const SIDEBAR_WIDTH        = 400;                      // 侧边栏宽度 (px)

  const DEFAULT_CONFIG = {
    apiUrl: 'https://api.openai.com/v1',
    model:  'gpt-4o-mini',
    quizPrompt: '请仔细分析当前页面的题目内容，给出完整的解答过程和最终答案。如果包含选择题，请逐一分析每个选项。\n\n答题技巧：对于"可以申请""符合条件""有资格"等资格判断题，思考角度是"是否有规定禁止该选项"，而不是"是否有规定明确支持该选项"。只要没有明确排除，就视为符合条件。',
    searchUrl: '',
    searchKey: '',
  };

  const DEFAULT_SYSTEM_PROMPT =
    '你是一个 AI 助手，正在协助用户分析当前网页内容。\n' +
    '你同时获得了以下上下文：\n' +
    '1. 当前网页的正文文本；\n' +
    '2. 用户上传的纯文本文件内容。\n\n' +
    '请基于以上上下文回答用户的问题。如果答案不在所提供的上下文中，请如实告知用户。\n' +
    '回答应清晰、有条理，用中文回复。';

  // ================================================================
  // 2. 加密模块（Web Crypto API — AES-256-GCM + PBKDF2）
  // ================================================================

  const CryptoModule = {
    /** 检测 Web Crypto API 是否可用 */
    isAvailable() {
      if (typeof crypto === 'undefined' || !crypto.subtle) {
        console.warn('[AI Sidebar] Web Crypto API 不可用（需 HTTPS 环境）');
        return false;
      }
      return true;
    },

    /**
     * 用 PBKDF2 从口令派生 AES 密钥
     * @param {string} password - 主密码
     * @param {Uint8Array} salt - 随机盐
     * @returns {Promise<CryptoKey>}
     */
    async deriveKey(password, salt) {
      const enc = new TextEncoder();
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        enc.encode(password),
        'PBKDF2',
        false,
        ['deriveBits', 'deriveKey']
      );
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    },

    /**
     * 加密明文
     * @param {string} plaintext - API Key
     * @param {string} password - 主密码
     * @returns {Promise<object>} { salt: number[], iv: number[], ciphertext: number[] }
     */
    async encrypt(plaintext, password) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv   = crypto.getRandomValues(new Uint8Array(12));
      const key  = await this.deriveKey(password, salt);
      const enc  = new TextEncoder();
      const ct   = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        enc.encode(plaintext)
      );
      return {
        salt:       Array.from(salt),
        iv:         Array.from(iv),
        ciphertext: Array.from(new Uint8Array(ct)),
      };
    },

    /**
     * 解密密文
     * @param {object} data - { salt, iv, ciphertext } 数组格式
     * @param {string} password - 主密码
     * @returns {Promise<string>}
     */
    async decrypt(data, password) {
      const salt = new Uint8Array(data.salt);
      const iv   = new Uint8Array(data.iv);
      const ct   = new Uint8Array(data.ciphertext);
      const key  = await this.deriveKey(password, salt);
      const pt   = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        ct
      );
      return new TextDecoder().decode(pt);
    },
  };

  // ================================================================
  // 3. 存储模块（基于 GM_* API）
  // ================================================================

  const Storage = {
    /** 保存加密后的 API Key 数据 */
    saveEncrypted(data) {
      GM_setValue(STORAGE_KEY_ENCRYPTED, JSON.stringify(data));
    },

    /** 读取加密数据 */
    loadEncrypted() {
      const raw = GM_getValue(STORAGE_KEY_ENCRYPTED, null);
      return raw ? JSON.parse(raw) : null;
    },

    /** 清除加密数据 */
    clearEncrypted() {
      GM_deleteValue(STORAGE_KEY_ENCRYPTED);
    },

    /** 保存配置（不含 Key） */
    saveConfig(config) {
      GM_setValue(STORAGE_KEY_CONFIG, JSON.stringify(config));
    },

    /** 读取配置 */
    loadConfig() {
      const raw = GM_getValue(STORAGE_KEY_CONFIG, null);
      return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG };
    },

    /** 判断是否已配置（有加密 Key 数据） */
    hasEncryptedKey() {
      return this.loadEncrypted() !== null;
    },

    /** 保存问卷记录 */
    saveQuizHistory(history) {
      // 只保留最近 300 条，避免存储膨胀
      const trimmed = history.slice(-300);
      GM_setValue(STORAGE_KEY_QUIZ_HISTORY, JSON.stringify(trimmed));
      return trimmed;
    },

    /** 读取问卷记录 */
    loadQuizHistory() {
      const raw = GM_getValue(STORAGE_KEY_QUIZ_HISTORY, null);
      return raw ? JSON.parse(raw) : [];
    },
  };

  // ================================================================
  // 4. 网页内容提取
  // ================================================================

  /** 常见人机验证/安全验证/加载中关键词（中文站点） */
  const VERIFICATION_KEYWORDS = [
    '人机验证', '安全验证', '请完成验证', '验证码', '滑动验证',
    '点击验证', '图形验证', '请通过验证', '安全检测', '机器检测',
    '请在下方完成验证', '验证中', 'verify', 'captcha', 'challenge',
    'security check', '请稍候', '正在检测', '加载中', 'loading',
    '浏览器环境', '浏览器指纹', '环境检测', 'js加载',
  ];

  /** 内容太短或无意义的阈值（SPA 还没加载完 / 验证页） */
  const MIN_VALID_CONTENT_LEN = 150;

  /** 支持视觉能力的模型名模式 */
  const VISION_MODEL_PATTERNS = [
    /gpt-4o/i, /gpt-4\.turbo/i, /gpt-4-vision/i,
    /claude-3/i, /claude-3-5/i,
    /gemini-1\.5/i, /gemini-2\.0/i,
    /qwen-vl/i, /qwen2-vl/i,
    /llava/i, /cogvlm/i, /fuyu/i,
    /internvl/i, /minicpm-v/i,
    /pixtral/i,
  ];

  function isVisionModel(modelName) {
    if (!modelName) return false;
    return VISION_MODEL_PATTERNS.some(p => p.test(modelName));
  }

  /** 动态加载 html2canvas（仅在使用时加载） */
  let _html2canvasPromise = null;
  function ensureHtml2Canvas() {
    if (typeof html2canvas !== 'undefined') return Promise.resolve();
    if (_html2canvasPromise) return _html2canvasPromise;
    _html2canvasPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
      s.onload = resolve;
      s.onerror = () => { _html2canvasPromise = null; reject(new Error('html2canvas 加载失败')); };
      document.head.appendChild(s);
    });
    return _html2canvasPromise;
  }

  /** 收集当前视口内所有可交互元素（用于截屏点击） */
  function collectViewportInteractiveElements() {
    const elements = [];
    const seen = new Set();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // 选择所有可交互元素
    const selectors = [
      'a', 'button', 'input[type="button"]', 'input[type="submit"]',
      'input[type="checkbox"]', 'input[type="radio"]',
      '[role="button"]', '[role="link"]', '[role="tab"]', '[role="option"]',
      '[role="radio"]', '[role="checkbox"]',
      'select', 'textarea', 'summary',
    ];

    const allElements = document.querySelectorAll(selectors.join(','));
    for (const el of allElements) {
      // 跳过侧边栏元素
      if (el.closest('#ai-sidebar-overlay, #ai-sidebar-toggle, .ai-sb-sidebar')) continue;

      const rect = el.getBoundingClientRect();
      // 只保留视口内可见的元素
      if (rect.width < 5 || rect.height < 5) continue;
      if (rect.top > vh || rect.bottom < 0 || rect.left > vw || rect.right < 0) continue;
      // 检查 CSS 可见性
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) continue;

      // 获取可见文本
      const text = (el.innerText || el.value || el.title || el.placeholder || el.getAttribute('aria-label') || '').trim().slice(0, 60);
      const tag = el.tagName.toLowerCase();
      const type = el.type || '';

      // 去重（相同位置和文本视为同一个）
      const key = tag + type + text + Math.round(rect.top) + ',' + Math.round(rect.left);
      if (seen.has(key)) continue;
      seen.add(key);

      elements.push({
        index: elements.length + 1,
        tag, type,
        text,
        rect: { t: Math.round(rect.top), l: Math.round(rect.left), w: Math.round(rect.width), h: Math.round(rect.height) },
        centerX: Math.round(rect.left + rect.width / 2),
        centerY: Math.round(rect.top + rect.height / 2),
      });
    }

    return elements;
  }

  /** 生成可交互元素列表的描述文本（给 AI 参考） */
  function describeInteractiveElements(elements) {
    if (!elements || elements.length === 0) return '';
    const lines = ['【当前页面可点击元素】'];
    lines.push('序号 | 类型 | 文本 | 位置(距左上角)');
    lines.push('--- | --- | --- | ---');
    for (const el of elements) {
      const tag = el.tag + (el.type ? '[' + el.type + ']' : '');
      lines.push(el.index + ' | ' + tag + ' | "' + el.text + '" | (' + el.centerX + ', ' + el.centerY + ')');
    }
    lines.push('');
    lines.push('如果需要点击某个元素，使用 #点击:元素序号:<序号> 命令，例如 #点击:元素序号:3');
    return lines.join('\n');
  }

  /** 截取当前页面可视区域截图（隐藏侧边栏，保留原始分辨率，返回 base64 PNG） */
  async function captureScreenshot() {
    // 先临时隐藏侧边栏
    const sidebar = document.getElementById('ai-sidebar-overlay');
    const toggle = document.getElementById('ai-sidebar-toggle');
    if (sidebar) sidebar.style.display = 'none';
    if (toggle) toggle.style.display = 'none';

    try {
      await ensureHtml2Canvas();
      const canvas = await html2canvas(document.documentElement, {
        useCORS: true,
        scale: 1,
        logging: false,
        backgroundColor: '#ffffff',
      });
      const data = canvas.toDataURL('image/png');
      return { data, mediaType: 'image/png' };
    } finally {
      if (sidebar) sidebar.style.display = '';
      if (toggle) toggle.style.display = '';
    }
  }

  function isInvalidPageContent(text) {
    if (!text || text.length < MIN_VALID_CONTENT_LEN) return true;
    // 只看前 500 字是否集中出现验证/加载关键词
    const head = text.slice(0, 500).toLowerCase();
    let matchCount = 0;
    for (const kw of VERIFICATION_KEYWORDS) {
      if (head.includes(kw.toLowerCase())) matchCount++;
    }
    return matchCount >= 2;
  }

  /** 从文本中去掉明显是验证相关的行（避免误删正常内容） */
  function filterVerificationLines(text) {
    const lines = text.split('\n');
    const filtered = lines.filter(line => {
      const t = line.trim();
      if (!t) return true;
      // 只有短行且完全被验证关键词覆盖才去掉
      if (t.length > 60) return true; // 长行不可能是纯验证文字
      return VERIFICATION_KEYWORDS.some(kw => t === kw);
    });
    return filtered.join('\n');
  }

  function extractPageText() {
    const body = document.body;
    if (!body) return '';

    // 临时隐藏 AI 侧边栏（同一 JS 帧内隐藏和恢复，无闪烁）
    const sidebar = document.getElementById('ai-sidebar-overlay');
    const toggle = document.getElementById('ai-sidebar-toggle');
    if (sidebar) sidebar.style.display = 'none';
    if (toggle) toggle.style.display = 'none';

    // 优先主内容区
    const mainContent = body.querySelector('main, article, [role="main"]');
    const root = mainContent || body;

    // 收集文字：innerText（含 CSS 可见性检测）+ Shadow DOM + 同域 iframe
    let text = collectVisibleText(root);

    // 恢复侧边栏
    if (sidebar) sidebar.style.display = '';
    if (toggle) toggle.style.display = '';

    // 压缩空白
    text = text.replace(/\s+/g, ' ').replace(/\n\s*\n/g, '\n').trim();
    return text;
  }

  /**
   * 从 root 开始遍历所有元素，用 innerText 收集可见文本，
   * 同时穿透 Shadow DOM 和同域 iframe。
   * innerText 自动处理 display:none / visibility:hidden / opacity:0 / hidden 等 CSS 隐藏。
   */
  function collectVisibleText(root) {
    let text = root.innerText || '';

    // 遍历所有 light DOM 元素，查找 Shadow Host 和 iframe
    const elements = root.querySelectorAll('*');
    for (const el of elements) {
      // 穿透 Shadow DOM（innerText 不会包含 shadowRoot 里的内容）
      if (el.shadowRoot) {
        const st = el.shadowRoot.innerText || '';
        if (st) text += '\n' + st;
        // 处理嵌套 Shadow（shadow 里还有 shadow）
        try {
          text += '\n' + collectShadowDeep(el.shadowRoot);
        } catch (_) {}
      }
      // 穿透同域 iframe（也递归检查 iframe 内的 Shadow DOM）
      if (el.tagName === 'IFRAME') {
        try {
          const doc = el.contentDocument || (el.contentWindow && el.contentWindow.document);
          if (doc && doc.body) {
            const it = collectVisibleText(doc.body);
            if (it) text += '\n[iframe] ' + it;
          }
        } catch (_) { /* 跨域 iframe */ }
      }
    }

    return text;
  }

  /** 递归收集嵌套 Shadow DOM 的文本（最多 3 层防循环） */
  function collectShadowDeep(root, depth = 0) {
    if (depth > 3) return '';
    let text = '';
    const elements = root.querySelectorAll('*');
    for (const el of elements) {
      if (el.shadowRoot) {
        const st = el.shadowRoot.innerText || '';
        if (st) text += '\n' + st;
        text += collectShadowDeep(el.shadowRoot, depth + 1);
      }
    }
    return text;
  }

  /** 带重试的页面内容提取（检测到无效内容自动重试，最多等 10 秒） */
  async function extractPageTextWithRetry() {
    let text = extractPageText();
    console.log('[extractPageText] 首次提取长度:', text.length, '示例:', text.slice(0, 200));

    const delays = [1500, 2500, 4000]; // 重试间隔递增
    for (let i = 0; i < delays.length && isInvalidPageContent(text); i++) {
      console.log('[extractPageText] 第' + (i + 1) + '次重试（内容无效）…');
      await new Promise(r => setTimeout(r, delays[i]));
      text = extractPageText();
      console.log('[extractPageText] 重试后长度:', text.length, '示例:', text.slice(0, 200));
    }

    // 兜底：innerText 也空时尝试 body.textContent（包含隐藏文字）
    if (!text || text.length < 50) {
      console.log('[extractPageText] 内容太少，尝试 textContent 兜底');
      text = (document.body.textContent || '').replace(/\s+/g, ' ').replace(/\n\s*\n/g, '\n').trim();
      console.log('[extractPageText] textContent 结果长度:', text.length);
    }

    // 最后再过滤一下验证关键词行（防止残留）
    return filterVerificationLines(text);
  }

  function truncateText(text, maxLen) {
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen) + '\n\n…（内容已截断，共 ' + text.length + ' 字符）';
  }

  // ================================================================
  // 5. 纯文本文件上传处理
  // ================================================================

  /** 允许的 MIME 类型（用于前端校验） */
  const ALLOWED_MIME_TYPES = [
    'text/plain',
    'text/markdown',
    'application/json',
    'text/csv',
    'text/xml',
    'application/xml',
    'text/x-log',
    'application/x-ndjson',
    'application/x-yaml',
  ];

  /** 允许的文件扩展名 */
  const ALLOWED_EXTENSIONS = [
    '.txt', '.md', '.json', '.csv', '.xml', '.log',
    '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf',
    '.env', '.sh', '.bash', '.zsh', '.ps1', '.bat',
    '.py', '.js', '.ts', '.jsx', '.tsx', '.html', '.css',
    '.sql', '.graphql', '.r', '.lua', '.rb',
  ];

  function isTextFile(file) {
    const ext = '.' + (file.name.split('.').pop() || '').toLowerCase();
    if (ALLOWED_EXTENSIONS.includes(ext)) return true;
    if (ALLOWED_MIME_TYPES.includes(file.type)) return true;
    // 未知 MIME 也可能只是 "application/octet-stream" 但后缀是文本类
    return false;
  }

  /**
   * 读取纯文本文件内容
   * @param {File} file
   * @returns {Promise<string>}
   */
  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload  = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取文件失败: ' + file.name));
      reader.readAsText(file, 'UTF-8');
    });
  }

  /**
   * 将文件内容分块（模拟 RAG 块拼接）
   */
  function chunkFileContent(content) {
    if (content.length <= MAX_FILE_CHUNK_CHARS) return [content];
    const chunks = [];
    for (let i = 0; i < content.length; i += MAX_FILE_CHUNK_CHARS) {
      chunks.push(content.slice(i, i + MAX_FILE_CHUNK_CHARS));
    }
    return chunks;
  }

  // ================================================================
  // 6. API 通信（流式 SSE 支持）
  // ================================================================

  /**
   * 调用 OpenAI 兼容的 /chat/completions
   *
   * @param {Array}  messages - 完整消息列表
   * @param {object} config   - { apiUrl, model }
   * @param {string} apiKey   - 已解密的 Key
   * @param {object} callbacks - { onChunk(content), onDone(fullText), onError(msg) }
   */
  function callStreamingAPI(messages, config, apiKey, callbacks) {
    const { onChunk, onDone, onError } = callbacks;
    const url = config.apiUrl.replace(/\/+$/, '') + '/chat/completions';

    const body = JSON.stringify({
      model:    config.model,
      messages: messages,
      stream:   true,
    });

    let parsePos = 0;
    let fullContent = '';

    GM_xmlhttpRequest({
      method:  'POST',
      url:     url,
      headers: {
        'Content-Type':  'application/json',
        'Authorization': 'Bearer ' + apiKey,
      },
      data:     body,
      responseType: 'text',
      timeout:  120_000, // 2 min

      onprogress(res) {
        // 仅在状态码 200 时解析 SSE
        if (res.status && res.status !== 200) return;

        const fullText = res.responseText || '';
        // 找到最后一个完整换行之前的文本
        const lastNl = fullText.lastIndexOf('\n');
        if (lastNl <= parsePos) return; // 无新完整行

        const segment = fullText.substring(parsePos, lastNl);
        parsePos = lastNl + 1; // 跳过 \n

        const lines = segment.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const data = trimmed.slice(6).trim();
          if (data === '[DONE]') continue;
          try {
            const parsed = JSON.parse(data);
            const content = parsed.choices?.[0]?.delta?.content || '';
            if (content) {
              fullContent += content;
              onChunk(content);
            }
          } catch (_) {
            // 忽略不完整 JSON 行
          }
        }
      },

      onload(res) {
        if (res.status !== 200) {
          onError(formatAPIError(res));
          return;
        }
        // 处理最后剩余的数据
        const remaining = (res.responseText || '').substring(parsePos);
        if (remaining.trim()) {
          const lines = remaining.split('\n');
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data: ')) continue;
            const data = trimmed.slice(6).trim();
            if (data === '[DONE]') continue;
            try {
              const parsed = JSON.parse(data);
              const content = parsed.choices?.[0]?.delta?.content || '';
              if (content) {
                fullContent += content;
                onChunk(content);
              }
            } catch (_) { /* skip */ }
          }
        }
        onDone(fullContent);
      },

      onerror() {
        onError('网络请求失败，请检查 API 地址或网络连接。');
      },

      ontimeout() {
        onError('请求超时（120 秒），请重试。');
      },
    });
  }

  /** 非流式回退调用 */
  function callNonStreamingAPI(messages, config, apiKey, callbacks) {
    const { onChunk, onDone, onError } = callbacks;
    const url = config.apiUrl.replace(/\/+$/, '') + '/chat/completions';

    const body = JSON.stringify({
      model:    config.model,
      messages: messages,
      stream:   false,
    });

    GM_xmlhttpRequest({
      method:  'POST',
      url:     url,
      headers: {
        'Content-Type':  'application/json',
        'Authorization': 'Bearer ' + apiKey,
      },
      data: body,
      timeout: 120_000,

      onload(res) {
        if (res.status !== 200) {
          onError(formatAPIError(res));
          return;
        }
        try {
          const parsed = JSON.parse(res.responseText);
          const content = parsed.choices?.[0]?.message?.content || '';
          onChunk(content);   // 一次性输出
          onDone(content);
        } catch (_) {
          onError('无法解析 API 响应。');
        }
      },

      onerror() { onError('网络请求失败，请检查 API 地址或网络连接。'); },
      ontimeout() { onError('请求超时（120 秒），请重试。'); },
    });
  }

  /** 格式化 API 错误 */
  function formatAPIError(res) {
    try {
      const body = JSON.parse(res.responseText);
      return body.error?.message || `API 错误 (${res.status})`;
    } catch (_) {
      return `HTTP ${res.status}: ${res.statusText || '请求失败'}`;
    }
  }

  // ================================================================
  // 7. 主应用状态
  // ================================================================

  const AppState = {
    config:         null,       // { apiUrl, model, systemPrompt, quizPrompt }
    decryptedKey:   null,       // 解密后的 API Key（会话缓存）
    messages:       [],         // 对话历史 [{role, content}]
    uploadedFiles:  [],         // { name, content, chunks: [] }
    sidebarOpen:    false,
    isResponding:   false,
    passwordCached: false,      // 本次会话是否已输入过密码
    passwordSession: null,      // 会话密码缓存
    quizMode:       false,      // 问卷模式开关
    quizLastHash:   null,       // 上次发送的页面签名，用于检测变更
    quizLocked:     false,      // 防止并发触发
    autoSelect:     false,      // 自动勾选开关
    includePageContext: true,    // 发送消息时包含网页内容
    screenshotElements: [],  // 截屏时收集的可交互元素 [{index, tag, text, rect, centerX, centerY, el}]
    quizFiles:      [],         // 问卷材料文件（每次筛选后加载）[{name, content}]
    quizBank:       [],         // 问卷题库文件（每次全部加载）[{name, content}]
    autoOperate:    false,      // 自由操作：正常对话中 AI 可操作页面
    quizHistory:    [],         // 问卷记录 [{index, timestamp, pageContent, aiAnswer}]
  };

  /** 文件概括持久缓存（按文件名索引，GM_setValue 持久化，刷新后仍可用） */
  let summaryPersistCache = null;
  function loadSummaryPersistCache() {
    if (!summaryPersistCache) {
      const raw = GM_getValue(STORAGE_KEY_FILE_SUMMARIES, '{}');
      summaryPersistCache = JSON.parse(raw);
    }
    return summaryPersistCache;
  }
  function saveSummaryPersistCache() {
    if (summaryPersistCache) {
      GM_setValue(STORAGE_KEY_FILE_SUMMARIES, JSON.stringify(summaryPersistCache));
    }
  }
  function removeSummaryFromCache(fileName) {
    const cache = loadSummaryPersistCache();
    if (cache[fileName]) {
      delete cache[fileName];
      saveSummaryPersistCache();
    }
  }

  // ================================================================
  // 8. UI 构建
  // ================================================================

  let $sidebar   = null;   // 侧边栏根元素
  let $toggle    = null;   // 浮动按钮
  let $messages  = null;   // 消息区域
  let $input     = null;   // 输入框
  let $sendBtn   = null;   // 发送按钮
  let $summaryProgress = null; // 文件概括进度条
  let $filesBar  = null;   // 已选文件标签栏
  let $indicator = null;   // 加载指示器
  let $quizFilesContainer = null; // 问卷文件标签容器
  let $quizStatus = null;         // 问卷状态栏
  let $screenshotPreview = null;  // 截图预览元素

  // ------------------------------------------------------------------
  // 8a. CSS 样式（GM_addStyle）
  // ------------------------------------------------------------------

  const CSS = `
/* ── 侧边栏容器 ── */
#ai-sidebar-overlay {
  position: fixed;
  top: 0; right: 0;
  width: ${SIDEBAR_WIDTH}px;
  height: 100vh;
  z-index: 2147483645;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 14px;
  line-height: 1.5;
  color: #e0e0e0;
  transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  transform: translateX(100%);
  display: flex;
  flex-direction: column;
  box-shadow: -4px 0 24px rgba(0,0,0,0.35);
  background: #1a1b2e;
  border-left: 1px solid rgba(255,255,255,0.06);
}
#ai-sidebar-overlay.open {
  transform: translateX(0);
}

/* ── 头部 ── */
.ai-sb-header {
  display: flex;
  flex-direction: column;
  padding: 8px 12px;
  background: #222348;
  border-bottom: 1px solid rgba(255,255,255,0.06);
  flex-shrink: 0;
}
.ai-sb-header-title {
  font-size: 15px;
  font-weight: 600;
  color: #eaeaff;
  display: flex;
  align-items: center;
  gap: 8px;
}
.ai-sb-header-actions {
  display: flex;
  gap: 6px;
}
.ai-sb-header-actions button {
  background: none;
  border: none;
  color: #8e8ea0;
  cursor: pointer;
  font-size: 18px;
  padding: 4px 6px;
  border-radius: 4px;
  transition: background 0.15s, color 0.15s;
  line-height: 1;
}
.ai-sb-header-actions button:hover {
  background: rgba(255,255,255,0.08);
  color: #eaeaff;
}

/* ── 消息区域 ── */
.ai-sb-messages {
  flex: 1;
  overflow-y: auto;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scroll-behavior: smooth;
}
.ai-sb-messages::-webkit-scrollbar { width: 5px; }
.ai-sb-messages::-webkit-scrollbar-track { background: transparent; }
.ai-sb-messages::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.12); border-radius: 3px; }

.ai-sb-msg {
  max-width: 88%;
  padding: 10px 14px;
  border-radius: 12px;
  word-wrap: break-word;
  white-space: pre-wrap;
  animation: aiSbFadeIn 0.2s ease;
}
.ai-sb-msg.user {
  align-self: flex-end;
  background: linear-gradient(135deg, #4f6ef7, #6c5ce7);
  color: #fff;
  border-bottom-right-radius: 4px;
}
.ai-sb-msg.assistant {
  align-self: flex-start;
  background: #2a2b45;
  color: #e0e0e0;
  border-bottom-left-radius: 4px;
}
.ai-sb-msg.system {
  align-self: center;
  background: rgba(255, 193, 7, 0.12);
  color: #ffd54f;
  font-size: 12px;
  max-width: 100%;
  text-align: center;
  border-radius: 8px;
}
.ai-sb-msg.error {
  align-self: center;
  background: rgba(244, 67, 54, 0.12);
  color: #ef9a9a;
  font-size: 13px;
  max-width: 100%;
  text-align: center;
  border-radius: 8px;
}

@keyframes aiSbFadeIn {
  from { opacity: 0; transform: translateY(4px); }
  to   { opacity: 1; transform: translateY(0); }
}

/* ── 代码块 ── */
.ai-sb-msg pre {
  background: #12132a;
  border: 1px solid rgba(255,255,255,0.06);
  border-radius: 6px;
  padding: 10px 12px;
  overflow-x: auto;
  font-size: 12px;
  line-height: 1.45;
  margin: 6px 0;
  position: relative;
}
.ai-sb-msg code {
  font-family: "SF Mono", "Fira Code", "Consolas", monospace;
  font-size: 12px;
  background: rgba(255,255,255,0.06);
  padding: 1px 4px;
  border-radius: 3px;
}
.ai-sb-msg pre code {
  background: none;
  padding: 0;
}

/* ── 加载指示器 ── */
.ai-sb-indicator {
  align-self: flex-start;
  background: #2a2b45;
  border-radius: 12px;
  padding: 12px 18px;
  border-bottom-left-radius: 4px;
  display: flex;
  gap: 4px;
  align-items: center;
}
.ai-sb-indicator span {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #6c5ce7;
  animation: aiSbBounce 1.2s ease-in-out infinite;
}
.ai-sb-indicator span:nth-child(2) { animation-delay: 0.2s; }
.ai-sb-indicator span:nth-child(3) { animation-delay: 0.4s; }
@keyframes aiSbBounce {
  0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
  40%           { opacity: 1;   transform: scale(1); }
}

/* ── 底部输入区域 ── */
.ai-sb-footer {
  flex-shrink: 0;
  padding: 8px 12px 12px;
  background: #222348;
  border-top: 1px solid rgba(255,255,255,0.06);
}
.ai-sb-files-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.ai-sb-file-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: rgba(79, 110, 247, 0.15);
  border: 1px solid rgba(79, 110, 247, 0.25);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  color: #b0b8ff;
}
.ai-sb-file-tag .remove {
  cursor: pointer;
  color: #8e8ea0;
  font-size: 13px;
  margin-left: 2px;
}
.ai-sb-file-tag .remove:hover { color: #ef9a9a; }

.ai-sb-input-row {
  display: flex;
  gap: 8px;
  align-items: flex-end;
}
.ai-sb-input-row textarea {
  flex: 1;
  background: #12132a;
  border: 1px solid rgba(255,255,255,0.08);
  border-radius: 8px;
  color: #e0e0e0;
  padding: 8px 12px;
  font-size: 13px;
  font-family: inherit;
  resize: none;
  min-height: 38px;
  max-height: 120px;
  outline: none;
  transition: border-color 0.15s;
}
.ai-sb-input-row textarea:focus {
  border-color: #4f6ef7;
}
.ai-sb-input-row textarea::placeholder {
  color: #5e5e70;
}

.ai-sb-btn {
  background: transparent;
  border: none;
  color: #8e8ea0;
  cursor: pointer;
  padding: 6px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.15s, color 0.15s;
  font-size: 18px;
  line-height: 1;
}
.ai-sb-btn:hover { background: rgba(255,255,255,0.08); color: #eaeaff; }
.ai-sb-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.ai-sb-btn.primary {
  background: #4f6ef7;
  color: #fff;
  width: 38px;
  height: 38px;
  border-radius: 8px;
}
.ai-sb-btn.primary:hover {
  background: #3d5ce5;
}
.ai-sb-btn.primary:disabled {
  background: #383965;
}

/* ── 浮动触发按钮 ── */
#ai-sidebar-toggle {
  position: fixed;
  right: 16px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2147483646;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: linear-gradient(135deg, #4f6ef7, #6c5ce7);
  color: #fff;
  border: none;
  cursor: pointer;
  box-shadow: 0 2px 12px rgba(79, 110, 247, 0.35);
  font-size: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.2s, box-shadow 0.2s;
  opacity: 0;
  pointer-events: none;
}
#ai-sidebar-toggle.show {
  opacity: 1;
  pointer-events: auto;
}
#ai-sidebar-toggle:hover {
  transform: translateY(-50%) scale(1.08);
  box-shadow: 0 4px 20px rgba(79, 110, 247, 0.5);
}

/* ── 问卷模式 ── */
.ai-sb-quiz-btn.active {
  color: #ffd54f !important;
  filter: drop-shadow(0 0 6px rgba(255, 213, 79, 0.6));
  animation: aiSbPulse 2s ease-in-out infinite;
}
.ai-sb-autoselect-btn.active {
  color: #81c784 !important;
  filter: drop-shadow(0 0 6px rgba(129, 199, 132, 0.6));
  animation: aiSbPulse 2s ease-in-out infinite;
}
.ai-sb-pagectx-btn.active {
  color: #81c784 !important;
  filter: drop-shadow(0 0 6px rgba(129, 199, 132, 0.6));
}
.ai-sb-pagectx-btn {
  position: relative;
}
.ai-sb-screenshot-btn.active {
  color: #ffb74d !important;
  filter: drop-shadow(0 0 6px rgba(255, 183, 77, 0.6));
}
.ai-sb-pagectx-btn.disabled {
  color: #8e8ea0 !important;
  filter: none !important;
  animation: none !important;
  opacity: 0.45;
}
.ai-sb-operate-btn.active {
  color: #64b5f6 !important;
  filter: drop-shadow(0 0 6px rgba(100, 181, 246, 0.6));
  animation: aiSbPulse 2s ease-in-out infinite;
}
@keyframes aiSbPulse {
  0%, 100% { opacity: 1; }
  50%      { opacity: 0.5; }
}
.ai-sb-quiz-refresh:hover {
  color: #eaeaff !important;
}
.ai-sb-quiz-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #ffd54f;
  background: rgba(255, 213, 79, 0.1);
  border: 1px solid rgba(255, 213, 79, 0.2);
  border-radius: 4px;
  padding: 1px 8px;
  margin-left: 8px;
}

/* ── 设置模态框 ── */
.ai-sb-modal-overlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(0,0,0,0.55);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  justify-content: center;
  animation: aiSbFadeIn 0.15s ease;
}
.ai-sb-modal {
  background: #1e1f3a;
  border-radius: 14px;
  width: 420px;
  max-width: 92vw;
  max-height: 85vh;
  overflow-y: auto;
  padding: 24px;
  box-shadow: 0 8px 40px rgba(0,0,0,0.5);
}
.ai-sb-modal h2 {
  margin: 0 0 16px;
  font-size: 17px;
  font-weight: 600;
  color: #eaeaff;
}
.ai-sb-modal label {
  display: block;
  font-size: 12px;
  color: #8e8ea0;
  margin-bottom: 3px;
  margin-top: 10px;
}
.ai-sb-modal input,
.ai-sb-modal textarea,
.ai-sb-modal select {
  width: 100%;
  background: #12132a;
  border: 1px solid rgba(255,255,255,0.08);
  border-radius: 6px;
  color: #e0e0e0;
  padding: 8px 10px;
  font-size: 13px;
  font-family: inherit;
  outline: none;
  box-sizing: border-box;
}
.ai-sb-modal input:focus,
.ai-sb-modal textarea:focus {
  border-color: #4f6ef7;
}
.ai-sb-modal textarea {
  resize: vertical;
  min-height: 60px;
}
.ai-sb-modal .hint {
  font-size: 11px;
  color: #6e6e80;
  margin-top: 3px;
}
.ai-sb-modal .btn-row {
  display: flex;
  gap: 8px;
  margin-top: 16px;
  justify-content: flex-end;
}
.ai-sb-modal .btn-row button {
  padding: 8px 18px;
  border-radius: 6px;
  border: none;
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  transition: background 0.15s;
}
.ai-sb-modal .btn-primary {
  background: #4f6ef7;
  color: #fff;
}
.ai-sb-modal .btn-primary:hover { background: #3d5ce5; }
.ai-sb-modal .btn-secondary {
  background: rgba(255,255,255,0.06);
  color: #8e8ea0;
}
.ai-sb-modal .btn-secondary:hover { background: rgba(255,255,255,0.1); }
.ai-sb-modal .btn-danger {
  background: rgba(244,67,54,0.15);
  color: #ef9a9a;
}
.ai-sb-modal .btn-danger:hover { background: rgba(244,67,54,0.25); }

/* ── 截图预览 ── */
.ai-sb-screenshot-preview {
  display: none;
  margin: 6px 8px;
  border-radius: 8px;
  overflow: hidden;
  position: relative;
  background: #12132a;
  border: 1px solid rgba(255,255,255,0.08);
  max-height: 160px;
}
.ai-sb-screenshot-preview.visible {
  display: block;
}
.ai-sb-screenshot-preview img {
  width: 100%;
  height: auto;
  display: block;
  cursor: pointer;
}
.ai-sb-screenshot-preview .preview-overlay {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  background: linear-gradient(transparent, rgba(0,0,0,0.7));
  color: #ccc;
  font-size: 11px;
  padding: 20px 8px 6px;
  pointer-events: none;
}
`;

  // ------------------------------------------------------------------
  // 8b. SVG 图标
  // ------------------------------------------------------------------

  function icon(name, size) {
    const s = size || 18;
    const paths = {
      star: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z',
      robot: 'M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h4a2 2 0 0 1 2 2v1c.6.34 1 .99 1 1.73a2 2 0 0 1 0 3.46c0 .74-.4 1.39-1 1.73V17a2 2 0 0 1-2 2h-4v1.26c.6.35 1 .99 1 1.74a2 2 0 0 1-4 0c0-.75.4-1.39 1-1.74V17H7a2 2 0 0 1-2-2v-1.08A1.99 1.99 0 0 1 4 12a1.99 1.99 0 0 1 1-1.73V9a2 2 0 0 1 2-2h4V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2zM9 14v1h6v-1H9zm0-3v1h6v-1H9z',
      clipboard: 'M12 2a2 2 0 0 1 2 2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2-2zm0 2a1 1 0 0 0-1 1h2a1 1 0 0 0-1-1zM8 6v2h8V6H8zm0 4v2h8v-2H8zm0 4v2h5v-2H8z',
      check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
      cursor: 'M13.64 21.97C13.14 22.21 12.54 22 12.31 21.5L10.13 16.76L7.62 18.78C7.45 18.92 7.24 19 7 19C6.45 19 6 18.55 6 18V3C6 2.45 6.45 2 7 2C7.24 2 7.47 2.09 7.64 2.23L19.14 11.42C19.56 11.73 19.56 12.27 19.14 12.58L14.89 15.97L17.07 20.71C17.31 21.21 17.1 21.81 16.6 22.05L13.64 21.97Z',
      file: 'M6 2c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6H6zm0 18V4h7v5h5v11H6z',
      trash: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
      gear: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
      close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
      refresh: 'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
      plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
      list: 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z',
      book: 'M18 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 18H6V4h2v8l2.5-1.5L13 12V4h5v16z',
      eye: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm0 8a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-12.5C6.27 4.5 1.82 7.73 0 12c1.82 4.27 6.27 7.5 12 7.5s10.18-3.23 12-7.5c-1.82-4.27-6.27-7.5-12-7.5z',
      camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2v11zM12 9a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
    };
    const d = paths[name];
    if (!d) return '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="currentColor"><path d="' + d + '"></path></svg>';
  }


  // ------------------------------------------------------------------
  // 8b. 构建 DOM
  // ------------------------------------------------------------------

  function buildUI() {
    if (document.getElementById('ai-sidebar-overlay')) return;

    GM_addStyle(CSS);

    // ── 浮动按钮 ──
    $toggle = document.createElement('button');
    $toggle.id = 'ai-sidebar-toggle';
    $toggle.title = '打开 AI 助手';
    // 用 DOM API 创建 SVG，避免 innerHTML 命名空间问题
    const ns = 'http://www.w3.org/2000/svg';
    const $svg = document.createElementNS(ns, 'svg');
    $svg.setAttribute('viewBox', '0 0 24 24');
    $svg.setAttribute('width', '22');
    $svg.setAttribute('height', '22');
    $svg.setAttribute('fill', 'currentColor');
    const $path = document.createElementNS(ns, 'path');
    $path.setAttribute('d', 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z');
    $svg.appendChild($path);
    $toggle.appendChild($svg);
    $toggle.addEventListener('click', openSidebar);
    document.body.appendChild($toggle);

    // ── 侧边栏 ──
    $sidebar = document.createElement('div');
    $sidebar.id = 'ai-sidebar-overlay';

    // 头部
    const header = document.createElement('div');
    header.className = 'ai-sb-header';
    // 问卷专用文件选择器
    const quizFileInput = document.createElement('input');
    quizFileInput.type = 'file';
    quizFileInput.multiple = true;
    quizFileInput.accept = '.txt,.md,.json,.csv,.xml,.log,.yaml,.yml,.toml,.ini,.cfg,.conf,.env,.sh,.bash,.zsh,.ps1,.bat,.py,.js,.ts,.jsx,.tsx,.html,.css,.sql,.r,.lua,.rb';
    quizFileInput.style.display = 'none';
    quizFileInput.addEventListener('change', (e) => handleQuizFileSelect(e));
    const quizBankInput = document.createElement('input');
    quizBankInput.type = 'file';
    quizBankInput.multiple = true;
    quizBankInput.accept = '.txt,.md,.json,.csv,.xml,.log,.yaml,.yml,.toml,.ini,.cfg,.conf,.env,.sh,.bash,.zsh,.ps1,.bat,.py,.js,.ts,.jsx,.tsx,.html,.css,.sql,.r,.lua,.rb';
    quizBankInput.style.display = 'none';
    quizBankInput.addEventListener('change', (e) => handleQuizBankSelect(e));

    header.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;width:100%;">
        <span class="ai-sb-header-title">${icon('robot', 16)} AI 助手</span>
        <span class="ai-sb-header-actions" style="margin-left:auto;">
          <button class="ai-sb-btn ai-sb-quiz-btn" title="问卷模式：检测页面变化自动分析">${icon('clipboard')}</button>
          <button class="ai-sb-btn ai-sb-autoselect-btn" title="自动勾选：AI 自动在页面上勾选答案">${icon('check')}</button>
          <button class="ai-sb-btn ai-sb-pagectx-btn active" title="上传网页内容（已开启）">${icon('eye')}</button>
          <button class="ai-sb-btn ai-sb-screenshot-btn" title="📷 截屏发送给 AI（需要视觉模型）">${icon('camera')}</button>
          <button class="ai-sb-btn ai-sb-operate-btn" title="自由操作：AI 可点击、读取页面">${icon('cursor')}</button>
          <button class="ai-sb-btn ai-sb-quizfile-btn" title="上传材料文件（每次筛选后加载）">${icon('file')}</button>
          <button class="ai-sb-btn ai-sb-quizbank-btn" title="上传题库文件（每次全部加载）">${icon('book')}</button>
          <button class="ai-sb-btn ai-sb-history-btn" title="问卷记录与导出">${icon('list')}</button>
          <button class="ai-sb-clear-btn" title="清空对话">${icon('trash')}</button>
          <button class="ai-sb-settings-btn" title="设置">${icon('gear')}</button>
          <button class="ai-sb-close-btn" title="关闭">${icon('close')}</button>
        </span>
      </div>
      <div class="ai-sb-quiz-files" style="display:none;font-size:11px;color:#b0b8ff;padding:2px 0 0 4px;width:100%;gap:4px;flex-wrap:wrap;"></div>
      <div class="ai-sb-quiz-status" style="display:none;font-size:11px;padding:3px 8px 3px 12px;gap:4px;align-items:center;flex-wrap:wrap;color:#b0b8ff;width:100%;box-sizing:border-box;background:rgba(255,213,79,0.04);border-top:1px solid rgba(255,213,79,0.08);">
        <span>${icon('clipboard', 14)}</span>
        <span class="ai-sb-qstatus-text">等待分析</span>
        <button class="ai-sb-btn ai-sb-quiz-refresh" style="font-size:13px;padding:1px 6px;margin-left:auto;" title="手动触发问卷分析">${icon('refresh')}</button>
      </div>
    `;
    $quizFilesContainer = header.querySelector('.ai-sb-quiz-files');
    header.appendChild(quizFileInput);
    header.appendChild(quizBankInput);
    header.querySelector('.ai-sb-close-btn').addEventListener('click', closeSidebar);
    header.querySelector('.ai-sb-screenshot-btn').addEventListener('click', toggleScreenshot);
    header.querySelector('.ai-sb-settings-btn').addEventListener('click', openSettings);
    header.querySelector('.ai-sb-clear-btn').addEventListener('click', clearConversation);
    header.querySelector('.ai-sb-quiz-btn').addEventListener('click', toggleQuizMode);
    header.querySelector('.ai-sb-autoselect-btn').addEventListener('click', toggleAutoSelect);
    header.querySelector('.ai-sb-pagectx-btn').addEventListener('click', togglePageContext);
    header.querySelector('.ai-sb-operate-btn').addEventListener('click', toggleOperate);
    header.querySelector('.ai-sb-quizfile-btn').addEventListener('click', () => quizFileInput.click());
    header.querySelector('.ai-sb-quizbank-btn').addEventListener('click', () => quizBankInput.click());
    header.querySelector('.ai-sb-history-btn').addEventListener('click', showQuizHistory);
    $quizStatus = header.querySelector('.ai-sb-quiz-status');
    header.querySelector('.ai-sb-quiz-refresh').addEventListener('click', () => {
      if (!AppState.quizMode) return;
      if (AppState.quizLocked || AppState.isResponding) {
        forceResetQuiz();
        addSystemMessage('🔄 手动强制重置并重新分析…');
        AppState.quizLastHash = null;
        scheduleQuizQuery();
        return;
      }
      addSystemMessage('🔄 手动刷新，重新分析…');
      AppState.quizLastHash = null;
      scheduleQuizQuery();
    });
    $sidebar.appendChild(header);

    // 截图预览容器
    $screenshotPreview = document.createElement('div');
    $screenshotPreview.className = 'ai-sb-screenshot-preview';
    $screenshotPreview.innerHTML = '<img id="ai-sb-preview-img" src="" alt="截图预览"/><div class="preview-overlay">📷 截图预览（点击放大）</div>';
    $screenshotPreview.addEventListener('click', () => {
      const img = $screenshotPreview.querySelector('img');
      if (img && img.src) {
        window.open(img.src, '_blank');
      }
    });
    $sidebar.appendChild($screenshotPreview);

    // 消息区域
    $messages = document.createElement('div');
    $messages.className = 'ai-sb-messages';
    $sidebar.appendChild($messages);

    // 底部
    const footer = document.createElement('div');
    footer.className = 'ai-sb-footer';

    $filesBar = document.createElement('div');
    $filesBar.className = 'ai-sb-files-bar';
    footer.appendChild($filesBar);

    // 概括进度条（默认隐藏）
    $summaryProgress = document.createElement('div');
    $summaryProgress.className = 'ai-sb-summary-progress';
    $summaryProgress.style.cssText = 'display:none;font-size:11px;color:#8e8ea0;padding:4px 8px;text-align:center;';
    footer.insertBefore($summaryProgress, $filesBar);

    const inputRow = document.createElement('div');
    inputRow.className = 'ai-sb-input-row';

    // 上传按钮（隐藏 file input）
    const uploadBtn = document.createElement('button');
    uploadBtn.className = 'ai-sb-btn';
    uploadBtn.textContent = '📎';
    uploadBtn.title = '上传纯文本文件';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.accept = '.txt,.md,.json,.csv,.xml,.log,.yaml,.yml,.toml,.ini,.cfg,.conf,.env,.sh,.bash,.zsh,.ps1,.bat,.py,.js,.ts,.jsx,.tsx,.html,.css,.sql,.r,.lua,.rb';
    fileInput.style.display = 'none';
    uploadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => handleFileSelect(e));
    inputRow.appendChild(uploadBtn);
    inputRow.appendChild(fileInput);

    // 输入框
    $input = document.createElement('textarea');
    $input.placeholder = '输入问题…（Enter 发送，Shift+Enter 换行）';
    $input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
    // 自动高度
    $input.addEventListener('input', () => {
      $input.style.height = 'auto';
      $input.style.height = Math.min($input.scrollHeight, 120) + 'px';
    });
    inputRow.appendChild($input);

    // 发送按钮
    $sendBtn = document.createElement('button');
    $sendBtn.className = 'ai-sb-btn primary';
    $sendBtn.textContent = '➤';
    $sendBtn.title = '发送';
    $sendBtn.addEventListener('click', sendMessage);
    inputRow.appendChild($sendBtn);

    footer.appendChild(inputRow);
    $sidebar.appendChild(footer);

    document.body.appendChild($sidebar);

    // 加载指示器
    $indicator = document.createElement('div');
    $indicator.className = 'ai-sb-indicator';
    $indicator.innerHTML = '<span></span><span></span><span></span>';
    $indicator.style.display = 'none';
    $messages.appendChild($indicator);

    // 监听 ESC 关闭
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && AppState.sidebarOpen) closeSidebar();
    });
  }

  // ------------------------------------------------------------------
  // 8c. 侧边栏开关
  // ------------------------------------------------------------------

  function openSidebar() {
    AppState.sidebarOpen = true;
    $sidebar.classList.add('open');
    $toggle.classList.remove('show');
    $input.focus();
    // 如果未配置，弹出设置
    if (!AppState.decryptedKey) {
      if (Storage.hasEncryptedKey()) {
        promptPassword();
      } else {
        openSettings();
      }
    }
  }

  function closeSidebar() {
    AppState.sidebarOpen = false;
    $sidebar.classList.remove('open');
    $toggle.classList.add('show');
  }

  // ------------------------------------------------------------------
  // 8d. 消息渲染
  // ------------------------------------------------------------------

  function renderMessage(role, content) {
    const div = document.createElement('div');
    div.className = 'ai-sb-msg ' + role;
    div.textContent = content;
    $messages.insertBefore(div, $indicator);
    scrollToBottom();
    return div;
  }

  /** 简易 Markdown → HTML（代码块 + 行内代码 + 粗斜体 + 链接） */
  function renderMarkdown(text) {
    if (!text) return '';
    // 先转义 HTML 特殊字符
    let html = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // 代码块 ```lang\n...\n```
    html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const langClass = lang ? ` class="lang-${lang}"` : '';
      return `<pre><code${langClass}>${code.trim()}</code></pre>`;
    });

    // 行内代码 `...`
    html = html.replace(/`([^`\n]+?)`/g, '<code>$1</code>');

    // 粗体 **...** 或 __...__
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/__(.+?)__/g, '<strong>$1</strong>');

    // 斜体 *...* 或 _..._
    html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
    html = html.replace(/_(.+?)_/g, '<em>$1</em>');

    // 链接 [text](url)
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

    // 换行
    html = html.replace(/\n/g, '<br>');

    return html;
  }

  function renderMessageHTML(role, htmlContent) {
    const div = document.createElement('div');
    div.className = 'ai-sb-msg ' + role;
    div.innerHTML = htmlContent;
    // 给链接加新窗口
    div.querySelectorAll('a').forEach((a) => {
      a.target = '_blank';
      a.rel = 'noopener';
    });
    $messages.insertBefore(div, $indicator);
    scrollToBottom();
    return div;
  }

  function showLoading() {
    $indicator.style.display = 'flex';
    scrollToBottom();
  }

  function hideLoading() {
    $indicator.style.display = 'none';
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      $messages.scrollTop = $messages.scrollHeight;
    });
  }

  // ------------------------------------------------------------------
  // 8e. 文件 UI
  // ------------------------------------------------------------------

  function renderFileTags() {
    $filesBar.innerHTML = '';
    AppState.uploadedFiles.forEach((f, i) => {
      const tag = document.createElement('span');
      tag.className = 'ai-sb-file-tag';
      tag.innerHTML = `📄 ${escapeHtml(f.name)} (${f.content.length} 字) <span class="remove" data-index="${i}">✕</span>`;
      tag.querySelector('.remove').addEventListener('click', () => {
        removeSummaryFromCache(f.name);
        AppState.uploadedFiles.splice(i, 1);
        renderFileTags();
      });
      $filesBar.appendChild(tag);
    });
  }

  function escapeHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  // ------------------------------------------------------------------
  // 8f. 设置模态框
  // ------------------------------------------------------------------

  let $settingsModal = null;

  function openSettings() {
    closeSettings();
    const config = AppState.config || Storage.loadConfig();

    const overlay = document.createElement('div');
    overlay.className = 'ai-sb-modal-overlay';
    overlay.id = 'ai-sb-settings-overlay';

    const modal = document.createElement('div');
    modal.className = 'ai-sb-modal';

    const hasKey = Storage.hasEncryptedKey();

    modal.innerHTML = `
      <h2>⚙ 设置</h2>

      <label>API 地址</label>
      <input type="url" id="ai-sb-set-api-url" value="${escapeHtml(config.apiUrl)}" placeholder="https://api.openai.com/v1">
      <div class="hint">兼容 OpenAI 的 /chat/completions 端点地址</div>

      <label>API Key</label>
      <input type="password" id="ai-sb-set-api-key" placeholder="${hasKey ? '已加密存储，留空则不变' : '必填'}">
      <div class="hint">密钥将使用主密码加密后存储，不会明文保存</div>

      <label>模型</label>
      <input type="text" id="ai-sb-set-model" value="${escapeHtml(config.model)}" placeholder="gpt-4o-mini">

      <label>主密码 ${hasKey ? '（如需修改请填写）' : ''}</label>
      <input type="password" id="ai-sb-set-password" placeholder="${hasKey ? '输入新密码或留空保持原密码' : '必填，用于加密 API Key'}">
      <input type="password" id="ai-sb-set-password-confirm" placeholder="确认主密码">
      <div class="hint">主密码用于加密/解密 API Key。每次新会话首次使用时需输入。</div>

      <label>系统提示词</label>
      <textarea id="ai-sb-set-system-prompt" rows="4" placeholder="自定义系统提示词">${escapeHtml(config.systemPrompt || DEFAULT_SYSTEM_PROMPT)}</textarea>

      <label>📋 问卷模式提示词</label>
      <textarea id="ai-sb-set-quiz-prompt" rows="3" placeholder="页面变化时自动发送给 AI 的问题">${escapeHtml(config.quizPrompt || DEFAULT_CONFIG.quizPrompt)}</textarea>
      <div class="hint">问卷模式开启后，每次检测到页面内容变化，自动用此提示词向 AI 提问</div>

      <hr style="border:none;border-top:1px solid rgba(255,255,255,0.06);margin:14px 0;">

      <label>🌐 网络搜索接口（第4轮自由发挥使用）</label>
      <input type="url" id="ai-sb-set-search-url" value="${escapeHtml(config.searchUrl || '')}" placeholder="https://api.serpapi.com/search?q={query}&api_key={key}">
      <div class="hint">搜索 URL，用 <code>{query}</code> 代替搜索词，<code>{key}</code> 代替密钥。返回 JSON 需包含 items / organic_results / results 数组</div>
      <input type="password" id="ai-sb-set-search-key" placeholder="搜索 API 密钥（如需）" value="${escapeHtml(config.searchKey || '')}" style="margin-top:6px;">
      <div class="hint">可选，留空则从 URL 中传参。示例：<a href="https://serpapi.com/" target="_blank" rel="noopener" style="color:#4f6ef7;">SerpAPI</a>、<a href="https://developers.google.com/custom-search" target="_blank" rel="noopener" style="color:#4f6ef7;">Google Custom Search</a></div>

      <div class="btn-row">
        <button class="btn-danger" id="ai-sb-clear-data-btn">清除所有数据</button>
        <button class="btn-secondary" id="ai-sb-settings-cancel">取消</button>
        <button class="btn-primary" id="ai-sb-settings-save">保存</button>
      </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    $settingsModal = overlay;

    // 关闭逻辑
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeSettings();
    });
    modal.querySelector('#ai-sb-settings-cancel').addEventListener('click', closeSettings);
    modal.querySelector('#ai-sb-settings-save').addEventListener('click', saveSettings);
    modal.querySelector('#ai-sb-clear-data-btn').addEventListener('click', clearAllData);

    // 焦点
    setTimeout(() => {
      const keyInput = modal.querySelector('#ai-sb-set-api-key');
      if (!hasKey) keyInput.focus();
    }, 100);
  }

  function closeSettings() {
    if ($settingsModal) {
      $settingsModal.remove();
      $settingsModal = null;
    }
  }

  async function saveSettings() {
    const overlay = document.getElementById('ai-sb-settings-overlay');
    if (!overlay) return;

    const apiUrl     = overlay.querySelector('#ai-sb-set-api-url').value.trim();
    const apiKey     = overlay.querySelector('#ai-sb-set-api-key').value.trim();
    const model      = overlay.querySelector('#ai-sb-set-model').value.trim();
    const pwd        = overlay.querySelector('#ai-sb-set-password').value;
    const pwdConf    = overlay.querySelector('#ai-sb-set-password-confirm').value;
    const sysPrompt  = overlay.querySelector('#ai-sb-set-system-prompt').value.trim();
    const quizPrompt = overlay.querySelector('#ai-sb-set-quiz-prompt').value.trim();
    const searchUrl  = overlay.querySelector('#ai-sb-set-search-url').value.trim();
    const searchKey  = overlay.querySelector('#ai-sb-set-search-key').value.trim();

    // 校验
    if (!apiUrl)   { alert('请输入 API 地址'); return; }
    if (!model)    { alert('请输入模型名称'); return; }

    const hasExistingKey = Storage.hasEncryptedKey();
    const keyChanged = apiKey.length > 0;
    const passwordChanged = pwd.length > 0;

    if (passwordChanged && pwd !== pwdConf) { alert('两次输入的密码不一致'); return; }
    if (!hasExistingKey && !keyChanged)     { alert('首次使用，请填写 API Key'); return; }
    if (!hasExistingKey && !passwordChanged) { alert('首次使用，请设置主密码'); return; }

    // 保存明文配置
    const newConfig = {
      apiUrl: apiUrl,
      model:  model,
      systemPrompt: sysPrompt || DEFAULT_SYSTEM_PROMPT,
      quizPrompt: quizPrompt || DEFAULT_CONFIG.quizPrompt,
      searchUrl: searchUrl,
      searchKey: searchKey,
    };
    Storage.saveConfig(newConfig);
    AppState.config = newConfig;

    // 模型变更后更新截屏按钮可见性
    updateScreenshotBtnVisibility();

    // 处理密钥
    let effectivePassword = pwd;
    let effectiveKey = apiKey;

    if (passwordChanged) {
      // 用户提供了新密码
      if (!keyChanged && hasExistingKey) {
        // 只有密码变了，需要先用旧密码解密再重新加密
        // 但我们没有旧密码，所以提示用户
        closeSettings();
        promptPassword(async (oldPwd) => {
          try {
            const enc = Storage.loadEncrypted();
            effectiveKey = await CryptoModule.decrypt(enc, oldPwd);
            // 用新密码重新加密
            const newEnc = await CryptoModule.encrypt(effectiveKey, pwd);
            Storage.saveEncrypted(newEnc);
            AppState.decryptedKey = effectiveKey;
            AppState.passwordCached = true;
            AppState.passwordSession = pwd;
            addSystemMessage('设置已更新 ✅');
          } catch (_) {
            alert('旧密码错误，无法更新密码。请重试。');
          }
        });
        return;
      }
    } else {
      // 密码没变，使用已有
      if (hasExistingKey && !keyChanged) {
        // 没改密码也没改 Key，保持原样
        effectivePassword = AppState.passwordSession || '';
      } else if (hasExistingKey && keyChanged) {
        // 改了 Key 没改密码，使用已有的会话密码
        if (AppState.passwordSession) {
          effectivePassword = AppState.passwordSession;
        } else {
          // 需要用户输入当前密码
          closeSettings();
          promptPassword(async (oldPwd) => {
            effectivePassword = oldPwd;
            const newEnc = await CryptoModule.encrypt(effectiveKey, effectivePassword);
            Storage.saveEncrypted(newEnc);
            AppState.decryptedKey = effectiveKey;
            AppState.passwordCached = true;
            AppState.passwordSession = effectivePassword;
            addSystemMessage('API Key 已更新 ✅');
          });
          return;
        }
      }
    }

    if (effectiveKey) {
      // 加密存储 Key
      try {
        const enc = await CryptoModule.encrypt(effectiveKey, effectivePassword);
        Storage.saveEncrypted(enc);
        AppState.decryptedKey = effectiveKey;
        AppState.passwordCached = true;
        AppState.passwordSession = effectivePassword;
      } catch (e) {
        alert('加密失败: ' + e.message);
        return;
      }
    } else if (hasExistingKey && !passwordChanged && !keyChanged) {
      // 什么都没改
      AppState.decryptedKey = null; // 需要重新解密
      AppState.passwordCached = false;
    }

    closeSettings();
    addSystemMessage('设置已保存 ✅');
  }

  function clearAllData() {
    if (!confirm('确定清除所有数据吗？\n这将删除加密的 API Key 和所有配置。')) return;
    Storage.clearEncrypted();
    const defaults = { ...DEFAULT_CONFIG, systemPrompt: DEFAULT_SYSTEM_PROMPT, searchUrl: '', searchKey: '' };
    Storage.saveConfig(defaults);
    AppState.config = defaults;
    AppState.decryptedKey = null;
    AppState.passwordCached = false;
    AppState.passwordSession = null;
    closeSettings();
    addSystemMessage('所有数据已清除，请重新配置 ⚙');
    openSettings();
  }

  function clearConversation() {
    if (AppState.messages.length === 0) return;
    if (!confirm('确定清空当前对话吗？')) return;
    AppState.messages = [];
    // 清空消息区域（保留指示器）
    Array.from($messages.children).forEach((child) => {
      if (child !== $indicator) child.remove();
    });
    renderFileTags();
    addSystemMessage('对话已清空 🗑');
  }

  // ------------------------------------------------------------------
  // 8g. 密码弹窗
  // ------------------------------------------------------------------

  function promptPassword(onSuccess) {
    const overlay = document.createElement('div');
    overlay.className = 'ai-sb-modal-overlay';

    const modal = document.createElement('div');
    modal.className = 'ai-sb-modal';
    modal.style.width = '340px';

    modal.innerHTML = `
      <h2>🔐 输入主密码</h2>
      <p style="color:#8e8ea0;font-size:13px;margin:0 0 12px;">请输入主密码以解密 API Key</p>
      <input type="password" id="ai-sb-pwd-input" placeholder="主密码" style="width:100%;box-sizing:border-box;">
      <div id="ai-sb-pwd-error" style="color:#ef9a9a;font-size:12px;margin-top:6px;display:none;"></div>
      <div class="btn-row" style="margin-top:16px;">
        <button class="btn-secondary" id="ai-sb-pwd-cancel">取消</button>
        <button class="btn-primary" id="ai-sb-pwd-confirm">确认</button>
      </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const pwdInput = modal.querySelector('#ai-sb-pwd-input');
    const errorEl  = modal.querySelector('#ai-sb-pwd-error');
    const confirmBtn = modal.querySelector('#ai-sb-pwd-confirm');
    const cancelBtn  = modal.querySelector('#ai-sb-pwd-cancel');

    function dismiss() { overlay.remove(); }

    async function handleConfirm() {
      const pwd = pwdInput.value;
      if (!pwd) { showPwdError('请输入密码'); return; }
      try {
        const enc = Storage.loadEncrypted();
        if (!enc) { showPwdError('未找到加密数据，请先配置'); return; }
        const key = await CryptoModule.decrypt(enc, pwd);
        AppState.decryptedKey = key;
        AppState.passwordCached = true;
        AppState.passwordSession = pwd;
        dismiss();
        if (onSuccess) onSuccess(pwd);
        else addSystemMessage('🔓 API Key 已解密，可以开始对话');

        // 如果问卷模式已标记开启但还没启动观察器，立即启动
        if (AppState.quizMode && !quizObserver) {
          startQuizObserver();
          updateQuizButtonUI(true);
          scheduleQuizQuery();
        }
      } catch (_) {
        showPwdError('密码错误，请重试');
      }
    }

    function showPwdError(msg) {
      errorEl.textContent = msg;
      errorEl.style.display = 'block';
    }

    pwdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleConfirm();
    });
    confirmBtn.addEventListener('click', handleConfirm);
    cancelBtn.addEventListener('click', dismiss);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) dismiss(); });

    setTimeout(() => pwdInput.focus(), 100);
  }

  // ================================================================
  // 8h. 问卷模式
  // ================================================================

  let quizObserver     = null;
  let quizDebounceId   = null;
  let quizRequestAbort = null;
  let quizSafetyTimer  = null; // 防卡死超时定时器

  /**
   * 切换问卷模式
   */
  function toggleQuizMode() {
    if (!AppState.decryptedKey) {
      if (Storage.hasEncryptedKey()) {
        promptPassword(() => { doToggleQuizMode(); });
      } else {
        openSettings();
        addSystemMessage('⚠️ 请先完成 API 配置再启用问卷模式');
      }
      return;
    }
    doToggleQuizMode();
  }

  function doToggleQuizMode() {
    AppState.quizMode = !AppState.quizMode;
    if (AppState.quizMode) {
      startQuizObserver();
      updateQuizButtonUI(true);
      updateQuizStatus('等待分析');
      addSystemMessage('📋 问卷模式已开启 — 检测到页面变化后将自动分析题目');
      // 立即触发一次
      scheduleQuizQuery();
    } else {
      stopQuizObserver();
      updateQuizButtonUI(false);
      updateQuizStatus('已关闭');
      // 取消待发请求
      if (quizRequestAbort) { quizRequestAbort.abort(); quizRequestAbort = null; }
      addSystemMessage('📋 问卷模式已关闭');
    }
    // 不再持久化状态，每次新页面默认关闭
  }

  function updateQuizButtonUI(active) {
    const btn = document.querySelector('.ai-sb-quiz-btn');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.title = active ? '问卷模式（进行中）' : '问卷模式：检测页面变化自动分析';
    }
  }

  /** 更新问卷状态栏 */
  function updateQuizStatus(text) {
    const statusText = document.querySelector('.ai-sb-qstatus-text');
    if (statusText) statusText.textContent = text;
    if ($quizStatus) {
      $quizStatus.style.display = AppState.quizMode ? 'flex' : 'none';
    }
  }

  /** 清空问卷聊天记录（每道新题前调用） */
  function clearQuizMessages() {
    AppState.messages = [];
    Array.from($messages.children).forEach((child) => {
      if (child !== $indicator) child.remove();
    });
    renderFileTags();
  }
  /** 显示问卷历史记录与导出对话框 */
  function showQuizHistory() {
    if ($settingsModal) closeSettings();
    const overlay = document.createElement('div');
    overlay.className = 'ai-sb-modal-overlay';

    const modal = document.createElement('div');
    modal.className = 'ai-sb-modal';
    modal.style.width = '580px';
    modal.style.maxWidth = '96vw';
    modal.style.maxHeight = '85vh';
    modal.style.display = 'flex';
    modal.style.flexDirection = 'column';

    modal.innerHTML = '<h2 style="display:flex;align-items:center;gap:6px;"><span>' + icon('list', 20) + '</span> 问卷记录 <span style="font-size:12px;color:#8e8ea0;font-weight:400;">(' + AppState.quizHistory.length + ' 条)</span></h2>';

    const toolRow = document.createElement('div');
    toolRow.style.cssText = 'display:flex;gap:6px;margin-bottom:10px;flex-shrink:0;';
    toolRow.innerHTML = '' +
      '<button class="btn-primary" id="ai-sb-history-json" style="padding:6px 14px;font-size:12px;">导出 JSON</button>' +
      '<button class="btn-primary" id="ai-sb-history-md" style="padding:6px 14px;font-size:12px;">导出 Markdown</button>' +
      '<button class="btn-danger" id="ai-sb-history-clear" style="padding:6px 14px;font-size:12px;margin-left:auto;">清空记录</button>' +
      '<button class="btn-secondary" id="ai-sb-history-close-modal" style="padding:6px 14px;font-size:12px;">关闭</button>';
    modal.appendChild(toolRow);

    const listContainer = document.createElement('div');
    listContainer.style.cssText = 'flex:1;overflow-y:auto;min-height:0;';

    if (AppState.quizHistory.length === 0) {
      listContainer.innerHTML = '<div style="text-align:center;padding:30px 0;color:#6e6e80;font-size:13px;">暂无问卷记录</div>';
    } else {
      for (const item of AppState.quizHistory) {
        const entry = document.createElement('div');
        entry.style.cssText = 'border:1px solid rgba(255,255,255,0.06);border-radius:6px;margin-bottom:8px;overflow:hidden;';

        const header = document.createElement('div');
        header.style.cssText = 'cursor:pointer;padding:8px 10px;display:flex;gap:8px;align-items:center;';
        header.innerHTML = '' +
          '<span style="color:#ffd54f;font-weight:600;font-size:13px;">#' + item.index + '</span>' +
          '<span style="color:#8e8ea0;font-size:11px;">' + escapeHtml(item.timestamp) + '</span>' +
          '<span style="color:#8e8ea0;font-size:11px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(item.aiAnswer.replace(/[\n]/g, ' ').slice(0, 60)) + '</span>' +
          '<span style="color:#6e6e80;font-size:11px;">展开 ▾</span>';

        const body = document.createElement('div');
        body.style.cssText = 'display:none;padding:8px 10px;border-top:1px solid rgba(255,255,255,0.06);font-size:12px;';

        const pageLabel = document.createElement('div');
        pageLabel.style.cssText = 'color:#b0b8ff;margin-bottom:3px;font-size:11px;';
        pageLabel.textContent = '【页面内容】';
        body.appendChild(pageLabel);

        const pageContent = document.createElement('div');
        pageContent.style.cssText = 'color:#8e8ea0;margin-bottom:8px;white-space:pre-wrap;max-height:180px;overflow-y:auto;font-size:11px;line-height:1.4;';
        pageContent.textContent = item.pageContent;
        body.appendChild(pageContent);

        const answerLabel = document.createElement('div');
        answerLabel.style.cssText = 'color:#81c784;margin-bottom:3px;font-size:11px;';
        answerLabel.textContent = '【AI 答案】';
        body.appendChild(answerLabel);

        // 结构化答案摘要
        if (item.parsedAnswer) {
          const summaryRow = document.createElement('div');
          summaryRow.style.cssText = 'margin-bottom:6px;padding:4px 8px;background:rgba(255,255,255,0.04);border-radius:4px;font-size:12px;line-height:1.6;';
          let summaryHtml = '';
          if (item.parsedAnswer.reason) {
            summaryHtml += '<div style="color:#e0e0e0;margin-bottom:4px;white-space:pre-wrap;">' + escapeHtml(item.parsedAnswer.reason) + '</div>';
          }
          if (item.parsedAnswer.notInBank) {
            summaryHtml += '<span style="color:#ffa726;font-weight:600;">📚 题库未收录本题</span>';
          } else if (item.parsedAnswer.answer && !item.parsedAnswer.insufficient) {
            summaryHtml += '<span style="color:#81c784;font-weight:600;">答案：</span><span style="color:#e0e0e0;">' + escapeHtml(item.parsedAnswer.answer) + '</span>' +
              (item.parsedAnswer.reference ? '<br><span style="color:#b0b8ff;font-weight:600;">参考：</span><span style="color:#b0b8ff;">' + escapeHtml(item.parsedAnswer.reference) + '</span>' : '');
          } else if (item.parsedAnswer.insufficient) {
            summaryHtml += '<span style="color:#ff8a80;">信息不足，无法确定答案</span>';
          }
          summaryRow.innerHTML = summaryHtml;
          body.appendChild(summaryRow);
        }

        const answerContent = document.createElement('div');
        answerContent.style.cssText = 'color:#e0e0e0;white-space:pre-wrap;font-size:11px;line-height:1.4;';
        answerContent.textContent = item.aiAnswer;
        body.appendChild(answerContent);

        header.addEventListener('click', () => {
          const isHidden = body.style.display === 'none';
          body.style.display = isHidden ? 'block' : 'none';
          header.querySelector('span:last-child').textContent = isHidden ? '收起 ▴' : '展开 ▾';
        });

        entry.appendChild(header);
        entry.appendChild(body);
        listContainer.appendChild(entry);
      }
    }

    modal.appendChild(listContainer);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    // Event handlers
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    modal.querySelector('#ai-sb-history-close-modal').addEventListener('click', () => overlay.remove());
    modal.querySelector('#ai-sb-history-json').addEventListener('click', () => exportQuizHistory('json'));
    modal.querySelector('#ai-sb-history-md').addEventListener('click', () => exportQuizHistory('markdown'));
    modal.querySelector('#ai-sb-history-clear').addEventListener('click', () => {
      if (confirm('确定清空所有问卷记录吗？')) {
        AppState.quizHistory = [];
        Storage.saveQuizHistory([]);
        overlay.remove();
        addSystemMessage('🗑 问卷记录已清空');
      }
    });

    // Keyboard handler
    const keyHandler = (e) => { if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', keyHandler); } };
    document.addEventListener('keydown', keyHandler);
  }

  /** 导出问卷记录 */
  function exportQuizHistory(format) {
    if (AppState.quizHistory.length === 0) {
      addSystemMessage('⚠️ 暂无问卷记录可导出');
      return;
    }

    let text = '';
    if (format === 'json') {
      // JSON 导出：展开结构化字段，便于后续处理
      const exportData = AppState.quizHistory.map(item => ({
        index: item.index,
        timestamp: item.timestamp,
        pageContent: item.pageContent,
        aiAnswer: item.aiAnswer,
        reason: item.parsedAnswer?.reason || '',
        answer: item.parsedAnswer?.answer || '',
        reference: item.parsedAnswer?.reference || '',
        insufficient: item.parsedAnswer?.insufficient || false,
        notInBank: item.parsedAnswer?.notInBank || false,
      }));
      text = JSON.stringify(exportData, null, 2);
    } else {
      // Markdown
      const lines = [];
      lines.push('# 问卷记录');
      lines.push('');
      for (const item of AppState.quizHistory) {
        lines.push('## 第 ' + item.index + ' 题 (' + item.timestamp + ')');
        lines.push('');
        lines.push('### 页面内容');
        lines.push('');
        lines.push(item.pageContent);
        lines.push('');
        if (item.parsedAnswer) {
          if (item.parsedAnswer.reason) {
            lines.push('### 分析');
            lines.push('');
            lines.push(item.parsedAnswer.reason);
            lines.push('');
          }
          if (item.parsedAnswer.notInBank) {
            lines.push('**📚 题库未收录本题**');
            lines.push('');
          } else if (!item.parsedAnswer.insufficient) {
            lines.push('### 答案');
            lines.push('');
            lines.push(item.parsedAnswer.answer);
            lines.push('');
            if (item.parsedAnswer.reference) {
              lines.push('**参考：** ' + item.parsedAnswer.reference);
              lines.push('');
            }
          } else {
            lines.push('**信息不足，无法确定答案**');
            lines.push('');
          }
        }
        lines.push('### AI 原始回复');
        lines.push('');
        lines.push(item.aiAnswer);
        lines.push('');
        lines.push('---');
        lines.push('');
      }
      text = lines.join('\n');
    }

    // Download as file
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const ext = format === 'json' ? 'json' : 'md';
    const filename = 'quiz-history-' + timestamp + '.' + ext;
    const blob = new Blob([text], { type: format === 'json' ? 'application/json' : 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    addSystemMessage('✅ 问卷记录已导出：' + filename + '（共 ' + AppState.quizHistory.length + ' 条）');
  }


  // ---------------------------------------------------------------
  // 8i. 自动勾选
  // ---------------------------------------------------------------

  function toggleAutoSelect() {
    AppState.autoSelect = !AppState.autoSelect;
    const btn = document.querySelector('.ai-sb-autoselect-btn');
    if (btn) {
      btn.classList.toggle('active', AppState.autoSelect);
      btn.title = AppState.autoSelect ? '自动勾选（已开启）' : '自动勾选：AI 自动在页面上勾选答案';
    }
    addSystemMessage(AppState.autoSelect
      ? '✅ 自动勾选已开启 — AI 回复后将自动在页面勾选答案'
      : '自动勾选已关闭');
  }

  // ---------------------------------------------------------------
  // 8j. 自由操作模式
  // ---------------------------------------------------------------

  function updateScreenshotBtnVisibility() {
    const btn = document.querySelector('.ai-sb-screenshot-btn');
    if (btn) btn.style.display = '';
  }

  function updateScreenshotPreview() {
    if (!$screenshotPreview) return;
    const img = $screenshotPreview.querySelector('img');
    if (AppState.screenshot) {
      img.src = AppState.screenshot.data;
      $screenshotPreview.classList.add('visible');
    } else {
      img.src = '';
      $screenshotPreview.classList.remove('visible');
    }
  }

  async function toggleScreenshot() {
    if (AppState.screenshot) {
      // 已有截图，点击清除
      AppState.screenshot = null;
      AppState.screenshotElements = [];
      const btn = document.querySelector('.ai-sb-screenshot-btn');
      if (btn) {
        btn.classList.remove('active');
        btn.title = '📷 截屏发送给 AI（需要视觉模型）';
      }
      updateScreenshotPreview();
      addSystemMessage('📸 截图已清除');
      return;
    }
    try {
      addSystemMessage('📸 正在截取页面…');
      const shot = await captureScreenshot();
      AppState.screenshot = shot;
      // 同时收集当前视口的可交互元素
      AppState.screenshotElements = collectViewportInteractiveElements();
      updateScreenshotPreview();
      addSystemMessage('📸 已识别 ' + AppState.screenshotElements.length + ' 个可点击元素，可发送 #点击:元素序号:N 来点击');
      const btn = document.querySelector('.ai-sb-screenshot-btn');
      if (btn) {
        btn.classList.add('active');
        btn.title = '📸 已截屏，点击清除';
      }
      // 估算大小
      const sizeKB = Math.round(shot.data.length * 0.75 / 1024);
      addSystemMessage('📸 截图完成（约 ' + sizeKB + ' KB），发送消息时将附带截图');
    } catch (e) {
      addSystemMessage('❌ 截图失败: ' + e.message);
    }
  }

  function togglePageContext() {
    AppState.includePageContext = !AppState.includePageContext;
    const btn = document.querySelector('.ai-sb-pagectx-btn');
    if (btn) {
      if (AppState.includePageContext) {
        btn.classList.add('active');
        btn.classList.remove('disabled');
        btn.title = '上传网页内容（已开启）';
      } else {
        btn.classList.remove('active');
        btn.classList.add('disabled');
        btn.title = '不上传网页内容（已关闭）';
      }
    }
    addSystemMessage(AppState.includePageContext
      ? '🌐 网页内容已开启 — 每次发送消息时将包含页面内容'
      : '🌐 网页内容已关闭 — AI 只能看到你的消息，不会上传页面文本');
  }

  function toggleOperate() {
    AppState.autoOperate = !AppState.autoOperate;
    const btn = document.querySelector('.ai-sb-operate-btn');
    if (btn) {
      btn.classList.toggle('active', AppState.autoOperate);
      btn.title = AppState.autoOperate ? '自由操作（已开启）' : '自由操作：AI 可点击、读取页面';
    }
    addSystemMessage(AppState.autoOperate
      ? '🖱 自由操作已开启 — AI 回复后可点击页面元素、读取页面状态'
      : '自由操作已关闭');
  }

  /**
   * 处理自由操作命令：在正常对话中执行 AI 的操作指令
   */
  function handleOperateCommands(aiResponse) {
    if (!aiResponse || !AppState.autoOperate) return;
    const lines = aiResponse.split('\n');
    let hasAction = false;

    // 执行点击命令（复用自动勾选的解析和匹配逻辑）
    const clickAnswers = [];
    for (const line of lines) {
      const t = line.trim();
      // #点击:元素序号:N 格式（基于截屏的点击）
      const idxMatch = t.match(/^#点击[:：]\s*元素序号[:：]\s*(\d+)/);
      if (idxMatch) {
        const idx = parseInt(idxMatch[1]);
        const elements = AppState.screenshotElements || [];
        const target = elements.find(e => e.index === idx);
        if (target) {
          // 用中心坐标找到真正的 DOM 元素并点击
          const el = document.elementFromPoint(target.centerX, target.centerY);
          if (el) {
            clickAnswers.push('__element_ref__' + idx);
            hasAction = true;
          }
        }
        continue;
      }
      // #点击:文本 格式
      const clickMatch = t.match(/^#点击[:：]\s*(.+)/);
      if (clickMatch) {
        clickAnswers.push(clickMatch[1].trim());
        hasAction = true;
        continue;
      }
      // #A / #1:A / #A,B,C 格式
      const hashMatch = t.match(/^#(\d*):?\s*([\w,.一-鿿一-鿿 ()（）\-]+)/);
      if (hashMatch) hashMatch[2].split(/[,，、]/).forEach(s => {
        const p = s.trim();
        if (p && p !== '信息不足') {
          // 处理连写字母：如 "ABC" → A, B, C
          if (/^[A-Za-z]{2,}$/.test(p)) {
            for (const ch of p) {
              if (/^[A-Za-z]$/.test(ch)) clickAnswers.push(ch.toUpperCase());
            }
          } else {
            clickAnswers.push(p);
          }
          hasAction = true;
        }
      });
    }

    if (clickAnswers.length > 0) {
      addSystemMessage('[操作] 解析到点击指令: ' + clickAnswers.join(', '));
      setTimeout(() => doExecuteAnswers(clickAnswers, true), 200);
    }

    // 执行 #读取 命令：重新获取页面内容并添加到上下文
    if (/^#读取\s*$/m.test(aiResponse)) {
      hasAction = true;
      setTimeout(async () => {
        const pageText = await extractPageTextWithRetry();
        const truncated = truncateText(pageText, MAX_CONTEXT_CHARS);
        addSystemMessage('📖 页面已重新读取，当前内容:\n\n' + truncated.slice(0, 1000) + (truncated.length > 1000 ? '\n\n…（截断，共 ' + pageText.length + ' 字）' : ''));
      }, 300);
    }

    if (!hasAction) return;
  }

  /**
   * 从文本中尝试解析 JSON 格式的答案
   * 格式：{"reason": "...", "answers": ["A", "C"], "answer": "AC", "reference": "..."}
   * 或 {"insufficient": true, "reason": "..."}
   */
  function tryParseJSONAnswers(text) {
    // 遍历查找所有 {...} 块，返回第一个符合答案格式的 JSON
    const regex = /\{[\s\S]*?\}/g;
    let match;
    while ((match = regex.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && (Array.isArray(parsed.answers) || typeof parsed.insufficient === 'boolean' || typeof parsed.notInBank === 'boolean')) {
          // 返回增强后的结构，包含 reason, answer, reference（如果 AI 提供了）
          const ans = parsed.answers || [];
          const a = parsed.answer || '';
          return {
            reason: parsed.reason || '',
            answers: ans.length > 0 ? ans : (a ? [a] : []),
            insufficient: parsed.insufficient || false,
            notInBank: parsed.notInBank || false,
            answer: a || (ans.length > 0 ? ans.join('') : ''),
            reference: parsed.reference || '',
          };
        }
      } catch (_) {}
    }
    return null;
  }

  /**
   * 检测多选题是否命中了 radio 按钮（单选题控件），导致多选时互相覆盖
   */
  function detectRadioConflict(answers) {
    if (!answers || answers.length <= 1) return false;
    const inputs = document.querySelectorAll('input[type="radio"]');
    if (inputs.length === 0) return false;
    for (const ans of answers) {
      const a = ans.toUpperCase();
      if (a.length !== 1 || !/^[A-Z]$/i.test(a)) continue;
      for (const input of inputs) {
        const label = document.querySelector('label[for="' + input.id + '"]');
        const parentLabel = input.closest('label');
        const text = label ? label.textContent.trim()
                   : parentLabel ? parentLabel.textContent.trim()
                   : input.parentElement ? input.parentElement.textContent.trim()
                   : '';
        if (/^\s*[A-Za-z][.、)．\s]/.test(text)) {
          const m = text.match(/^\s*([A-Za-z])/);
          if (m && m[1].toUpperCase() === a) return true;
        }
      }
    }
    return false;
  }

  /**
   * 从 AI 回复中解析答案，并在页面上执行勾选操作
   * @param {string} aiResponse - AI 的完整回复
   */
  function executeAnswers(aiResponse) {
    if (!aiResponse) return;

    // 先尝试 JSON 格式解析（推荐格式，更可靠）
    const jsonAns = tryParseJSONAnswers(aiResponse);
    if (jsonAns) {
      if (jsonAns.insufficient) {
        addSystemMessage('[auto] AI 判定信息不足，跳过自动勾选');
        return;
      }
      if (jsonAns.answers && Array.isArray(jsonAns.answers) && jsonAns.answers.length > 0) {
        const answers = jsonAns.answers.map(a => String(a).trim()).filter(Boolean);
        // 检测 radio 冲突：多选时如果目标选项是 radio 按钮，后选的会覆盖先选的
        if (detectRadioConflict(answers)) {
          addSystemMessage('⚠️ 多选题疑似使用 radio 按钮（单选题控件），多次点击会互相覆盖。如果平台使用 checkbox 请忽略此警告');
        }
        addSystemMessage('[auto] 解析到答案: ' + answers.join(', '));
        setTimeout(() => { doExecuteAnswers(answers); }, 200);
        return;
      }
    }

    // 原有 # 格式解析（作为 fallback）
    const answerLines = [];
    for (const line of aiResponse.split('\n')) {
      const t = line.trim();
      const m = t.match(/^#(\d*):?\s*([\w,.一-鿿一-鿿 ()（）\-]+)/);
      if (m) answerLines.push({ raw: m[2], label: m[1] || '' });
    }

    if (answerLines.length === 0) {
      const fallback = aiResponse.match(/(?:答案|选择|选项|正确)[:：]\s*([\w,.一-鿿一-鿿 ()（）\-]+)/);
      if (fallback) {
        answerLines.push({ raw: fallback[1].replace(/[,，]/g, ','), label: '' });
      }
    }

    if (answerLines.length === 0) {
      addSystemMessage('[auto] 未检测到可执行的答案格式，跳过');
      return;
    }

    // 拉平所有答案项
    const answers = [];
    for (const al of answerLines) {
      const parts = al.raw.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
      for (const p of parts) {
        if (/信息不足/.test(p)) continue; // 跳过信息不足标记
        // 处理连写字母：如 "ABC" → A, B, C（多选题常见格式）
        if (/^[A-Za-z]{2,}$/.test(p)) {
          for (const ch of p) {
            if (/^[A-Za-z]$/.test(ch)) answers.push(ch.toUpperCase());
          }
        } else {
          answers.push(p);
        }
      }
    }
    if (answers.length === 0) return;

    // 检测 radio 冲突（复用函数）
    if (detectRadioConflict(answers)) {
      addSystemMessage('⚠️ 多选题疑似使用 radio 按钮（单选题控件），多次点击会互相覆盖。如果平台使用 checkbox 请忽略此警告');
    }

    addSystemMessage('[auto] 解析到答案: ' + answers.join(', '));

    // 短暂延迟让页面稳定
    setTimeout(() => { doExecuteAnswers(answers); }, 200);
  }

  /**
   * 上传问卷专用文件
   */
  async function handleQuizBankSelect(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    for (const file of files) {
      if (!isTextFile(file)) {
        addSystemMessage('[题库] 跳过不支持的文件: ' + file.name + '（仅支持纯文本）');
        continue;
      }
      try {
        const content = await readFileAsText(file);
        if (content.length === 0) {
          addSystemMessage('[题库] 文件为空: ' + file.name);
          continue;
        }
        AppState.quizBank.push({ name: file.name, content, noSummary: true });
        addSystemMessage('📚 [题库] 已加载: ' + file.name + '（' + content.length + ' 字，每次自动加载）');
      } catch (err) {
        addSystemMessage('[题库] ' + err.message);
      }
    }
    renderQuizFileTags();
    event.target.value = '';
  }

  async function handleQuizFileSelect(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    for (const file of files) {
      if (!isTextFile(file)) {
        addSystemMessage('[quiz] 跳过不支持的文件: ' + file.name + '（仅支持纯文本）');
        continue;
      }
      try {
        const content = await readFileAsText(file);
        if (content.length === 0) {
          addSystemMessage('[quiz] 问卷文件为空: ' + file.name);
          continue;
        }
        AppState.quizFiles.push({ name: file.name, content, noSummary: true });
        addSystemMessage('[quiz] 已加载文件: ' + file.name + '（' + content.length + ' 字）');
      } catch (err) {
        addSystemMessage('[quiz] ' + err.message);
      }
    }
    renderQuizFileTags();
    event.target.value = '';
  }

  function renderQuizFileTags() {
    const container = $quizFilesContainer;
    if (!container) return;
    const hasBank = AppState.quizBank.length > 0;
    const hasFiles = AppState.quizFiles.length > 0;
    if (!hasBank && !hasFiles) {
      container.style.display = 'none';
      return;
    }
    container.style.display = 'flex';
    container.innerHTML = '';

    const MAX_VISIBLE = 3;
    const allItems = [];

    // 题库文件
    for (let i = 0; i < AppState.quizBank.length; i++) {
      const f = AppState.quizBank[i];
      const tag = document.createElement('span');
      tag.style.cssText = 'display:inline-flex;align-items:center;gap:2px;background:rgba(255,213,79,0.12);border:1px solid rgba(255,213,79,0.25);border-radius:3px;padding:1px 6px;font-size:11px;color:#ffe082;';
      tag.innerHTML = escapeHtml(f.name) + ' (' + f.content.length + '字) <span style="cursor:pointer;color:#ef9a9a;margin-left:4px;">✕</span>';
      tag.querySelector('span').addEventListener('click', ((idx, fileName) => {
        return () => {
          removeSummaryFromCache(fileName);
          AppState.quizBank.splice(idx, 1);
          renderQuizFileTags();
        };
      })(i, f.name));
      const iconSpan = document.createElement('span');
      iconSpan.innerHTML = '📚';
      tag.insertBefore(iconSpan, tag.firstChild);
      allItems.push(tag);
    }

    // 材料文件
    for (let i = 0; i < AppState.quizFiles.length; i++) {
      const f = AppState.quizFiles[i];
      const tag = document.createElement('span');
      tag.style.cssText = 'display:inline-flex;align-items:center;gap:2px;background:rgba(79,110,247,0.15);border:1px solid rgba(79,110,247,0.25);border-radius:3px;padding:1px 6px;font-size:11px;';
      tag.innerHTML = '📁 ' + escapeHtml(f.name) + ' (' + f.content.length + '字) <span style="cursor:pointer;color:#ef9a9a;margin-left:2px;">✕</span>';
      tag.querySelector('span').addEventListener('click', ((idx, fileName) => {
        return () => {
          removeSummaryFromCache(fileName);
          AppState.quizFiles.splice(idx, 1);
          renderQuizFileTags();
        };
      })(i, f.name));
      allItems.push(tag);
    }

    // 超出限制时折叠
    let expanded = false;
    const renderVisible = () => {
      // 清除所有已有的 tag，只保留前 MAX_VISIBLE 个可见的
      while (container.firstChild) container.removeChild(container.firstChild);
      const visible = expanded ? allItems : allItems.slice(0, MAX_VISIBLE);
      for (const item of visible) container.appendChild(item);

      if (allItems.length > MAX_VISIBLE) {
        const toggle = document.createElement('span');
        toggle.style.cssText = 'display:inline-flex;align-items:center;gap:2px;cursor:pointer;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);border-radius:3px;padding:0 6px;font-size:11px;color:#8e8ea0;user-select:none;';
        toggle.textContent = expanded
          ? '▲ 收起 (' + allItems.length + ' 个)'
          : '+ ' + (allItems.length - MAX_VISIBLE) + ' 个文件';
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          expanded = !expanded;
          renderVisible();
        });
        container.appendChild(toggle);
      }
    };
    renderVisible();
  }

  function doExecuteAnswers(answers, skipNext) {
    let clicked = 0;
    const failed = [];
    const candidates = collectInteractiveElements();
    const screenshotElements = AppState.screenshotElements || [];

    // 异步逐个点击，每个间隔 250ms 让页面有时间处理
    const clickNext = (idx) => {
      if (idx >= answers.length) {
        if (clicked > 0) {
          const failMsg = failed.length > 0 ? '，' + failed.length + ' 个未匹配 (' + failed.join(', ') + ')' : '';
          addSystemMessage('[auto] 已在页面勾选 ' + clicked + ' 个选项' + failMsg);
          // 有未匹配的选项时，等待人工确认，不自动下一题
          if (failed.length === 0 && !skipNext) {
            setTimeout(clickNextButton, 500);
          } else {
            addSystemMessage('[auto] 存在未匹配的选项，等待人工确认，跳过自动下一题');
          }
        } else {
          addSystemMessage('[auto] 未能自动勾选任何选项，请手动检查');
        }
        return;
      }
      // 处理基于截屏的元素序号点击
      const refMatch = answers[idx].match(/^__element_ref__(\d+)$/);
      if (refMatch) {
        const refIdx = parseInt(refMatch[1]);
        const target = screenshotElements.find(e => e.index === refIdx);
        if (target) {
          const el = document.elementFromPoint(target.centerX, target.centerY);
          if (el) {
            safeClick(el);
            clicked++;
            addSystemMessage('[auto] 已点击元素 #' + refIdx + ' (' + target.tag + ': ' + target.text.slice(0, 20) + ')');
          } else {
            failed.push(answers[idx]);
          }
        } else {
          failed.push(answers[idx]);
        }
      } else if (findAndClickElement(answers[idx], candidates)) {
        clicked++;
      } else {
        failed.push(answers[idx]);
      }
      setTimeout(() => clickNext(idx + 1), 250);
    };
    clickNext(0);
  }

  /**
   * 尝试在页面上查找并点击"下一题"按钮
   */
  function clickNextButton() {
    // 常见"下一题"按钮的文本和选择器
    const nextPatterns = [
      // 文本匹配
      ...Array.from(document.querySelectorAll('button, a, div, span, [role="button"]')).filter(el => {
        const t = el.textContent.trim();
        const nextKeyword = /^(下一题|下一道|下一道题|下一题|继续|Next|Continue|下一頁|提交|确定|確定)$/i;
        return nextKeyword.test(t);
      }),
      // class/ID 中含 next/next-question/submit
      ...document.querySelectorAll('[class*="next"]:not([class*="disabled"]):not([class*="hidden"]), ' +
        '[id*="next"]:not([class*="disabled"]):not([class*="hidden"]), ' +
        '[class*="submit"]:not([class*="disabled"]):not([class*="hidden"]), ' +
        '[id*="submit"]:not([class*="disabled"]):not([class*="hidden"]), ' +
        '[class*="continue"]:not([class*="disabled"]):not([class*="hidden"]), ' +
        '[id*="continue"]:not([class*="disabled"]):not([class*="hidden"])'),
      // aria-label 含下一题/next
      ...document.querySelectorAll('[aria-label*="下一题"], [aria-label*="next"], [aria-label*="Next"], ' +
        '[aria-label*="继续"], [aria-label*="Continue"]'),
    ];

    // 去重
    const seen = new Set();
    const unique = nextPatterns.filter(el => {
      if (seen.has(el)) return false;
      seen.add(el);
      return el.offsetParent !== null; // 只保留可见元素
    });

    if (unique.length === 0) {
      addSystemMessage('[auto] 未找到"下一题"按钮');
      return;
    }

    // 优先点击最短文本的按钮（通常更精确），再按 DOM 顺序
    const sorted = unique.sort((a, b) => {
      const aLen = a.textContent.trim().length;
      const bLen = b.textContent.trim().length;
      if (aLen !== bLen) return aLen - bLen;
      // 同长度按文档顺序
      return [...document.querySelectorAll('*')].indexOf(a) - [...document.querySelectorAll('*')].indexOf(b);
    });

    const target = sorted[0];
    target.click();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    addSystemMessage('[auto] 已点击"下一题": ' + target.textContent.trim());
  }

  /**
   * 收集页面上所有可勾选的交互元素（radio / checkbox / 可点击选项）
   */
  function collectInteractiveElements() {
    const result = [];
    const seen = new Set();

    // 1. <input type="radio|checkbox"> 以及关联的 label
    const inputs = document.querySelectorAll('input[type="radio"], input[type="checkbox"]');
    for (const input of inputs) {
      const label = document.querySelector('label[for="' + input.id + '"]');
      const parentLabel = input.closest('label');
      const text = label ? label.textContent.trim()
                 : parentLabel ? parentLabel.textContent.trim()
                 : input.parentElement ? input.parentElement.textContent.trim()
                 : (input.nextSibling ? input.nextSibling.textContent.trim() : '');
      seen.add(input);
      result.push({ el: input, text, type: input.type, name: input.name, value: input.value });
    }

    // 2. 选项 div/span（常见考试系统的点击选项结构）
    const optionItems = document.querySelectorAll(
      '[class*="option"], [class*="choice"], [class*="answer"], ' +
      '[class*="item"], [class*="select"], li'
    );
    for (const item of optionItems) {
      if (item.querySelector('input[type="radio"], input[type="checkbox"]')) continue;
      const text = item.textContent.trim();
      if (!text || text.length < 1 || text.length > 300) continue;
      if (seen.has(item)) continue;
      seen.add(item);
      const style = window.getComputedStyle(item);
      if (style.cursor === 'pointer' || item.onclick || item.tagName === 'A' ||
          item.getAttribute('role') === 'button' || item.getAttribute('role') === 'radio' ||
          item.getAttribute('role') === 'option' ||
          item.closest('[onclick]')) {
        result.push({ el: item, text, type: 'div', name: '', value: '' });
      }
    }

    // 3. 直接找纯文本选项标签（label 不含 input，但可点击）
    const labels = document.querySelectorAll('label');
    for (const label of labels) {
      if (label.querySelector('input')) continue;
      if (seen.has(label)) continue;
      const text = label.textContent.trim();
      if (!text || text.length > 300) continue;
      seen.add(label);
      result.push({ el: label, text, type: 'label', name: '', value: '' });
    }

    return result;
  }

  /** 安全点击：同时触发原生事件，确保页面 checkbox/radio 正确响应 */
  function safeClick(el) {
    el.click();
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  /**
   * 根据答案文本在候选元素中查找并点击
   */
  function findAndClickElement(answer, candidates) {
    if (!answer || candidates.length === 0) return false;
    const a = answer.toUpperCase();

    // 1. 选项文本以 "A." / "A、" / "A)" / "A " 开头
    for (const c of candidates) {
      const m = c.text.match(/^\s*([A-Za-z])[.、)．\s]/);
      if (m && m[1].toUpperCase() === a) { safeClick(c.el); return true; }
    }

    // 2. 选项文本刚好是单字母
    for (const c of candidates) {
      if (c.text.trim().toUpperCase() === a && a.length === 1) { safeClick(c.el); return true; }
    }

    // 3. input/div 的 value 匹配
    for (const c of candidates) {
      if (c.value && c.value.toUpperCase() === a) { safeClick(c.el); return true; }
    }

    // 4. 选项文本较短（< 30 字）且包含答案字母（仅单字母答案）
    for (const c of candidates) {
      if (a.length !== 1 || !/^[A-Z]$/i.test(a)) continue;
      if (/^\s*[A-Z]/.test(c.text)) continue;
      if (c.text.length < 30 && c.text.toUpperCase().includes(a)) { safeClick(c.el); return true; }
    }

    // 5. 中文选项（正确/错误、对/错）
    for (const c of candidates) {
      const t = c.text.trim();
      if ((a === '正确' || a === '对' || a === 'TRUE') &&
          (t.includes('正确') || t.includes('对') || t.toUpperCase().includes('TRUE'))) {
        safeClick(c.el); return true;
      }
      if ((a === '错误' || a === '错' || a === 'FALSE') &&
          (t.includes('错误') || t.includes('错') || t.toUpperCase().includes('FALSE'))) {
        safeClick(c.el); return true;
      }
    }

    // 6. 全文匹配（处理无字母标签的选项，跳过单字母答案）
    for (const c of candidates) {
      if (/^[A-Za-z]$/.test(answer)) continue;
      const t = c.text.replace(/\s+/g, '').trim();
      const normA = answer.replace(/\s+/g, '');
      if (t.length < 1 || normA.length < 1) continue;
      // ① 精确匹配（忽略空白差异）
      if (t === normA) { safeClick(c.el); return true; }
      // ② 去掉字母前缀后精确匹配（"A.同意条款" → "同意条款"）
      const cleanT = t.replace(/^[A-Za-z][.、)．\s]/, '');
      if (cleanT === normA && normA.length >= 2) { safeClick(c.el); return true; }
      // ③ 选项文本包含答案文本且长度差 ≥ 2（避免 "不同意" 含 "同意" 的误判）
      if (Math.abs(t.length - normA.length) >= 2) {
        if (t.includes(normA) || normA.includes(t)) { safeClick(c.el); return true; }
      }
    }

    // 7. 位置兜底：页面无字母前缀时按顺序映射（A=第1个, B=第2个...）
    if (a.length === 1 && /^[A-Z]$/i.test(a)) {
      const hasLetterPrefix = candidates.some(c => /^\s*[A-Za-z][.、)．\s]/.test(c.text));
      if (!hasLetterPrefix) {
        const idx = a.charCodeAt(0) - 65; // A=0, B=1, C=2...
        if (idx >= 0 && idx < candidates.length) {
          if (typeof window.__aiSbWarnedPos === 'undefined') {
            window.__aiSbWarnedPos = true;
            addSystemMessage('[auto] 页面无字母标记，按选项位置匹配答案字母');
          }
          safeClick(candidates[idx].el);
          return true;
        }
      }
    }

    return false;
  }

  /**
   * 强制重置问卷状态（卡住时用），会清空所有 pending 请求和锁
   */
  function forceResetQuiz() {
    if (quizRequestAbort) {
      try { quizRequestAbort.abort(); } catch (_) {}
      quizRequestAbort = null;
    }
    clearTimeout(quizDebounceId);
    quizDebounceId = null;
    clearTimeout(quizSafetyTimer);
    quizSafetyTimer = null;
    AppState.quizLocked = false;
    AppState.isResponding = false;
    AppState.quizLastHash = null;
    hideLoading();
    updateQuizStatus('已重置');
    addSystemMessage('🔄 问卷状态已强制重置，可以重新分析');
  }

  /**
   * 启动 MutationObserver 监听 body 变化
   */
  function startQuizObserver() {
    stopQuizObserver();
    quizObserver = new MutationObserver(() => {
      clearTimeout(quizDebounceId);
      quizDebounceId = setTimeout(() => {
        handleQuizDOMChange();
      }, 1000); // 防抖 1s
    });
    quizObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function stopQuizObserver() {
    if (quizObserver) {
      quizObserver.disconnect();
      quizObserver = null;
    }
    clearTimeout(quizDebounceId);
    quizDebounceId = null;
  }

  /**
   * 获取页面文本签名（前 800 字压缩后用于比对）
   */
  function getPageSignature(text) {
    return text.slice(0, 800).replace(/\s+/g, ' ').trim();
  }

  /**
   * 处理页面 DOM 变化
   */
  async function handleQuizDOMChange() {
    if (AppState.quizLocked) return; // 正在处理中，跳过

    const pageText = await extractPageTextWithRetry();
    const sig = getPageSignature(pageText);
    if (sig === AppState.quizLastHash) return; // 页面内容无实质变化

    AppState.quizLastHash = sig;
    scheduleQuizQuery();
  }

  /**
   * 安排一次问卷查询（延迟确保 DOM 稳定）
   */
  function scheduleQuizQuery() {
    if (AppState.isResponding) {
      // 正在回复中，延迟重试
      clearTimeout(quizDebounceId);
      quizDebounceId = setTimeout(scheduleQuizQuery, 2000);
      return;
    }
    // 取消之前待发的请求
    if (quizRequestAbort) {
      quizRequestAbort.abort();
      quizRequestAbort = null;
    }
    // 再等 500ms 让页面彻底稳定
    clearTimeout(quizDebounceId);
    quizDebounceId = setTimeout(() => {
      performQuizQuery();
    }, 500);
  }

  /**
   * 让 AI 根据当前题目内容筛选上传的相关文件
   * @param {string} pageText - 当前页面文本
   * @param {Array}  files    - 全部上传文件 [{name, content}]
   * @returns {Promise<Array>} 筛选后的文件列表
   */
  /**
   * 调用用户配置的搜索 API 获取网络信息
   * @param {string} query - 搜索关键词（取页面前 300 字）
   * @returns {Promise<string|null>} 格式化后的搜索结果文本
   */
  /** DuckDuckGo Instant Answer API（免费、免密钥，作为内置默认搜索） */
  const DUCKDUCKGO_API = 'https://api.duckduckgo.com/?q={query}&format=json&no_html=1&skip_disambig=1';

  /** 从 DDG 响应中提取条目 */
  function extractDDGItems(data) {
    const out = [];
    // ① 有 AbstractText 时优先用
    if (data.AbstractText) {
      out.push({ title: data.AbstractSource || '百科摘要', snippet: data.AbstractText });
    }
    // ② Results 数组
    if (Array.isArray(data.Results)) {
      for (const r of data.Results) {
        if (r.Text) out.push({ title: '', snippet: r.Text });
      }
    }
    // ③ RelatedTopics（含嵌套 Topics）
    if (Array.isArray(data.RelatedTopics)) {
      for (const t of data.RelatedTopics) {
        if (t.Topics && Array.isArray(t.Topics)) {
          t.Topics.forEach(sub => { if (sub.Text) out.push({ title: '', snippet: sub.Text }); });
        } else if (t.Text) {
          out.push({ title: '', snippet: t.Text });
        }
      }
    }
    return out;
  }

  function performWebSearch(query) {
    const cfg = AppState.config;
    const q = query.slice(0, 300);
    let url, useCustom;

    if (cfg && cfg.searchUrl) {
      // 用户自定义搜索 API
      url = cfg.searchUrl
        .replace(/\{query\}/g, encodeURIComponent(q))
        .replace(/\{key\}/g, encodeURIComponent(cfg.searchKey || ''));
      useCustom = url && url !== cfg.searchUrl;
    }

    if (!useCustom) {
      // 默认使用 DuckDuckGo
      url = DUCKDUCKGO_API.replace(/\{query\}/g, encodeURIComponent(q));
    }

    return new Promise((resolve) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url: url,
        headers: useCustom && cfg.searchKey ? { 'Authorization': 'Bearer ' + cfg.searchKey } : {},
        timeout: 15_000,
        onload(res) {
          if (res.status !== 200) { resolve(null); return; }
          try {
            const data = JSON.parse(res.responseText);
            let items;
            if (useCustom) {
              items = data.items || data.organic_results || data.webPages?.value || data.results;
            } else {
              items = extractDDGItems(data);
            }
            if (items && Array.isArray(items) && items.length > 0) {
              const formatted = items.slice(0, 6).map(r =>
                '【' + (r.title || '') + '】\n' + (r.snippet || r.text || r.body || '')
              ).join('\n\n');
              resolve(formatted || null);
            } else {
              const raw = res.responseText.slice(0, 2000);
              resolve(raw || null);
            }
          } catch (_) { resolve(null); }
        },
        onerror()  { resolve(null); },
        ontimeout() { resolve(null); },
      });
    });
  }

  function detectAnswerMarkers(text) {
    if (!text) return false;
    // JSON 格式检测
    const jsonAns = tryParseJSONAnswers(text);
    if (jsonAns) {
      if (jsonAns.answers && Array.isArray(jsonAns.answers) && jsonAns.answers.length > 0) return true;
      return false; // insufficient 或无答案 → 无标记
    }
    // 原有 # 格式检测（作为 fallback）
    for (const line of text.split('\n')) {
      const t = line.trim();
      // 跳过 #信息不足 这种特殊标记
      if (/^#\s*信息不足/.test(t)) continue;
      if (/^#(\d*):?\s*[\w,.一-鿿一-鿿 ()（）\-]+/.test(t)) return true;
    }
    if (/(?:答案|选择|选项|正确)[:：]\s*[\w,.一-鿿一-鿿 ()（）\-]+/.test(text)) return true;
    return false;
  }

  function selectRelevantFiles(pageText, files, broadMode) {
    return new Promise((resolve) => {
      if (files.length === 0) { resolve(files); return; }

      // 使用文件名 + 内容预览（前 200 字）进行选择
      const fileList = files.map((f, i) => `${i + 1}. ${f.name}\n   预览: ${(f.content || '').slice(0, 200).replace(/\n/g, ' ').trim()}`).join('\n\n');

      let systemMsg, userMsg;
      if (broadMode) {
        systemMsg = '你是一个文件选择助手。选择标准极其宽松：根据文件名和内容预览判断文件是否与题目相关。\n选错没关系，漏选会导致信息不足。除非文件完全无关，否则请选中。\n宁可全选也不要漏选！\n请严格以 JSON 格式回复，不要包含任何其他文字。';
        userMsg = `当前题目的文本内容（前 3000 字）：\n\n${pageText.slice(0, 3000)}${pageText.length > 3000 ? '\n\n…（内容较长已截断）' : ''}\n\n上传的参考文件列表（含内容预览）：\n${fileList}\n\n请根据文件名和内容预览判断哪些文件可能包含与当前题目相关的信息。条件极其宽松，不确定时一律选上，宁可全选不可漏选。\n\n回复格式（严格 JSON，不要加 \`\`\` 标记）：\n{"selected": ["文件名1.txt", "文件名2.md"]}`;
      } else {
        systemMsg = '你是一个文件选择助手。你的任务是根据当前题目内容和文件内容预览，选出可能相关的文件。\n宁可多选也不要遗漏！只要内容或文件名暗示可能包含题目所需信息就选上。\n只排除那些明显完全无关的文件。\n请严格以 JSON 格式回复，不要包含任何其他文字。';
        userMsg = `当前题目的文本内容（前 3000 字）：\n\n${pageText.slice(0, 3000)}${pageText.length > 3000 ? '\n\n…（内容较长已截断）' : ''}\n\n上传的参考文件列表（含内容预览）：\n${fileList}\n\n请根据文件名和内容预览判断哪些文件可能包含与当前题目相关的信息。\n宁可多选不要遗漏，选错没关系，漏选会导致信息不足。\n\n回复格式（严格 JSON，不要加 \`\`\` 标记）：\n{"selected": ["文件名1.txt", "文件名2.md"]}`;
      }
      console.log('[quiz] 文件筛选 API 调用, 模式:', broadMode ? '宽松' : '正常', '文件数:', files.length);

      GM_xmlhttpRequest({
        method:  'POST',
        url:     (AppState.config.apiUrl.replace(/\/+$/, '') + '/chat/completions'),
        headers: {
          'Content-Type':  'application/json',
          'Authorization': 'Bearer ' + AppState.decryptedKey,
        },
        data: JSON.stringify({
          model:    AppState.config.model,
          messages: [
            { role: 'system', content: systemMsg },
            { role: 'user',   content: userMsg },
          ],
          stream:   false,
          temperature: 0.05,
        }),
        timeout: 60_000,

        onload(res) {
          if (res.status !== 200) { resolve(files); return; }
          try {
            const body = JSON.parse(res.responseText);
            const content = (body.choices?.[0]?.message?.content || '').trim();

            // 尝试从回复中提取 JSON
            let jsonStr = content;
            // 去掉可能的 ```json ... ``` 包裹
            const jsonBlock = content.match(/```(?:json)?\s*([\s\S]*?)```/);
            if (jsonBlock) jsonStr = jsonBlock[1].trim();
            // 直接找最外层 {...}
            const braceMatch = jsonStr.match(/\{[\s\S]*\}/);
            if (braceMatch) jsonStr = braceMatch[0].trim();

            const result = JSON.parse(jsonStr);
            if (result && Array.isArray(result.selected) && result.selected.length > 0) {
              const selectedNames = result.selected;
              const filtered = files.filter(f => selectedNames.includes(f.name));
              if (filtered.length > 0) {
                resolve(filtered);
                return;
              }
            }
          } catch (_) { /* JSON 解析失败，兜底返回全部文件 */ }
          resolve(files);
        },

        onerror()  { resolve(files); },
        ontimeout() { resolve(files); },
      });
    });
  }

  /**
   * 执行问卷自动查询
   */
  async function performQuizQuery() {
    if (AppState.quizLocked) return;
    AppState.quizLocked = true;

    // 防卡死安全定时器：5分钟后自动重置（防止 API 请求挂起导致永久锁定）
    clearTimeout(quizSafetyTimer);
    quizSafetyTimer = setTimeout(() => {
      if (AppState.quizLocked || AppState.isResponding) {
        forceResetQuiz();
        addSystemMessage('⚠️ 问卷分析超时（5分钟），已自动重置');
      }
    }, 300_000);

    // 新题目：清空之前的聊天内容
    clearQuizMessages();

    // 检查 Key 和配置
    if (!AppState.decryptedKey) {
      if (Storage.hasEncryptedKey()) {
        promptPassword(() => { AppState.quizLocked = false; performQuizQuery(); });
      } else {
        AppState.quizLocked = false;
        addSystemMessage('⚠️ 问卷模式需要先配置 API');
        toggleQuizMode();
      }
      return;
    }
    if (!AppState.config) {
      AppState.config = Storage.loadConfig();
    }

    const quizPrompt = AppState.config.quizPrompt || DEFAULT_CONFIG.quizPrompt;
    const pageText = await extractPageTextWithRetry();

    // 题库文件每次全部加载，材料文件需要筛选
    const hasBankFiles = AppState.quizBank.length > 0;
    const hasMaterialFiles = AppState.quizFiles.length > 0;
    const doFileSelection = hasMaterialFiles;
    if (doFileSelection) {
      updateQuizStatus('筛选文件中…');
    } else {
      updateQuizStatus('分析中…');
    }

    // 筛选文件（同步或异步）
    let quizAttempt = 0;
    let searchCache = null;

    const finalizeQuery = async (selectedFiles, noAutoSelect) => {
      // 构建上下文（题库全部加载 + 筛选后的材料文件）
      const contextFiles = quizAttempt === 0 ? [...AppState.quizBank] : [...AppState.quizBank, ...selectedFiles];
      const context = await buildContext(contextFiles, QUIZ_CONTEXT_CHARS);
      let extraContext = '';
      if (searchCache) {
        extraContext = '\n\n【网络搜索结果】\n' + searchCache + '\n\n请优先使用上述搜到的网络信息来回答，只有网络搜索找不到时才用自己的知识。';
      }
      const systemContent = (AppState.config.systemPrompt || DEFAULT_SYSTEM_PROMPT) +
        '\n\n以下是当前页面的上下文信息：\n\n' + context + extraContext;

      const STRUCTURED_OUTPUT_REQ = '\n\n===输出格式要求（严格）===\n你必须严格按以下 JSON 格式输出，不要包含任何其他文字、不要加 markdown 代码块标记。整个回复只输出一个 JSON 对象：\n\n有答案时：\n{"reason": "详细的逐项分析推理过程（用\\n分段，用中文）", "answers": ["B"], "reference": "文件名称第X条第X款"}\n\n多选有多个答案时：\n{"reason": "分析过程", "answers": ["A", "B"], "reference": "文件名称第X条"}\n\n信息不足时：\n{"insufficient": true, "reason": "说明无法确定的原因"}\n\n注意：必须严格按照上述格式，不输出任何额外文字';

const AUTO_SELECT_SUFFIX = '\n\n===答题逻辑===\n对于"可以申请""符合条件""有资格"等资格判断题：思考角度是"是否有规定禁止该选项"，而不是"是否有规定明确支持该选项"。只要文件没有明确排除，就视为符合条件。\n\n===自动勾选===\n注意：\n- reference 必须精确到第几条/第几款，引用文件中具体的条款编号\n- 如果是第4轮联网搜索得出的答案，reference 固定为 "network"\n- 如果无法确定答案，务必设置 "insufficient": true，避免误勾选';

      let userContent;
      if (quizAttempt >= 3) {
        // 第4次：AI 自由发挥 + 网络搜索
        userContent = '请搜索你训练数据中与本题相关的知识信息（如同上网搜索一样），综合所有可用资料来分析当前页面上的题目。给出专业、有深度、有理有据的解答。' + STRUCTURED_OUTPUT_REQ;
        if (AppState.autoSelect && !noAutoSelect) {
          userContent += AUTO_SELECT_SUFFIX;
        }
      } else if (quizAttempt === 0) {
        // 第1次仅题库：严格匹配，不允许推理
        userContent = '请依据上面提供的题库文件内容分析当前页面题目。\n规则（必须遵守）：\n1. 严格匹配：只有当题库中存在与本题完全相同或实质性相同的条款/内容时，才能给出答案\n2. 禁止推理：不得根据"类似""相关""相近"的条款进行推理猜测，必须找到直接对应的依据\n3. 引用依据时须精确指出第几条/第几款\n\n如果题库中没有与本题内容严格匹配的条款，请务必使用以下格式标记：\n{"notInBank": true, "reason": "说明题库未收录本题的具体原因"}\n\n不要使用 insufficient，题库缺失请务必用 notInBank 标记' + STRUCTURED_OUTPUT_REQ;
        if (AppState.autoSelect && !noAutoSelect) {
          userContent += AUTO_SELECT_SUFFIX;
        }
      } else {
        // 第2-3轮：结合材料分析，鼓励推理
        userContent = quizPrompt + '\n\n额外规则：\n1. 请先仔细阅读上传的文件内容，寻找与题目相关的条款或信息\n2. 如果材料提供了相关依据（即使是间接的），请基于材料进行合理推理分析，给出最佳答案\n3. 只有所有材料都未涉及相关内容、完全无法推理时，才设置 "insufficient": true\n4. 严禁编造，推理过程需基于材料内容' + STRUCTURED_OUTPUT_REQ;
        if (AppState.autoSelect && !noAutoSelect) {
          userContent += AUTO_SELECT_SUFFIX;
        }
      }

      // 如果已截屏，将 quiz 的 userContent 改为含图片的消息
      let quizMessages;
      if (AppState.screenshot) {
        quizMessages = [
          { role: 'system', content: systemContent },
          {
            role: 'user',
            content: [
              { type: 'text', text: userContent },
              { type: 'image_url', image_url: { url: AppState.screenshot.data } },
            ],
          },
        ];
        AppState.screenshot = null;
        AppState.screenshotElements = [];
        updateScreenshotPreview();
        const btn = document.querySelector('.ai-sb-screenshot-btn');
        if (btn) { btn.classList.remove('active'); btn.title = '📷 截屏发送给 AI（需要视觉模型）'; }
      } else {
        quizMessages = [
          { role: 'system', content: systemContent },
          { role: 'user',   content: userContent },
        ];
      }

      updateQuizStatus('分析中…');

      // 占位文字按轮次区分（第1轮仅题库、第2轮加材料、第3轮放宽、第4轮搜索）
      const phasePlaceholders = [
        '📖 第1轮分析中（仅匹配题库）…',
        '📖 第2轮分析中（结合材料文件）…',
        '📖 第3轮分析中（放宽筛选范围）…',
        '🔍 第4轮分析中（搜索网络信息）…',
      ];

      // 创建助手消息占位
      const assistantDiv = document.createElement('div');
      assistantDiv.className = 'ai-sb-msg assistant';
      assistantDiv.textContent = phasePlaceholders[quizAttempt] || '分析中…';
      $messages.insertBefore(assistantDiv, $indicator);

      AppState.isResponding = true;
      showLoading();

      // Helper to progressively extract "reason" from streaming JSON output
      let _lastReasonLen = 0;
      function extractPartialReason(raw) {
        const m = raw.match(/"reason"\s*:\s*"((?:[^"\\]|\\.)*)/);
        if (m) {
          return m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"');
        }
        return null;
      }

      let fullReply = '';
      let cancelled = false;

      const callbacks = {
        onChunk(chunk) {
          fullReply += chunk;
          // Try to progressively show the "reason" text from JSON stream
          const reasonText = extractPartialReason(fullReply);
          if (reasonText && reasonText.length > _lastReasonLen) {
            _lastReasonLen = reasonText.length;
            assistantDiv.innerHTML = renderMarkdown(reasonText);
            scrollToBottom();
          }
        },
        onDone(fullText) {
          if (cancelled) return;
          hideLoading();
          AppState.isResponding = false;
          AppState.quizLocked = false;
          quizRequestAbort = null;

          // 多轮重试：第0轮仅题库 → 第1轮+材料 → 第2轮放宽 → 第3轮自由发挥
          if (quizAttempt < 3) {
            const prevAttempt = quizAttempt;
            quizAttempt++;

            if (prevAttempt === 0 && !detectAnswerMarkers(fullText)) {
              if (assistantDiv.parentNode) assistantDiv.remove();
              if (hasMaterialFiles) {
                addSystemMessage('📎 题库无直接匹配，进入第2轮：结合材料文件分析');
                updateQuizStatus('筛选文件中…');
                selectRelevantFiles(pageText, AppState.quizFiles, false).then(f => finalizeQuery(f, false));
              } else {
                quizAttempt = 3; // 跳至第4次自由发挥
                addSystemMessage('🔍 无材料文件可用，跳至第4轮：搜索网络 + 自由分析');
                finalizeQuery(AppState.quizFiles, false);
              }
              return;
            }

            if (prevAttempt === 1 && hasMaterialFiles && !detectAnswerMarkers(fullText)) {
              if (assistantDiv.parentNode) assistantDiv.remove();
              addSystemMessage('📎 第2轮仍无确定答案，进入第3轮：使用全部材料文件');
              updateQuizStatus('重新分析…');
              finalizeQuery(AppState.quizFiles, true);
              return;
            }

            if (prevAttempt === 2 && !detectAnswerMarkers(fullText)) {
              if (assistantDiv.parentNode) assistantDiv.remove();
              addSystemMessage('🔍 前三轮均未命中，进入第4轮：搜索网络信息 + 自由发挥');
              updateQuizStatus('重新分析…');
              const doAttempt3 = (files) => {
                addSystemMessage('🌐 正在搜索网络信息…');
                performWebSearch(pageText).then(results => {
                  searchCache = results;
                  finalizeQuery(files, false);
                });
              };
              if (hasMaterialFiles) {
                selectRelevantFiles(pageText, AppState.quizFiles, true).then(doAttempt3);
              } else {
                doAttempt3(AppState.quizFiles);
              }
              return;
            }
          }

          // 正常完成，清除防卡死定时器
          clearTimeout(quizSafetyTimer);
          quizSafetyTimer = null;

          updateQuizStatus('已完成');

          // 解析 AI 回复中的结构化数据（仅 JSON 格式）
          const parsedAI = tryParseJSONAnswers(fullText);
          let structuredAnswer = null;
          if (parsedAI) {
            const ansStr = (parsedAI.answers || []).join('');
            const notInBank = parsedAI.notInBank || false;
            structuredAnswer = {
              reason: parsedAI.reason || '',
              answer: ansStr,
              reference: parsedAI.reference || '',
              insufficient: parsedAI.insufficient || false,
              notInBank: notInBank,
            };
            // 构建展示文本：reason + 答案/参考
            let displayText = parsedAI.reason || '';
            if (notInBank) {
              // 题库未收录：添加醒目提示
              displayText = '📚 **题库未收录本题，请更新题库**\n\n---\n' + (parsedAI.reason || '题库中未找到相关内容');
            } else if (parsedAI.answers && parsedAI.answers.length > 0) {
              if (parsedAI.reason) displayText += '\n\n---';
              if (ansStr) {
                displayText += '\n📎 **答案：** ' + ansStr;
              }
              if (parsedAI.reference) {
                displayText += '\n📎 **参考：** ' + parsedAI.reference;
              }
            } else if (parsedAI.insufficient) {
              if (!parsedAI.reason) displayText = '信息不足，无法确定答案';
            }
            assistantDiv.innerHTML = renderMarkdown(displayText);
            scrollToBottom();
          }

          // 保存到问卷记录
          AppState.quizHistory.push({
            index: AppState.quizHistory.length + 1,
            timestamp: new Date().toLocaleString('zh-CN'),
            pageContent: pageText.slice(0, 3000),
            aiAnswer: fullText,
            parsedAnswer: structuredAnswer,
          });
          AppState.quizHistory = Storage.saveQuizHistory(AppState.quizHistory);
          AppState.messages.push({ role: 'assistant', content: fullText });
          trimConversation();
          // 自动勾选模式：执行页面勾选（第二轮已无格式限制，跳过）
          if (AppState.autoSelect && !noAutoSelect) {
            setTimeout(() => executeAnswers(fullText), 300);
          }
        },
        onError(msg) {
          if (cancelled) return;
          hideLoading();
          AppState.isResponding = false;
          AppState.quizLocked = false;
          quizRequestAbort = null;
          clearTimeout(quizSafetyTimer);
          quizSafetyTimer = null;
          if (!fullReply && assistantDiv.parentNode) {
            assistantDiv.remove();
          } else if (fullReply) {
            fullReply += '\n\n---\n⚠️ ' + msg;
            assistantDiv.innerHTML = renderMarkdown(fullReply);
          }
          updateQuizStatus('出错了');
          addErrorMessage('❌ 问卷自动分析失败: ' + msg);
        },
      };

      // 发送请求
      const totalChars = JSON.stringify(quizMessages).length;
      console.log('[quiz] 第' + (quizAttempt + 1) + '轮 API 调用, 模型:', AppState.config.model, '上下文:', totalChars + '字', '约', Math.round(totalChars / 4) + 'tok');
      try {
        const req = GM_xmlhttpRequest({
          method:  'POST',
          url:     (AppState.config.apiUrl.replace(/\/+$/, '') + '/chat/completions'),
          headers: {
            'Content-Type':  'application/json',
            'Authorization': 'Bearer ' + AppState.decryptedKey,
          },
          data: JSON.stringify({
            model:  AppState.config.model,
            messages: quizMessages,
            stream: true,
            temperature: 0.05,
          }),
          responseType: 'text',
          timeout: 240_000,

          onprogress(res) {
            if (cancelled || (res.status && res.status !== 200)) return;
            if (!res.responseText) return;

            const fullText = res.responseText;
            const lastNl = fullText.lastIndexOf('\n');
            if (!callbacks._parsePos) callbacks._parsePos = 0;
            if (lastNl <= callbacks._parsePos) return;
            const segment = fullText.substring(callbacks._parsePos, lastNl);
            callbacks._parsePos = lastNl + 1;

            for (const line of segment.split('\n')) {
              const t = line.trim();
              if (!t.startsWith('data: ')) continue;
              const d = t.slice(6).trim();
              if (d === '[DONE]') continue;
              try {
                const p = JSON.parse(d);
                const c = p.choices?.[0]?.delta?.content || '';
                if (c) { fullReply += c; const _r = extractPartialReason(fullReply); if (_r) { assistantDiv.innerHTML = renderMarkdown(_r); scrollToBottom(); } }
              } catch (_) {}
            }
          },

          onload(res) {
            if (cancelled) return;
            if (res.status !== 200) {
              callbacks.onError(formatAPIError(res));
              return;
            }
            const remaining = (res.responseText || '').substring(callbacks._parsePos || 0);
            for (const line of remaining.split('\n')) {
              const t = line.trim();
              if (!t.startsWith('data: ')) continue;
              const d = t.slice(6).trim();
              if (d === '[DONE]') continue;
              try {
                const p = JSON.parse(d);
                const c = p.choices?.[0]?.delta?.content || '';
                if (c) { fullReply += c; const _r = extractPartialReason(fullReply); if (_r) { assistantDiv.innerHTML = renderMarkdown(_r); scrollToBottom(); } }
              } catch (_) {}
            }
            callbacks.onDone(fullReply);
          },

          onerror()  { if (!cancelled) callbacks.onError('网络请求失败'); },
          ontimeout() { if (!cancelled) callbacks.onError('请求超时（240 秒）'); },
        });
        quizRequestAbort = req;
        callbacks._parsePos = 0;
        const origAbort = req.abort.bind ? req.abort.bind(req) : () => req.abort();
        quizRequestAbort.abort = () => { cancelled = true; origAbort(); };
      } catch (e) {
        // 回退非流式
        try {
          GM_xmlhttpRequest({
            method:  'POST',
            url:     (AppState.config.apiUrl.replace(/\/+$/, '') + '/chat/completions'),
            headers: {
              'Content-Type':  'application/json',
              'Authorization': 'Bearer ' + AppState.decryptedKey,
            },
            data: JSON.stringify({
              model:  AppState.config.model,
              messages: quizMessages,
              stream: false,
              temperature: 0.05,
            }),
            timeout: 240_000,
            onload(res) {
              if (cancelled) return;
              if (res.status !== 200) { callbacks.onError(formatAPIError(res)); return; }
              try {
                const parsed = JSON.parse(res.responseText);
                const content = parsed.choices?.[0]?.message?.content || '';
                fullReply = content;
                assistantDiv.innerHTML = renderMarkdown(content);
                scrollToBottom();
                callbacks.onDone(content);
              } catch (_) { callbacks.onError('无法解析 API 响应'); }
            },
            onerror()  { if (!cancelled) callbacks.onError('网络请求失败'); },
            ontimeout() { if (!cancelled) callbacks.onError('请求超时（240 秒）'); },
          });
        } catch (e2) {
          callbacks.onError('请求初始化失败: ' + e2.message);
        }
      }
    };

    searchCache = null;
    // 无题库时跳过第1轮，直接进入第2轮（材料分析），也不做文件筛选（免去一次额外 AI 调用）
    if (!hasBankFiles) {
      quizAttempt = 1;
      updateQuizStatus('分析中…');
      finalizeQuery(AppState.quizFiles, false);
    } else {
      // 第1次仅用题库，忽略材料文件（后续重试才会加入）
      finalizeQuery(AppState.quizFiles, false);
    }
  }

  // ================================================================
  // 9. 文件处理
  // ================================================================

  async function handleFileSelect(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    for (const file of files) {
      if (!isTextFile(file)) {
        addSystemMessage(`⚠️ 跳过不支持的文件类型: ${file.name}（仅支持纯文本文件）`);
        continue;
      }
      try {
        const content = await readFileAsText(file);
        if (content.length === 0) {
          addSystemMessage(`⚠️ 文件为空: ${file.name}`);
          continue;
        }
        AppState.uploadedFiles.push({
          name: file.name,
          content: content,
        });
        addSystemMessage(`📄 已加载文件: ${file.name}（${content.length} 字）`);
        // 后台预热 AI 概括（Key 就绪时才执行）
        if (AppState.decryptedKey) { console.log('[summarize] 上传触发普通文件概括'); summarizeFileContent(AppState.uploadedFiles[AppState.uploadedFiles.length - 1], 'upload-regular'); }
      } catch (err) {
        addSystemMessage(`❌ ${err.message}`);
      }
    }

    renderFileTags();
    // 重置 input 以允许重复选择同一文件
    event.target.value = '';
  }

  // ================================================================
  // 10. 消息发送与 AI 通信
  // ================================================================

  function addSystemMessage(text) {
    renderMessage('system', text);
  }

  function addErrorMessage(text) {
    renderMessage('error', text);
  }

  /** 文件概括进度追踪 */
  const summaryProgress = { total: 0, done: 0, timer: null };
  function showSummaryProgress() {
    if (!$summaryProgress) return;
    if (summaryProgress.done >= summaryProgress.total) {
      $summaryProgress.style.display = 'none';
      clearTimeout(summaryProgress.timer);
      return;
    }
    $summaryProgress.textContent = '📄 正在概括文档 ' + summaryProgress.done + '/' + summaryProgress.total + '…';
    $summaryProgress.style.display = 'block';
    clearTimeout(summaryProgress.timer);
    summaryProgress.timer = setTimeout(() => { $summaryProgress.style.display = 'none'; }, 5000);
  }

  /** 用 AI 对文档内容做概括（约 300-500 tok），结果缓存在 file.summary 上 */
  async function summarizeFileContent(file, from) {
    if (file.summary) { console.log('[summarize] 命中缓存:', file.name, '调用方:', from); return file.summary; }

    // 持久缓存检查（刷新后仍可用，免 API 调用）
    const persist = loadSummaryPersistCache();
    if (persist[file.name]) {
      console.log('[summarize] 持久缓存命中:', file.name, '调用方:', from);
      file.summary = persist[file.name];
      return file.summary;
    }

    // Key 未解锁时不处理，等 buildContext 中 key 就绪后再试
    if (!AppState.decryptedKey || !AppState.config) {
      console.log('[summarize] 跳过（Key 未就绪）:', file.name, '调用方:', from);
      return null;
    }

    if (!file._summarizing) {
      file._summarizing = true;
      summaryProgress.total++;
      showSummaryProgress();
    }
    console.log('[summarize] 发起 API 调用:', file.name, '原文长度:', file.content.length, '调用方:', from);
    const text = file.content.slice(0, 15000);
    const prompt = '请将以下文档概括为300-500字的核心要点，保留关键条款、数据、结论等实质性内容，去除冗余和格式代码。\n\n文档名称：' + file.name + '\n\n' + text;

    try {
      const result = await new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method:  'POST',
          url:     (AppState.config.apiUrl.replace(/\/+$/, '') + '/chat/completions'),
          headers: {
            'Content-Type':  'application/json',
            'Authorization': 'Bearer ' + AppState.decryptedKey,
          },
          data: JSON.stringify({
            model:   AppState.config.model,
            messages: [
              { role: 'system', content: '你是一个文档概括助手，用中文概括文档核心内容，保留所有关键条款和具体数据，不要遗漏重要信息。' },
              { role: 'user',   content: prompt },
            ],
            stream: false,
          }),
          timeout: 30_000,
          onload(res) {
            if (res.status !== 200) reject(new Error('API error ' + res.status));
            else resolve(res.responseText);
          },
          onerror()  { reject(new Error('network')); },
          ontimeout() { reject(new Error('timeout')); },
        });
      });
      const body = JSON.parse(result);
      file.summary = body.choices?.[0]?.message?.content || file.content.slice(0, 2000);
      console.log('[summarize] 完成:', file.name, '概括长度:', file.summary.length);
      // 持久化到 GM 存储（刷新不掉）
      const persistSave = loadSummaryPersistCache();
      persistSave[file.name] = file.summary;
      saveSummaryPersistCache();
    } catch (e) {
      console.log('[summarize] 失败:', file.name, e.message);
      file.summary = file.content.slice(0, 2000);
    }
    summaryProgress.done++;
    showSummaryProgress();
    return file.summary;
  }

  /** 并发执行，限制同时运行数不超过 concurrency */
  async function concurrentMap(items, concurrency, fn) {
    const results = new Array(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (idx < items.length) {
        const i = idx++;
        results[i] = await fn(items[i], i);
      }
    });
    await Promise.all(workers);
    return results;
  }

  async function buildContext(filesOverride, maxChars) {
    const parts = [];
    const useFiles = filesOverride !== undefined ? filesOverride : AppState.uploadedFiles;
    const budget = maxChars || MAX_CONTEXT_CHARS;

    // 先放上传文件内容（noSummary 的文件用全文，其余用 AI 概括）
    if (useFiles.length > 0) {
      // 第一阶段：并处理文件
      const total = useFiles.length;
      let doneCount = 0;
      console.log('[summarize] buildContext 开始处理文件, 数量:', useFiles.length);
      const summaries = await concurrentMap(useFiles, 3, async (f) => {
        let content;
        if (f.noSummary) {
          // 题库等不概括的文件，使用完整内容
          content = f.content;
        } else {
          const summary = await summarizeFileContent(f, 'buildContext');
          content = summary || f.content.slice(0, 2000);
        }
        doneCount++;
        updateQuizStatus('📄 加载文件中 (' + doneCount + '/' + total + ')…');
        return { file: f, content };
      });

      // 第二阶段：在预算内拼接上下文
      const fileSections = [];
      let remainingBudget = budget;
      for (const { file: f, content } of summaries) {
        const filePart = '【上传文件 - ' + f.name + '】\n' + content;

        if (filePart.length <= remainingBudget) {
          fileSections.push(filePart);
          remainingBudget -= filePart.length;
        } else {
          // 截断
          fileSections.push(filePart.slice(0, remainingBudget) +
            '\n\n…（文件内容已截断）');
          break;
        }
      }

      parts.push('【上传文件内容】\n' + fileSections.join('\n\n'));
    }

    // 再放网页内容
    const pageText = await extractPageTextWithRetry();
    const truncatedPage = truncateText(pageText, budget);
    parts.push('【网页内容】\n' + truncatedPage);

    return parts.join('\n\n');
  }

  async function sendMessage() {
    if (AppState.isResponding) return;

    const text = $input.value.trim();
    if (!text) return;

    // 检查 Key
    if (!AppState.decryptedKey) {
      if (Storage.hasEncryptedKey()) {
        promptPassword();
        return;
      } else {
        openSettings();
        return;
      }
    }

    // 确保配置已加载
    if (!AppState.config) {
      AppState.config = Storage.loadConfig();
    }

    // 清空输入、重置高度
    $input.value = '';
    $input.style.height = 'auto';

    // 添加用户消息
    AppState.messages.push({ role: 'user', content: text });
    renderMessage('user', text);

    // 构建完整消息列表（受 includePageContext 开关控制）
    let systemContent;
    if (AppState.includePageContext !== false) {
      systemContent = (AppState.config.systemPrompt || DEFAULT_SYSTEM_PROMPT) +
        '\n\n以下是当前对话的上下文信息：\n\n' + await buildContext();
    } else {
      systemContent = (AppState.config.systemPrompt || DEFAULT_SYSTEM_PROMPT) +
        '\n\n注意：当前未上传网页内容，请直接回答用户的问题。如有需要，用户可以开启网页上传。';
    }
    // 如果有截屏，添加可点击元素列表到上下文
    if (AppState.screenshot && AppState.screenshotElements.length > 0) {
      systemContent += '\n\n' + describeInteractiveElements(AppState.screenshotElements);
    }
    if (AppState.autoOperate) {
      systemContent += '\n\n===自由操作===\n你可以通过以下格式操作当前页面：\n' +
        '• #点击:元素文本 — 点击页面上包含指定文本的元素\n' +
        '• #A / #B / #A,B,C — 点击页面上与字母/文本对应的选项（复用勾选逻辑）\n' +
        '• #读取 — 重新读取当前页面内容并展示\n' +
        '请根据需要先分析，再输出操作指令。操作完成后可以继续分析。';
    }

    // 构建 API 消息（如果有截图则注入到最后一条用户消息）
    let apiMessages;
    if (AppState.screenshot) {
      const lastMsgIdx = AppState.messages.length - 1;
      const lastMsg = AppState.messages[lastMsgIdx];
      if (lastMsg && lastMsg.role === 'user') {
        // 替换最后一条用户消息为含图片的多模态格式
        const cloned = [...AppState.messages.slice(-MAX_HISTORY_MSGS)];
        cloned[cloned.length - 1] = {
          role: 'user',
          content: [
            { type: 'text', text: lastMsg.content },
            { type: 'image_url', image_url: { url: AppState.screenshot.data } },
          ],
        };
        apiMessages = [
          { role: 'system', content: systemContent },
          ...cloned,
        ];
        AppState.screenshot = null; // 发送后清除截图
        AppState.screenshotElements = [];
        updateScreenshotPreview();
        // 更新按钮状态
        const btn = document.querySelector('.ai-sb-screenshot-btn');
        if (btn) { btn.classList.remove('active'); btn.title = '📷 截屏发送给 AI（需要视觉模型）'; }
      } else {
        apiMessages = [
          { role: 'system', content: systemContent },
          ...AppState.messages.slice(-MAX_HISTORY_MSGS),
        ];
      }
    } else {
      apiMessages = [
        { role: 'system', content: systemContent },
        ...AppState.messages.slice(-MAX_HISTORY_MSGS),
      ];
    }

    // 创建助手消息占位
    const assistantDiv = document.createElement('div');
    assistantDiv.className = 'ai-sb-msg assistant';
    $messages.insertBefore(assistantDiv, $indicator);

    AppState.isResponding = true;
    $sendBtn.disabled = true;
    showLoading();

    let fullReply = '';

    const callbacks = {
      onChunk(chunk) {
        fullReply += chunk;
        assistantDiv.innerHTML = renderMarkdown(fullReply);
        scrollToBottom();
      },
      onDone(fullText) {
        hideLoading();
        AppState.isResponding = false;
        $sendBtn.disabled = false;
        AppState.messages.push({ role: 'assistant', content: fullText });

        // 如果上下文太长，裁剪早期消息
        trimConversation();

        // 自由操作模式：执行 AI 的操作指令
        if (AppState.autoOperate) {
          handleOperateCommands(fullText);
        }
      },
      onError(msg) {
        hideLoading();
        AppState.isResponding = false;
        $sendBtn.disabled = false;
        // 若消息为空则移除占位
        if (!fullReply && assistantDiv.parentNode) {
          assistantDiv.remove();
        } else if (fullReply) {
          // 在已有回复后追加错误
          fullReply += '\n\n---\n⚠️ ' + msg;
          assistantDiv.innerHTML = renderMarkdown(fullReply);
        }
        addErrorMessage('❌ ' + msg);
      },
    };

    // 尝试流式，失败则回退非流式
    try {
      callStreamingAPI(apiMessages, AppState.config, AppState.decryptedKey, callbacks);
    } catch (_) {
      callNonStreamingAPI(apiMessages, AppState.config, AppState.decryptedKey, callbacks);
    }
  }

  function trimConversation() {
    if (AppState.messages.length > MAX_HISTORY_MSGS * 2) {
      // 移除最早的消息对（user + assistant）
      const toRemove = AppState.messages.length - MAX_HISTORY_MSGS;
      AppState.messages.splice(0, toRemove);
    }
  }

  // ================================================================
  // 10b. 页面切换检测 + 自动重新截图
  // ================================================================

  let pageChangeDebounce = null;

  /** 检测到页面切换后：如果截图已开启，自动重新截图并发送请求 */
  async function handlePageChange() {
    if (!AppState.screenshot) return;
    clearTimeout(pageChangeDebounce);
    pageChangeDebounce = setTimeout(async () => {
      if (!AppState.screenshot) return;
      try {
        const shot = await captureScreenshot();
        AppState.screenshot = shot;
        AppState.screenshotElements = collectViewportInteractiveElements();
        updateScreenshotPreview();
        const btn = document.querySelector('.ai-sb-screenshot-btn');
        if (btn) btn.classList.add('active');
        addSystemMessage('📸 检测到页面切换，已自动重新截图（' + AppState.screenshotElements.length + ' 个可点击元素）');

        // 如果处于问卷模式，触发重新分析
        if (AppState.quizMode) {
          AppState.quizLastHash = null;
          scheduleQuizQuery();
        }
      } catch (e) {
        console.warn('[AI Sidebar] 自动截图失败:', e.message);
      }
    }, 800);
  }

  /** 启动页面切换监听（SPA 路由、popstate、hashchange） */
  function startPageChangeDetector() {
    // 监听浏览器前进/后退
    window.addEventListener('popstate', handlePageChange);

    // 监听 hash 变化
    window.addEventListener('hashchange', handlePageChange);

    // 拦截 pushState / replaceState（SPA 框架）
    const origPushState = history.pushState;
    const origReplaceState = history.replaceState;
    history.pushState = function (...args) {
      origPushState.apply(this, args);
      handlePageChange();
    };
    history.replaceState = function (...args) {
      origReplaceState.apply(this, args);
      handlePageChange();
    };

    // MutationObserver 后备：仅当有大量节点变更（SPA 页面切换）时触发
    let pageChangeNodeCount = document.body.querySelectorAll('*').length;
    const observer = new MutationObserver((mutations) => {
      if (!AppState.screenshot) return;
      // 计算本次变更涉及的节点数
      let changed = 0;
      for (const m of mutations) {
        changed += m.addedNodes.length + m.removedNodes.length;
      }
      if (changed < 20) return; // 小变动忽略
      const newCount = document.body.querySelectorAll('*').length;
      if (Math.abs(newCount - pageChangeNodeCount) < 50) return; // 节点数变化不大忽略
      pageChangeNodeCount = newCount;
      clearTimeout(pageChangeDebounce);
      pageChangeDebounce = setTimeout(handlePageChange, 2000);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  // ================================================================
  // 11. 初始化
  // ================================================================

  function init() {
    // 加载配置
    AppState.config = Storage.loadConfig();

    // 加载持久化的问卷记录
    AppState.quizHistory = Storage.loadQuizHistory();

    // 构建 UI
    buildUI();

    // 根据模型类型显示/隐藏截屏按钮
    updateScreenshotBtnVisibility();

    // 启动页面切换检测（自动重新截图）
    startPageChangeDetector();

    // 显示浮动按钮
    setTimeout(() => {
      $toggle.classList.add('show');
    }, 500);

    // 如果有加密 Key，如果上次会话缓存的密码还在就尝试解密
    if (Storage.hasEncryptedKey()) {
      // 会话内的密码不跨页面持久化，所以大多数刷新后需要重新输入
      // 但如果用户是从浏览器恢复的，我们保留密码缓存检查
      // 实际上 passwordSession 是内存变量，刷新就没了，所以这里什么都不做
    } else {
      // 未配置，在侧边栏打开时自动弹出设置
    }

    // 问卷模式不再跨页面持久化，每次打开新页面默认为关闭状态

    // 注册 Tampermonkey 菜单命令
    GM_registerMenuCommand('🤖 打开/关闭 AI 侧边栏', () => {
      if (AppState.sidebarOpen) closeSidebar();
      else openSidebar();
    });
    GM_registerMenuCommand('📋 问卷模式 开/关', () => {
      if (!AppState.decryptedKey && Storage.hasEncryptedKey()) {
        promptPassword(() => toggleQuizMode());
      } else {
        toggleQuizMode();
      }
    });
    GM_registerMenuCommand('⚙ 配置 AI 侧边栏', () => {
      openSidebar();
      setTimeout(openSettings, 300);
    });

    console.log('[AI Sidebar] 已初始化。点击 ✨ 按钮或按配置菜单打开。');
  }

  // ================================================================
  // 启动
  // ================================================================

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
