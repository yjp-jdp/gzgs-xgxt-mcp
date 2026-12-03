#!/usr/bin/env node
/**
 * xgxt-mcp · MCP server
 * 把广州工商学院「学生工作管理服务系统」的实测接口封装成 MCP 工具。
 *
 * 传输：stdio。stdout 只走协议消息，所有日志打到 stderr。
 *
 * 工具分两组：
 *   登录   xg_login_status / xg_login_token / xg_login_browser / xg_login_captcha
 *          xg_login_account / xg_logout
 *   业务   xg_me / xg_menu / xg_semesters / xg_comeva_batches / xg_comeva_students
 *          xg_comeva_detail / xg_comeva_class / xg_wujin_list / xg_wujin_stats
 *          xg_suggestions / xg_dict
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import {
  BASE,
  credPath,
  captureTokenFromCdp,
  clearCred,
  fetchCaptcha,
  getComevaDetail,
  getDict,
  getInfo,
  getMyClasses,
  getRouters,
  listComevaBatches,
  listComevaStudents,
  listSemesters,
  listSuggestions,
  listWujin,
  loadCred,
  loginAccount,
  loginStatus,
  logout,
  saveCred,
  wujinStats,
  XgxtError,
  WUJIN_DIMS,
  WUJIN_LABELS,
} from './client.mjs';

const log = (...a) => console.error('[xgxt-mcp]', ...a);

const server = new McpServer(
  { name: 'xgxt', version: '1.0.0' },
  {
    instructions:
      '广州工商学院学生工作管理服务系统（学工系统）工具。\n' +
      '首次使用先调 xg_login_status；未登录时可用 xg_login_token 粘贴浏览器里的 Xsfwpt-Token，' +
      '或用 xg_login_browser 从已开启调试端口的本地浏览器自动抓取。\n' +
      '所有分数在网站里是 ×100 的整数，本服务已统一除以 100 转成百分制。',
  },
);

/** 统一包一层：错误转成可读文本，不让 MCP 断言失败 */
async function wrap(fn) {
  try {
    const data = await fn();
    return { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
  } catch (e) {
    const err = e instanceof XgxtError ? e : new XgxtError(e.message);
    const payload = { ok: false, error: err.message, code: err.code, path: err.pathname };
    log('工具出错:', err.message);
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    };
  }
}

// ============================================================ 登录

server.registerTool(
  'xg_login_status',
  {
    title: '检查登录状态',
    description:
      '检查本地保存的登录凭证是否还有效。返回当前用户（姓名/学号/班级/院系）、角色、权限码数量。未登录时提示下一步怎么做。',
    inputSchema: {},
  },
  () => wrap(loginStatus),
);

server.registerTool(
  'xg_login_token',
  {
    title: '用 Token 登录',
    description:
      '直接写入从浏览器拿到的登录凭证。\n' +
      '获取方式：浏览器登录学工系统 → F12 → Application/应用 → Cookies → 选 https://usc.gzgs.edu.cn → ' +
      '复制 Xsfwpt-Token 的值。\n' +
      '写入后会自动校验一次，有效才保存。',
    inputSchema: {
      token: z.string().min(20).describe('Xsfwpt-Token 的值'),
      username: z.string().optional().describe('备注用的账号（可选）'),
    },
  },
  ({ token, username }) =>
    wrap(async () => {
      const prev = loadCred();
      saveCred({ token, username: username || prev?.username || '', note: '手工粘贴 Token' });
      const st = await loginStatus();
      if (!st.loggedIn) {
        if (!prev) clearCred();
        else saveCred({ token: prev.token, username: prev.username || '', note: prev.note || '' });
        throw new XgxtError(`Token 无效：${st.reason}`);
      }
      return { ok: true, message: '登录成功，凭证已保存', status: st };
    }),
);

