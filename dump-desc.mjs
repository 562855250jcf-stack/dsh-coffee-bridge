/**
 * 调试小工具：连上远程 MCP，把每个工具的名字和描述打出来。
 *
 * 用法：node dump-desc.mjs
 * 配置从 ~/.dsh/coffee-bridge.json 读（也可用 COFFEE_MCP_URL / COFFEE_MCP_TOKEN 覆盖），
 * 包里不再放任何凭据文件。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const confPath = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'coffee-bridge.json');

let conf = {};
try {
  conf = JSON.parse(await readFile(confPath, 'utf8'));
} catch {
  console.error('读不到 ' + confPath + '，请先在插件面板里填 Token');
  process.exit(1);
}

const endpoint = process.env.COFFEE_MCP_URL || conf.endpoint;
const token = process.env.COFFEE_MCP_TOKEN || conf.token;
if (!endpoint || !token) {
  console.error('缺少 endpoint 或 token（' + confPath + '）');
  process.exit(1);
}

const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const client = new Client({ name: 'dsh-coffee-bridge-dump', version: '0.0.1' }, { capabilities: {} });
await client.connect(transport);
const { tools } = await client.listTools();
for (const t of tools) {
  console.log(`### ${t.name}`);
  console.log(`desc: ${t.description ?? '(无描述)'}`);
}
await client.close();
