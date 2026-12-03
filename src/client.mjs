/**
 * xgxt-mcp · 客户端层
 * 广州工商学院「学生工作管理服务系统」(xgxt) 的 HTTP 客户端 + 登录态管理。
 *
 * 已实测通过的接口（2026-10 采集）：
 *   GET  /captchaImage                         图形验证码
 *   POST /login                                账号密码登录（支持验证码）
 *   POST /logout
 *   GET  /getInfo                              用户 / 角色 / 权限码
 *   GET  /getRouters?platform=pc|m             菜单树
 *   GET  /system/dict/data/type/{type}         字典
 *   GET  /system/classes/getMyClasses          我的班级
 *   GET  /wujin/studyYearSemester/list         学年学期
 *   GET  /comEva/batchInfo/getAll              综测批次
 *   GET  /comEva/personal/list                 综测名单（汇总）
 *   GET  /comEva/personal/detail               综测明细（含加分项目 + 佐证材料）
 *   GET  /wujin/{dim}/list                     五进记录
 *   GET  /statistics/wujin/top|bottomFirst     五进统计
 *   GET  /system/suggestion/list               意见反馈
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BASE = 'https://usc.gzgs.edu.cn/xgxt/platform-api';
export const ORIGIN = 'https://usc.gzgs.edu.cn';
export const TOKEN_COOKIE = 'Xsfwpt-Token';
export const PAGE_URL = `${ORIGIN}/xgxt/platform-ui/index`;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const STORE_DIR = path.join(os.homedir(), '.xgxt-mcp');
const STORE_FILE = path.join(STORE_DIR, 'token.json');

export class XgxtError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'XgxtError';
    Object.assign(this, extra);
  }
}

// ------------------------------------------------------------------ 凭证存取

export function loadCred() {
  try {
    const j = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return j && j.token ? j : null;
  } catch {
    return null;
  }
}

export function saveCred({ token, username = '', note = '' }) {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  const data = {
    token,
    username,
    note,
    savedAt: new Date().toISOString(),
  };
  fs.writeFileSync(STORE_FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
  return data;
}

export function clearCred() {
  try {
    fs.unlinkSync(STORE_FILE);
    return true;
  } catch {
    return false;
  }
}

export function credPath() {
  return STORE_FILE;
}

// ------------------------------------------------------------------ 请求

function buildHeaders(token, extra = {}) {
  const h = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'User-Agent': UA,
    ...extra,
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

/** 把 params 对象拼成查询串（数组按重复键，对象 JSON 化） */
export function toQuery(params) {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)));
    else if (typeof v === 'object') sp.append(k, JSON.stringify(v));
    else sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * 调用 platform-api。
 * 业务错误（code !== 200）抛 XgxtError，附 code / msg 便于上层判断。
 */
export async function request(pathname, { method = 'GET', params, body, token, timeout = 30000 } = {}) {
  const tk = token ?? loadCred()?.token;
  const url = BASE + pathname + (method === 'GET' ? toQuery(params) : '');
  const init = {
    method,
    headers: buildHeaders(tk, method === 'GET' ? {} : { 'Content-Type': 'application/json;charset=utf-8' }),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
  };
  if (body !== undefined) init.body = JSON.stringify(body);

  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new XgxtError(`请求失败：${e.message}`, { pathname, cause: e });
  }
  if (res.status === 302 || res.status === 301) {
    throw new XgxtError('登录已失效（被重定向），请重新登录', { pathname, status: res.status });
  }

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new XgxtError(`返回的不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`, { pathname, status: res.status });
  }

  if (json.code !== undefined && json.code !== 200) {
    const msg = json.msg || `code=${json.code}`;
    const hint =
      json.code === 401
        ? '（登录已失效，请重新登录）'
        : json.code === 403
          ? '（当前账号没有该接口权限）'
          : '';
    throw new XgxtError(`${msg}${hint}`, { pathname, code: json.code, payload: json });
  }
  return json;
}

/** 未登录也能调的接口（验证码 / 登录） */
export async function publicRequest(pathname, opts = {}) {
  return request(pathname, { ...opts, token: '' });
}

// ------------------------------------------------------------------ 登录

export async function fetchCaptcha() {
  const j = await publicRequest('/captchaImage', { timeout: 20000 });
  return {
    enabled: j.captchaEnabled === undefined ? true : !!j.captchaEnabled,
    uuid: j.uuid || '',
    // img 是不带前缀的 base64
    image: j.img ? `data:image/gif;base64,${j.img}` : '',
    base64: j.img || '',
  };
}

export async function loginAccount({ username, password, code = '', uuid = '' }) {
  const j = await publicRequest('/login', {
    method: 'POST',
    body: { username, password, code, uuid, loginFlag: 'pc' },
    timeout: 25000,
  });
  const token = j.token;
  if (!token) throw new XgxtError('登录返回里没有 token', { payload: j });
  saveCred({ token, username, note: '账号密码登录' });
  return { token, username };
}

