// 增值服务物资目录 —— 安居乐寓 2026-2027 年公寓服务运营物资采购项目合同
//
// 数据来源：D:\wuzi\合同\安居乐寓2026-2027年公寓服务运营物资采购项目合同.pdf
//   乙方（供应商）：深圳市宝株林云商实业发展有限公司
//   合同编号：AJLY-KG-Z-Q-2026-64（控股）/ AJLY-KF-Z-Q-2026-49（开发）/ AJLY-EK-Z-Q-2026-38（二开）
//   合同暂定总价：¥1,582,695.00（含 13% 增值税），固定单价、据实结算
//
// 录入口径：
//   1. 合同附件有三份报价清单（控股 / 开发 / 二开），各 30 项，商品与单价完全一致，
//      仅数量按各甲方门店数不同；此处按开发清单录入一套目录，数量由下单时填写。
//   2. 清单数量为预估，最终按实际下单数量结算；合同价含运费、配送到深圳市内 6 个战区 47 家门店。
//   3. 属于创收项目（businessType: 'revenue'）：不占门店预算科目、不参与防拆单累计，
//      但受供应商合同总额封顶，审批只过运营管理部指定审批人。
//   4. 单价为合同含税单价（13%），非门店售价；售卖价格系统不管理。
//   5. 「套装整体打包」是清单里的打包服务费（把对应序号物料打成一个套装），不是独立实物。

const REVENUE_CATEGORY = '增值服务';
const REVENUE_SUPPLIER = '深圳市宝株林云商实业发展有限公司';
const PRICE_TYPE = '合同含税单价（含13%增值税）';

// 下单时需要门店选择的选项。合同只写了「2-3种颜色/花色选择」，没有列具体色号，
// 因此 values 初始留空，由运营管理部在中台「物资管理」里维护色卡；维护后门店从下拉选，
// 未维护时门店手填。同一商品可选多种颜色，结算时拆成多行。
// 颜色 / 花色为选填：门店不选就按默认值「随机」下单，由供应商按合同随机发货；
// 尺码是必选项：下拉直接列出合同提供的多款尺码，门店必须选定一款才能下单。
const OPT_COLOR = { key: 'color', label: '颜色', required: false, defaultValue: '随机', values: [], hint: '不选默认随机颜色（合同约定 2-3 种颜色可选）' };
const OPT_PATTERN = { key: 'pattern', label: '花色', required: false, defaultValue: '随机', values: [], hint: '不选默认随机花色（合同约定 2-3 个花色）' };
const OPT_SIZE = { key: 'size', label: '尺码', required: true, values: ['37码', '38码', '39码', '40码', '41码', '42码'], hint: '请选择合同尺码（37-42码）' };

