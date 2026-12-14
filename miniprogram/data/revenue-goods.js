// 增值服务物资目录 —— 安居乐寓 2026-2027 年公寓服务运营物资采购项目合同
//
// 数据来源：
//   D:\wuzi\合同\安居乐寓2026-2027年公寓服务运营物资采购项目合同.pdf
//   D:\...\日用品套装明细.xlsx（2026-12-14 提供的套装分类表）
//   乙方（供应商）：深圳市宝株林云商实业发展有限公司
//   合同编号：AJLY-KG-Z-Q-2026-64（控股）/ AJLY-KF-Z-Q-2026-49（开发）/ AJLY-EK-Z-Q-2026-38（二开）
//   合同暂定总价：¥1,582,695.00（含 13% 增值税），固定单价、据实结算
//
// 录入口径（2026-12-14 按《日用品套装明细》调整）：
//   1. 增值服务物资一律按【套装】售卖，共 8 个套装；不再拆成单品上架，
//      门店不能单独下单某个物资。套装所含物资只在规格/备注里展示说明。
//   2. 单价为套装采购含税单价（元/套，含 13% 增值税），已包含清单内各物资
//      及打包服务费；数量为门店实际下单套数。
//   3. 属于创收项目（businessType: 'revenue'）：不占门店预算科目、不参与防拆单累计，
//      但受供应商合同总额封顶，审批先过战区负责人、再由运营管理部指定审批人终审。
//   4. 单价为合同采购价，非门店售价；售卖价格系统不管理。
//   5. 表格「可选颜色/规格说明」列映射为下单选项：颜色/花色选填、不选默认随机；
//      拖鞋规格（尺码 + 男女款 + 颜色）按明细表绑定为一个必选项，随套装一起提交。

const REVENUE_CATEGORY = '增值服务';
const REVENUE_SUPPLIER = '深圳市宝株林云商实业发展有限公司';
const PRICE_TYPE = '合同含税套装单价（含13%增值税）';

// 颜色 / 花色：选填，留空按「随机」处理；维护色卡后只能从色卡里选（「随机」除外）。
const OPT_BED_COLOR = { key: 'color', label: '颜色', required: false, defaultValue: '随机', values: ['棕色', '米白色', '浅灰色'], hint: '棕色 / 米白色 / 浅灰色，不选默认随机' };
const OPT_QUILT_COLOR = { key: 'color', label: '四件套颜色', required: false, defaultValue: '随机', values: ['米白色', '浅灰色', '浅蓝色'], hint: '米白色 / 浅灰色 / 浅蓝色，不选默认随机' };
const OPT_SUMMER_QUILT_COLOR = { key: 'quiltColor', label: '夏被颜色', required: false, defaultValue: '随机', values: ['米白色', '浅灰色', '浅蓝色'], hint: '米白色 / 浅灰色 / 浅蓝色，不选默认随机' };

// 拖鞋：按明细表「37-40码浅绿色女 / 41-44码浅灰色男」，尺码与性别/颜色一一对应。
// 合并为单个必选规格项，避免门店选出「女款44码」这类表格里不存在的组合；不选仍被拦。
const OPT_SLIPPER = {
  key: 'size', label: '拖鞋尺码', required: true,
  values: ['女款37码（浅绿）', '女款38码（浅绿）', '女款39码（浅绿）', '女款40码（浅绿）',
    '男款41码（浅灰）', '男款42码（浅灰）', '男款43码（浅灰）', '男款44码（浅灰）'],
  hint: '女款浅绿 37-40 码 / 男款浅灰 41-44 码，必选'
};