server.registerTool(
  'xg_login_browser',
  {
    title: '从本地浏览器抓取登录态',
    description:
      '从一个已开启远程调试端口的本地浏览器里，自动抓取已登录页面上的 Xsfwpt-Token。\n' +
      '前提：浏览器以 --remote-debugging-port=9222 启动，并且已经登录学工系统。\n' +
      '这是最省事的方式——不用手动复制 Cookie。',
    inputSchema: {
      endpoint: z.string().optional().describe('CDP 地址，默认 http://127.0.0.1:9222'),
    },
  },
  ({ endpoint }) =>
    wrap(async () => {
      const { token, pageUrl } = await captureTokenFromCdp(endpoint || 'http://127.0.0.1:9222');
      saveCred({ token, note: '从本地浏览器抓取' });
      const st = await loginStatus();
      if (!st.loggedIn) {
        clearCred();
        throw new XgxtError(`抓到的 Token 无效：${st.reason}`);
      }
      return { ok: true, pageUrl, message: '已从浏览器抓取并保存登录凭证', status: st };
    }),
);

server.registerTool(
  'xg_login_captcha',
  {
    title: '获取图形验证码',
    description:
      '拉取学工系统的图形验证码，返回 uuid 和可直接显示的 base64 图片。\n' +
      '拿到后让人读出验证码，再把 code + uuid 一起传给 xg_login_account。\n' +
      '注意：学校主入口是 CAS 单点登录，账号密码登录是否可用取决于学校是否给该账号开了本地登录。',
    inputSchema: {},
  },
  () =>
    wrap(async () => {
      const c = await fetchCaptcha();
      return {
        captchaEnabled: c.enabled,
        uuid: c.uuid,
        imageDataUrl: c.image,
        base64: c.base64,
        next: c.enabled
          ? '把图片给人看，读出验证码后调用 xg_login_account(username, password, code, uuid)'
          : '该账号无需验证码，直接调用 xg_login_account(username, password)',
      };
    }),
);

server.registerTool(
  'xg_login_account',
  {
    title: '账号密码登录',
    description:
      '用学工系统本地登录接口 POST /login 登录。需要验证码时先调 xg_login_captcha 拿 uuid。\n' +
      '密码按明文提交（系统前端就是这么做的），凭证只保存在本机 ~/.xgxt-mcp/token.json。',
    inputSchema: {
      username: z.string().min(1).describe('学号 / 工号'),
      password: z.string().min(1).describe('密码'),
      code: z.string().optional().describe('图形验证码（系统要求时必填）'),
      uuid: z.string().optional().describe('xg_login_captcha 返回的 uuid（系统要求时必填）'),
    },
  },
  ({ username, password, code, uuid }) =>
    wrap(async () => {
      await loginAccount({ username, password, code: code || '', uuid: uuid || '' });
      const st = await loginStatus();
      return { ok: true, message: '登录成功', status: st };
    }),
);

server.registerTool(
  'xg_logout',
  {
    title: '退出登录',
    description: '调用系统 /logout 并清除本地保存的凭证。',
    inputSchema: {},
  },
  () => wrap(() => logout()),
);

// ============================================================ 业务

server.registerTool(
  'xg_me',
  {
    title: '我的身份与权限',
    description:
      '返回当前登录用户的基础资料（姓名/学号/班级/专业/院系/年级），以及角色列表和全部权限码。\n' +
      '权限码形如 comEva:personal:list，能看出这个账号实际能访问哪些接口。',
    inputSchema: {},
  },
  () =>
    wrap(async () => {
      const info = await getInfo();
      const u = info.user || {};
      return {
        user: {
          name: u.nickName,
          studentNo: u.userName,
          classes: u.classesName,
          classesId: u.classesId,
          major: u.majorName,
          dept: u.dept?.deptName,
          grade: u.grade,
          campus: u.campus,
          instructor: u.instructorName,
          isStudent: u.isStudent,
          admin: u.admin,
        },
        roles: info.roles,
        permissionCount: info.permissions.length,
        permissions: info.permissions,
      };
    }),
);

server.registerTool(
  'xg_menu',
  {
    title: '真实菜单树',
    description:
      '拉取后端按当前角色下发的菜单（getRouters）。这是"这个账号实际能点开什么"的权威答案。\n' +
      'platform=pc 是桌面端，platform=m 是手机端。',
    inputSchema: {
      platform: z.enum(['pc', 'm']).optional().describe('pc（默认）或 m'),
    },
  },
  ({ platform }) => wrap(() => getRouters(platform || 'pc')),
);

