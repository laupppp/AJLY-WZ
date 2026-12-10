const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const uploads = require('../server/uploads');

function tempData() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-uploads-'));
}

const actor = { id: 'LiuPeng', name: '刘鹏', role: 'central' };

test('格式白名单：允许 ai/psd/pdf/jpg/png，拒绝 exe/zip', () => {
  for (const ext of ['ai', 'psd', 'pdf', 'jpg', 'jpeg', 'png', 'tif', 'tiff']) {
    assert.equal(uploads.safeExt('画面.' + ext), ext);
  }
  assert.equal(uploads.safeExt('木马.exe'), '');
  assert.equal(uploads.safeExt('包.zip'), '');
  assert.equal(uploads.safeExt('无扩展名'), '');
  assert.equal(uploads.safeExt('x.JPG'), 'jpg');
});

test('预览判断：jpg/png/pdf 可在线预览，ai/psd 只能下载', () => {
  assert.equal(uploads.isPreview({ ext: 'pdf' }), true);
  assert.equal(uploads.isPreview({ ext: 'png' }), true);
  assert.equal(uploads.isPreview({ ext: 'ai' }), false);
  assert.equal(uploads.isPreview({ ext: 'psd' }), false);
  assert.equal(uploads.contentTypeOf({ ext: 'ai' }), 'application/octet-stream');
});

test('保存文件：写盘并记录索引，字段脱敏无 hash', () => {
  const DATA = tempData();
  const buf = Buffer.from('fake-ai-content');
  const rec = uploads.save(DATA, actor, { name: '海报源文件.ai', kind: 'source' }, [buf]);
  assert.match(rec.id, /^F-[0-9a-f]{20}$/);
  assert.equal(rec.name, '海报源文件.ai');
  assert.equal(rec.ext, 'ai');
  assert.equal(rec.kind, 'source');
  assert.equal(rec.size, buf.length);
  assert.equal(rec.owner, 'LiuPeng');
  assert.equal(fs.readFileSync(uploads.filePathFor(DATA, rec)).toString(), 'fake-ai-content');
  const idx = uploads.readIndex(DATA);
  assert.equal(idx[rec.id].name, '海报源文件.ai');
  assert.ok(!JSON.stringify(idx).includes('hash'));
});

test('非法格式与空文件被拒绝', () => {
  const DATA = tempData();
  assert.throws(() => uploads.save(DATA, actor, { name: 'x.exe' }, [Buffer.from('a')]), /不支持的文件格式/);
  assert.throws(() => uploads.save(DATA, actor, { name: 'x.png' }, []), /文件为空/);
});

test('文件名清洗：去掉路径与特殊字符', () => {
  const DATA = tempData();
  const rec = uploads.save(DATA, actor, { name: '../../evil\\name?.png', kind: 'preview' }, [Buffer.from('a')]);
  assert.ok(!rec.name.includes('/'));
  assert.ok(!rec.name.includes('\\'));
  assert.ok(!rec.name.includes('?'));
  const file = uploads.filePathFor(DATA, rec);
  assert.ok(file.startsWith(uploads.dirOf(DATA)));
});

test('下载鉴权：上传者本人可下载，无关账号被拒', () => {
  const DATA = tempData();
  const rec = uploads.save(DATA, actor, { name: 'a.jpg', kind: 'preview' }, [Buffer.from('a')]);
  assert.equal(uploads.canRead(rec, actor, []), true);
  const stranger = { id: 'WangXiaoYi', name: '王小意', role: 'store' };
  assert.equal(uploads.canRead(rec, stranger, []), false);
  // 供应商/店长如果能看到引用该文件的订单，也可下载
  const visibleOrders = [{ items: [{ custom: { uploads: [{ uploadId: rec.id }] } }] }];
  assert.equal(uploads.canRead(rec, stranger, visibleOrders), true);
});

test('订单引用识别：只有引用了该 uploadId 的订单才算命中', () => {
  const orders = [
    { items: [{ custom: { uploads: [{ uploadId: 'F-aaa' }] } }] },
    { items: [{ id: 'AD-001', name: '海报' }] }
  ];
  assert.equal(uploads.usedInVisibleOrders('F-aaa', orders), true);
  assert.equal(uploads.usedInVisibleOrders('F-bbb', orders), false);
  assert.equal(uploads.usedInVisibleOrders('', orders), false);
});

test('删除文件：本人可删，非本人被拒；删除后索引移除', () => {
  const DATA = tempData();
  const rec = uploads.save(DATA, actor, { name: 'a.ai', kind: 'source' }, [Buffer.from('a')]);
  const stranger = { id: 'Other', name: '其他', role: 'store' };
  assert.equal(uploads.remove(DATA, rec.id, stranger), false);
  assert.equal(uploads.remove(DATA, rec.id, actor), true);
  assert.equal(uploads.readIndex(DATA)[rec.id], undefined);
  assert.equal(fs.existsSync(uploads.filePathFor(DATA, rec)), false);
});

test('normalizeCustoms：印刷品缺尺寸/缺预览/缺源文件都被拒绝', () => {
  const domain = require('../miniprogram/utils/domain');
  const items = [{ id: 'AD-001', name: '海报', category: '印刷品物料' }];
  const wrap = (customs) => ({ customs: customs });
  assert.throws(() => domain.normalizeCustoms({}, items), /未填写画面尺寸/);
  assert.throws(() => domain.normalizeCustoms(wrap({ 'AD-001': { size: 'A3' } }), items), /未上传画面预览图/);
  assert.throws(() => domain.normalizeCustoms(wrap({ 'AD-001': { size: 'A3', uploads: [{ uploadId: 'F-1', kind: 'preview' }] } }), items), /未上传制作源文件/);
  const ok = domain.normalizeCustoms(wrap({
    'AD-001': { size: 'A3', craft: '覆膜', uploads: [
      { uploadId: 'F-' + 'a'.repeat(20), kind: 'preview', name: 'a.jpg', ext: 'jpg' },
      { uploadId: 'F-' + 'b'.repeat(20), kind: 'source', name: 'b.ai', ext: 'ai' }
    ] }
  }), items);
  assert.equal(ok['AD-001'].size, 'A3');
  assert.equal(ok['AD-001'].uploads.length, 2);
  // 普通物料不需要定制信息
  assert.deepEqual(domain.normalizeCustoms({}, [{ id: 'WZ-001', category: '客诉维护物资' }]), {});
});

test('saveStream：流式落盘正常写入并拦截非法扩展名与空流', async () => {
  const { Readable } = require('node:stream');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-up-'));
  const okStream = Readable.from([Buffer.from('stream-part-1-'), Buffer.from('stream-part-2')]);
  const rec = await uploads.saveStream(dir, { id: 'U1', name: '张三' }, { name: '海报.pdf', kind: 'preview' }, okStream);
  assert.ok(rec.id.startsWith('F-'));
  assert.equal(rec.size, Buffer.from('stream-part-1-stream-part-2').length);
  assert.equal(fs.readFileSync(uploads.filePathFor(dir, rec), 'utf8'), 'stream-part-1-stream-part-2');

  await assert.rejects(
    () => uploads.saveStream(dir, { id: 'U1' }, { name: 'bad.exe' }, Readable.from([Buffer.from('x')])),
    (e) => e && e.code === 'BAD_EXT'
  );
  await assert.rejects(
    () => uploads.saveStream(dir, { id: 'U1' }, { name: 'empty.png' }, Readable.from([])),
    (e) => e && e.code === 'EMPTY'
  );
});
