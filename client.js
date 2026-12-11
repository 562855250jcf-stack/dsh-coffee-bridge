/**
 * dsh-coffee-bridge · 浏览器半身
 *
 * 在「插件 → dsh-coffee-bridge 详情页」挂一块面板：
 *   连接状态（已连接 / 离线缓存 / 失败）、端点、Token 掩码、已注册工具，
 *   并提供「换 Token / 改端点 → 保存重连」和「手动重连」。
 * 经典脚本 + window.__ModuleLoader__，无构建步骤，不写 JSX。
 */
window.__ModuleLoader__.load({
  id: 'dsh-coffee-bridge',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const h = React.createElement;

    // 服务端注册的是绝对 exact 路径，所以这里也用绝对地址：
    // 插件页自身在 /plugins/... 下，用相对路径会拼到 /plugins 里去。
    // 若你把 DSH 挂在子路径反代后面，请让代理同时转发 /dsh-coffee-bridge/*。
    const API = '/dsh-coffee-bridge';
    const PKG = 'dsh-coffee-bridge';

    const CARD = {
      marginTop: 16,
      padding: '14px 16px',
      borderRadius: 12,
      border: '1px solid rgba(255,255,255,.10)',
      background: 'rgba(255,255,255,.03)',
      fontSize: 13,
      lineHeight: 1.6,
    };
    const ROW = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 };
    const TITLE = { fontSize: 14, fontWeight: 500 };
    const DESC = { fontSize: 12, opacity: 0.65, marginTop: 4 };
    const HINT = { fontSize: 12, opacity: 0.55, marginTop: 10 };
    const ERR = { fontSize: 12, color: '#e07a7a', marginTop: 8, wordBreak: 'break-all' };
    const INPUT = {
      flex: 1,
      minWidth: 0,
      padding: '6px 10px',
      borderRadius: 8,
      border: '1px solid rgba(255,255,255,.16)',
      background: 'rgba(0,0,0,.25)',
      color: 'inherit',
      fontSize: 12,
      outline: 'none',
    };
    const BTN = {
      flex: 'none',
      padding: '6px 12px',
      borderRadius: 8,
      fontSize: 12,
      cursor: 'pointer',
      border: '1px solid rgba(255,255,255,.16)',
      background: 'rgba(255,255,255,.06)',
      color: 'inherit',
    };
    const DOT = (color) => ({
      display: 'inline-block', width: 8, height: 8, borderRadius: 999,
      background: color, marginRight: 6, verticalAlign: 'middle',
    });
    const CHIP = {
      display: 'inline-block',
      padding: '2px 8px',
      margin: '4px 4px 0 0',
      borderRadius: 999,
      fontSize: 11,
      background: 'rgba(255,255,255,.06)',
      border: '1px solid rgba(255,255,255,.10)',
      opacity: 0.85,
    };

    function statusText(state) {
      if (!state) return { text: '读取中…', color: '#9aa0a6' };
      if (state.status === 'ready') return { text: '已连接 · ' + state.tools.length + ' 个工具', color: '#5ac88c' };
      if (state.status === 'cached') return { text: '离线缓存 · ' + state.tools.length + ' 个工具', color: '#d7a94a' };
      if (state.status === 'connecting') return { text: '连接中…', color: '#d7a94a' };
      if (state.status === 'error') return { text: '连接失败', color: '#e07a7a' };
      return { text: '未启动', color: '#9aa0a6' };
    }

    function Panel(props) {
      const subject = props && props.subject;
      // 详情页的 subject 可能是 bundle，也可能是 row（本地 link 安装的行），
      // 只要包名对得上就是这个插件，别因为 kind 不同就整块面板消失。
      const pkgName = subject && subject.pkg && subject.pkg.name;
      const isOurs = pkgName === PKG;

      const [state, setState] = React.useState(null);
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');
      const [token, setToken] = React.useState('');
      const [endpoint, setEndpoint] = React.useState('');

      const refresh = React.useCallback(() => {
        fetch(API + '/state', { cache: 'no-store' })
          .then((res) => {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
          })
          .then((data) => {
            setState(data);
            setEndpoint((prev) => (prev ? prev : data.endpoint || ''));
          })
          .catch(() => setError('读不到状态（Host 路由没起来，重启 DSH 后再看）'));
      }, []);      React.useEffect(() => {
        if (!isOurs) return undefined;
        refresh();
        return undefined;
      }, [isOurs, refresh]);

      if (!isOurs) return null;

      const st = statusText(state);

      const post = async (path, body, tag) => {
        if (busy) return;
        setBusy(tag);
        setError('');
        try {
          const res = await fetch(API + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body || {}),
          });
          const data = await res.json();
          if (!res.ok) {
            setError(data.error || '请求失败（HTTP ' + res.status + '）');
            return;
          }
          setState(data);
          if (data.endpoint) setEndpoint(data.endpoint);
          if (tag === 'save') setToken('');
        } catch (e) {
          setError('请求失败：' + String((e && e.message) || e));
        } finally {
          setBusy('');
        }
      };

      return h('div', { style: CARD },
        h('div', { style: ROW },
          h('div', null,
            h('div', { style: TITLE }, '点单桥'),
            h('div', { style: DESC }, '把远程 MCP 的点单能力接成原生工具：查门店、搜商品、改规格、预览、下单、查单、取消。'),
          ),
          h('span', { style: { fontSize: 12, opacity: 0.85 } },
            h('span', { style: DOT(st.color) }),
            st.text,
          ),
        ),

        state ? h('div', { style: HINT },
          '端点：' + state.endpoint,
          h('br'),
          'Token：' + (state.tokenPresent ? state.token : '未配置'),
          state.lastConnectAt ? h('span', null, h('br'), '上次连接：' + state.lastConnectAt) : null,
        ) : null,

        state?.tools?.length ? h('div', { style: HINT },
          '工具：',
          state.tools.map((tool) => h('span', { key: tool.name, style: CHIP, title: tool.description || '' }, tool.name)),
        ) : (state && state.status !== 'ready' ? h('div', { style: HINT }, '还没有工具：连上之后才会注册。') : null),

        h('div', { style: { ...ROW, marginTop: 12 } },
          h('span', { style: { ...DESC, marginTop: 0, flex: 'none', width: 48 } }, '端点'),
          h('input', {
            style: INPUT,
            type: 'text',
            spellCheck: false,
            placeholder: 'https://gwmcp.lkcoffee.com/order/user/mcp',
            value: endpoint,
            onChange: (e) => setEndpoint(e.target.value),
          }),
        ),

        h('div', { style: { ...ROW, marginTop: 8 } },
          h('span', { style: { ...DESC, marginTop: 0, flex: 'none', width: 48 } }, 'Token'),
          h('input', {
            style: INPUT,
            type: 'password',
            placeholder: state && state.tokenPresent ? '换一个 Token（留空 = 不改）' : '粘贴点单 Token',
            value: token,
            onChange: (e) => setToken(e.target.value),
          }),
        ),

        h('div', { style: { ...ROW, marginTop: 8 } },
          h('button', {
            type: 'button',
            style: BTN,
            disabled: busy === 'save',
            onClick: () => {
              const body = {};
              if (token.trim()) body.token = token.trim();
              if (endpoint.trim()) body.endpoint = endpoint.trim();
              post('/config', body, 'save');
            },
          }, busy === 'save' ? '保存中…' : '保存并重连'),
          h('button', {
            type: 'button',
            style: BTN,
            disabled: busy === 'reconnect',
            onClick: () => post('/reconnect', {}, 'reconnect'),
          }, busy === 'reconnect' ? '重连中…' : '手动重连'),
          h('button', { type: 'button', style: BTN, onClick: refresh }, '刷新状态'),
        ),

        state && state.lastError ? h('div', { style: ERR }, '上次错误：' + state.lastError) : null,
        error ? h('div', { style: ERR }, error) : null,
        h('div', { style: HINT }, '配置存在 ~/.dsh/coffee-bridge.json，工具清单缓存在 ~/.dsh/coffee-bridge/tools-cache.json。'),
      );
    }

    function apply(ctx) {
      // 宿主惯例是 ctx.slots；老版本注入后才挂在 ctx.get('slots') 上，两处都认。
      const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : null);
      if (!slots) {
        console.warn('[dsh-coffee-bridge] slots 不可用，插件页面板未注册');
        return;
      }
      slots.inject('plugins.detail.section', () => slots.register({
        name: 'plugins.detail.section',
        id: 'dsh-coffee-bridge-panel',
        order: 20,
      }, Panel));
    }

    module.exports = { name: PKG, inject: ['slots'], apply };
    return module.exports;
  },
});
