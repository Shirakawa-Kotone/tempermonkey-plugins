# Tampermonkey Plugins

一个 Tampermonkey 用户脚本集合，提供网页增强功能。

## 脚本列表

### 1. AI Sidebar Assistant

为任意网页注入侧边栏 AI 助手。支持捕获网页内容、上传纯文本文件，以类 RAG 方式合并上下文与 LLM 对话。API Key 经 AES-GCM 加密存储，使用主密码保护。

- **匹配范围**：`*://*/*`（所有网页）
- **文件**：`ai-sidebar/ai-sidebar-assistant.user.js`

### 2. QR Code Decoder

自动检测并解码网页中图片/Canvas 上的二维码，解码结果点击可直接访问（URL）或复制（文本）。

- **匹配范围**：`*://*/*`（所有网页）
- **依赖**：jsQR（通过 CDN 自动加载）
- **文件**：`qrDecoder/qr-decoder.user.js`

### 3. 国家中小学教育平台电子课本下载

在国家中小学教育平台（basic.smartedu.cn）的电子课本页面添加下载按钮，一键保存 PDF 文档。

- **匹配范围**：`basic.smartedu.cn/*`、`x-edu-pdfjs.ykt.eduyun.cn/*`
- **文件**：`textbook/smartedu-download-pdf.user.js`

### 4. 微伴 · 禁用动画/等待

针对 `weiban.mycourse.cn` 的油猴脚本，禁用繁冗的 CSS 渐入动画和 JS 等待，使课程页面瞬间加载完成。

- **匹配范围**：`*://weiban.mycourse.cn/*`、`*://mcwk.mycourse.cn/*`
- **文件**：`delete_anime/weiban-kill-wait.user.js`

### 5. 微伴 · 一键自动完成

在课程页面控制台粘贴运行，自动答题翻页直至课程完成（需配合禁用动画脚本使用）。

- **用法**：F12 → Console → 粘贴脚本内容 → 回车
- **文件**：`delete_anime/weiban-auto-complete.js`

## 安装方式

> 使用前请确保浏览器已安装 [Tampermonkey 扩展](https://www.tampermonkey.net/)。

### 方式一：从 GitHub 直接安装（推荐）

分别点击以下链接即可安装：

| 脚本 | 安装 |
|------|------|
| AI Sidebar Assistant | [安装](https://github.com/Shirakawa-Kotone/tempermonkey-plugins/raw/main/ai-sidebar/ai-sidebar-assistant.user.js) |
| QR Code Decoder | [安装](https://github.com/Shirakawa-Kotone/tempermonkey-plugins/raw/main/qrDecoder/qr-decoder.user.js) |
| smartedu.cn PDF 下载器 | [安装](https://github.com/Shirakawa-Kotone/tempermonkey-plugins/raw/main/textbook/smartedu-download-pdf.user.js) |
| 微伴 · 禁用动画 | [安装](https://github.com/Shirakawa-Kotone/tempermonkey-plugins/raw/main/delete_anime/weiban-kill-wait.user.js) |

### 方式二：手动安装

1. 打开 Tampermonkey 仪表盘 → **工具** → **从 URL 安装**
2. 粘贴上述 `.user.js` 文件的原始 GitHub URL
3. 点击 **安装**

### 方式三：本地安装

1. 克隆本仓库到本地：`git clone https://github.com/Shirakawa-Kotone/tempermonkey-plugins.git`
2. 打开 Tampermonkey 仪表盘 → **工具** → **导入**
3. 选择对应的 `.user.js` 文件导入

## License

MIT
