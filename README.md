# VocabMeld - 沉浸式语言学习 Chrome 插件

<p align="center">
  <img src="icons/icon.svg" width="128" height="128" alt="VocabMeld Logo">
</p>

<p align="center">
  <strong>智能替换网页词汇，创造沉浸式双语学习环境</strong><br>
  <sub>基于「可理解性输入」理论，让语言学习融入日常生活</sub>
</p>

<p align="center">
  <a href="README_EN.md">English</a> | 中文
</p>

<p align="center">
  <img src="assets/preview.png" alt="VocabMeld Preview" width="100%">
</p>

---

>
> 为保证代码质量，本项目完全使用 **Claude Opus 4.5** 开发，价格非常昂贵。如果这个项目对你有帮助，欢迎在页面底部扫码打赏支持，你的支持是我继续更新的动力！⭐

---

## ✨ 核心亮点

- **多 LLM 支持** — 兼容 OpenAI、DeepSeek、Qwen、Groq、Ollama 等主流 AI 服务
- **CEFR 难度区间** — 精准过滤 A1-C2 任意区间，避开过易/过难词汇
- **智能缓存加速** — LRU 缓存（最高 10000 词），二次访问毫秒级响应
- **双向翻译** — 自动检测页面语言，智能决定翻译方向
- **词汇管理** — 已学会词汇不再替换，需记忆词汇随时复习
- **主题定制** — 深色/浅色模式，多种配色方案可选

---

## 🚀 快速开始

### 安装

#### Chrome

1. 打开 Chrome，访问 `chrome://extensions/`
2. 开启"开发者模式"
3. 点击"加载已解压的扩展程序"，选择本项目文件夹

#### Windows 版 Edge 从 GitHub 更新

在 Edge 加载此 Git 工作目录后，从项目根目录运行一次 `node scripts/updater/install.cjs`，为当前 Windows 用户注册更新助手。需要 Node.js 和 Git。

