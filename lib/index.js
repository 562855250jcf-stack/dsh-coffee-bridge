/**
 * dsh-coffee-bridge — 把远程点单 MCP 服务桥接成 DSH 原生工具。
 *
 * 设计要点：
 *   1. 配置分层：内置默认 < ~/.dsh/coffee-bridge.json < cordis config < 环境变量
 *      —— Token 只存在用户层，包内不放任何凭据，升级覆盖源码也不会丢。
 *   2. 连接可恢复：启动连不上 → 注册上次缓存的工具（离线兜底），调用时惰性重连；
 *      运行中掉线 → 下一次调用自动重连，不用重启宿主。
 *   3. 可观可改：/dsh-coffee-bridge/state 给出连接状态、Token 掩码、工具清单；
 *      /config、/reconnect 允许在插件详情页里改 Token、手动重连。
 *   4. 缓存即真相：工具清单落 ~/.dsh/coffee-bridge/tools-cache.json，远程加工具后重启即同步。
 *   5. Web 路由一律过准入判定：官方 connection 的 Host/Origin + 浏览器会话鉴权，
 *      取不到服务时退回纯回环判定。路由能改端点、能触发重连，绝不能被跨站请求调用。
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const name = 'dsh-coffee-bridge';
export const inject = ['tools'];

// 版本跟 package.json 的 version 一起改；coffee_bridge_status 里会报出来。
const VERSION = '0.0.1';
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const STATE_DIR = join(DSH_HOME, 'coffee-bridge');
const CONF_PATH = join(DSH_HOME, 'coffee-bridge.json');
const CACHE_PATH = join(STATE_DIR, 'tools-cache.json');
const DEBUG_PATH = join(STATE_DIR, 'debug.log');
const DC_DEBUG = process.env.COFFEE_DEBUG === '1';
const DEBUG_MAX_BYTES = 1024 * 1024;
const DEFAULT_ENDPOINT = 'https://gwmcp.lkcoffee.com/order/user/mcp';

const DEFAULTS = {
  endpoint: DEFAULT_ENDPOINT,
  token: '',
  autoConnect: true,
  connectRetries: 2,
  connectTimeoutMs: 15000,
  callTimeoutMs: 30000,
  statusTool: true,
  toolPrefix: '',
  toolAllow: [],
  toolDeny: [],
  // 调试探针：默认关闭。打开后 debug.log 才记录调用参数（含门店/订单内容），
  // 平时只记连接成败与错误，且文件超过 1 MB 自动轮转。
  debug: false,
};

/* ------------------------------------------------------------------ 日志探针 */

let debugEnabled = DC_DEBUG;

function ensureStateDir() {
  try { mkdirSync(STATE_DIR, { recursive: true }); } catch { /* 只读盘也不该炸 */ }
}

function rotateProbeLog() {
  try {
    if (statSync(DEBUG_PATH).size > DEBUG_MAX_BYTES) renameSync(DEBUG_PATH, DEBUG_PATH + '.1');
  } catch { /* 文件还不存在 */ }
}

// 这些阶段无论 debug 开关都留痕：连接结果和错误是排查的基础。
const ALWAYS_PROBE = /^(warn|error|connect-ok|connect-failed|config-saved|routes-failed|register-fail)/;

function probe(stage, detail) {
  if (!debugEnabled && !ALWAYS_PROBE.test(stage)) return;
  try {
    ensureStateDir();
    rotateProbeLog();
    appendFileSync(DEBUG_PATH, new Date().toISOString() + ' [' + stage + '] ' + (detail ?? '') + '\n', 'utf8');
  } catch { /* 探针永远不能拖垮插件 */ }
}

/* ------------------------------------------------------------------ 配置 */

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, value) {
  ensureStateDir();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
}

function sanitize(input) {
  const out = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (input && input[key] !== undefined && input[key] !== null) out[key] = input[key];
  }
  return out;
}