const REVENUE_GOODS = [
  {
    id: 'RV-001', name: '纯色床笠', serviceGroup: '床笠',
    spec: '1500*2000+150mm 床垫适用；颜色：棕色 / 米白色 / 浅灰色',
    unit: '套', price: 21,
    note: '套装内容：纯色床笠*1。材质聚酯纤维100%，无甲醛、可分解致癌芳香胺；弹性好、耐水洗不掉色。GB 18401-2010 B类。整体打包。',
    optionGroups: [OPT_BED_COLOR]
  },
  {
    id: 'RV-002', name: '生活用品组合（升级版）', serviceGroup: '生活用品组合（升级版）',
    spec: '整套打包：扫把簸箕套装、衣架、免手洗拖把、拖鞋、毛巾、垃圾桶、垃圾袋、晾衣杆、马桶刷、漱口杯、软毛牙刷、抹布*2、洗衣液1kg',
    unit: '套', price: 101.4,
    note: '套装内容不拆零售卖；拖鞋按表格选女款浅绿 37-40 码或男款浅灰 41-44 码，其余物资随套装整体打包、颜色随机发。',
    optionGroups: [OPT_SLIPPER]
  },
  {
    id: 'RV-003', name: '入住省心组合', serviceGroup: '入住省心组合',
    spec: '整套打包：扫把簸箕套装、衣架、免手洗拖把、拖鞋、垃圾桶、晾衣杆、马桶刷',
    unit: '套', price: 63.6,
    note: '套装内容不拆零售卖；拖鞋按表格选女款浅绿 37-40 码或男款浅灰 41-44 码，其余物资随套装整体打包。',
    optionGroups: [OPT_SLIPPER]
  },
  {
    id: 'RV-004', name: '居家清洁组合', serviceGroup: '居家清洁组合',
    spec: '整套打包：毛巾、漱口杯、软毛牙刷、抹布*2、垃圾袋、洗衣液1kg',
    unit: '套', price: 45.8,
    note: '套装内容不拆零售卖；全套统一打包，无需选色。'
  },
  {
    id: 'RV-005', name: '舒适睡眠双人套装（夏季）', serviceGroup: '舒适睡眠双人套装（夏季）',
    spec: '整套打包：四件套、3斤夏被、枕头*2；四件套与夏被可选米白色 / 浅灰色 / 浅蓝色',
    unit: '套', price: 138.5,
    note: '套装内容不拆零售卖；四件套与夏被颜色分开选择，不选默认随机；枕头套按套装附赠。',
    optionGroups: [OPT_QUILT_COLOR, OPT_SUMMER_QUILT_COLOR]
  },
  {
    id: 'RV-006', name: '舒适睡眠双人套装（秋季）', serviceGroup: '舒适睡眠双人套装（秋季）',
    spec: '整套打包：四件套、6斤秋被、枕头*2；四件套可选米白色 / 浅灰色 / 浅蓝色',
    unit: '套', price: 149.5,
    note: '套装内容不拆零售卖；四件套颜色不选默认随机。',
    optionGroups: [OPT_QUILT_COLOR]
  },
  {
    id: 'RV-007', name: '舒适睡眠双人套装（冬季）', serviceGroup: '舒适睡眠双人套装（冬季）',
    spec: '整套打包：四件套、8斤冬被、枕头*2；四件套可选米白色 / 浅灰色 / 浅蓝色',
    unit: '套', price: 154.5,
    note: '套装内容不拆零售卖；四件套颜色不选默认随机。',
    optionGroups: [OPT_QUILT_COLOR]
  },
  {
    id: 'RV-008', name: '深梦扬帆套装', serviceGroup: '深梦扬帆套装',
    spec: '整套打包：新疆棉夏凉被、枕头*1、枕头套（赠送）；四件套可选米白色 / 浅灰色 / 浅蓝色',
    unit: '套', price: 70.5,
    note: '套装内容不拆零售卖；四件套颜色不选默认随机，套装整体打包。',
    optionGroups: [OPT_QUILT_COLOR]
  }
].map(function (p) {
  return Object.assign({
    supplier: REVENUE_SUPPLIER,
    category: REVENUE_CATEGORY,
    businessType: 'revenue',
    demoOnly: false,
    priceType: PRICE_TYPE,
    installation: ''
  }, p);
});

module.exports = { REVENUE_GOODS, REVENUE_CATEGORY, REVENUE_SUPPLIER };
