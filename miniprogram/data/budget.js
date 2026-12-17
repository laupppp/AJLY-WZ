// 费用科目与预算基数：门店某项费用额度 = 门店房间数 × 科目系数（可被中台按门店覆盖或直接定额）
// 纯逻辑，无 wx.* 依赖，小程序与 H5 共用。
const { STORE_ROOMS } = require('./catalog');
const round2 = function (n) { return Math.round(Number(n || 0) * 100) / 100; };

// 三项费用科目。coef 为默认系数（元/间房/年）
const ITEMS = [
  {
    key: 'community', name: '社区文化活动费', short: '社区活动', coef: 30, tone: 'blue', contract: '运营物资合同',
    desc: '运营物资合同 · 社区文化活动、茶歇互动与现场氛围物资（2.5元/套/月）'
  },
  {
    key: 'customer', name: '客户维护费', short: '客户维护', coef: 12, tone: 'teal', contract: '运营物资合同',
    desc: '运营物资合同 · 客户维护礼品、客诉安抚与日常运营耗材（1元/套/月）'
  },
  {
    key: 'marketing', name: '营销预算', short: '营销', coef: 10, tone: 'violet', contract: '印刷品物料合同',
    desc: '印刷品物料合同 · 宣传印刷品、标识标牌、展架喷绘与安装'
  }
];
const KEYS = ITEMS.map(function (i) { return i.key; });

const NAME = {};
const SHORT = {};
const COEF_DEFAULT = {};
const DESC = {};
const TONE = {};
ITEMS.forEach(function (i) {
  NAME[i.key] = i.name;
  SHORT[i.key] = i.short;
  COEF_DEFAULT[i.key] = i.coef;
  DESC[i.key] = i.desc;
  TONE[i.key] = i.tone;
});

const DEFAULT_ROOMS = 1000;   // 每个门店管理的房间数（演示统一 1000）
const DEFAULT_BASE_USED = { community: 800, customer: 600, marketing: 400 }; // 期初已用（历史结转）

// 商品大类 → 费用科目（以合同×预算项为基础分为 3 大类，兼容历史数据旧分类名）
const CATEGORY_MAP = {
  '社群活动物资': 'community',
  '客诉维护物资': 'customer',
  '印刷品物料': 'marketing',
  '社区活动服务': 'community',
  '活动及社群物资': 'community',
  '奖品礼品': 'customer',
  '奖品类': 'customer',
  '日常运营耗材': 'customer',
  '宣传印刷物料': 'marketing',
  '员工物资': 'customer'
};
const FALLBACK = 'customer';

// 增值服务是创收项目，不归任何支出预算科目；必须显式识别，避免落到 FALLBACK 客诉预算
const REVENUE_CATEGORY = '增值服务';
const NO_BUDGET = '';
function isRevenue(thing) {
  if (!thing) return false;
  if (thing.businessType === 'revenue' || thing.category === REVENUE_CATEGORY) return true;
  return false;
}

// 接受商品（含 category / budgetItem / supplier）或订单行，返回科目 key；增值服务返回空
function itemOf(thing) {
  if (!thing) return FALLBACK;
  if (isRevenue(thing)) return NO_BUDGET;
  if (thing.budgetItem && NAME[thing.budgetItem]) return thing.budgetItem;
  const cat = thing.category || '';
  if (CATEGORY_MAP[cat]) return CATEGORY_MAP[cat];
  if (thing.supplier && String(thing.supplier).indexOf('印刷') >= 0) return 'marketing';
  return FALLBACK;
}

function itemName(key) { return NAME[key] || key; }

// 补齐配置结构，兼容旧数据（老版本只有 storeBudgets）
function normalize(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  if (!c.rooms || typeof c.rooms !== 'object') c.rooms = {};
  if (!c.coef || typeof c.coef !== 'object') c.coef = {};
  if (!c.storeCoef || typeof c.storeCoef !== 'object') c.storeCoef = {};
  if (!c.override || typeof c.override !== 'object') c.override = {};
  if (!c.baseUsed || typeof c.baseUsed !== 'object') c.baseUsed = {};
  if (!c.adjust || typeof c.adjust !== 'object') c.adjust = {};
  if (c.flex === undefined) c.flex = 20000; // 机动预算池（元），跨门店共享
  KEYS.forEach(function (k) {
    if (typeof c.coef[k] !== 'number') c.coef[k] = COEF_DEFAULT[k];
  });
  return c;
}

