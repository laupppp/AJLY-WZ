const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const addresses = require('../server/addresses');

function makeDb() {
  const DB = new DatabaseSync(':memory:');
  addresses.ensure(DB);
  return DB;
}
function actor(id, role) { return { id: id, name: id, role: role }; }
function sample(over) {
  return Object.assign({
    name: '张三', phone: '13800138000', address: '深圳市南山区 A 栋 101',
    label: '门店', scope: 'mine', isDefault: false
  }, over || {});
}

test('联系电话校验：手机号、座机、带分隔符可用，字母过短拒绝', () => {
  assert.equal(addresses.normalizePhone('138 0013 8000'), '138 0013 8000');
  assert.equal(addresses.normalizePhone('0755-12345678'), '0755-12345678');
  assert.throws(() => addresses.normalizePhone('123'), /联系电话格式/);
  assert.throws(() => addresses.normalizePhone('138abc80000'), /联系电话格式/);
});

test('个人地址只有本人可见，共享地址全员可见', () => {
  const DB = makeDb();
  const a = actor('ZhangSan', 'store');
  const b = actor('LiSi', 'store');
  const mine = addresses.create(DB, a, sample());
  assert.equal(addresses.list(DB, b).length, 0);
  assert.equal(addresses.list(DB, a).length, 1);
  assert.equal(addresses.list(DB, a)[0].id, mine.id);

  const shared = addresses.create(DB, actor('LiuPeng', 'central'), sample({ name: '总部收货', scope: 'shared' }));
  assert.equal(shared.scope, 'shared');
  assert.ok(addresses.list(DB, b).some(function (x) { return x.id === shared.id; }));
});

test('非管理员不能把地址建成共享，只能存为自己的常用地址', () => {
  const DB = makeDb();
  const rec = addresses.create(DB, actor('ZhangSan', 'store'), sample({ scope: 'shared' }));
  assert.equal(rec.scope, 'mine');
  assert.equal(rec.owner, 'ZhangSan');
});

test('默认地址按人唯一，重复地址不允许保存', () => {
  const DB = makeDb();
  const a = actor('ZhangSan', 'store');
  const one = addresses.create(DB, a, sample({ isDefault: true }));
  const two = addresses.create(DB, a, sample({ name: '李四', phone: '13900139000', isDefault: true }));
  let list = addresses.list(DB, a);
  assert.equal(list.filter(function (x) { return x.isDefault; }).length, 1);
  assert.equal(list.find(function (x) { return x.isDefault; }).id, two.id);
  addresses.setDefault(DB, a, one.id);
  list = addresses.list(DB, a);
  assert.equal(list.find(function (x) { return x.isDefault; }).id, one.id);
  assert.throws(() => addresses.create(DB, a, sample()), /已在通讯录/);
});

test('权限：只能改自己的地址，central 可代维护；supplier 完全不可用', () => {
  const DB = makeDb();
  const a = actor('ZhangSan', 'store');
  const b = actor('LiSi', 'store');
  const rec = addresses.create(DB, a, sample());
  assert.throws(() => addresses.update(DB, b, { id: rec.id, name: '冒改' }), /只能修改自己/);
  assert.throws(() => addresses.remove(DB, b, rec.id), /只能删除自己/);
  const changed = addresses.update(DB, actor('LiuPeng', 'central'), { id: rec.id, name: '张三（中台改）', phone: rec.phone, address: rec.address });
  assert.equal(changed.name, '张三（中台改）');
  const supplier = actor('supplier-A', 'supplier');
  assert.equal(addresses.canMaintain(supplier), false);
  assert.throws(() => addresses.create(DB, supplier, sample()), /当前身份不能维护/);
  assert.deepEqual(addresses.list(DB, supplier), []);
});

test('归属门店随地址保存并可在编辑时更新', () => {
  const DB = makeDb();
  const a = actor('ZhangSan', 'store');
  const rec = addresses.create(DB, a, sample({ store: '安居瑞龙苑店' }));
  assert.equal(rec.store, '安居瑞龙苑店');
  assert.equal(addresses.list(DB, a)[0].store, '安居瑞龙苑店');
  const updated = addresses.update(DB, a, {
    id: rec.id, name: '张三', phone: rec.phone, address: rec.address, store: '萃云阁店'
  });
  assert.equal(updated.store, '萃云阁店');
});

test('批量导入：仅中台可用，去表头式重复行、非中台拒绝', () => {
  const DB = makeDb();
  const central = actor('LiuPeng', 'central');
  const store = actor('ZhangSan', 'store');
  assert.throws(() => addresses.importShared(DB, store, [{ name: 'a', phone: '13800138000', address: 'x' }]), /只有中台/);
  const rows = [
    { name: '总部收货', phone: '13800138000', address: '总部 A 座', store: '安居瑞龙苑店', label: '门店' },
    { name: '总部收货', phone: '13800138000', address: '总部 A 座', store: '安居瑞龙苑店', label: '门店' },
    { name: '仓库', phone: '13900139000', address: '仓库 B 座', store: '', label: '' }
  ];
  const res = addresses.importShared(DB, central, rows);
  assert.equal(res.total, 3);
  assert.equal(res.imported, 2);
  assert.equal(res.skipped, 1);
  const shared = addresses.list(DB, store).filter(function (x) { return x.scope === 'shared'; });
  assert.equal(shared.length, 2);
  assert.ok(shared.some(function (x) { return x.store === '安居瑞龙苑店'; }));
  // 再导入一次相同数据，全部跳过
  const again = addresses.importShared(DB, central, rows);
  assert.equal(again.imported, 0);
});

test('编辑与删除：字段更新后仍唯一，删除后列表清空', () => {
  const DB = makeDb();
  const a = actor('ZhangSan', 'store');
  const rec = addresses.create(DB, a, sample());
  const updated = addresses.update(DB, a, {
    id: rec.id, name: '张三', phone: '13700137000', address: '深圳市南山区 B 栋 202', label: '仓库'
  });
  assert.equal(updated.phone, '13700137000');
  assert.equal(updated.address, '深圳市南山区 B 栋 202');
  addresses.remove(DB, a, rec.id);
  assert.equal(addresses.list(DB, a).length, 0);
});
