const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const xlsx = require('../server/xlsx');
const notify = require('../server/notify');

/* 从 ZIP 容器中按中央目录取出所有部件（不依赖第三方库） */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054B50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, '存在 EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let n = 0; n < count; n++) {
    assert.equal(buf.readUInt32LE(p), 0x02014B50, '中央目录签名');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    assert.equal(buf.readUInt32LE(localOff), 0x04034B50, '本地文件头签名');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.slice(dataOff, dataOff + compSize);
    out[name] = method === 8 ? zlib.inflateRawSync(comp) : comp;
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const orders = [
  {
    id: 'SQ-1001', createdAt: '2026-12-10T09:00:00.000Z', zone: '第一战区', store: '萃云阁店',
    receiver: '张店长', phone: '13800138000', address: '深圳市南山区',
    items: [{ id: 'OP-001', supplier: 'S', name: '抽纸', category: '日用品', spec: '200抽', unit: '箱', qty: 2, price: 125 }]
  },
  {
    id: 'SQ-1002', createdAt: '2026-12-11T09:00:00.000Z', zone: '第二战区', store: '福海和平店',
    receiver: '李店长', phone: '13900139000', address: '深圳市福田区',
    items: [{ id: 'OP-002', supplier: 'S', name: '保温杯', category: '增值服务物资', spec: '500mL', unit: '个', qty: 1, price: 35 }]
  }
];

test('1. xlsx 是合法 ZIP，包含全部 OOXML 部件', () => {
  const buf = notify.buildDigestXlsx('S', orders);
  const parts = unzip(buf);
  ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels',
    'xl/styles.xml', 'xl/worksheets/sheet1.xml'].forEach(function (k) {
      assert.ok(parts[k], '缺少部件 ' + k);
      assert.ok(parts[k].toString('utf8').startsWith('<?xml'), k + ' 应为 XML');
    });
  assert.ok(parts['xl/workbook.xml'].toString('utf8').includes('门店下单表'));
});

test('2. 订单号在序号之后，末尾两列为供应商回填列（共 17 列）', () => {
  const sheet = unzip(notify.buildDigestXlsx('S', orders))['xl/worksheets/sheet1.xml'].toString('utf8');
  const heads = ['序号', '订单号', '下单日期（必填）', '战区（必填）', '门店名称（必填）', '物资类型（必填）', '物资名称（必填）',
    '尺码和颜色备注项（根据G列提示）', '采购单价（自动计算）', '采购数量（必填）', '总计（自动计算）',
    '收货地址（必填）', '收货人（必填）', '联系电话（必填）', '备注', '配送方式', '快递单号'];
  heads.forEach(function (h) { assert.ok(sheet.includes(h), '缺表头 ' + h); });
  assert.ok(/<c r="A1"[^>]*t="inlineStr"><is><t[^>]*>序号</.test(sheet), '序号在 A 列');
  assert.ok(/<c r="B1"[^>]*t="inlineStr"><is><t[^>]*>订单号</.test(sheet), '订单号在 B 列（序号之后）');
  assert.ok(/<c r="C1"[^>]*t="inlineStr"><is><t[^>]*>下单日期/.test(sheet), '下单日期顺延到 C 列');
  assert.ok(/<c r="P1"[^>]*t="inlineStr"><is><t[^>]*>配送方式</.test(sheet), '配送方式在 P 列');
  assert.ok(/<c r="Q1"[^>]*t="inlineStr"><is><t[^>]*>快递单号</.test(sheet), '快递单号在 Q 列');
  assert.equal((sheet.match(/<col /g) || []).length, 17, '17 列列宽');
  assert.ok(sheet.includes('dimension ref="A1:Q4"'), '数据区域扩展到 Q 列');
  assert.ok(sheet.includes('spans="1:17"'), '行跨度覆盖 17 列');
  assert.ok(sheet.includes('state="frozen"'), '冻结首行');
  // 黄=必填(样式1)、蓝=提示/回填(样式2)、白=其余(样式3)
  ['C1', 'D1', 'E1', 'F1', 'G1', 'J1', 'L1', 'M1', 'N1'].forEach(function (r) {
    assert.ok(new RegExp('<c r="' + r + '" s="1"').test(sheet), r + ' 应为黄色表头');
  });
  ['H1', 'P1', 'Q1'].forEach(function (r) {
    assert.ok(new RegExp('<c r="' + r + '" s="2"').test(sheet), r + ' 应为蓝色提示表头');
  });
  ['A1', 'B1', 'I1', 'K1', 'O1'].forEach(function (r) {
    assert.ok(new RegExp('<c r="' + r + '" s="3"').test(sheet), r + ' 应为白底表头');
  });
});

