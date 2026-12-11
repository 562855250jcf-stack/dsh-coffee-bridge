# dsh-coffee-bridge

> **这不是官方插件，与 DeepSeek、DSH（DeepSeek Harness）以及任何咖啡品牌都没有隶属或授权关系。**
> 它只是一个本地桥：把你**自己已经拿到**的远程点单 MCP（Model Context Protocol）服务，
> 接成 DSH 里的原生工具，让模型能查门店、搜商品、改规格、预览、下单、查单、取消。
> 仓库里不含任何品牌的商标素材、不含任何 Token、不代付、不碰支付密码。

一个薄桥，不做业务逻辑：远程 MCP 提供什么工具，它就原样注册成 DSH 工具（可加前缀 / 黑白名单），
并在「设置 → 插件 → 插件详情」挂一块状态面板，能看连接状态、改端点、换 Token、手动重连。

---

## 它注册了什么

远程返回的工具会按原样注册（默认 8 个，随远程服务变化）：

| DSH 工具 | 作用 |
| --- | --- |
| `queryShopList` | 按经纬度/门店名查附近门店与 `deptId` |
| `searchProductForMcp` | 门店内按自然语言搜商品，拿 `productId` / `skuCode` |
| `queryProductDetailInfo` | 查商品详情与可选属性 |
| `switchProduct` | 切换商品属性（冷热、糖度、杯型等） |
| `previewOrder` | 预览价格、可用券，返回 `couponCodeList` |
| `createOrder` | 创建真实订单（下单前请确认，见下文） |
| `queryOrderDetailInfo` | 查订单详情、取餐码 |
| `cancelOrder` | 取消订单 |
| `coffee_bridge_status` | 本插件自带：查桥是否连上、注册了哪些工具、Token 是否配置 |

工具的完整参数以远程 `inputSchema` 为准；本插件只做「Schema → DSH DSL」的转换。

---

## 安装

### 方式一：从 GitHub 安装（推荐）

在 DSH 设置 → 插件 → 添加插件 → 安装第三方插件，填写仓库地址：

~~~text
https://github.com/562855250jcf-stack/dsh-coffee-bridge
~~~

安装后重启 DSH。社区市场收录后，也可以直接搜索包名 dsh-coffee-bridge。

### 方式二：从本地目录安装（开发/自用）

这份目录本身就是一个 bundle。把它放到任意位置，然后在 plugin-manager 里：

```
设置 → 插件 → 添加插件 → 安装第三方插件 → 本地目录 → 选这个文件夹
```

或者手工 link（Windows 示例，注意路径用你机器的真实路径）：

```
mklink /J "%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-coffee-bridge" "D:\code\dsh-coffee-bridge"
```

再在 `%USERPROFILE%\.dsh\profiles\desktop\package.json` 的 `dsh.profile.bundles` 数组里加一项
`"dsh-coffee-bridge"`，然后重启 DSH。

## 配置

### 第一次使用瑞幸 MCP