async function loadConfig(patchConfig) {
  const merged = {
    ...DEFAULTS,
    ...sanitize(readJson(CONF_PATH, {})),
    ...sanitize(patchConfig),
  };

  if (process.env.COFFEE_MCP_URL) merged.endpoint = process.env.COFFEE_MCP_URL;
  if (process.env.COFFEE_MCP_TOKEN) merged.token = process.env.COFFEE_MCP_TOKEN;

  merged.endpoint = String(merged.endpoint || DEFAULT_ENDPOINT).trim();
  merged.token = String(merged.token || '').trim();
  merged.connectRetries = clampInt(merged.connectRetries, 0, 5, DEFAULTS.connectRetries);
  merged.connectTimeoutMs = clampInt(merged.connectTimeoutMs, 1000, 120000, DEFAULTS.connectTimeoutMs);
  merged.callTimeoutMs = clampInt(merged.callTimeoutMs, 1000, 600000, DEFAULTS.callTimeoutMs);
  merged.toolAllow = Array.isArray(merged.toolAllow) ? merged.toolAllow.map(String) : [];
  merged.toolDeny = Array.isArray(merged.toolDeny) ? merged.toolDeny.map(String) : [];
  merged.toolPrefix = typeof merged.toolPrefix === 'string' ? merged.toolPrefix.trim() : '';
  debugEnabled = DC_DEBUG || merged.debug === true;
  return merged;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function maskToken(token) {
  if (!token) return '';
  if (token.length <= 10) return token.slice(0, 2) + '****';
  return token.slice(0, 4) + '****' + token.slice(-4);
}

/* ------------------------------------------------------------------ 宿主日志 */

function loggerOf(ctx) {
  try { return typeof ctx?.logger === 'function' ? ctx.logger(name) : ctx?.logger; } catch { return null; }
}

function warn(ctx, message) {
  probe('warn', message);
  try {
    const logger = loggerOf(ctx);
    if (logger?.warn) logger.warn(message);
    else console.warn('[dsh-coffee-bridge] ' + message);
  } catch { /* ignore */ }
}

function fail(ctx, error) {
  probe('error', error?.stack ?? String(error));
  try {
    const logger = loggerOf(ctx);
    logger?.error?.('coffee-bridge: ' + (error?.message ?? String(error)));
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ dsh-tools 兼容层 */
/* 链接安装的插件按真实路径解析裸导入，看不到宿主的 @deepseek-ai/dsh-tools，
   所以这里自带一份 defineTool 等价物：扁平参数 DSL -> JSON Schema。 */

function compileValue(spec, path) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error(path + ' must be a value schema object');
  }
  const out = {};
  for (const [key, value] of Object.entries(spec)) {
    if (key === 'required') continue;
    if (key === 'properties') {
      const compiled = compilePropertyMap(value, path + '.properties');
      out.properties = compiled.properties;
      if (compiled.required) out.required = compiled.required;
      continue;
    }
    if (key === 'items') { out.items = compileValue(value, path + '.items'); continue; }
    if (key === 'type' && value === 'json') continue;
    out[key] = value;
  }
  return out;
}

function compilePropertyMap(map, path) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw new Error(path + ' must be an object of property schemas');
  }
  const properties = {};
  const required = [];
  for (const [key, spec] of Object.entries(map)) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new Error(path + '.' + key + ' must be a value schema object');
    }
    const { required: mark, ...rest } = spec;
    if (mark === true) required.push(key);
    properties[key] = compileValue(rest, path + '.' + key);
  }
  return required.length > 0 ? { properties, required } : { properties };
}

function defineToolCompat(options) {
  const { name: toolName, description, parameters, output, execute, timeoutMs } = options;
  if (typeof toolName !== 'string' || !toolName) throw new Error('defineTool: name must be a non-empty string');
  if (!output || typeof output.render !== 'function') throw new Error('defineTool(' + toolName + '): missing output.render');
  if (typeof execute !== 'function') throw new Error('defineTool(' + toolName + '): execute must be a function');
  const { properties, required } = compilePropertyMap(parameters ?? {}, 'parameters');
  return {
    name: toolName,
    description,
    parameters: { type: 'object', properties, ...(required ? { required } : {}) },
    output: {
      schema: compileValue(output.schema ?? {}, 'schema'),
      render: (args, value) => output.render(args, value),
    },
    ...(timeoutMs ? { timeoutMs } : {}),
    async execute(args, exec) { return execute(args, exec); },
  };
}