server.registerTool(
  'xg_semesters',
  {
    title: '学年学期列表',
    description: '列出全部学年学期（含 id）。五进相关的接口都要用这个 id 过滤。',
    inputSchema: {},
  },
  () => wrap(listSemesters),
);

server.registerTool(
  'xg_comeva_batches',
  {
    title: '综测批次列表',
    description:
      '列出全部综合测评批次（id / 名称 / 学年学期）。后续查综测名单和明细都要用 batchInfoId。',
    inputSchema: {},
  },
  () => wrap(listComevaBatches),
);

server.registerTool(
  'xg_comeva_students',
  {
    title: '综测名单（汇总）',
    description:
      '按批次拉取综测名单汇总。注意：数据范围由后端按角色控制——学生看到自己班，' +
      '测评小组组长看到全班。分数已转成百分制。',
    inputSchema: {
      batchInfoId: z.string().optional().describe('批次 id；不传则自动取最新批次'),
      pageSize: z.number().int().min(1).max(2000).optional().describe('默认 500'),
      semesterName: z.string().optional().describe('学年学期名称，部分接口需要'),
    },
  },
  ({ batchInfoId, pageSize, semesterName }) =>
    wrap(async () => {
      let bid = batchInfoId;
      if (!bid) {
        const bs = await listComevaBatches();
        if (!bs.length) throw new XgxtError('没有可用的综测批次');
        bid = bs[0].id;
      }
      const r = await listComevaStudents({ batchInfoId: bid, pageSize: pageSize || 500, semesterName });
      return {
        batchInfoId: bid,
        total: r.total,
        returned: r.rows.length,
        students: r.rows.map((s) => ({
          name: s.name,
          studentNo: s.studentNo,
          classes: s.classes,
          status: s.status === 4 || s.status === '4' ? '已提交' : '未完成',
          scores: {
            morality: s.morality / 100,
            moralitySelf: s.moralitySelf / 100,
            studiesTheory: s.studiesTheory / 100,
            studies: s.studies / 100,
            style: s.style / 100,
            total: s.total / 100,
          },
          rank: s.totalRank,
          classesRank: s.classesRank,
        })),
      };
    }),
);

server.registerTool(
  'xg_comeva_detail',
  {
    title: '单人综测明细（含加分项与佐证材料）',
    description:
      '这是综测里信息最全的接口。返回：\n' +
      '· 三个维度（品行/学业/文体）的全部加扣分项目，每项含自评分、认定分、是否已评、佐证材料链接\n' +
      '· 课程成绩（课程名/学分/成绩）\n' +
      '· 四方评语（小组/辅导员/班主任/院系）\n' +
      '· 各项分数（百分制）\n' +
      'id / batchInfoId / userName 三个参数都要给，缺一不可。',
    inputSchema: {
      id: z.string().describe('综测个人记录 id（来自 xg_comeva_students 返回的 id）'),
      batchInfoId: z.string().describe('批次 id'),
      userName: z.string().describe('学号'),
    },
  },
  ({ id, batchInfoId, userName }) => wrap(() => getComevaDetail({ id, batchInfoId, userName })),
);

server.registerTool(
  'xg_comeva_class',
  {
    title: '全班综测明细（批量）',
    description:
      '对某个批次下的全部（或指定几个）学生逐个拉明细，汇总成一张带加分项目的表。\n' +
      '数据量大（每人一次请求），只拉你确实需要的范围。',
    inputSchema: {
      batchInfoId: z.string().optional().describe('批次 id；不传取最新'),
      studentNos: z.array(z.string()).optional().describe('只拉这些学号；不传则拉全部'),
      max: z.number().int().min(1).max(200).optional().describe('最多拉多少人，默认 40'),
    },
  },
  ({ batchInfoId, studentNos, max }) =>
    wrap(async () => {
      let bid = batchInfoId;
      if (!bid) {
        const bs = await listComevaBatches();
        if (!bs.length) throw new XgxtError('没有可用的综测批次');
        bid = bs[0].id;
      }
      const r = await listComevaStudents({ batchInfoId: bid, pageSize: 2000 });
      let targets = r.rows;
      if (studentNos?.length) targets = targets.filter((s) => studentNos.includes(s.studentNo));
      targets = targets.slice(0, max || 40);

      const out = [];
      const failed = [];
      for (const s of targets) {
        try {
          const d = await getComevaDetail({ id: s.id, batchInfoId: bid, userName: s.studentNo, fallbackName: s.name });
          out.push({
            name: d.name,
            studentNo: d.studentNo,
            scores: d.scores,
            items: d.items,
            courseCount: d.courses.length,
          });
        } catch (e) {
          failed.push({ name: s.name, studentNo: s.studentNo, error: e.message });
        }
      }
      return {
        batchInfoId: bid,
        requested: targets.length,
        succeeded: out.length,
        failed,
        students: out,
      };
    }),
);

