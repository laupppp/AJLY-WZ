/* 安居乐寓采购 · 企业微信扫码登录（经 IT 中转服务）
 *
 * 中转服务把企微侧的可信域名 / 可信 IP / 应用密钥都托管了，本站只需：
 *   1. /login/wecom          生成 state、写 cookie、跳中转扫码入口
 *   2. /api/auth/wecom/callback  校验 state、用密钥换身份、匹配账号、签发本站令牌
 *
 * 密钥放在仓库外的数据目录（wecom-client-secret.txt），不进 git。
 * 通讯录接口需要 IT 给接入 ID 开 directory:read 权限。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const RELAY = process.env.AJLY_WECOM_RELAY || 'https://ajly-dify.szajly.com/admin/api/wecom';
const CLIENT_ID = process.env.AJLY_WECOM_CLIENT_ID || 'wx-info-sdk';
const REDIRECT_URI = process.env.AJLY_WECOM_REDIRECT || 'https://purchase.szajly.com/api/auth/wecom/callback';
const STATE_COOKIE = '__Host-ajly-wecom-state';
const NEXT_COOKIE = 'ajly_wecom_next';
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const CODE_RE = /^[A-Za-z0-9_-]{32,128}$/;

/* 回调后要跳回的站内 hash 路径。只接受以 / 开头、无协议/主机、无空白与控制字符的
 * 相对 hash（如 /approvals、/order/SQ-0011），杜绝开放重定向（//evil.com、https://...）。
 * 返回规范化后的 hash 字符串，非法则返回 ''。 */
function safeNextHash(input) {
  let s = String(input == null ? '' : input).trim();
  if (!s) return '';
  if (s.charAt(0) === '#') s = s.slice(1);
  if (s.charAt(0) !== '/') return '';
  if (s.slice(0, 2) === '//') return '';
  if (/[\s\x00-\x1f\\]/.test(s)) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return '';
  if (s.indexOf('?') >= 0 || s.indexOf('#') >= 0) return '';
  return s.slice(0, 200);
}

function nextCookie(value, maxAge) {
  return NEXT_COOKIE + '=' + encodeURIComponent(value) +
    '; Path=/; SameSite=Lax; Max-Age=' + (maxAge == null ? 300 : maxAge);
}
function clearNextCookie() { return nextCookie('', 0); }

function loadSecret(DATA) {
  const p = path.join(DATA, 'wecom-client-secret.txt');
  try { return fs.readFileSync(p, 'utf8').trim(); }
  catch (e) { return ''; }
}

function configured(DATA) { return !!loadSecret(DATA); }

function newState() {
  // 32 字节 base64url → 43 字符，落在中转要求的 16~128 区间
  return crypto.randomBytes(32).toString('base64url');
}

function stateCookie(value, maxAge) {
  const parts = [
    STATE_COOKIE + '=' + value,
    'Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax',
    'Max-Age=' + (maxAge == null ? 300 : maxAge)
  ];
  return parts.join('; ');
}

function clearStateCookie() { return stateCookie('', 0); }

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  const items = raw.split(';');
  for (let i = 0; i < items.length; i++) {
    const kv = items[i].trim();
    const pos = kv.indexOf('=');
    if (pos < 0) continue;
    if (kv.slice(0, pos) === name) {
      try { return decodeURIComponent(kv.slice(pos + 1)); }
      catch (e) { return kv.slice(pos + 1); }
    }
  }
  return '';
}

function loginUrl(state) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    state: state
  });
  return RELAY + '/auth/login?' + q.toString();
}

function headers(secret) {
  return {
    'X-Wecom-Client-Id': CLIENT_ID,
    'X-Wecom-Client-Secret': secret,
    'Content-Type': 'application/json',
    'Accept': 'application/json'
  };
}

async function relayGet(endpoint, secret) {
  const r = await fetch(RELAY + endpoint, { headers: headers(secret), redirect: 'manual' });
  if (!r.ok) {
    const text = (await r.text().catch(function () { return ''; })).slice(0, 200);
    throw new Error('中转返回 ' + r.status + (text ? '：' + text : ''));
  }
  return r.json();
}

/* 用登录码换企微身份：{ corp_id, user: { userid, name, department, status } } */
async function exchange(code, secret) {
  const r = await fetch(RELAY + '/auth/exchange', {
    method: 'POST',
    headers: headers(secret),
    body: JSON.stringify({ code: code }),
    redirect: 'manual'
  });
  if (!r.ok) {
    const text = (await r.text().catch(function () { return ''; })).slice(0, 200);
    const err = new Error(r.status === 401 ? '接入密钥无效或无权限' : '兑换身份失败（' + r.status + '）' + (text ? '：' + text : ''));
    err.status = r.status;
    throw err;
  }
  const data = await r.json();
  const corpId = data && data.corp_id;
  const user = data && data.user;
  const userid = user && user.userid;
  if (typeof corpId !== 'string' || !corpId || typeof userid !== 'string' || !userid) {
    throw new Error('身份返回格式异常');
  }
  return { corp_id: corpId, user: user };
}