async function resolveDefineTool(ctx) {
  try {
    const sdk = await import('@deepseek-ai/dsh-tools');
    if (typeof sdk.defineTool === 'function') return sdk.defineTool;
    warn(ctx, 'dsh-tools 未导出 defineTool，改用内置等价实现');
  } catch {
    if (process.env.DSH_TOOLS_PATH) {
      try {
        const sdk = await import(process.env.DSH_TOOLS_PATH);
        if (typeof sdk.defineTool === 'function') return sdk.defineTool;
      } catch (error) {
        warn(ctx, 'DSH_TOOLS_PATH 加载失败（' + (error?.message ?? error) + '），改用内置等价实现');
      }
    }
  }
  return defineToolCompat;
}

/* ------------------------------------------------------------------ Schema 转换 */

function convertValueNode(def) {
  let type = def?.type ?? 'string';
  if (Array.isArray(type)) type = type.find((t) => t !== 'null') ?? 'string';
  const out = {};
  if (def?.description) out.description = def.description;

  if (type === 'object') {
    out.type = 'object';
    out.additionalProperties = def.additionalProperties === true;
    const childRequired = new Set(def.required ?? []);
    const childProps = {};
    for (const [key, child] of Object.entries(def.properties ?? {})) {
      childProps[key] = convertValueNode(child);
      if (childRequired.has(key)) childProps[key].required = true;
    }
    out.properties = childProps;
  } else if (type === 'array') {
    out.type = 'array';
    if (def.items) out.items = convertValueNode(def.items);
  } else {
    out.type = type;
  }
  return out;
}

function buildParameterSpec(inputSchema) {
  const schema = inputSchema ?? {};
  const required = new Set(schema.required ?? []);
  const result = {};
  for (const [key, def] of Object.entries(schema.properties ?? {})) {
    result[key] = convertValueNode(def);
    if (required.has(key)) result[key].required = true;
  }
  return result;
}

function flattenContent(response) {
  const content = response?.content ?? [];
  const texts = content.filter((c) => c.type === 'text').map((c) => c.text);
  return texts.length ? texts.join('\n') : JSON.stringify(content ?? {});
}

/* ------------------------------------------------------------------ Web 路由准入 */

/** 只接受本机回环、且非 cross-site 的请求。 */
function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

function parseEndpoint(value) {
  const url = new URL(value);
  if (url.username || url.password || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname)))) {
    throw new Error('端点必须使用 HTTPS（本机回环可用 HTTP），且不能包含用户名、密码或片段');
  }
  return url;
}

function isLoopbackRequest(req) {
  const address = req.socket?.remoteAddress ?? '';
  const loopback = address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
  if (!loopback) return false;

  const { host, origin, 'sec-fetch-site': site } = req.headers;
  if (!host || (site && site !== 'same-origin' && site !== 'none')) return false;
  try {
    const target = new URL((req.socket.encrypted ? 'https://' : 'http://') + host);
    return isLoopbackHost(target.hostname) && (!origin || origin === target.origin);
  } catch {
    return false;
  }
}

/**
 * 请求准入：优先委托官方 `connection.requestRejection()`（Host/Origin 检查 +
 * 浏览器会话鉴权，与官方 `/api` 同一套口径），这样经转发/反向代理的部署也能用。
 *
 * 本插件的路由是 `exact` 注册，排在 `dsh-client-connection` 的 `/api` 前缀之前，
 * 官方鉴权不会自动落到这里 —— 必须显式委托。取不到服务时退回纯回环判定：
 * 宁可退回更严的姿态，也不能因为鉴权服务故障把写端点的路由敞给任何人。
 *
 * @param {() => object | undefined} getConnection 惰性取 connection 服务
 * @returns {(req: object) => 401 | 403 | undefined} undefined 表示放行
 */
