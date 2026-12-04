/* 按账号库逐个校验企微成员：姓名是否一致、是否在职、userid 是否有效
 *
 * 用法（在仓库根目录 D:\AJLY-WZ 下）：
 *   node server/check-wecom-members.js            # 只读预览
 *   node server/check-wecom-members.js --apply    # 校正 userid_verified 并更新快照
 *
 * 背景：管理员按「成员」而非「部门」开放可见范围时，departments 接口返回空，
 *       无法反向枚举全员；但 /members/{userid} 可逐个查询。本脚本用已有名单逐个校验。
 */
const fs = require('node:fs');
const path = require('node:path');
const wecom = require('./wecom');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.resolve(process.env.AJLY_DATA || path.join(ROOT, '..', 'ajly-shared-data'));
const APPLY = process.argv.indexOf('--apply') >= 0;
const RETRY = 2;

function norm(s) { return String(s || '').replace(/[\s·•（）()\-_]/g, '').toLowerCase(); }

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function queryMember(secret, userid) {
  let lastErr = '';
  for (let i = 0; i <= RETRY; i++) {
    try {
      const r = await fetch(wecom.RELAY + '/members/' + encodeURIComponent(userid), {
        headers: {
          'X-Wecom-Client-Id': wecom.CLIENT_ID,
          'X-Wecom-Client-Secret': secret,
          'Accept': 'application/json'
        },
        redirect: 'manual'
      });
      const data = await r.json().catch(function () { return {}; });
      if (r.ok && data && data.member) return { ok: true, member: data.member };
      const m = String(data.detail || '').match(/错误码 (\d+)/);
      lastErr = m ? m[1] : ('HTTP ' + r.status);
      if (m && (m[1] === '60011' || m[1] === '60111')) return { ok: false, code: m[1] };
    } catch (e) {
      lastErr = e.message;
    }
    if (i < RETRY) await sleep(300 * (i + 1));
  }
  return { ok: false, code: lastErr };
}

async function main() {
  const secret = wecom.loadSecret(DATA);
  if (!secret) throw new Error('缺少密钥：' + path.join(DATA, 'wecom-client-secret.txt'));

  const accPath = path.join(DATA, 'accounts.json');
  const accounts = JSON.parse(fs.readFileSync(accPath, 'utf8'));
  const ids = Object.keys(accounts);
  const results = [];

  for (const id of ids) {
    const a = accounts[id];
    const uid = a.wecom_userid || '';
    if (!uid) { results.push({ id: id, name: a.name, uid: uid, status: '无 userid', code: 'NO_UID' }); continue; }
    const r = await queryMember(secret, uid);
    if (!r.ok) {
      results.push({ id: id, name: a.name, uid: uid, status: '读不到', code: r.code, active: a.active });
      continue;
    }
    const m = r.member;
    const nameOk = norm(m.name) === norm(a.name);
    results.push({
      id: id, name: a.name, uid: uid, realName: m.name,
      status: nameOk ? '一致' : '姓名不一致',
      department: m.department || [], position: m.position || '',
      wechatStatus: m.status, active: a.active, code: ''
    });
  }

  const readable = results.filter(function (r) { return r.realName; });
  const nameMismatch = readable.filter(function (r) { return r.status === '姓名不一致'; });
  const failed = results.filter(function (r) { return r.status === '读不到' || r.status === '无 userid'; });
  const left = results.filter(function (r) { return r.wechatStatus === 2 || r.wechatStatus === 4; });

  console.log('校验 ' + ids.length + ' 个账号：可读到 ' + readable.length + '，姓名不一致 ' + nameMismatch.length + '，读不到 ' + failed.length + '，企微标记离职 ' + left.length);
  console.log('\n--- 读不到（' + failed.length + '）---');
  failed.forEach(function (r) { console.log('  ' + r.name + ' [' + r.id + '] uid=' + r.uid + ' 错误码 ' + r.code + (r.active === false ? '（本站已停用）' : '')); });
  if (nameMismatch.length) {
    console.log('\n--- 姓名不一致（' + nameMismatch.length + '）---');
    nameMismatch.forEach(function (r) { console.log('  本站 ' + r.name + ' [' + r.id + '] → 企微 ' + r.realName); });
  }
  if (left.length) {
    console.log('\n--- 企微标记离职/禁用（' + left.length + '）---');
    left.forEach(function (r) { console.log('  ' + r.name + ' [' + r.id + '] status=' + r.wechatStatus); });
  }

  const readableList = readable.map(function (r) {
    return { userid: r.uid, name: r.realName, department: r.department, position: r.position, status: r.wechatStatus };
  });
  fs.writeFileSync(path.join(DATA, 'wecom-members.json'), JSON.stringify(readableList, null, 2), { mode: 0o600 });
  console.log('\n已更新快照：' + path.join(DATA, 'wecom-members.json') + '（' + readableList.length + ' 人）');

  fs.writeFileSync(path.join(DATA, '企微成员核对清单.json'), JSON.stringify(results, null, 2), { mode: 0o600 });
  console.log('已生成核对清单：' + path.join(DATA, '企微成员核对清单.json'));

  if (!APPLY) {
    console.log('\n预览模式：未修改 accounts.json。确认无误后加 --apply 写回 userid_verified。');
    return;
  }

  let changed = 0;
  readable.forEach(function (r) {
    const a = accounts[r.id];
    if (a && r.status === '一致' && !a.userid_verified) { a.userid_verified = true; changed++; }
    if (a && r.status === '一致' && a.wecom_department !== r.department) { a.wecom_department = r.department; changed++; }
  });
  fs.writeFileSync(accPath, JSON.stringify(accounts, null, 2), { mode: 0o600 });
  console.log('已写回 ' + changed + ' 处 userid_verified / 部门信息。需重启服务生效。');
}

main().catch(function (e) { console.error('校验失败：' + e.message); process.exitCode = 1; });