/* 通讯录：需要 directory:read 权限 */
async function departments(secret) {
  return relayGet('/departments', secret);
}
async function departmentMembers(deptId, secret) {
  return relayGet('/departments/' + encodeURIComponent(deptId) + '/members?recursive=true', secret);
}
async function member(userid, secret) {
  return relayGet('/members/' + encodeURIComponent(userid), secret);
}

/* 按真实 userid 匹配账号：
 *   校正后：accounts.json 的 wecom_userid === 企微 userid
 *   校正前：内部 id 暂代 userid，用 id === userid 兜底
 * 返回账号 id 或 null。
 */
function matchAccount(index, identityInfo) {
  const userid = String((identityInfo.user && identityInfo.user.userid) || '');
  if (!userid) return null;
  const accounts = index.accounts || {};
  const keys = Object.keys(accounts);
  let hit = keys.filter(function (id) {
    return accounts[id].wecom_userid === userid && accounts[id].userid_verified === true;
  });
  if (hit.length === 1) return hit[0];
  hit = keys.filter(function (id) { return accounts[id].wecom_userid === userid; });
  if (hit.length === 1) return hit[0];
  hit = keys.filter(function (id) { return id === userid; });
  if (hit.length === 1) return hit[0];
  return null;
}

function normName(s) { return String(s || '').replace(/[\s·•（）()\-_]/g, '').toLowerCase(); }

/* 姓名兜底匹配：企微通讯录可见范围没覆盖门店时使用。
 * 只在姓名唯一时返回账号 id；重名返回 []，未找到返回 null。
 */
function matchByName(index, identityInfo) {
  const name = normName(identityInfo && identityInfo.user && identityInfo.user.name);
  if (!name) return null;
  const accounts = index.accounts || {};
  const hit = Object.keys(accounts).filter(function (id) { return normName(accounts[id].name) === name; });
  if (hit.length === 1) return hit[0];
  if (hit.length > 1) return [];
  return null;
}

/* ---------------- 企业微信自建应用消息推送（待审 / 驳回 / 发货） ---------------- */
function appConfigPath(DATA) { return path.join(DATA, 'wecom-app.json'); }

function loadAppConfig(DATA) {
  try {
    const raw = JSON.parse(fs.readFileSync(appConfigPath(DATA), 'utf8'));
    return {
      corpId: String(raw.corpId || '').trim(),
      agentId: Number(raw.agentId) || 0,
      secret: String(raw.secret || '').trim(),
      baseUrl: String(raw.baseUrl || '').trim().replace(/\/+$/, ''),
      enabled: !!raw.enabled
    };
  } catch (e) {
    return { corpId: '', agentId: 0, secret: '', baseUrl: '', enabled: false };
  }
}

function saveAppConfig(DATA, input) {
  const cur = loadAppConfig(DATA);
  const next = {
    corpId: input.corpId !== undefined ? String(input.corpId).trim() : cur.corpId,
    agentId: input.agentId !== undefined ? (Number(input.agentId) || 0) : cur.agentId,
    secret: (input.secret && input.secret !== '******') ? String(input.secret).trim() : cur.secret,
    baseUrl: input.baseUrl !== undefined ? String(input.baseUrl).trim().replace(/\/+$/, '') : cur.baseUrl,
    enabled: input.enabled !== undefined ? !!input.enabled : cur.enabled
  };
  fs.writeFileSync(appConfigPath(DATA), JSON.stringify(next, null, 2));
  return next;
}

const tokenCache = { token: '', exp: 0, key: '' };

async function getAccessToken(cfg) {
  const key = cfg.corpId + ':' + cfg.secret;
  if (tokenCache.token && tokenCache.key === key && Date.now() < tokenCache.exp) {
    return tokenCache.token;
  }
  const url = 'https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=' +
    encodeURIComponent(cfg.corpId) + '&corpsecret=' + encodeURIComponent(cfg.secret);
  const r = await fetch(url);
  const d = await r.json();
  if (!d || d.errcode !== 0 || !d.access_token) {
    throw new Error('获取企微 access_token 失败：' + ((d && d.errmsg) || r.status));
  }
  tokenCache.token = d.access_token;
  tokenCache.key = key;
  tokenCache.exp = Date.now() + Math.max(60, (Number(d.expires_in) || 7200) - 300) * 1000;
  return d.access_token;
}

/* ---------------- 发送日志 ----------------
 * 追加写 wecom-msg-log.jsonl，每行一条 JSON。仅本地留存，不含 Secret。
 * 超过 MAX_LOG_LINES 时截断保留最近若干条，避免无限增长。 */
function logPath(DATA) { return path.join(DATA, 'wecom-msg-log.jsonl'); }
const MAX_LOG_LINES = 500;