test('3. 明细数据与合计行、数字格式正确', () => {
  const parts = unzip(notify.buildDigestXlsx('S', orders));
  const sheet = parts['xl/worksheets/sheet1.xml'].toString('utf8');
  const styles = parts['xl/styles.xml'].toString('utf8');
  assert.ok(sheet.includes('第一战区') && sheet.includes('第二战区'));
  assert.ok(sheet.includes('抽纸') && sheet.includes('保温杯') && sheet.includes('日用品'));
  assert.ok(sheet.includes('合计') && sheet.includes('共 2 项明细'), '存在合计行');
  assert.ok(/<c r="B2" s="4" t="inlineStr"><is><t[^>]*>SQ-1001<\/t><\/is><\/c>/.test(sheet), 'B2 为订单号 SQ-1001');
  assert.ok(/<c r="B3" s="4" t="inlineStr"><is><t[^>]*>SQ-1002<\/t><\/is><\/c>/.test(sheet), 'B3 为订单号 SQ-1002');
  // P/Q 为供应商回填列，发出时留空但要有边框样式
  assert.ok(/<c r="P2" s="4"\/>/.test(sheet) && /<c r="Q2" s="4"\/>/.test(sheet), '回填列留空待供应商填写');
  // J 列数量为整数格式(numFmtId=1, 样式8)，I/K 金额两位小数(numFmtId=4, 样式5)
  assert.ok(/<c r="J2" s="8"><v>2<\/v><\/c>/.test(sheet), '数量写为整数');
  assert.ok(/<c r="I2" s="5"><v>125<\/v><\/c>/.test(sheet), '单价两位小数');
  assert.ok(/<c r="K2" s="5"><v>250<\/v><\/c>/.test(sheet), '总计两位小数');
  assert.ok(/<c r="J4" s="9"><v>3<\/v><\/c>/.test(sheet), '合计数量');
  assert.ok(/<c r="K4" s="7"><v>285<\/v><\/c>/.test(sheet), '合计金额');
  assert.ok(styles.includes('#,##0.00') || styles.includes('numFmtId="4"'), '金额数字格式');
  assert.ok(styles.includes('等线'), '等线字体');
});

test('4. 空订单时仍能生成合法工作簿', () => {
  const buf = notify.buildDigestXlsx('S', []);
  const sheet = unzip(buf)['xl/worksheets/sheet1.xml'].toString('utf8');
  assert.ok(sheet.includes('序号'));
  assert.ok(!sheet.includes('合计'), '无明细时无合计行');
});

test('5. zip / crc32 基础能力', () => {
  assert.equal(xlsx.crc32(Buffer.from('123456789')), 0xCBF43926);
  assert.equal(xlsx.colName(1), 'A');
  assert.equal(xlsx.colName(14), 'N');
  assert.equal(xlsx.colName(27), 'AA');
  assert.equal(xlsx.esc('<a & "b">'), '&lt;a &amp; &quot;b&quot;&gt;');
  assert.equal(xlsx.COL_WIDTHS.length, 17);
  assert.equal(xlsx.colName(17), 'Q');
});
