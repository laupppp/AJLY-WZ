// 可由运营管理部在「中台操作台」维护的规则默认值（纯数据，H5 与小程序共用）
// 实际生效值存放在 state.approvalConfig / state.contracts，缺省时回落到这里。

// 门店审批规则：审批链固定为「战区负责人 → 按物料合同类型的中台审批人」，与订单金额无关。
// 下列金额档位仅用于预算核算与防拆单定档（含档位展示），不参与审批分流。
const APPROVAL_DEFAULT = {
  autoMax: 500,          // 预算核算小额档位（元）
  regionMax: 2000,       // 预算核算大额档位（元）
  splitGuard: true,      // 防拆单：按「近 N 天同门店同科目累计金额」定档
  splitDays: 3,          // 防拆单统计窗口（天）
  supplierEmailMode: false, // 邮件协同模式（免供应商登录）：门店可直接验收已发单订单，对账单可邮件确认后直接锁定
  supplierMailDigest: false, // 每日定时汇总发单邮件（替代逐单发信）
  supplierMailDigestHour: 16 // 每日汇总发送时间（0-23 点，默认 16 点）
};

const APPROVAL_LIMITS = {
  autoMax: [0, 100000],
  regionMax: [1, 1000000],
  splitDays: [1, 31]
};

// 职能部门采购不设预算，但按供应商合同总额封顶（含运营管理部自采）
// 演示数据：真实合同编号 / 金额请在中台操作台维护
const CONTRACTS_DEFAULT = [
  {
    id: 'HT-2026-001',
    supplier: '运营物资供应商（演示）',
    name: '2026 年度运营物资采购合同（客户维护费 / 社区文化活动费）',
    total: 300000,
    start: '2026-01-01',
    end: '2026-12-31',
    note: ''
  },
  {
    id: 'HT-2026-002',
    supplier: '广告印刷供应商（待确认）',
    name: '2026 年度印刷品物料采购合同（营销预算）',
    total: 150000,
    start: '2026-01-01',
    end: '2026-12-31',
    note: ''
  },
  { id:'HT-DEMO-ACTIVITY', supplier:'社区活动策划服务商（待确认）', name:'社区活动采购演示额度（尚未签约）', total:9999999, start:'2026-01-01', end:'2027-12-31', note:'纯演示额度，非真实合同或中标价格；正式使用前必须替换为采购结果。' },
  // 增值服务（创收）合同 —— 真实合同，非演示额度
  // 合同原件：D:\wuzi\合同\安居乐寓2026-2027年公寓服务运营物资采购项目合同.pdf
  // 三个甲方三个编号（控股 KG / 开发 KF / 二开 EK），同一供应商、同一份清单，单价一致
  // 合同暂定总价 ¥1,582,695.00（含 13% 增值税），固定单价、据实结算，清单数量仅为预估
  {
    id: 'HT-2026-2027-BZL',
    supplier: '深圳市宝株林云商实业发展有限公司',
    name: '安居乐寓2026-2027年公寓服务运营物资采购项目合同',
    total: 1582695,
    start: '2026-11-01',
    end: '2027-10-31',
    note: '编号AJLY-KG/KF/EK-Z-Q-2026-64/49/38；含13%税；固定单价据实结算，清单数量为预估；供货深圳市内6战区47家门店；起止月份原件留空待确认',
    contact: '谢文涛',
    contactEmail: ''
  }
];

// 增值服务审批：只过运营管理部，且必须由指定审批人处理
const REVENUE_APPROVAL_DEFAULT = {
  approver: 'XieWenTao'
};

// 门店下单：战区负责人审核通过后，按物料合同类型指定中台审批人。
// 客诉维护物资预算内由战区审核即发货、无需中台；超预算由指定中台账号（默认刘鹏）核定。
// 账号 ID 与 users.json / grants.json 保持一致，可在中台操作台「审批规则配置」里维护。
const CONTRACT_APPROVAL_DEFAULT = {
  print: 'LiuPeng',      // 印刷品物料（印刷品物料合同）→ 运营管理部刘鹏
  community: 'LiHua',    // 社群活动物资 → 李华
  customer: 'LiuPeng'    // 客诉维护物资超预算核定 → 刘鹏（暂定，可在此调整）
};

module.exports = { APPROVAL_DEFAULT, APPROVAL_LIMITS, CONTRACTS_DEFAULT, REVENUE_APPROVAL_DEFAULT, CONTRACT_APPROVAL_DEFAULT };
