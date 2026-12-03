/**
 * 冒烟测试：起 server → 列工具 → 逐个调只读工具，打印结果摘要。
 * 用法：node smoke.mjs
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('./src/server.mjs', import.meta.url))],
  env: { ...process.env },
  stderr: 'inherit',
});

const client = new Client({ name: 'xgxt-smoke', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);
console.log('✅ 已连接 MCP server\n');

const { tools } = await client.listTools();
console.log(`工具数：${tools.length}`);
for (const t of tools) console.log(`  · ${t.name.padEnd(22)} ${t.title || ''}`);

function parse(res) {
  const t = res.content?.find((c) => c.type === 'text')?.text ?? '';
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const v = parse(r);
  return { isError: r.isError, value: v };
}

console.log('\n--- xg_login_status ---');
const st = await call('xg_login_status');
console.log(JSON.stringify(st.value, null, 2).slice(0, 900));

if (st.value?.loggedIn) {
  console.log('\n--- xg_me ---');
  const me = await call('xg_me');
  console.log(JSON.stringify(me.value, null, 2).slice(0, 800));

  console.log('\n--- xg_comeva_batches ---');
  const bs = await call('xg_comeva_batches');
  console.log(JSON.stringify(bs.value, null, 2).slice(0, 600));

  const bid = bs.value?.[0]?.id;
  if (bid) {
    console.log('\n--- xg_comeva_students ---');
    const ss = await call('xg_comeva_students', { batchInfoId: bid });
    console.log('total =', ss.value?.total, ' returned =', ss.value?.returned);
    console.log(JSON.stringify(ss.value?.students?.slice(0, 2), null, 2));

    const first = ss.value?.students?.[0];
    const list = await call('xg_comeva_students', { batchInfoId: bid });
    if (first) {
      console.log('\n--- xg_comeva_detail ---');
      // 需要 id，从 raw 名单里取
      const { request } = await import('./src/client.mjs');
      const raw = await request('/comEva/personal/list', { params: { pageNum: 1, pageSize: 5, batchInfoId: bid } });
      const row = raw.rows?.find((r) => r.total > 0) || raw.rows?.[0];
      if (row) {
        const d = await call('xg_comeva_detail', { id: row.id, batchInfoId: bid, userName: row.userName });
        console.log('姓名:', d.value?.name, '| 分数:', JSON.stringify(d.value?.scores));
        console.log('加分项条数:', d.value?.itemCount, '| 课程数:', d.value?.courses?.length);
        console.log('前 2 个加分项:');
        for (const it of (d.value?.items || []).slice(0, 2)) {
          console.log(`   [${it.dimensionLabel}] ${it.name}  自评${it.selfScore} 认定${it.finalScore} ${it.scored ? '已评' : '未评'}`);
          console.log(`   佐证: ${it.evidence.slice(0, 90)}`);
        }
      }
    }

    console.log('\n--- xg_semesters ---');
    const sem = await call('xg_semesters');
    console.log(JSON.stringify(sem.value?.slice(0, 3), null, 2));
  }
} else {
  console.log('\n未登录，跳过业务工具测试。');
  console.log('提示：先 xg_login_token 或 xg_login_browser 登录。');
}

await client.close();
console.log('\n✅ 冒烟测试结束');