const REVENUE_GOODS = [
  // ---------- 床笠 ----------
  { id:'RV-001', name:'纯色床笠', spec:'床垫尺寸：1500*2000+150mm（2-3种颜色选择）', unit:'套', price:21, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：聚酯纤维100%（纯色）；无甲醛、可分解致癌芳香胺染料；弹性佳，耐水洗不掉色。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'床笠', optionGroups:[OPT_COLOR] },

  // ---------- 生活用品组合（清单序号 2-14，打包为序号 15） ----------
  { id:'RV-002', name:'扫把簸箕套装', spec:'簸箕：长26、高23、高74(cm)；扫把：长27、高84.5(cm)', unit:'套', price:9.9, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：簸箕全新原料、加厚耐摔；扫把刷头为加密加厚PET丝、柔软不伤地板、适配多种地板。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-003', name:'衣架', spec:'10个/套', unit:'套', price:5.3, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：实芯整根素材、成型工艺、整体外径6.0mm、前后加粗处理设计、链条光滑不藏污、整体外观光滑、端头无毛刺无刮痕。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-004', name:'免手洗拖把神器', spec:'拖把高度：100-120cm可伸缩、擦头尺寸：28cm', unit:'把', price:13.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：手柄为不锈钢伸缩管、伸缩前端、锁止牢固；塑料部件为全新料、抗老化耐腐蚀；胶棉头为PVA高分子材料，吸水性强、去污能力强。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-005', name:'男/女拖鞋', spec:'37-42码可选', unit:'双', price:7.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：EVA材质；无异味、无有害塑化剂；鞋底带防滑纹路、耐磨不易断；鞋身柔软回弹、不易脚汗。标准：GB 25038-2024《鞋类通用安全要求》。包装：简装', installation:'', serviceGroup:'生活用品组合', optionGroups:[OPT_SIZE] },
  { id:'RV-006', name:'毛巾', spec:'35×75cm', unit:'条', price:3.2, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：100%棉、棉纤维细腻、柔软亲肤、吸水性强、水洗不易掉毛；不易掉色、边缘缝制牢固。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-007', name:'垃圾桶', spec:'12L以上', unit:'个', price:8.8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：全新原料；桶身光滑无毛刺、抗冲击耐摔；边缘加厚设计、底部稳定性强。标准：GB/T 28797-2012《室内塑料垃圾桶》。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-008', name:'垃圾袋', spec:'100个/组（2-3种颜色选择）', unit:'组', price:8.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：全新HDPE高密度聚乙烯原生材质，无异味；全新料设计、撕扯方便；不易破、不漏、承重强。标准：GB/T 24454-2009《塑料垃圾袋》。包装：简装', installation:'', serviceGroup:'生活用品组合', optionGroups:[OPT_COLOR] },
  { id:'RV-009', name:'晾衣杆', spec:'长118cm', unit:'根', price:7.8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：杆身不锈钢材质、可伸缩；交叉杆新型杆成型一体成型；防水防潮不生锈、承重强、不易变形；整体顺滑度高强度、耐用。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-010', name:'马桶刷', spec:'长39cm，宽1cm，高10cm', unit:'把', price:2.8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：刷柄全新塑料、采用S型弧度设计；刷头为加密加厚PET丝、软硬适中、贴合马桶曲面、易清洁、不易变形；整体刷柄高强度、清洁更彻底。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-011', name:'漱口杯', spec:'400-500ml', unit:'个', price:2.2, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：食品级PP耐高温塑料；无异味、无双酚A、无有害析出；杯身光滑、杯口圆滑、加厚抗摔易清洁。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-012', name:'软毛牙刷', spec:'长度约19cm', unit:'支', price:3.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：选用舒适、黑色刷毛含碳、含0.01mm纤细刷毛、刷柄为食品级PP材质、防滑设计；刷头为软毛无异味、刷毛细密圆滑处理、不损伤牙龈。标准：GB 39669-2020《牙刷及口腔器具安全通用技术要求》。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-013', name:'抹布', spec:'尺寸30*35cm', unit:'条', price:2.8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：高密度细纤维面料、吸油可洗、吸水吸油、易清洗不掉絮、吸续工艺、不易起球、整体细密、不易变型、保持吸水。标准：GB 18401-2010《国家纺织产品基本安全技术规范》C类。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-014', name:'洗衣液', spec:'1kg', unit:'瓶', price:14.8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：不含磷、荧光增白剂、低泡易漂洗、温和不伤手、不刺激异味。包装：简装', installation:'', serviceGroup:'生活用品组合' },
  { id:'RV-015', name:'套装整体打包（生活用品组合）', spec:'普适打包版，可装下7套装（清单序号2-14规格组成）所有物料', unit:'套', price:8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'打包服务费，非独立实物：把清单序号2-14的生活用品打成一个套装。包装：简装', installation:'', serviceGroup:'生活用品组合' },

  // ---------- 舒适睡眠双人套装（夏季，清单序号 16-18，打包为序号 19） ----------
  { id:'RV-016', name:'3斤装煲', spec:'2*2.3m', unit:'床', price:48, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为高密聚酯纤维；内填充为抗菌聚酯纤维，填充克1500g（3斤）；美观均匀、不跑绵不成团；可机洗。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（夏季）' },
  { id:'RV-017', name:'四件套（舒适睡眠·夏季）', spec:'1.5m床垫盖、被套2*2.3m（提供2-3个花色选择）', unit:'套', price:64, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：水洗棉面料、吸水及光泽、触感柔软亲肤、不易起球、不易变形；被套有链顺滑、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（夏季）', optionGroups:[OPT_PATTERN] },
  { id:'RV-018', name:'枕头（舒适睡眠·夏季）', spec:'1个，规格：48*74cm', unit:'个', price:17.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为100%聚酯纤维；填充为大豆纤维、蓬松回弹性好、久用不塌陷；绗缝定位、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（夏季）' },
  { id:'RV-019', name:'套装整体打包（舒适睡眠·夏季）', spec:'普适打包版，可装下7套装（清单序号16-18规格组成）所有物料', unit:'套', price:9, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'打包服务费，非独立实物：把清单序号16-18的夏季床品打成一个套装。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（夏季）' },

  // ---------- 舒适睡眠双人套装（秋季，清单序号 20-22，打包为序号 23） ----------
  { id:'RV-020', name:'6斤装煲', spec:'2*2.3m', unit:'床', price:60, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为高密聚酯纤维面料；填充为仿丝棉+大豆纤维混合，填充克3000g（6斤）、蓬松柔软、保养弹性中等；不移形稳定性、不跑棉。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（秋季）' },
  { id:'RV-021', name:'四件套（舒适睡眠·秋季）', spec:'1.5m床垫盖、被套2*2.3m（提供2-3个花色选择）', unit:'套', price:64, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：水洗棉面料、吸水及光泽、触感柔软亲肤、不易起球、不易变形；被套有链顺滑、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（秋季）', optionGroups:[OPT_PATTERN] },
  { id:'RV-022', name:'枕头（舒适睡眠·秋季）', spec:'1个，规格：48*74cm', unit:'个', price:17.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为100%聚酯纤维；填充为大豆纤维、蓬松回弹性好、久用不塌陷；绗缝定位、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（秋季）' },
  { id:'RV-023', name:'套装整体打包（舒适睡眠·秋季）', spec:'普适打包版，可装下7套装（清单序号20-22规格组成）所有物料', unit:'套', price:8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'打包服务费，非独立实物：把清单序号20-22的秋季床品打成一个套装。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（秋季）' },

  // ---------- 舒适睡眠双人套装（冬季，清单序号 24-26，打包为序号 27） ----------
  { id:'RV-024', name:'8斤装煲', spec:'2*2.3m', unit:'床', price:65, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为高密聚酯纤维面料；填充为仿丝棉+大豆纤维混合，填充克4000g（8斤）、蓬松柔软、保养弹性中等；不移形稳定性、不跑棉。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（冬季）' },
  { id:'RV-025', name:'四件套（舒适睡眠·冬季）', spec:'1.5m床垫盖、被套2*2.3m（提供2-3个花色选择）', unit:'套', price:64, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：水洗棉面料、吸水及光泽、触感柔软亲肤、不易起球、不易变形；被套有链顺滑、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（冬季）', optionGroups:[OPT_PATTERN] },
  { id:'RV-026', name:'枕头（舒适睡眠·冬季）', spec:'1个，规格：48*74cm', unit:'个', price:17.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为100%聚酯纤维；填充为大豆纤维、蓬松回弹性好、久用不塌陷；绗缝定位、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（冬季）' },
  { id:'RV-027', name:'套装整体打包（舒适睡眠·冬季）', spec:'普适打包版，可装下7套装（清单序号24-26规格组成）所有物料', unit:'套', price:8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'打包服务费，非独立实物：把清单序号24-26的冬季床品打成一个套装。包装：简装', installation:'', serviceGroup:'舒适睡眠双人套装（冬季）' },

  // ---------- 深梦扬帆套装（清单序号 28-29，打包为序号 30） ----------
  { id:'RV-028', name:'夏凉被（深梦扬帆）', spec:'1.5*2m', unit:'床', price:45, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为冰感聚酯纤维；内填充为抗菌聚酯纤维，填充克1000g（2斤）；美观均匀、不跑绵不成团；可机洗。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'深梦扬帆套装' },
  { id:'RV-029', name:'枕头（深梦扬帆）', spec:'1个，规格：48*74cm', unit:'个', price:17.5, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'材质：面料为100%聚酯纤维；填充为大豆纤维、蓬松回弹性好、久用不塌陷；绗缝定位、绗正不跑位。标准：GB 18401-2010《国家纺织产品基本安全技术规范》B类。包装：简装', installation:'', serviceGroup:'深梦扬帆套装' },
  { id:'RV-030', name:'套装整体打包（深梦扬帆）', spec:'普适打包版，可装下7套装（清单序号28-29规格组成）所有物料', unit:'套', price:8, supplier:REVENUE_SUPPLIER, category:REVENUE_CATEGORY, businessType:'revenue', demoOnly:false, priceType:PRICE_TYPE, note:'打包服务费，非独立实物：把清单序号28-29的深梦扬帆床品打成一个套装。包装：简装', installation:'', serviceGroup:'深梦扬帆套装' }
];

module.exports = { REVENUE_GOODS, REVENUE_CATEGORY, REVENUE_SUPPLIER };