1. 打开 [瑞幸咖啡 AI 开放平台（MCP）](https://open.lkcoffee.com/mcp)，本人登录后，在快速接入区域复制自己的 Token。
2. 安装本插件并重启 DSH。在「设置 → 插件 → dsh-coffee-bridge」的 Token 框粘贴 Token 原文（前面不用加 `Bearer`）。瑞幸的端点已经预填，保留默认值即可。
3. 点「保存并重连」。看到「已连接」后，插件会自动注册远程工具。第一次可在 DSH 对话里说：「帮我查一下附近的瑞幸门店，只查门店，先不要下单。」

瑞幸账号的登录和验证由本人完成。请只在插件设置里填写 Token。确认门店、商品、规格和金额后，再让 AI 创建订单，付款请在瑞幸提供的页面自行确认。

### 每单备注由用户填写

订单备注是可选项。下单前，把想写的备注直接告诉 DSH，确认时核对备注原文。AI 应按原文传给瑞幸；用户没提供备注时留空。

> 帮我点一杯冰美式，订单备注写「不用餐巾纸」。先把门店、金额和备注给我确认，再下单。

冷热、甜度、杯型等请用商品规格选择。备注能否执行以门店实际为准。

### 配置文件
**Token 只放在用户层，不放包里。** 配置文件路径：

```
%USERPROFILE%\.dsh\coffee-bridge.json      # Windows
~/.dsh/coffee-bridge.json                  # macOS / Linux
```

插件不再读包内的 `config.json`（那个文件已从仓库移除，且被 `.gitignore` 挡着），
升级覆盖源码不会碰到你的 Token。

三种写法，优先级从低到高：

1. `~/.dsh/coffee-bridge.json`（推荐，面板保存就写这里）
2. DSH 的 cordis 配置里给插件传的字段
3. 环境变量 `COFFEE_MCP_URL` / `COFFEE_MCP_TOKEN`

可用字段（完整示例见 `config.example.json`）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `endpoint` | 远程点单 MCP 地址 | 远程地址使用 HTTPS；本机回环可用 HTTP |
| `token` | `""` | 你从开放平台自取的 Token，明文存本地 |
| `autoConnect` | `true` | 启动时连一次；失败退回缓存工具 |
| `connectRetries` | `2` | 启动连接重试次数（0–5） |
| `connectTimeoutMs` | `15000` | 连接超时 |
| `callTimeoutMs` | `30000` | 单次工具调用超时 |
| `statusTool` | `true` | 是否注册 `coffee_bridge_status` |
| `toolPrefix` | `""` | 给注册的工具加前缀，避免重名 |
| `toolAllow` / `toolDeny` | `[]` | 白名单 / 黑名单（远程工具名） |
| `debug` | `false` | 打开后往 `debug.log` 记调用参数 |

新装没有 Token 不致命：插件照常加载，只是状态是 `idle`，填好 Token 点「保存并重连」即可。

---

## 插件页面板

设置 → 插件 → dsh-coffee-bridge：

- 状态点：已连接 / 离线缓存 / 连接中 / 连接失败 / 未启动，带工具数与上次错误；
- 端点、Token 掩码、上次连接时间、已注册工具；
- 两个输入框：**端点**、**Token**（Token 空着保存 = 不改）；
- 三个按钮：保存并重连 / 手动重连 / 刷新状态。

换到不同的端点来源时，请同时填新端点专用的 Token。保存会更新 `endpoint` 和 `token`，并保留其他手写字段。

---

## 安全与风险（请先读完再用）

1. **Token 是明文**。它存在 `~/.dsh/coffee-bridge.json`，只有在远程调用时才放进 `Authorization: Bearer` 头。
   别提交进仓库、别贴进截图、别发群里。怀疑泄露就去开放平台作废重发。
2. **HTTP 路由有准入闸**。`/dsh-coffee-bridge/{state,config,reconnect}` 会优先委托宿主
   `connection.requestRejection()`（与官方 `/api` 同一套 Host/Origin + 会话鉴权口径），
   取不到该服务时，仅允许本机回环的同源请求或无来源头的本机客户端。
3. **`createOrder` 会创建真实订单**。预览（`previewOrder`）不等于下单；下单前请自己确认门店、
   商品、规格、杯数与金额。支付环节不在本插件内，通常要你自己扫码。
4. **不做支付、不存支付凭据**、不代付、不接入任何人的账号。你用的 Token 属于你自己。
5. **合规自负**。远程服务由第三方提供，条款与计费以他们为准；本插件只做转发。
   若你所在地区/场景不允许此类自动化下单，请不要用。

---

## 调试

正常运行时 `debug.log` 只记连接结果和错误。要连参数一起看：

```bash
set COFFEE_DEBUG=1          # Windows cmd
$env:COFFEE_DEBUG="1"       # PowerShell
```

或者配置里 `"debug": true`。此时会记录调用参数（门店、商品、备注等），**注意里面有个人信息**。
日志落在 `~/.dsh/coffee-bridge/debug.log`，超过 1 MB 自动轮转成 `debug.log.1`（只保留一个旧档）。

工具清单缓存在 `~/.dsh/coffee-bridge/tools-cache.json`：远程连不上时先注册缓存里的工具，
调用时再自动重连，所以断网也不会导致工具突然消失。

从 Git 仓库取得源码后，可以用以下脚本查看远程每个工具的描述：

```bash
node dump-desc.mjs
```

---

## 实测流程（新账号第一次用，按顺序走一遍）

1. `queryShopList` → 拿 `deptId`；
2. `searchProductForMcp` → 拿 `productId` / `skuCode`；
3. `queryProductDetailInfo` + `switchProduct` → 定规格；
4. `previewOrder` → 看金额和券；
5. `createOrder` → 创建真实订单（请先确认）；
6. `queryOrderDetailInfo` → 取餐码；`cancelOrder` 可退单（是否可退以门店规则为准）。

---

## 兼容性

- DSH `>= 0.2.1-0`，Node `>= 20`；
- `@deepseek-ai/dsh-tools` 是可选 peer 依赖：宿主能解析到就用它的 `defineTool`，
  解析不到（link 安装的常见情况）就用内置的 DSL→JSON Schema 编译器，功能一致；
- 网络依赖 `@modelcontextprotocol/sdk` 的 Streamable HTTP 客户端；
- 需要宿主带 `webServer` 服务（插件页面板与保存配置都靠它）。没有它时工具仍可用，只是没有面板。

---

## 开发

```bash
npm run check          # 两个文件的语法检查
```

改完源码后需要重启 DSH（link 安装不会热更服务端）。

目录：

```
lib/index.js          服务端：配置、连接、工具注册、Web 路由
client.js             浏览器半身：插件详情页面板（经典脚本，无构建）
cordis.patch.yml      bundle 挂载点
config.example.json   配置字段示例（不含任何凭据）
dump-desc.mjs         调试：打印远程工具描述
```

---

## License

MIT，见 [LICENSE](LICENSE)。
