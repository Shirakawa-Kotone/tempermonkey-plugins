# 微伴 · 禁用动画/等待

针对 `weiban.mycourse.cn` 的油猴脚本。

## 原理

该课程的页面使用 SCSS 生成了大量**阶梯渐入动画**：
- 通过 `.wktemp-active` 触发 `.page-one-01` ~ `.page-tenx-12` 的渐入
- 每个子元素延迟递增 ~0.5s，最长 6.5s
- 150+ 个 @keyframes 名字（fade-in-*, scale-in-*, slide-in-*, flip-*, 等）

本脚本四层覆盖：

| 层 | 做法 |
|---|---|
| **CSS !important** | animation-delay: 0s, animation-duration: 0.001s, .wktemp-active [class*="page-"] → opacity:1 |
| **@keyframes 篡改** | 直接修改样式表中的所有关键帧，opacity → 1, transform → none |
| **JS 定时器** | setTimeout/setInterval >5ms 压缩到 0~5ms |
| **MutationObserver** | 新出现的渐入元素强制可见，触发 animationend 事件 |

## 安装

Tampermonkey 中新建脚本，复制 `weiban-kill-wait.user.js` 内容粘贴保存。

匹配域名：`*://weiban.mycourse.cn/*`, `*://mcwk.mycourse.cn/*`