export async function logout() {
  let remote = 'skipped';
  try {
    await request('/logout', { method: 'POST', timeout: 15000 });
    remote = 'ok';
  } catch (e) {
    remote = `failed: ${e.message}`;
  }
  clearCred();
  return { local: 'cleared', remote };
}

// ------------------------------------------------------------------ 会话探针

export async function getInfo() {
  const j = await request('/getInfo');
  return {
    user: j.user || null,
    roles: j.roles || [],
    permissions: j.permissions || [],
  };
}

export async function loginStatus() {
  const cred = loadCred();
  if (!cred) {
    return { loggedIn: false, reason: '本地没有保存登录凭证', credPath: STORE_FILE };
  }
  try {
    const info = await getInfo();
    return {
      loggedIn: true,
      credPath: STORE_FILE,
      savedAt: cred.savedAt,
      note: cred.note,
      user: {
        name: info.user?.nickName,
        studentNo: info.user?.userName,
        dept: info.user?.dept?.deptName,
        classes: info.user?.classesName,
        major: info.user?.majorName,
        grade: info.user?.grade,
        isStudent: info.user?.isStudent,
        admin: info.user?.admin,
      },
      roles: info.roles,
      permissionCount: info.permissions.length,
    };
  } catch (e) {
    return {
      loggedIn: false,
      reason: e.message,
      code: e.code,
      credPath: STORE_FILE,
      savedAt: cred.savedAt,
    };
  }
}

// ------------------------------------------------------------------ 业务封装

export async function getRouters(platform = 'pc') {
  const j = await request('/getRouters', { params: { platform } });
  const flat = [];
  const walk = (arr, depth, parentPath) => {
    for (const n of arr || []) {
      const title = n.meta?.title || n.name || '';
      const full = n.path?.startsWith('/') ? n.path : `${parentPath || ''}/${n.path ?? ''}`.replace(/\/+/g, '/');
      flat.push({
        depth,
        title,
        name: n.name,
        path: full,
        component: n.component,
        hidden: !!n.hidden,
        permissions: n.permissions || [],
      });
      if (n.children?.length) walk(n.children, depth + 1, full);
    }
  };
  walk(j.data, 0, '');
  return flat;
}

export async function getDict(type) {
  const j = await request(`/system/dict/data/type/${encodeURIComponent(type)}`);
  return (j.data || []).map((d) => ({ label: d.dictLabel, value: d.dictValue, raw: d }));
}

export async function getMyClasses() {
  const j = await request('/system/classes/getMyClasses');
  return j.data ?? j.rows ?? j;
}

export async function listSemesters() {
  const j = await request('/wujin/studyYearSemester/list', { params: { pageNum: 1, pageSize: 1000 } });
  return (j.rows || []).map((r) => ({
    id: r.id,
    name: [r.studyYearSemesterStr || r.studyYearSemester, r.semesterStr].filter(Boolean).join(' ') || String(r.id),
    year: r.studyYearSemesterStr || r.studyYearSemester || '',
    semester: r.semesterStr || '',
    isCurrent: r.isCurrentSemester === 1,
    begin: r.semesterBeginTime,
    end: r.semesterEndTime,
  }));
}

export async function listComevaBatches() {
  const j = await request('/comEva/batchInfo/getAll');
  const out = [];
  const walk = (arr) => {
    for (const b of arr || []) {
      if (Array.isArray(b.list)) walk(b.list);
      else out.push(b);
    }
  };
  walk(j.data);
  return out.map((b) => ({
    id: b.id || b.batchInfoId,
    name: b.batchInfoName || b.name || b.label,
    semester: b.studyYearSemesterName || b.studyYearSemesterStr || '',
    status: b.status,
  }));
}

/** 综测名单（汇总；不含加分项目明细） */
export async function listComevaStudents({ batchInfoId, pageSize = 500, semesterName }) {
  const j = await request('/comEva/personal/list', {
    params: { pageNum: 1, pageSize, batchInfoId, studyYearSemesterName: semesterName },
  });
  const rows = (j.rows || []).map((r) => ({
    id: r.id,
    studentNo: r.userName,
    name: r.nickName,
    classes: r.classesName,
    major: r.majorName,
    grade: r.grade,
    status: r.status,
    // 网站分数（源值，×100 的整数，除以 100 是百分制）
    moralitySelf: r.moralitySelf,
    morality: r.morality,
    studiesTheory: r.studiesTheory,
    studies: r.studies,
    style: r.style,
    total: r.total,
    totalRank: r.totalRank,
    classesRank: r.classesRank,
    // 原样保留原始行，便于上层取别的字段
    raw: r,
  }));
  return { total: j.total ?? rows.length, rows };
}

