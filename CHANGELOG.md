# Changelog

## 0.0.1 — 2026-12-11

公开版本号调整为 0.0.1。补充瑞幸 MCP 首次配置、订单备注与下单确认说明。瑞幸订单的备注字段明确提示 AI 仅使用用户提供的原文。

## 早期开发记录（0.2.1）

公开发布前的安全与健壮性收口。

### 安全

- **删除包内 `config.json`，不再从包里读配置**。Token 只存在于 `~/.dsh/coffee-bridge.json`
  （或环境变量），升级覆盖源码不会带出凭据；新增 `.gitignore` 挡住 `config.json` / `node_modules` / 日志。
- **Web 路由全部加准入闸**：`/dsh-coffee-bridge/*` 优先委托宿主 `connection.requestRejection()`
  （Host/Origin + 会话鉴权），拿不到该服务时退回纯本机回环 + 非 cross-site 判定。
- 路由补 method 校验（不符回 405 + `Allow`），请求体超 8KB 直接回 413 而不是截断。
- `probe` 默认只记连接结果与错误；调用参数（门店/商品/备注）需显式开 `debug`。
  `debug.log` 超过 1MB 自动轮转，只保留一个旧档。
- `maskToken` 掩码收紧为前 4 + 后 4，不再露出 6 位。

- 回环兜底校验浏览器来源，远程端点使用 HTTPS，切换端点来源时要求填写新 Token。

### 修复

- 保存与重连接口直接返回面板需要的状态；初次启动未配置 Token 时保持待配置。

- `coffee_bridge_status` 被塞进 disposers，重连后连同其它工具一起卸载且不再注册，
  导致重连一次后状态工具永久消失。现在重连结束会重新挂上。
- `/config` 保存时用 `{endpoint, token}` 整体覆写配置文件，抹掉用户手写的
  `autoConnect` / `callTimeoutMs` 等字段。改为读-改-写。
- `openSession` 超时后未关闭底层 client，连接可能悬着。现在失败即 `client.close()`。
- `ensureClient` 失败后 `status` 停在 `connecting`，面板永远显示「连接中…」。现在落 `error` 并记 `lastError`。
- `client.js`：插件详情页 `subject` 只认 `kind === 'bundle'`，本地 link 安装（row）时整块面板不渲染；
  改为按包名判定。`ctx.get('slots')` 改为优先 `ctx.slots`。
- 面板补上**端点输入框**（此前只有 Token 框，但 README 宣称能改端点）。

### 文档

- 修正 README 的 Windows 路径示例，补充本地目录和 GitHub 安装方式。
- 非官方声明提到最前；`keywords` 去掉品牌名（改为 `coffee-order`），避免商标性使用。
- 补发布前自检清单。

## 0.2.0

- 配置分层、工具缓存、状态面板、手动重连。

## 0.1.0

- 首版：把远程 MCP 工具接成 DSH 工具。