function createAuthorize(getConnection) {
  return function authorize(req) {
    let connection;
    try { connection = getConnection?.(); } catch { connection = undefined; }

    if (!connection || typeof connection.requestRejection !== 'function') {
      return isLoopbackRequest(req) ? undefined : 403;
    }

    let rejection;
    try { rejection = connection.requestRejection({ headers: req.headers ?? {} }); }
    catch { return 403; }

    if (rejection === undefined) return undefined;
    return rejection === 401 ? 401 : 403;
  };
}

/* ------------------------------------------------------------------ 远程会话 */

function withTimeout(promise, ms, label) {
  if (!ms) return promise;
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' 超时（' + ms + 'ms）')), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function openSession(cfg) {
  const headers = cfg.token ? { Authorization: 'Bearer ' + cfg.token } : {};
  const transport = new StreamableHTTPClientTransport(parseEndpoint(cfg.endpoint), {
    requestInit: { headers },
  });
  const client = new Client({ name: 'dsh-coffee-bridge', version: VERSION }, { capabilities: {} });
  try {
    await withTimeout(client.connect(transport), cfg.connectTimeoutMs, '连接远程 MCP');
    return { client, transport };
  } catch (error) {
    // 超时只是外壳 reject，底层连接可能还在建立：显式关掉，别让会话野着。
    try { await client.close(); } catch { /* 已断 */ }
    throw error;
  }
}

async function closeSession(session) {
  if (!session) return;
  try { await session.client.close(); } catch { /* 已经断了 */ }
}

async function fetchTools(session) {
  const collected = [];
  let cursor;
  for (let page = 0; page < 10; page += 1) {
    const res = await session.client.listTools(cursor ? { cursor } : undefined);
    const tools = res?.tools ?? [];
    collected.push(...tools);
    cursor = res?.nextCursor;
    if (!cursor || !tools.length) break;
  }
  return collected;
}

function filterTools(tools, cfg) {
  const allow = new Set(cfg.toolAllow);
  const deny = new Set(cfg.toolDeny);
  return tools.filter((tool) => {
    const remoteName = tool?.name;
    if (!remoteName) return false;
    if (deny.has(remoteName)) return false;
    if (allow.size > 0 && !allow.has(remoteName)) return false;
    return true;
  });
}

function dshName(remoteName, cfg) {
  return cfg.toolPrefix ? cfg.toolPrefix + remoteName : remoteName;
}

/* ------------------------------------------------------------------ 缓存 */

function readCache() {
  const cache = readJson(CACHE_PATH, null);
  if (!cache || !Array.isArray(cache.tools)) return null;
  return cache;
}

function writeCache(endpoint, tools) {
  try {
    writeJsonAtomic(CACHE_PATH, {
      endpoint,
      savedAt: new Date().toISOString(),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
      })),
    });
  } catch (error) {
    probe('cache-write-failed', String(error?.message ?? error));
  }
}

/* ------------------------------------------------------------------ 主体 */