function appendLog(DATA, entry) {
  try {
    const rec = Object.assign({ at: new Date().toISOString() }, entry);
    let text = '';
    try { text = fs.readFileSync(logPath(DATA), 'utf8'); } catch (e) { text = ''; }
    const lines = text.split(/\r?\n/).filter(Boolean);
    lines.push(JSON.stringify(rec));
    const kept = lines.slice(-MAX_LOG_LINES);
    fs.writeFileSync(logPath(DATA), kept.join('\n') + '\n');
  } catch (e) { /* 日志失败不影响主流程 */ }
}

function readLog(DATA, limit) {
  let text = '';
  try { text = fs.readFileSync(logPath(DATA), 'utf8'); } catch (e) { return []; }
  const lines = text.split(/\r?\n/).filter(Boolean);
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  return lines.slice(-n).reverse().map(function (line) {
    try { return JSON.parse(line); } catch (e) { return null; }
  }).filter(Boolean);
}

/* 可重试的企微错误码：频控 / 系统繁忙 / 网络类。其余业务错误（如 userid 不存在）不重试。 */
const RETRY_ERRCODES = { '-1': true, 45009: true, 45033: true };
const RETRY_TIMES = 2;
const RETRY_DELAY_MS = 400;

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function sendOnce(cfg, list, title, description, hashPath) {
  const token = await getAccessToken(cfg);
  const link = (cfg.baseUrl || 'http://127.0.0.1:8787') + '/#' + (hashPath || '/home');
  const r = await fetch('https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=' + encodeURIComponent(token), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      touser: list.join('|'),
      msgtype: 'textcard',
      agentid: cfg.agentId,
      textcard: {
        title: String(title || '采购通知'),
        description: String(description || ''),
        url: link,
        btntxt: '立即查看'
      }
    })
  });
  return await r.json().catch(function () { return { errcode: r.status, errmsg: 'HTTP ' + r.status }; });
}

/* 发送应用消息：失败自动重试（最多 RETRY_TIMES 次），逐次写日志。
 * 返回值保留原有形状，调用方无需改动。opts.source 用于日志区分来源（auto/test）。 */
async function sendAppMessage(DATA, userIds, title, description, hashPath, opts) {
  const started = Date.now();
  const o = opts || {};
  const list = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean);
  const cfg = loadAppConfig(DATA);
  const base = { users: list, title: String(title || ''), hash: hashPath || '/home', source: o.source || 'auto' };
  if (!cfg.enabled || !cfg.corpId || !cfg.agentId || !cfg.secret) {
    appendLog(DATA, Object.assign({}, base, { ok: false, skipped: true, reason: '未启用或配置不完整', ms: Date.now() - started }));
    return { skipped: true };
  }
  if (!list.length) return { skipped: true };

  let last = null;
  for (let attempt = 0; attempt <= RETRY_TIMES; attempt++) {
    try {
      const res = await sendOnce(cfg, list, title, description, hashPath);
      const code = res && res.errcode;
      if (code === 0) {
        appendLog(DATA, Object.assign({}, base, { ok: true, attempt: attempt + 1, ms: Date.now() - started }));
        return res;
      }
      last = res || { errcode: 'unknown', errmsg: '空响应' };
      const codeNum = Number(code);
      const retryable = code === undefined || !!RETRY_ERRCODES[String(code)] || (codeNum >= 500 && codeNum < 600);
      if (!retryable || attempt === RETRY_TIMES) break;
      await sleep(RETRY_DELAY_MS * (attempt + 1));
    } catch (e) {
      last = { errcode: 'network', errmsg: e.message };
      if (attempt === RETRY_TIMES) break;
      await sleep(RETRY_DELAY_MS * (attempt + 1));
    }
  }
  const result = { ok: false, errcode: last && last.errcode, error: last && (last.errmsg || last.error) || '发送失败' };
  appendLog(DATA, Object.assign({}, base, { ok: false, attempt: RETRY_TIMES + 1, reason: result.error, ms: Date.now() - started }));
  return result;
}

module.exports = {
  RELAY: RELAY,
  CLIENT_ID: CLIENT_ID,
  REDIRECT_URI: REDIRECT_URI,
  STATE_COOKIE: STATE_COOKIE,
  NEXT_COOKIE: NEXT_COOKIE,
  STATE_RE: STATE_RE,
  CODE_RE: CODE_RE,
  configured: configured,
  loadSecret: loadSecret,
  loadAppConfig: loadAppConfig,
  saveAppConfig: saveAppConfig,
  sendAppMessage: sendAppMessage,
  readLog: readLog,
  appendLog: appendLog,
  logPath: logPath,
  newState: newState,
  stateCookie: stateCookie,
  clearStateCookie: clearStateCookie,
  safeNextHash: safeNextHash,
  nextCookie: nextCookie,
  clearNextCookie: clearNextCookie,
  readCookie: readCookie,
  loginUrl: loginUrl,
  exchange: exchange,
  departments: departments,
  departmentMembers: departmentMembers,
  member: member,
  matchAccount: matchAccount,
  matchByName: matchByName,
  normName: normName
};
