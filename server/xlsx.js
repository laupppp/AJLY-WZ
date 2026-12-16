/* 轻量 XLSX 生成：仅用 Node 内置模块（zlib / Buffer），不引入第三方依赖。
 * 用于把「门店下单表」标准模板样式（配色 / 边框 / 列宽 / 数字格式 / 冻结首行）套到汇总明细上，
 * 输出可被 Excel / WPS 直接打开的 .xlsx 附件。
 *
 * XLSX = ZIP 容器 + OOXML 部件。这里手写 ZIP 的本地文件头、中央目录与 EOCD，
 * 内容用 deflateRawSync 压缩；字符串一律 inlineStr，避免 sharedStrings 索引管理。
 */
const zlib = require('node:zlib');

/* ---------------- CRC32 ---------------- */
const CRC_TABLE = (function () {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ---------------- ZIP 打包 ---------------- */
function dosTime(d) {
  return ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
}
function dosDate(d) {
  return (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
}
function zip(files) {
  const now = new Date();
  const time = dosTime(now), date = dosDate(now);
  const locals = [], centrals = [];
  let offset = 0;
  files.forEach(function (f) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, 'utf8');
    const comp = zlib.deflateRawSync(raw, { level: 6 });
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034B50, 0);
    lh.writeUInt16LE(20, 4);        // version needed
    lh.writeUInt16LE(0x0800, 6);    // UTF-8 filename flag
    lh.writeUInt16LE(8, 8);         // deflate
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);        // extra len
    locals.push(lh, name, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014B50, 0);
    ch.writeUInt16LE(20, 4);        // version made by
    ch.writeUInt16LE(20, 6);        // version needed
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);        // extra
    ch.writeUInt16LE(0, 32);        // comment
    ch.writeUInt16LE(0, 34);        // disk start
    ch.writeUInt16LE(0, 36);        // internal attr
    ch.writeUInt32LE(0, 38);        // external attr
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + comp.length;
  });
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), cd, eocd]);
}