function roomsOf(cfg, store) {
  const n = cfg && cfg.rooms ? Number(cfg.rooms[store]) : NaN;
  if (isFinite(n) && n > 0) return n;
  const preset = STORE_ROOMS && Number(STORE_ROOMS[store]);
  return isFinite(preset) && preset > 0 ? preset : DEFAULT_ROOMS;
}

// 门店科目系数：门店覆盖优先，其次全局
function coefOf(cfg, store, key) {
  const sc = cfg && cfg.storeCoef ? cfg.storeCoef[store] : null;
  if (sc && typeof sc[key] === 'number' && isFinite(sc[key])) return sc[key];
  const g = cfg && cfg.coef ? Number(cfg.coef[key]) : NaN;
  return isFinite(g) ? g : COEF_DEFAULT[key];
}

function overrideOf(cfg, store, key) {
  const row = cfg && cfg.override ? cfg.override[store] : null;
  if (!row || row[key] === undefined || row[key] === null || row[key] === '') return null;
  const n = Number(row[key]);
  return isFinite(n) && n >= 0 ? round2(n) : null;
}

function adjustOf(cfg, store, key) {
  const row = cfg && cfg.adjust ? cfg.adjust[store] : null;
  const n = row ? Number(row[key]) : 0;
  return isFinite(n) ? round2(n) : 0;
}

// 额度基数（元）：中台直接定额优先，否则 房间数 × 科目系数
function budgetBaseOf(cfg, store, key) {
  const ov = overrideOf(cfg, store, key);
  return ov === null ? round2(roomsOf(cfg, store) * coefOf(cfg, store, key)) : ov;
}

// 某门店某科目额度（元）= 基数 + 手工增减（机动池追加、门店间调剂、撤销回退）
function budgetOf(cfg, store, key) {
  return round2(budgetBaseOf(cfg, store, key) + adjustOf(cfg, store, key));
}

// 额度的来源：'override' 表示中台直接定额，'formula' 表示房间数 × 系数
function basisOf(cfg, store, key) {
  return overrideOf(cfg, store, key) === null ? 'formula' : 'override';
}

function baseUsedOf(cfg, store, key) {
  const row = cfg && cfg.baseUsed ? cfg.baseUsed[store] : null;
  const n = row && row[key] !== undefined ? Number(row[key]) : DEFAULT_BASE_USED[key];
  return isFinite(n) ? round2(n) : 0;
}

// 门店三项合计额度（元）
function storeBudgetOf(cfg, store) {
  return round2(KEYS.reduce(function (s, k) { return s + budgetOf(cfg, store, k); }, 0));
}

module.exports = {
  ITEMS: ITEMS, KEYS: KEYS,
  NAME: NAME, SHORT: SHORT, DESC: DESC, TONE: TONE,
  COEF_DEFAULT: COEF_DEFAULT, DEFAULT_ROOMS: DEFAULT_ROOMS, DEFAULT_BASE_USED: DEFAULT_BASE_USED,
  CATEGORY_MAP: CATEGORY_MAP, FALLBACK: FALLBACK, REVENUE_CATEGORY: REVENUE_CATEGORY, NO_BUDGET: NO_BUDGET,
  isRevenue: isRevenue, itemOf: itemOf, itemName: itemName,
  normalize: normalize,
  roomsOf: roomsOf, coefOf: coefOf, overrideOf: overrideOf, adjustOf: adjustOf,
  budgetBaseOf: budgetBaseOf, budgetOf: budgetOf, basisOf: basisOf,
  baseUsedOf: baseUsedOf, storeBudgetOf: storeBudgetOf
};
