/* 采购说明：流程口径、审批链、预算规则、邮件通知与台账导出 */
(function (Views) {
  const STEPS = [
    { n: 1, title: '门店 / 部门下单', desc: '选物资、确认收货信息（自动带出上次联系信息）；一张订单只能包含同一类物料（印刷品 / 社群活动 / 客诉 / 增值服务），切换类型时可一键清空切换；超门店科目额度且在机动池上限内需写超预算说明，部门采购受供应商合同总额上限管控。' },
    { n: 2, title: '战区负责人审核', desc: '所有门店下单（含增值服务）一律先经本战区负责人审核必要性与合规性；客诉维护物资预算内单在这一步审核通过即直接发货。' },
    { n: 3, title: '中台按物料类型审批', desc: '印刷品物料由刘鹏审批、社群活动物资由李华审批、增值服务由谢文涛审批；客诉维护物资仅超预算时转指定中台（默认刘鹏）核定追加额度，预算内无需中台。审批人可在中台操作台维护。' },
    { n: 4, title: '邮件汇总通知供应商', desc: '审批通过后，系统在每日设定时间（默认 16:00）自动汇总尚未发过邮件的订单，按供应商统一发送下单汇总邮件 + CSV 明细附件（印刷品附源文件），电脑重启后自动补发不漏单；邮件发出后门店不可自行撤销。发往该合同供应商的邮件会抄送合同对接人（在中台操作台合同里维护，如增值服务对接人谢文涛），便于对接人在自己邮箱核实订单是否已发出；发件账号仍为系统公共邮箱。' },
    { n: 5, title: '中台按合同导出台账统一结算', desc: '中台可在「统计看板 → 合同与预算」按月份一键导出对应框架合同的货品下单明细 CSV，直接用于月结与财务核对。' }
  ];
  const APPROVAL_PATHS = [
    { range: '印刷品物料', path: '战区负责人 → 刘鹏 → 供应商', note: '印刷品物料合同；定制画面源文件随邮件附上' },
    { range: '社群活动物资', path: '战区负责人 → 李华 → 供应商', note: '社区文化活动费项' },
    { range: '客诉维护物资', path: '战区负责人 → 供应商（超预算加指定中台核定）', note: '客户维护费项，预算内战区审核即发货；超预算由指定中台（默认刘鹏）核定追加额度' },
    { range: '增值服务', path: '战区负责人 → 谢文涛 → 供应商', note: '门店采购后自行售卖创收，不占用门店预算' },
    { range: '部门采购', path: '运营管理部统一确认（中台自采直发）', note: '不设部门预算，但受供应商合同总额上限控制' }
  ];
  const BUDGETS = [
    { name: '社区文化活动费', scope: '运营物资合同 · 社群活动物资', sample: '社区活动、茶歇互动、氛围布置（2.5元/套/月）' },
    { name: '客户维护费', scope: '运营物资合同 · 客诉维护物资', sample: '客户维护礼品、日常耗材、维修安全（1元/套/月）' },
    { name: '营销预算', scope: '印刷品物料合同 · 印刷品物料', sample: '海报、折页、展架、定制印刷' }
  ];
  const ROLES = [
    { name: '门店店长', duty: '下单、再次下单、未发邮件前撤销、查看本店订单与预算', limit: '仅本门店' },
    { name: '运营官', duty: '除本人门店下单外，可切换查看所在战区全部门店订单', limit: '仅本战区查看' },
    { name: '战区负责人', duty: '所有门店单的第一道审核、战区看板', limit: '仅本战区' },
    { name: '运营管理部（普通中台）', duty: '按物料类型审批、部门确认、查看本人提交及经手审批订单', limit: '本人相关订单' },
    { name: '系统管理员（刘鹏）', duty: '中台操作台（物资/合同/审批人/邮件规则）、全公司订单查看与全量台账导出', limit: '全公司' },
    { name: '职能部门', duty: '部门采购下单（受合同上限控制）', limit: '仅本部门' }
  ];
  const SLAS = [
    { name: '审批处理', hours: '24 小时', note: '战区审核 / 中台按物料类型审批' },
    { name: '每日邮件汇总', hours: '16:00', note: '自动汇总前序未发单订单发给供应商' }
  ];

  Views.guide = function (root) {
    root.innerHTML =
      '<div class="guide-hero">' +
        '<div class="gh-title">物资采购流程说明</div>' +
        '<div class="gh-sub">从下单到发单汇总一共 5 步，所有门店单先过战区；客诉物资预算内战区审核即发货，其余按物料合同类型交中台审批。</div>' +
      '</div>' +

      '<div class="card card-pad">' +
        '<div class="section-title mb8">全流程</div>' +
        '<div class="small muted" style="margin:-4px 0 12px">按顺序推进，任一步驳回即结束</div>' +
        STEPS.map(function (s) {
          return '<div class="gstep"><span class="gn">' + s.n + '</span>' +
            '<span class="gcol"><span class="gt">' + UI.esc(s.title) + '</span>' +
            '<span class="gd">' + UI.esc(s.desc) + '</span></span></div>';
        }).join('') +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">审批链（按物料合同类型）</div>' +
        '<div class="small muted" style="margin:-4px 0 12px">审批只看物料合同类型，金额档位仅用于预算核算；一张订单只能包含同一类物料</div>' +
        APPROVAL_PATHS.map(function (t) {
          return '<div class="grow-row"><span class="gr">' + UI.esc(t.range) + '</span>' +
            '<span class="gcol"><span class="gt">' + UI.esc(t.path) + '</span>' +
            '<span class="gd">' + UI.esc(t.note) + '</span></span></div>';
        }).join('') +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">费用预算</div>' +
        '<div class="small muted" style="margin:-4px 0 12px">额度 = 管理房间数 × 科目系数</div>' +
        '<div class="gformula"><b>每店额度 = 房间数 × 系数</b>' +
          '<span>示例：1000 间房 × 10 元/间 = 每个科目 ¥10,000</span></div>' +
        BUDGETS.map(function (b) {
          return '<div class="grow-row"><span class="gcol"><span class="gt">' + UI.esc(b.name) + '</span>' +
            '<span class="gd">' + UI.esc(b.scope) + '</span></span>' +
            '<span class="gs">' + UI.esc(b.sample) + '</span></div>';
        }).join('') +
        '<div class="note-box mt12">订单按商品大类自动归科目；额度不足需在中台审批节点一并核定后才能继续。增值服务为创收采购，不占门店预算。</div>' +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">供应商邮件与合同台账</div>' +
        '<div class="small muted" style="margin:-4px 0 10px">免供应商登录 · 统一导出结算</div>' +
        '<p class="gp"><b>每日定时汇总发信</b>：开启汇总模式后，系统每天 16:00 自动将尚未发过邮件的订单按供应商合并为一封邮件 + CSV 明细附件发出；电脑休眠/重启后会自动补发，绝不漏单或重复。发往该合同供应商的邮件会抄送合同对接人邮箱并在正文署名，便于对接人核实订单是否已发出；对接人邮箱由系统管理员在「中台操作台 → 供应商合同上限」里维护。</p>' +
        '<p class="gp"><b>发信后防误撤</b>：订单一旦通过邮件发给供应商，门店不可自行撤销；如需取消须由系统管理员或原审批人执行「关闭订单」，系统会自动发送取消通知邮件。</p>' +
        '<p class="gp"><b>按合同导出明细</b>：中台可在「统计看板 → 合同与预算」按月份一键导出对应合同的货品下单明细 CSV，用于统一结算。</p>' +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">角色权限</div>' +
        '<div class="small muted" style="margin:-4px 0 12px">按最小必要授权</div>' +
        ROLES.map(function (r) {
          return '<div class="grow-row"><span class="gcol"><span class="gt">' + UI.esc(r.name) + '</span>' +
            '<span class="gd">' + UI.esc(r.duty) + '</span></span>' +
            '<span class="gs">' + UI.esc(r.limit) + '</span></div>';
        }).join('') +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">时效要求</div>' +
        '<div class="small muted" style="margin:-4px 0 12px">超时会进入预警</div>' +
        SLAS.map(function (s) {
          return '<div class="grow-row"><span class="gcol"><span class="gt">' + UI.esc(s.name) + '</span>' +
            '<span class="gd">' + UI.esc(s.note) + '</span></span>' +
            '<span class="gs"><b>' + UI.esc(s.hours) + '</b></span></div>';
        }).join('') +
      '</div>' +

      '<div class="foot-note">安居乐寓物资采购管理系统</div>';
  };
})(window.Views);
