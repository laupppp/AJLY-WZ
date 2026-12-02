# -*- coding: utf-8 -*-
"""店长门店台账同步工具

台账 D:\\ajly-shared-data\\店长门店台账.xlsx 是权限的「事实来源」。
本脚本读取台账，与 accounts.json / grants.json 比对，并按台账更新权限。

用法（在 D:\\AJLY-WZ 下）：
  python server/roster-ledger.py                  # 预览差异，不写文件
  python server/roster-ledger.py --apply          # 按台账更新本地权限
  python server/roster-ledger.py --wecom          # 拉企微通讯录，比对在岗情况
  python server/roster-ledger.py --wecom --report # 同时把企微比对写成报告文件

设计原则：
  1. 台账只管「本职」授权；代管、临时授权不动，由管理员单独维护
  2. 账号ID 是稳定主键，台账里没有的账号不会被删除（避免误删历史账号）
  3. 所有写入先备份；明文密码不落盘，新增账号只把密码打印给管理员
  4. 企微只回答「人还在不在、部门有没有变」，「管哪几家店」以台账为准
"""
import json
import os
import re
import sys
import hashlib
import secrets
import datetime
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get('AJLY_DATA', str(ROOT.parent / 'ajly-shared-data')))
LEDGER = DATA / '店长门店台账.xlsx'
ACCOUNTS = DATA / 'accounts.json'
GRANTS = DATA / 'grants.json'
SECRET = DATA / 'wecom-client-secret.txt'

RELAY = os.environ.get('AJLY_WECOM_RELAY', 'https://ajly-dify.szajly.com/admin/api/wecom')
CLIENT_ID = os.environ.get('AJLY_WECOM_CLIENT_ID', 'wx-info-sdk')
PW_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

ROLES = {'store', 'region', 'central', 'supplier', 'department'}
DIMS = {'stores', 'zone', 'contracts', 'department', 'all'}
STATUSES = {'在职', '休假', '离职', '停用'}


def norm(v):
    return str(v or '').strip()


def split_scope(v):
    return [x.strip() for x in re.split(r'[、,，;；]', norm(v)) if x.strip()]


def read_ledger():
    try:
        import openpyxl
    except ImportError:
        subprocess.check_call([sys.executable, '-m', 'pip', 'install', '--quiet', 'openpyxl>=3.1.0'])
        import openpyxl
    if not LEDGER.exists():
        raise SystemExit('找不到台账：' + str(LEDGER))
    wb = openpyxl.load_workbook(str(LEDGER), data_only=True)
    ws = wb['权限台账'] if '权限台账' in wb.sheetnames else wb.active
    rows = []
    seen = set()
    for i in range(2, ws.max_row + 1):
        v = [ws.cell(i, c).value for c in range(1, 12)]
        aid = norm(v[0])
        if not aid:
            continue
        if aid in seen:
            print('  [警告] 第 %d 行账号ID「%s」重复，已跳过' % (i, aid))
            continue
        seen.add(aid)
        rows.append({
            'id': aid,
            'name': norm(v[1]),
            'status': norm(v[2]) or '在职',
            'role': norm(v[3]),
            'dimension': norm(v[4]),
            'zone': norm(v[5]),
            'scope': split_scope(v[6]),
            'proxy': norm(v[7]),
            'wecom_userid': norm(v[8]),
            'wecom_dept': norm(v[9]),
            'note': norm(v[10]),
        })
    return rows


def validate(rows):
    problems = []
    for r in rows:
        if r['status'] not in STATUSES:
            problems.append('%s：状态「%s」不合法（应为 在职/休假/离职/停用）' % (r['id'], r['status']))
        if r['role'] and r['role'] not in ROLES:
            problems.append('%s：角色「%s」不合法' % (r['id'], r['role']))
        if r['dimension'] and r['dimension'] not in DIMS:
            problems.append('%s：维度「%s」不合法' % (r['id'], r['dimension']))
        if r['status'] == '在职' and not r['role']:
            problems.append('%s：在职但角色为空' % r['id'])
        if r['status'] == '在职' and r['role'] and r['dimension'] != 'all' and not r['scope']:
            problems.append('%s：在职但负责范围为空（会看不到任何数据）' % r['id'])
    return problems


def same_grant(g, r):
    return (g.get('role') == r['role'] and g.get('dimension') == r['dimension']
            and (g.get('value') or []) == r['scope'] and norm(g.get('zone')) == r['zone'])