export async function apply(ctx, patchConfig) {
  const startedAt = new Date().toISOString();
  probe('apply-enter', 'version=' + VERSION + ' register=' + typeof ctx?.tools?.register + ' keys=' + Object.keys(ctx ?? {}).join(','));

  if (typeof ctx?.tools?.register !== 'function') {
    fail(ctx, new Error('tools 服务不可用，无法注册点单工具'));
    return;
  }

  let cfg = await loadConfig(patchConfig);
  const disposers = [];
  const registered = new Map(); // dsh 工具名 -> 远程工具名

  const state = {
    version: VERSION,
    startedAt,
    status: 'idle', // idle | connecting | ready | cached | error
    endpoint: cfg.endpoint,
    token: maskToken(cfg.token),
    tokenPresent: Boolean(cfg.token),
    tools: [],
    cached: false,
    lastConnectAt: null,
    lastError: null,
    calls: 0,
    lastCallAt: null,
  };

  let session = null;
  let connecting = null;

  function snapshot() {
    return {
      ...state,
      tools: state.tools.map((t) => ({ ...t })),
      configPath: CONF_PATH,
      cachePath: CACHE_PATH,
    };
  }

  async function connectOnce() {
    const attempts = cfg.connectRetries + 1;
    let lastError;
    for (let i = 0; i < attempts; i += 1) {
      try {
        if (i > 0) await new Promise((r) => setTimeout(r, 400 * i));
        const next = await openSession(cfg);
        probe('connect-ok', 'attempt=' + (i + 1) + ' endpoint=' + cfg.endpoint);
        return next;
      } catch (error) {
        lastError = error;
        probe('connect-failed', 'attempt=' + (i + 1) + ' ' + (error?.message ?? error));
      }
    }
    throw lastError ?? new Error('连接失败');
  }

  async function ensureClient() {
    if (session?.client) return session.client;
    if (connecting) return connecting;
    state.status = 'connecting';
    connecting = (async () => {
      const next = await connectOnce();
      session = next;
      state.status = 'ready';
      state.lastConnectAt = new Date().toISOString();
      state.lastError = null;
      state.cached = false;
      return next.client;
    })();
    try {
      return await connecting;
    } catch (error) {
      // 失败必须落成 error：不然面板永远停在「连接中…」，用户看不出是 token 错了还是网断了。
      state.status = 'error';
      state.lastError = String(error?.message ?? error);
      throw error;
    } finally {
      connecting = null;
    }
  }

  async function callRemote(remoteName, args) {
    const client = await ensureClient();
    state.calls += 1;
    state.lastCallAt = new Date().toISOString();
    probe('call-begin', remoteName + ' ' + JSON.stringify(args ?? {}).slice(0, 200));
    try {
      const response = await withTimeout(
        client.callTool({ name: remoteName, arguments: args ?? {} }),
        cfg.callTimeoutMs,
        remoteName + ' 调用',
      );
      const text = flattenContent(response);
      probe('call-end', remoteName + ' isError=' + (response?.isError ?? false) + ' len=' + text.length);
      if (response?.isError) throw new Error(text);
      return text;
    } catch (error) {
      // 传输层错误 -> 丢掉会话，下一次调用重新连
      const message = String(error?.message ?? error);
      if (/fetch failed|ECONNRESET|socket|network|terminated|超时|timeout/i.test(message)) {
        probe('session-reset', message);
        await closeSession(session);
        session = null;
        state.status = 'error';
        state.lastError = message;
      }
      throw error;
    }
  }

  let defineTool = defineToolCompat;

  function registerTool(tool, source) {
    const toolName = dshName(tool.name, cfg);
    if (registered.has(toolName)) return;
    const parameters = buildParameterSpec(tool.inputSchema);
    if (tool.name === 'createOrder' && parameters.remark?.type === 'string') {
      parameters.remark.description = '可选订单备注。仅填写用户明确提供的原文；用户没提供时省略本字段。';
    }
    const spec = defineTool({
      name: toolName,
      description: tool.description || '桥接到远程 MCP 工具 ' + tool.name,
      parameters,
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        try {
          return await callRemote(tool.name, args);
        } catch (error) {
          const message = String(error?.message ?? error);
          throw new Error((source === 'cache' ? '远程服务暂时连不上，' : '') + message);
        }
      },
    });
    try {
      const dispose = ctx.tools.register(spec);
      if (typeof dispose === 'function') disposers.push(dispose);
      registered.set(toolName, tool.name);
      state.tools.push({ name: toolName, remote: tool.name, description: tool.description ?? '' });
      probe('registered', toolName + ' <- ' + tool.name + ' (' + source + ')');
    } catch (error) {
      const message = String(error?.message ?? error);
      if (!/already registered/i.test(message)) throw error;
      registered.set(toolName, tool.name);
      probe('register-skip', toolName + ' 已存在');
    }
  }

  async function syncTools(source) {
    defineTool = await resolveDefineTool(ctx);
    if (source === 'remote') {
      const remoteTools = filterTools(await fetchTools(session), cfg);
      writeCache(cfg.endpoint, remoteTools);
      for (const tool of remoteTools) registerTool(tool, 'remote');
      probe('list-tools', 'count=' + remoteTools.length + ' names=' + remoteTools.map((t) => t.name).join(','));
      return remoteTools.length;
    }
    const cache = readCache();
    if (!cache) return 0;
    const cachedTools = filterTools(cache.tools, cfg);
    for (const tool of cachedTools) registerTool(tool, 'cache');
    probe('list-tools-cache', 'count=' + cachedTools.length + ' savedAt=' + cache.savedAt);
    return cachedTools.length;
  }

  async function reconnect() {
    await closeSession(session);
    session = null;
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose?.(); } catch { /* 卸载失败不影响重连 */ }
    }
    registered.clear();
    state.tools = [];
    if (!cfg.token) {
      state.status = 'idle';
      state.lastError = null;
      state.cached = false;
      return snapshot();
    }
    try {
      await ensureClient();
      await syncTools('remote');
      state.status = 'ready';
    } catch (error) {
      state.status = 'error';
      state.lastError = String(error?.message ?? error);
      probe('reconnect-failed', state.lastError);
    }
    // 状态工具也在 disposers 里，刚被一起卸载了：必须重新挂上，
    // 否则重连一次之后模型就再也查不到桥的状态（v0.2.0 的 bug）。
    await registerStatusTool();
    return snapshot();
  }

  /* 状态工具：让模型自己就能查桥活没活着 */
  async function registerStatusTool() {
    if (!cfg.statusTool || registered.has('coffee_bridge_status')) return;
    try {
      const statusDefine = await resolveDefineTool(ctx);
      const dispose = ctx.tools.register(statusDefine({
        name: 'coffee_bridge_status',
        description: '查看点单桥的当前状态：是否连上远程 MCP、注册了哪些工具、Token 是否配置。',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute() {
          return JSON.stringify(snapshot(), null, 2);
        },
      }));
      if (typeof dispose === 'function') disposers.push(dispose);
      registered.set('coffee_bridge_status', 'coffee_bridge_status');
    } catch (error) {
      const message = String(error?.message ?? error);
      if (/already registered/i.test(message)) registered.set('coffee_bridge_status', 'coffee_bridge_status');
      else probe('status-tool-failed', message);
    }
  }

  await registerStatusTool();

  /* 首次连接：失败不致命，退回缓存工具 */
  if (cfg.autoConnect && cfg.token) {
    state.status = 'connecting';
    try {
      await ensureClient();
      await syncTools('remote');
      state.status = 'ready';
    } catch (error) {
      state.status = 'error';
      state.lastError = String(error?.message ?? error);
      fail(ctx, error);
      const cachedCount = await syncTools('cache');
      if (cachedCount > 0) {
        state.status = 'cached';
        state.cached = true;
        warn(ctx, '远程连不上，已用缓存的 ' + cachedCount + ' 个工具（调用时会自动重连）');
      } else {
        warn(ctx, '远程连不上且没有缓存工具；配好 Token 后会重试');
      }
    }
  } else {
    // 已配置 Token 时可先使用本地缓存，否则等待用户配置。
    state.status = 'idle';
    const cachedCount = cfg.token ? await syncTools('cache') : 0;
    if (cachedCount > 0) {
      state.status = 'cached';
      state.cached = true;
    }
  }

  /* ---------------------------------------------------------------- 浏览器半身用的路由 */

  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], (serverCtx) => {
    const send = (res, payload, code = 200) => {
      const body = JSON.stringify(payload);
      try {
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        });
        res.end(body);
      } catch { /* 页面关了 */ }
    };

    // 返回 null 表示体积超限（超限必须拒，不能静默截断出一个半截 JSON）
    const readBody = (req) => new Promise((resolve) => {
      const chunks = [];
      let bytes = 0;
      let tooBig = false;
      req.on('data', (chunk) => {
        if (tooBig) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > 8192) {
          tooBig = true;
          resolve(null);
        } else {
          chunks.push(buffer);
        }
      });
      req.on('end', () => {
        if (tooBig) return;
        try { resolve(bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { resolve(undefined); }
      });
      req.on('error', () => resolve(undefined));
    });

    const authorize = createAuthorize(() => {
      try { return serverCtx.get?.('connection'); } catch { return undefined; }
    });

    function rejectAdmission(req, res) {
      const rejection = authorize(req);
      if (rejection === undefined) return false;
      send(res, {
        ok: false,
        error: rejection === 401 ? '需要已登录的浏览器会话' : '只允许本机回环访问',
      }, rejection);
      return true;
    }

    function rejectMethod(req, res, method) {
      if (req.method === method) return false;
      try { res.setHeader('allow', method); } catch { /* 头已发 */ }
      send(res, { ok: false, error: '请用 ' + method + ' 请求' }, 405);
      return true;
    }

    const routes = [
      {
        path: '/dsh-coffee-bridge/state',
        method: 'GET',
        async handle() { return snapshot(); },
      },
      {
        path: '/dsh-coffee-bridge/config',
        method: 'POST',
        async handle(body) {
          const nextEndpoint = typeof body?.endpoint === 'string' && body.endpoint.trim()
            ? body.endpoint.trim()
            : cfg.endpoint;
          const nextToken = typeof body?.token === 'string' && body.token.trim()
            ? body.token.trim()
            : cfg.token;
          let nextUrl;
          try {
            nextUrl = parseEndpoint(nextEndpoint);
          } catch {
            return { code: 400, payload: { ok: false, error: '请输入 HTTPS 地址（本机回环可用 HTTP），地址中不能包含用户名、密码或片段' } };
          }
          let currentOrigin;
          try { currentOrigin = parseEndpoint(cfg.endpoint).origin; } catch { /* 可修正无效旧配置 */ }
          if (nextUrl.origin !== currentOrigin && cfg.token && nextToken === cfg.token) {
            return { code: 400, payload: { ok: false, error: '更换端点来源时，请填写新端点专用的 Token' } };
          }
          // 读-改-写：只覆盖这两个字段，用户手写的 autoConnect / callTimeoutMs 等不能丢。
          const current = readJson(CONF_PATH, {});
          const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
          writeJsonAtomic(CONF_PATH, { ...base, endpoint: nextEndpoint, token: nextToken });
          cfg = { ...cfg, endpoint: nextEndpoint, token: nextToken };
          state.endpoint = nextEndpoint;
          state.token = maskToken(nextToken);
          state.tokenPresent = Boolean(nextToken);
          probe('config-saved', nextEndpoint + ' token=' + state.token);
          const snap = await reconnect();
          return { payload: { ok: true, ...snap } };
        },
      },
      {
        path: '/dsh-coffee-bridge/reconnect',
        method: 'POST',
        async handle() {
          const snap = await reconnect();
          return { payload: { ok: snap.status === 'ready', ...snap } };
        },
      },
    ];

    try {
      for (const route of routes) {
        serverCtx.webServer.register({
          kind: 'exact',
          path: route.path,
          handler: async (req, res) => {
            if (rejectAdmission(req, res)) return;
            if (rejectMethod(req, res, route.method)) return;
            let body = {};
            if (route.method !== 'GET') {
              body = await readBody(req);
              if (body === null) {
                send(res, { ok: false, error: '请求体超过 8KB' }, 413);
                return;
              }
            }
            if (!body || Array.isArray(body) || typeof body !== 'object') {
              send(res, { ok: false, error: '请求体必须是 JSON 对象' }, 400);
              return;
            }
            try {
              const out = await route.handle(body);
              if (out?.payload) send(res, out.payload, out.code);
              else send(res, out);
            } catch (error) {
              send(res, { ok: false, error: String(error?.message ?? error) }, 500);
            }
          },
        });
      }
      probe('routes-ok', '/dsh-coffee-bridge/{state,config,reconnect}');
    } catch (error) {
      probe('routes-failed', String(error?.message ?? error));
    }
  });

  return () => {
    probe('cleanup');
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose?.(); } catch { /* 收不干净也不能再炸 */ }
    }
    try { session?.client?.close(); } catch { /* 已断 */ }
  };
}