/* ---------------- XML 工具 ---------------- */
function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    // 去掉 XML 1.0 不允许的控制字符
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}
function colName(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/* 模板样式定义：
 * fonts   0=等线11 常规, 1=等线11 加粗
 * fills   2=浅黄 FFFFE699（必填列）, 3=浅蓝 FFB4C7E7（G 列）
 * borders 1=四边细黑框
 * cellXfs 0=默认, 1=表头黄, 2=表头蓝, 3=表头白, 4=文本居中带框,
 *         5=金额 #,##0.00 居中带框, 6=合计行加粗居中带框, 7=合计金额加粗,
 *         8=整数 0 居中带框, 9=合计整数加粗
 */
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function stylesXml() {
  const borderSides = ['left', 'right', 'top', 'bottom'].map(function (side) {
    return '<' + side + ' style="thin"><color rgb="FF000000"/></' + side + '>';
  }).join('');
  const xf = function (numFmtId, fontId, fillId, borderId, wrap) {
    return '<xf numFmtId="' + numFmtId + '" fontId="' + fontId + '" fillId="' + fillId + '" borderId="' + borderId +
      '" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
      '<alignment horizontal="center" vertical="center"' + (wrap ? ' wrapText="1"' : '') + '/></xf>';
  };
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="' + NS + '">' +
      '<fonts count="2">' +
        '<font><sz val="11"/><name val="等线"/><family val="2"/><charset val="134"/></font>' +
        '<font><b/><sz val="11"/><name val="等线"/><family val="2"/><charset val="134"/></font>' +
      '</fonts>' +
      '<fills count="4">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFFFE699"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFB4C7E7"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2">' +
        '<border><left/><right/><top/><bottom/><diagonal/></border>' +
        '<border>' + borderSides + '<diagonal/></border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="10">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        xf(0, 1, 2, 1, true) +  // 1 表头黄
        xf(0, 1, 3, 1, true) +  // 2 表头蓝
        xf(0, 1, 0, 1, true) +  // 3 表头白
        xf(0, 0, 0, 1, false) + // 4 文本居中
        xf(4, 0, 0, 1, false) + // 5 金额 #,##0.00
        xf(0, 1, 0, 1, false) + // 6 合计加粗
        xf(4, 1, 0, 1, false) + // 7 合计金额
        xf(1, 0, 0, 1, false) + // 8 整数 0
        xf(1, 1, 0, 1, false) + // 9 合计整数
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>' +
      '<dxfs count="0"/>' +
    '</styleSheet>';
}

/* 17 列列宽：模板 14 列（取自模板 sheet1.xml 的 <cols>），
 * B 列插入「订单号」追溯列，末尾 P/Q 为供应商回填的「配送方式」「快递单号」。 */
const COL_WIDTHS = [
  3.92307692307692,          // A 序号
  18,                         // B 订单号
  12.5538461538462,          // C 下单日期
  10.6923076923077,          // D 战区
  11.3,                      // E 门店名称
  7.82307692307692,          // F 物资类型
  24.9538461538462,          // G 物资名称
  21.1,                      // H 尺码和颜色备注项
  8.90769230769231,          // I 采购单价
  9.66153846153846,          // J 采购数量
  10.2153846153846,          // K 总计
  37.5153846153846,          // L 收货地址
  7.90769230769231,          // M 收货人
  14.5076923076923,          // N 联系电话
  12.9,                      // O 备注
  14,                        // P 配送方式（供应商回填）
  20                         // Q 快递单号（供应商回填）
];
/* 表头样式：黄=必填、蓝=提示/回填列、白=其余 */
const HEADER_STYLE = [
  3, // A 序号
  3, // B 订单号
  1, // C 下单日期（必填）
  1, // D 战区（必填）
  1, // E 门店名称（必填）
  1, // F 物资类型（必填）
  1, // G 物资名称（必填）
  2, // H 尺码和颜色备注项（模板蓝）
  3, // I 采购单价
  1, // J 采购数量（必填）
  3, // K 总计
  1, // L 收货地址（必填）
  1, // M 收货人（必填）
  1, // N 联系电话（必填）
  3, // O 备注
  2, // P 配送方式（回填提示）
  2  // Q 快递单号（回填提示）
];

function sheetXml(headers, rows, numStyles) {
  const ncols = headers.length;
  const lastCol = colName(ncols);
  const cols = COL_WIDTHS.slice(0, ncols).map(function (w, i) {
    return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
  }).join('');

  const cell = function (ref, value, style, numeric) {
    if (numeric && value !== '' && value !== undefined && value !== null && isFinite(Number(value))) {
      return '<c r="' + ref + '" s="' + style + '"><v>' + Number(value) + '</v></c>';
    }
    if (value === '' || value === undefined || value === null) {
      return '<c r="' + ref + '" s="' + style + '"/>';
    }
    return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + esc(value) + '</t></is></c>';
  };

  const headerRow = '<row r="1" s="1" customFormat="1" ht="28" customHeight="1" spans="1:' + ncols + '">' +
    headers.map(function (h, i) { return cell(colName(i + 1) + '1', h, HEADER_STYLE[i] === undefined ? 3 : HEADER_STYLE[i], false); }).join('') +
    '</row>';

  const bodyRows = rows.map(function (r, ri) {
    const rowNum = ri + 2;
    const isTotal = !!r.__total;
    return '<row r="' + rowNum + '" ht="15.5" customHeight="1" spans="1:' + ncols + '">' +
      r.cells.map(function (v, i) {
        // numStyles[i]: 'money' 两位小数 | 'int' 整数 | 其余为文本
        const kind = (numStyles && numStyles[i]) || '';
        const isNum = kind === 'money' || kind === 'int';
        let style = kind === 'money' ? 5 : (kind === 'int' ? 8 : 4);
        if (isTotal) style = kind === 'money' ? 7 : (kind === 'int' ? 9 : 6);
        return cell(colName(i + 1) + rowNum, v, style, isNum);
      }).join('') +
      '</row>';
  }).join('');

  const lastRow = rows.length + 1;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="' + NS + '" xmlns:r="' + REL_NS + '">' +
      '<sheetPr><outlinePr summaryBelow="0" summaryRight="0"/></sheetPr>' +
      '<dimension ref="A1:' + lastCol + lastRow + '"/>' +
      '<sheetViews><sheetView tabSelected="1" workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
      '</sheetView></sheetViews>' +
      '<sheetFormatPr defaultColWidth="9" defaultRowHeight="14"/>' +
      '<cols>' + cols + '</cols>' +
      '<sheetData>' + headerRow + bodyRows + '</sheetData>' +
      '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/>' +
    '</worksheet>';
}

/* 生成工作簿 Buffer。
 * headers: 表头文字数组（模板 14 列 + 可选附加列）；rows: [{cells:[与 headers 等长的值], __total?:true}]；
 * numStyles: { 列索引(0起): 'money' | 'int' }，money 显示两位小数、int 显示整数，其余列按文本。 */
function buildWorkbook(headers, rows, numStyles) {
  const files = [
    { name: '[Content_Types].xml', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
        '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>' },
    { name: '_rels/.rels', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>' },
    { name: 'xl/workbook.xml', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="' + NS + '" xmlns:r="' + REL_NS + '">' +
        '<bookViews><workbookView/></bookViews>' +
        '<sheets><sheet name="门店下单表" sheetId="1" r:id="rId1"/></sheets>' +
      '</workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>' },
    { name: 'xl/styles.xml', content: stylesXml() },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml(headers, rows, numStyles || {}) },
    { name: 'docProps/core.xml', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
      'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
      'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>安居乐寓增值服务物资采购下单</dc:title><dc:creator>安居乐寓物资采购系统</dc:creator>' +
      '<cp:lastModifiedBy>安居乐寓物资采购系统</cp:lastModifiedBy>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' + new Date().toISOString().slice(0, 19) + 'Z</dcterms:created>' +
      '</cp:coreProperties>' },
    { name: 'docProps/app.xml', content: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
      'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
      '<Application>AJLY Purchase</Application></Properties>' }
  ];
  return zip(files);
}

module.exports = {
  buildWorkbook: buildWorkbook,
  esc: esc,
  colName: colName,
  crc32: crc32,
  zip: zip,
  COL_WIDTHS: COL_WIDTHS,
  HEADER_STYLE: HEADER_STYLE
};