def compare(rows):
    accounts = json.loads(ACCOUNTS.read_text(encoding='utf-8'))
    grants = json.loads(GRANTS.read_text(encoding='utf-8'))
    changes = []

    for r in rows:
        aid = r['id']
        a = accounts.get(aid)
        want_active = r['status'] == '在职'

        if not a:
            changes.append({'kind': '新增账号', 'id': aid, 'name': r['name'],
                            'detail': '台账有、系统无；需新建账号并分发密码'})
            continue

        if (a.get('active') is not False) != want_active:
            changes.append({'kind': '状态变更', 'id': aid, 'name': r['name'],
                            'detail': '%s → %s' % ('在职' if a.get('active') is not False else a.get('status', '停用'), r['status'])})
        if norm(a.get('name')) != r['name'] and r['name']:
            changes.append({'kind': '姓名变更', 'id': aid, 'name': r['name'],
                            'detail': '%s → %s' % (a.get('name'), r['name'])})

        mine = [g for g in grants if g.get('account') == aid and g.get('reason') == '本职']
        active_mine = [g for g in mine if g.get('active') is not False]
        hit = [g for g in active_mine if same_grant(g, r)]
        if not hit and r['role']:
            old = ('%s/%s/%s' % (active_mine[0].get('role'), active_mine[0].get('dimension'),
                                 '、'.join(active_mine[0].get('value') or []))) if active_mine else '（无）'
            new = '%s/%s/%s' % (r['role'], r['dimension'], '、'.join(r['scope']))
            changes.append({'kind': '授权变更', 'id': aid, 'name': r['name'],
                            'detail': '%s → %s' % (old, new)})

    return changes, accounts, grants