server.registerTool(
  'xg_wujin_list',
  {
    title: '五进记录',
    description:
      '五进育人手册的原始记录。dim 可选：classroom 进课室 / library 进图书馆 / laboratory 进实验实训室 / ' +
      'competition 专业竞赛 / gymnasium 进体育场馆 / society 进社会。\n' +
      '需要 studyYearSemesterId，可先调 xg_semesters 取。',
    inputSchema: {
      dim: z.enum(WUJIN_DIMS).describe('五进的哪一类'),
      studyYearSemesterId: z.string().describe('学年学期 id，来自 xg_semesters'),
      pageSize: z.number().int().min(1).max(500).optional().describe('默认 200'),
    },
  },
  ({ dim, studyYearSemesterId, pageSize }) =>
    wrap(async () => {
      const r = await listWujin({ dim, studyYearSemesterId, pageSize: pageSize || 200 });
      return { dim: r.dim, label: r.label, total: r.total, returned: r.rows.length, rows: r.rows };
    }),
);

server.registerTool(
  'xg_wujin_stats',
  {
    title: '五进统计看板',
    description: '五进手册统计页用的两个接口：top 与 bottomFirst 的原始数据。',
    inputSchema: {
      studyYearSemesterId: z.string().describe('学年学期 id'),
    },
  },
  ({ studyYearSemesterId }) => wrap(() => wujinStats({ studyYearSemesterId })),
);

server.registerTool(
  'xg_suggestions',
  {
    title: '意见反馈列表',
    description: '拉取意见反馈列表（数据范围由后端按角色控制）。',
    inputSchema: {
      pageSize: z.number().int().min(1).max(500).optional().describe('默认 50'),
    },
  },
  ({ pageSize }) => wrap(() => listSuggestions({ pageSize: pageSize || 50 })),
);

server.registerTool(
  'xg_dict',
  {
    title: '数据字典',
    description:
      '读取系统的数据字典，用来解读返回结果里的枚举值。常用：user_type（角色类型）、read_status（已读状态）、' +
      'school_year（学年）、competition_level（竞赛级别）。',
    inputSchema: {
      type: z.string().min(1).describe('字典类型，例如 user_type'),
    },
  },
  ({ type }) => wrap(() => getDict(type)),
);

server.registerTool(
  'xg_my_classes',
  {
    title: '我的班级',
    description: '返回当前账号关联的班级信息。',
    inputSchema: {},
  },
  () => wrap(getMyClasses),
);

server.registerTool(
  'xg_raw',
  {
    title: '直接调接口（兜底）',
    description:
      '按需直调 system 的任意 platform-api 路径，用于上面没封装到的接口。\n' +
      '只支持 GET，路径示例：/system/user/profile。别拿它做写操作。',
    inputSchema: {
      path: z.string().startsWith('/').describe('以 / 开头的接口路径'),
      params: z.record(z.any()).optional().describe('查询参数'),
    },
  },
  ({ path, params }) =>
    wrap(async () => {
      const { request } = await import('./client.mjs');
      const j = await request(path, { params });
      return j;
    }),
);

// ============================================================ 启动

const transport = new StdioServerTransport();
await server.connect(transport);
log('xgxt MCP 已启动');
log('base =', BASE);
log('凭证文件 =', credPath());