/** 单人综测明细：map 里是三个维度的全部加/扣分项目 */
export async function getComevaDetail({ id, batchInfoId, userName, fallbackName = '' }) {
  const j = await request('/comEva/personal/detail', { params: { id, batchInfoId, userName } });
  const d = j.data || {};
  // 详情接口的 nickName 常年为空，这里回退到名单里的姓名
  let name = d.nickName || d.studentName || '';
  if (!name && fallbackName) name = fallbackName;
  if (!name && userName) {
    try {
      const list = await request('/comEva/personal/list', {
        params: { pageNum: 1, pageSize: 2000, batchInfoId },
      });
      name = (list.rows || []).find((r) => r.userName === userName)?.nickName || '';
    } catch {
      /* 查不到就留空 */
    }
  }
  const DIMS = [
    ['morality', '品行行为表现测评'],
    ['studies', '学业表现测评'],
    ['style', '文体表现测评'],
  ];
  const items = [];
  for (const [key, label] of DIMS) {
    for (const g of ['scoreType1', 'scoreType2']) {
      for (const it of d.map?.[key]?.[g] || []) {
        const score = (it.finalScore ?? 0) / 100;
        items.push({
          dimension: key,
          dimensionLabel: label,
          group: g,
          name: (it.name || '').trim(),
          selfScore: (it.score ?? 0) / 100,
          finalScore: score,
          type: score < 0 ? '扣分' : '加分',
          scored: it.isScored === 1,
          evidence: it.fileUrls || '',
        });
      }
    }
  }
  return {
    name,
    studentNo: d.userName,
    classes: d.classesName,
    scores: {
      morality: d.morality / 100,
      studies: d.studies / 100,
      studiesTheory: d.studiesTheory / 100,
      style: d.style / 100,
      total: d.total / 100,
    },
    opinions: {
      group: d.groupOpinion || '',
      instructor: d.instructorOpinion || '',
      classesTeacher: d.classesTeacherOpinion || '',
      dept: d.deptOpinion || '',
      summary: d.summary || '',
    },
    courses: (d.courseScores || []).map((c) => ({
      name: (c.courseName || '').trim(),
      credit: c.credit,
      score: c.score,
    })),
    items,
    itemCount: items.length,
    rawMap: d.map,
  };
}

export const WUJIN_DIMS = ['classroom', 'library', 'laboratory', 'competition', 'gymnasium', 'society'];
export const WUJIN_LABELS = {
  classroom: '进课室',
  library: '进图书馆',
  laboratory: '进实验实训室',
  competition: '专业竞赛',
  gymnasium: '进体育场馆',
  society: '进社会',
};

export async function listWujin({ dim, studyYearSemesterId, pageSize = 200 }) {
  if (!WUJIN_DIMS.includes(dim)) throw new XgxtError(`dim 只能是 ${WUJIN_DIMS.join(' / ')}`);
  const j = await request(`/wujin/${dim}/list`, {
    params: { pageNum: 1, pageSize, studyYearSemesterId },
  });
  return { dim, label: WUJIN_LABELS[dim], total: j.total ?? 0, rows: j.rows || [] };
}

export async function wujinStats({ studyYearSemesterId }) {
  const top = await request('/statistics/wujin/top', { params: { studyYearSemesterId } });
  const bottom = await request('/statistics/wujin/bottomFirst', { params: { studyYearSemesterId } });
  return { top: top.data, bottom: bottom.data };
}

export async function listSuggestions({ pageSize = 50 } = {}) {
  const j = await request('/system/suggestion/list', { params: { pageNum: 1, pageSize } });
  return { total: j.total ?? 0, rows: j.rows || [] };
}

// ------------------------------------------------------------------ 从浏览器抓 token

/**
 * 从一个已开启调试端口的本地浏览器里，抓取已登录页面的 Xsfwpt-Token。
 * 默认端口 9222，与 DSH / REA 的习惯一致。
 */
export async function captureTokenFromCdp(endpoint = 'http://127.0.0.1:9222') {
  let list;
  try {
    list = await (await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
  } catch (e) {
    throw new XgxtError(
      `连不上调试端口 ${endpoint}：${e.message}\n` +
        `请先用带 --remote-debugging-port=9222 的方式启动浏览器，并在里面登录学工系统。`,
    );
  }
  const page = list.find((t) => t.type === 'page' && t.url.includes('usc.gzgs.edu.cn'));
  if (!page) {
    throw new XgxtError(
      `调试端口 ${endpoint} 上没找到 usc.gzgs.edu.cn 的页面。\n` +
        `请在这个浏览器里打开并登录 ${PAGE_URL} 后再试。`,
    );
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new XgxtError('CDP 超时')), 8000);
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression: `document.cookie.split('; ').reduce((a,c)=>{const i=c.indexOf('=');a[c.slice(0,i)]=c.slice(i+1);return a},{})['Xsfwpt-Token']||''`,
            returnByValue: true,
          },
        }),
      );
    });
    ws.addEventListener('message', (ev) => {
      clearTimeout(timer);
      try {
        const m = JSON.parse(ev.data);
        resolve(m.result?.result?.value || '');
      } catch (e) {
        reject(e);
      }
    });
    ws.addEventListener('error', (e) => {
      clearTimeout(timer);
      reject(new XgxtError(`CDP 连接失败：${e.message}`));
    });
  });
  ws.close();
  if (!result) throw new XgxtError('页面里没有 Xsfwpt-Token，可能还没登录完成。');
  return { token: result, pageUrl: page.url };
}
