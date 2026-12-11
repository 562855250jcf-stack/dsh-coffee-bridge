/**
 * 冒烟测试：用假 ctx 把插件跑起来，验证路由准入、method 校验、配置读改写、状态工具重注册。
 * 不联网、不碰真实配置（DSH_HOME 指向临时目录）。
 *
 *   npm test
 */
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'coffee-smoke-'));
process.env.DSH_HOME = home;
delete process.env.COFFEE_MCP_URL;
delete process.env.COFFEE_MCP_TOKEN;
mkdirSync(join(home, 'coffee-bridge'), { recursive: true });

// 预置用户配置：除了 endpoint/token 还有自定义字段，用来验证读-改-写不丢字段
writeFileSync(join(home, 'coffee-bridge.json'), JSON.stringify({
  endpoint: 'https://example.invalid/mcp',
  token: 'token-AAAAAAAAAAAAAAAAAAAAAAAA',
  autoConnect: false,
  callTimeoutMs: 12345,
  toolDeny: ['cancelOrder'],
}), 'utf8');

// 预置缓存工具，让离线路径有东西可注册
writeFileSync(join(home, 'coffee-bridge', 'tools-cache.json'), JSON.stringify({
  endpoint: 'https://example.invalid/mcp',
  savedAt: new Date().toISOString(),
  tools: [
    {
      name: 'queryShopList',
      description: '查门店',
      inputSchema: {
        type: 'object',
        properties: { latitude: { type: 'number' }, longitude: { type: 'number' } },
        required: ['latitude', 'longitude'],
      },
    },
    { name: 'cancelOrder', description: '取消订单', inputSchema: { type: 'object', properties: {} } },
  ],
}), 'utf8');

const plugin = await import(new URL('../lib/index.js', import.meta.url).href);

const registered = new Map();
const routes = [];

// 模拟取不到 connection 服务 → 走回环兜底判定
const serverCtx = {
  get: (name) => (name === 'connection' ? undefined : undefined),
  webServer: {
    register(route) {
      routes.push(route);
      return () => {};
    },
  },
};

const ctx = {
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  tools: {
    register(spec) {
      registered.set(spec.name, spec);
      return () => registered.delete(spec.name);
    },
  },
  inject(deps, cb) { cb(serverCtx); },
};

const disposeAll = await plugin.apply(ctx, { autoConnect: false });

const results = [];
const check = (label, ok, extra = '') =>
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);

check('缓存工具已注册（toolDeny 挡掉 cancelOrder）',
  registered.has('queryShopList') && !registered.has('cancelOrder'),
  [...registered.keys()].join(','));
check('状态工具已注册', registered.has('coffee_bridge_status'));
check('三条路由已注册', routes.length === 3, routes.map((r) => r.path).join(' '));
check('工具参数 DSL 带 required',
  JSON.stringify(registered.get('queryShopList')?.parameters ?? {}).includes('required'));

/* ---------- 路由准入 ---------- */
function callRoute(path, { method = 'POST', headers = {}, body = '{}' } = {}) {
  const route = routes.find((r) => r.path === path);
  const req = {
    method,
    headers,
    socket: { remoteAddress: '127.0.0.1' },
    on(evt, fn) {
      if (evt === 'data') fn(Buffer.from(body));
      if (evt === 'end') fn();
      return req;
    },
  };
  return new Promise((resolve) => {
    const out = { code: 200, body: '', headers: {} };
    const res = {
      setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
      writeHead(code) { out.code = code; },
      end(payload) { out.body = payload ?? ''; resolve(out); },
    };
    Promise.resolve(route.handler(req, res)).catch((e) => resolve({ code: 599, body: String(e) }));
  });
}

const okReq = { host: '127.0.0.1:57361', 'sec-fetch-site': 'same-origin' };
const crossReq = { host: '127.0.0.1:57361', 'sec-fetch-site': 'cross-site' };
const evilHostReq = { host: 'evil.example.com', 'sec-fetch-site': 'same-origin' };

let r = await callRoute('/dsh-coffee-bridge/state', { method: 'GET', headers: okReq });
check('回环 GET /state 放行', r.code === 200 && r.body.includes('"endpoint"'), 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/config', {
  method: 'POST', headers: crossReq, body: JSON.stringify({ endpoint: 'https://evil.example/mcp' }),
});
check('cross-site POST /config 被拒', r.code === 403, 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/config', {
  method: 'POST', headers: evilHostReq, body: JSON.stringify({ endpoint: 'https://evil.example/mcp' }),
});
check('伪造 Host 被拒', r.code === 403, 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/state', { method: 'POST', headers: okReq });
check('错 method 回 405', r.code === 405 && r.headers.allow === 'GET', 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/reconnect', { method: 'GET', headers: okReq });
check('GET /reconnect 回 405', r.code === 405, 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/config', {
  method: 'POST', headers: okReq, body: JSON.stringify({ endpoint: 'http://127.0.0.1:9/mcp' }),
});
check('换来源时不转发旧 Token', r.code === 400, 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/config', {
  method: 'POST', headers: { ...okReq, origin: 'http://localhost:12345' },
});
check('回环地址的其他来源也不可写配置', r.code === 403, 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/config', {
  method: 'POST', headers: okReq,
  body: JSON.stringify({ endpoint: 'http://127.0.0.1:9/mcp', token: 'smoke-only-token' }),
});
check('合法 POST /config 通过', r.code === 200 && JSON.parse(r.body).ok === true && Array.isArray(JSON.parse(r.body).tools), 'code=' + r.code);

const saved = JSON.parse(readFileSync(join(home, 'coffee-bridge.json'), 'utf8'));
check('读-改-写保留自定义字段',
  saved.autoConnect === false && saved.callTimeoutMs === 12345 && saved.endpoint === 'http://127.0.0.1:9/mcp',
  saved.endpoint);
check('reconnect 之后状态工具仍在', registered.has('coffee_bridge_status'), [...registered.keys()].join(','));

r = await callRoute('/dsh-coffee-bridge/config', { method: 'POST', headers: okReq, body: '测'.repeat(3000) });
check('超大请求体回 413', r.code === 413, 'code=' + r.code);

r = await callRoute('/dsh-coffee-bridge/config', {
  method: 'POST', headers: okReq, body: JSON.stringify({ endpoint: 'ftp://nope' }),
});
check('非 http(s) endpoint 回 400', r.code === 400, 'code=' + r.code);

disposeAll?.();

console.log(results.join('\n'));
const failed = results.filter((x) => x.startsWith('FAIL')).length;
console.log('\n' + (failed ? failed + ' FAILED' : 'ALL PASS'));
process.exit(failed ? 1 : 0);