打开扩展「设置 → 更多 → 从 GitHub 更新」。更新源是二开仓库 [cui-sky/VocabMeld](https://github.com/cui-sky/VocabMeld) 的 `main` 分支。助手会在临时目录中验证更新，再应用到原目录并重新加载，沿用原有的扩展 ID、API 配置和词表。遇到代码冲突会显示文件名并保留当前版本。电脑上刚开发好的功能可直接点「重新加载本机版本」。

#### Safari

1. 在终端执行：`xcrun safari-web-extension-converter <项目文件夹>`
2. 命令执行后会生成新的项目文件夹，并自动打开 Xcode
3. 在 Xcode 中执行一次 构建（`⌘B`）
4. 打开 Safari → 设置 → 开发者，勾选 "允许未签名的扩展程序"

### 浏览器本地翻译

打开扩展设置，在「翻译服务」的「翻译方式」里选择「使用浏览器本地翻译」。点语言方向旁的「准备语言包」，首次下载完成后会显示「已就绪」。双向学习时检查两个方向。刷新原先打开的网页，即可用自动处理或 `Alt+T` 翻译词汇。

本地模式用浏览器内置模型翻译选中的词或短语，无需 API 密钥。网页、聊天、评论和 PDF 使用相同设置。选词遵循替换强度和已学词表，浏览器模型不提供 CEFR 等级。可以随时切回 API 服务。

### 配置 API

1. 点击扩展图标 → 设置
2. 选择预设服务（推荐 DeepSeek）或自定义配置
3. 填入 API 密钥，测试连接

连接测试返回 HTTP 403 时，请检查密钥权限；如果服务端启用了跨域来源白名单（例如 Octopus），还需将测试结果中显示的扩展来源加入白名单。403 也可能由其他服务器规则导致。

导出配置默认不包含 API 密钥，导入后需重新填写；如需备份密钥，须手动勾选并妥善保管备份文件。

在“更多”中可手动上传和恢复 WebDAV 备份：输入 HTTPS 备份文件完整地址及账号、密码，上传会覆盖同名文件。用户名和密码不会保存；远程备份沿用导出选项，默认不包含 API 密钥。不支持重定向，请使用服务端实际文件地址。

### 支持的 API 服务

| 服务商 | 端点 | 示例模型 |
|--------|------|----------|
| DeepSeek | `https://api.deepseek.com/chat/completions` | deepseek-chat |
| OpenAI | `https://api.openai.com/v1/chat/completions` | gpt-4o-mini |
| Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | qwen-plus |
| Groq | `https://api.groq.com/openai/v1/chat/completions` | llama-3.1-8b-instant |
| Ollama | `http://localhost:11434/v1/chat/completions` | qwen2.5:7b |

---

## 📖 使用技巧

| 操作 | 说明 |
|------|------|
| `Alt+T` | 快速处理当前页面 |
| 悬停词汇 | 查看音标、难度、词典释义 |
| 点击音标 | 播放发音 |
| 点击"已学会" | 该词不再替换 |
| 点击"收藏记忆" | 加入记忆列表 |
| 选中生词 | 添加到需记忆列表 |

### 聊天、评论和本地 PDF

- 开启「自动处理」后，新出现的聊天回复和展开的 B 站评论会按当前难度选词。需要手动处理时按 `Alt+T`。
- 阅读电脑上的 PDF，点扩展菜单的「打开本地 PDF」，再点「选择 PDF」。文字阅读页可以翻页、跳页、处理本页词汇，也可以点「查看原版」对照图表和排版。
- PDF 需要有可选中的文字。扫描件请先做 OCR。文件在本机解析，浏览器本地模式在本机翻译，API 模式把文字片段发送到你配置的服务。

**推荐配置**：母语中文 + 学习英语 + B1 难度 + 适中强度

---

## 🔧 功能概览

### 替换强度

| 强度 | 每段最大替换 | 适用场景 |
|------|-------------|----------|
| 较少 | 4 词 | 轻度学习，保持阅读流畅 |
| 适中 | 8 词 | 日常学习，平衡阅读与学习 |
| 较多 | 14 词 | 强化学习，最大化词汇接触 |

### 显示样式

| 样式 | 显示格式 |
|------|---------|
| 译文(原文) | `translated(original)` — 默认 |
| 仅译文 | `translated` — 悬停查看原文 |
| 原文(译文) | `original(translated)` |

在「设置 → 行为设置 → 学习语言 → 母语的显示方式」里可单独设置这个方向。选择「只显示原词，悬停查看译文」后，读英文时正文保留英文原词，鼠标悬停或按 Tab 聚焦该词即可查看中文。

### 站点规则

- **所有网站模式**：默认在所有网站运行，可设置排除列表
- **仅指定网站模式**：只在指定的网站上运行
- 支持域名模糊匹配，Popup 中快速切换

---

## 🔒 隐私政策

- **本地存储**：所有数据存储在浏览器本地，不上传任何服务器
- **API 请求**：仅在翻译时发送文本片段到您配置的 AI 服务
- **您控制一切**：API 密钥由您自行提供和管理
- **无追踪**：不包含任何分析、追踪或广告代码

---

## 📚 更多文档

- [技术文档](TECHNICAL.md) — 项目架构、核心算法、开发说明

---

## ☕ 打赏

本项目完全开源，如果对你有帮助，欢迎打赏支持！

<p align="center">
  <img src="assets/wechat.jpg" alt="微信打赏" width="300">
</p>

---

## 📈 Star History

[![Star History Chart](https://api.star-history.com/svg?repos=lzskyline/VocabMeld&type=Date)](https://star-history.com/#lzskyline/VocabMeld&Date)

---

## 📄 开源许可

本项目基于 [MIT License](LICENSE) 开源。

你可以自由地使用、复制、修改、分发本项目，包括商业用途。唯一要求是保留原版权声明和许可证。

如果你基于本项目进行了二次开发，欢迎标注：

```
Based on VocabMeld (https://github.com/lzskyline/VocabMeld)
```
