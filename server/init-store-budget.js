/* 从花名册提取全部门店，初始化/补齐 state.budgetConfig 的门店预算配置。
 *
 * 用法：
 *   node server/init-store-budget.js            # 预览，不写库
 *   node server/init-store-budget.js --apply    # 实际写入
 *   AJLY_DATA=D:\ajly-shared-data node server/init-store-budget.js --apply
 *
 * 规则：房间数与科目系数沿用现有默认值（1000 间 × 10 元/间），
 * 期初已用沿用 DEFAULT_BASE_USED。只补齐缺失门店，不覆盖中台已手工调整过的门店。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const BUDGET = require('../miniprogram/data/budget');
const { STORE_ROOMS } = require('../miniprogram/data/catalog');

const DATA = path.resolve(process.env.AJLY_DATA || path.join(__dirname, '..', '..', 'ajly-shared-data'));
const rosterPath = path.join(DATA, 'roster-source.json');
const dbPath = path.join(DATA, 'shared.sqlite');
const apply = process.argv.includes('--apply');

if (!fs.existsSync(rosterPath) || !fs.existsSync(dbPath)) {
  console.error('缺少花名册或数据库：' + DATA);
  process.exit(1);
}

const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
const stores = new Set();
(roster.people || []).forEach(function (p) {
  if (p.dimension === 'stores') (p.value || []).forEach(function (s) { if (s) stores.add(s); });
});

const db = new DatabaseSync(dbPath);
const row = db.prepare('SELECT body FROM shared_state WHERE id = 1').get();
const state = JSON.parse(row.body);
state.budgetConfig = state.budgetConfig && typeof state.budgetConfig === 'object' ? state.budgetConfig : {};
BUDGET.normalize(state.budgetConfig);

const addedRooms = [];
const addedBase = [];
stores.forEach(function (s) {
  if (state.budgetConfig.rooms[s] === undefined) {
    state.budgetConfig.rooms[s] = (STORE_ROOMS && STORE_ROOMS[s]) || BUDGET.DEFAULT_ROOMS;
    addedRooms.push(s);
  }
  if (state.budgetConfig.baseUsed[s] === undefined) {
    state.budgetConfig.baseUsed[s] = Object.assign({}, BUDGET.DEFAULT_BASE_USED);
    addedBase.push(s);
  }
});

console.log('花名册门店数：' + stores.size);
console.log('配置前 rooms：' + Object.keys(state.budgetConfig.rooms).length +
            '，baseUsed：' + Object.keys(state.budgetConfig.baseUsed).length);
console.log('待补 rooms：' + addedRooms.length + '，baseUsed：' + addedBase.length);
if (addedRooms.length) console.log('新增门店：' + addedRooms.join('、'));
const extra = Object.keys(state.budgetConfig.rooms).filter(function (s) { return !stores.has(s); });
if (extra.length) console.log('配置中存在但花名册没有的门店（保留不动）：' + extra.join('、'));

if (apply) {
  state.revision = (state.revision || 0) + 1;
  state.updatedAt = new Date().toISOString();
  db.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(JSON.stringify(state));
  console.log('已写入，revision = ' + state.revision);
} else {
  console.log('预览模式，未写入。加 --apply 实际执行。');
}
db.close();