def apply_ledger(rows, accounts, grants):
    ts = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
    for p in (ACCOUNTS, GRANTS):
        backup = p.with_name(p.name + '.bak-ledger-' + ts)
        backup.write_bytes(p.read_bytes())
        print('  备份：' + str(backup))

    new_passwords = []
    for r in rows:
        aid = r['id']
        a = accounts.get(aid)
        if not a:
            salt = secrets.token_hex(16)
            password = ''.join(secrets.choice(PW_CHARS) for _ in range(8))
            username = re.sub(r'[^a-z0-9]', '', aid.lower()) or ('user' + secrets.token_hex(2))
            base = username
            n = 2
            while username in accounts:
                username = base + str(n)
                n += 1
            accounts[aid] = {
                'id': aid, 'name': r['name'], 'username': username,
                'wecom_userid': r['wecom_userid'] or aid, 'userid_verified': False,
                'active': r['status'] == '在职', 'status': r['status'],
                'dept': r['wecom_dept'], 'note': r['note'],
                'salt': salt,
                'hash': hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=32).hex(),
            }
            new_passwords.append((r['name'], username, password))
            a = accounts[aid]
        else:
            a['active'] = r['status'] == '在职'
            a['status'] = r['status']
            if r['name']:
                a['name'] = r['name']
            if r['note']:
                a['note'] = r['note']

        want_active = r['status'] == '在职'
        mine = [g for g in grants if g.get('account') == aid and g.get('reason') == '本职']
        active_mine = [g for g in mine if g.get('active') is not False]
        if any(same_grant(g, r) for g in active_mine) and want_active:
            continue
        for g in mine:
            if g.get('active') is not False:
                g['active'] = False
                g['reason'] = '台账更新前自动停用'
        if r['role']:
            grants.append({
                'id': 'G-' + secrets.token_hex(4),
                'account': aid, 'role': r['role'], 'dimension': r['dimension'],
                'value': list(r['scope']), 'zone': r['zone'],
                'from': '', 'to': '', 'reason': '本职',
                # 本职授权表示职责归属，始终有效；能否登录由 account.active 控制
                'active': True,
                'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            })

    ACCOUNTS.write_text(json.dumps(accounts, ensure_ascii=False, indent=2), encoding='utf-8')
    GRANTS.write_text(json.dumps(grants, ensure_ascii=False, indent=2), encoding='utf-8')
    os.chmod(str(ACCOUNTS), 0o600)
    os.chmod(str(GRANTS), 0o600)

    # 刷新账号清单（调用 identity.js）
    try:
        subprocess.run(['node', '-e',
                        "const i=require('./server/identity');const D=process.argv[1];"
                        "i.writeAccountSheet(D,i.buildIndex(D));", str(DATA)],
                       cwd=str(ROOT), check=True, capture_output=True, text=True)
    except Exception as e:
        print('  [警告] accounts.txt 刷新失败：' + str(e))

    return new_passwords


def wecom_check(rows, write_report=False):
    secret = SECRET.read_text(encoding='utf-8').strip() if SECRET.exists() else ''
    if not secret:
        print('缺少企微密钥：' + str(SECRET))
        return
    import urllib.request
    import urllib.error

    def get(path):
        req = urllib.request.Request(
            RELAY + path,
            headers={'X-Wecom-Client-Id': CLIENT_ID, 'X-Wecom-Client-Secret': secret, 'Accept': 'application/json'})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode('utf-8'))

    try:
        dep = get('/departments')
        deps = dep.get('departments', []) if isinstance(dep, dict) else dep
        if not deps:
            print('企微通讯录返回空部门列表：中转应用的可见范围可能为空，或 directory:read 未开通。')
            print('需 IT 在企微后台：应用详情 → 可见范围扩到采购试点部门；接口权限开通 directory:read。')
            return
    except urllib.error.HTTPError as e:
        body = e.read().decode('utf-8', 'replace')[:200]
        print('企微通讯录读取失败：HTTP %d %s' % (e.code, body))
        if '60011' in body:
            print('错误码 60011 = 无权限访问通讯录，需 IT 给中转应用开通 directory:read 并扩可见范围。')
        return
    except Exception as e:
        print('企微通讯录读取失败：' + str(e))
        return

    members = []
    seen = set()
    for d in deps:
        try:
            r = get('/departments/%s/members?recursive=true' % d.get('id'))
        except Exception:
            continue
        arr = r.get('members', r.get('userlist', [])) if isinstance(r, dict) else r
        for m in arr or []:
            uid = str(m.get('userid') or m.get('user_id') or '')
            if not uid or uid in seen:
                continue
            seen.add(uid)
            members.append({'userid': uid, 'name': str(m.get('name') or ''),
                            'department': m.get('department', []), 'status': m.get('status')})

    def key(s):
        return re.sub(r'[\s·•（）()\-_]', '', str(s or '')).lower()

    by_name = {}
    for m in members:
        by_name.setdefault(key(m['name']), []).append(m)

    findings = []
    for r in rows:
        cand = by_name.get(key(r['name']), [])
        if not cand:
            if r['status'] == '在职':
                findings.append(('台账在职但企微查无此人', r['name'], r['id'], '确认是否离职或不在应用可见范围'))
            continue
        if len(cand) > 1:
            findings.append(('企微同名多人', r['name'], r['id'], '需人工确认 userid：' + '、'.join(x['userid'] for x in cand)))
            continue
        m = cand[0]
        if r['wecom_userid'] and r['wecom_userid'] != m['userid']:
            findings.append(('企微 userid 不一致', r['name'], r['id'],
                             '台账 %s → 企微 %s（首次企微扫码会自动校正）' % (r['wecom_userid'], m['userid'])))
        if m.get('status') == 4 and r['status'] == '在职':
            findings.append(('企微显示已离职', r['name'], r['id'], '台账仍为在职，请核对'))

    print('企微部门 %d 个，成员 %d 人；台账 %d 人，发现 %d 项待核对' % (len(deps), len(members), len(rows), len(findings)))
    for kind, name, aid, detail in findings:
        print('  · [%s] %s（%s）：%s' % (kind, name, aid, detail))

    if write_report:
        out = DATA / '企微在岗比对报告.txt'
        lines = ['企微在岗比对报告', '生成时间：' + datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                 '部门 %d 个 / 成员 %d 人 / 台账 %d 人' % (len(deps), len(members), len(rows)), '']
        lines += ['[%s] %s（%s）：%s' % f for f in findings] or ['未发现差异。']
        out.write_text('\n'.join(lines), encoding='utf-8')
        print('  报告：' + str(out))


def main():
    args = set(sys.argv[1:])
    rows = read_ledger()
    problems = validate(rows)
    if problems:
        print('台账校验未通过：')
        for p in problems:
            print('  · ' + p)
        print('请先修正台账再同步。')
        return

    if '--wecom' in args:
        wecom_check(rows, '--report' in args)
        return

    changes, accounts, grants = compare(rows)
    print('台账 %d 人，读取账号 %d 个，授权 %d 条；发现 %d 项差异' % (len(rows), len(accounts), len(grants), len(changes)))
    for c in changes:
        print('  · [%s] %s（%s）：%s' % (c['kind'], c['name'], c['id'], c['detail']))
    if not changes:
        print('  台账与系统一致，无需更新。')

    if '--apply' not in args:
        print('\n预览模式，未写入。确认无误后加 --apply 执行。')
        return

    print('\n按台账更新中...')
    new_passwords = apply_ledger(rows, accounts, grants)
    print('已写入 accounts.json / grants.json')
    if new_passwords:
        print('\n★ 新增账号密码（请单独分发，不要发群；明文不落盘）：')
        for name, username, password in new_passwords:
            print('  %s  用户名 %s  密码 %s' % (name, username, password))
    print('\n完成后重启「AJLY 共享采购服务」计划任务使权限生效。')


if __name__ == '__main__':
    main()
