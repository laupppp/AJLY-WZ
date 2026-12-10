/* 画面文件存储模块（印刷品定制信息）
 *
 * 设计要点：
 *  1. 文件不走 /api/action 的 state 整包提交（那里有 2MB 上限），而是独立二进制接口
 *  2. 上传时生成随机 uploadId，订单项里只存引用；下载时反查订单判断权限，避免越权下载
 *  3. 文件按 uploadId 分目录存在数据目录 uploads/ 下，随数据一起备份
 *  4. 格式白名单 + 单文件大小上限，杜绝超大文件把磁盘撑爆
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DIR_NAME = 'uploads';
const INDEX_FILE = 'index.json';
const MAX_SIZE = 200 * 1024 * 1024; // 单文件 200MB

// 允许的画面文件格式。ai/psd 是制作源文件，浏览器打不开，下载时用 octet-stream
const ALLOWED = {
  ai: 'application/octet-stream',
  psd: 'application/octet-stream',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  tif: 'image/tiff',
  tiff: 'image/tiff'
};
const PREVIEW_EXT = ['jpg', 'jpeg', 'png', 'pdf'];

function dirOf(DATA) { return path.join(DATA, DIR_NAME); }
function indexPath(DATA) { return path.join(dirOf(DATA), INDEX_FILE); }

function ensure(DATA) {
  const d = dirOf(DATA);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function readIndex(DATA) {
  ensure(DATA);
  const p = indexPath(DATA);
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) || {}; }
  catch (e) { return {}; }
}

function writeIndex(DATA, index) {
  ensure(DATA);
  const p = indexPath(DATA);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
}

function safeExt(name) {
  const ext = String(name || '').split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '');
  return ALLOWED[ext] ? ext : '';
}

function cleanName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120) || 'file';
}

// 上传完成：把流内容写到 uploads/<id>/file.<ext>，并登记索引
function save(DATA, actor, meta, chunks) {
  const ext = safeExt(meta.name);
  if (!ext) throw Object.assign(new Error('不支持的文件格式，仅支持 AI / PSD / PDF / JPG / PNG / TIFF'), { code: 'BAD_EXT' });
  const size = chunks.reduce(function (s, b) { return s + b.length; }, 0);
  if (size <= 0) throw Object.assign(new Error('文件为空'), { code: 'EMPTY' });
  if (size > MAX_SIZE) throw Object.assign(new Error('文件超过 200MB 上限'), { code: 'TOO_BIG' });

  const id = 'F-' + crypto.randomBytes(10).toString('hex');
  const folder = path.join(dirOf(DATA), id);
  fs.mkdirSync(folder, { recursive: true });
  const fileName = 'file.' + ext;
  fs.writeFileSync(path.join(folder, fileName), Buffer.concat(chunks), { mode: 0o600 });

  const index = readIndex(DATA);
  index[id] = {
    id: id,
    name: cleanName(meta.name),
    ext: ext,
    size: size,
    kind: meta.kind === 'source' ? 'source' : 'preview',
    owner: String(actor && actor.id || ''),
    ownerName: String(actor && actor.name || ''),
    at: new Date().toISOString()
  };
  writeIndex(DATA, index);
  return index[id];
}

// 流式上传落盘：边收边写磁盘，避免 200MB 大文件全量驻留内存
function saveStream(DATA, actor, meta, readable) {
  return new Promise(function (resolve, reject) {
    const ext = safeExt(meta && meta.name);
    if (!ext) return reject(Object.assign(new Error('不支持的文件格式，仅支持 AI / PSD / PDF / JPG / PNG / TIFF'), { code: 'BAD_EXT' }));
    const id = 'F-' + crypto.randomBytes(10).toString('hex');
    const folder = path.join(dirOf(DATA), id);
    fs.mkdirSync(folder, { recursive: true });
    const fileName = 'file.' + ext;
    const ws = fs.createWriteStream(path.join(folder, fileName), { mode: 0o600 });
    let size = 0;
    let settled = false;

    function cleanup() {
      try { fs.rmSync(folder, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    function abort(err) {
      if (settled) return;
      settled = true;
      try { ws.destroy(); } catch (e) { /* ignore */ }
      try { if (readable && typeof readable.destroy === 'function') readable.destroy(); } catch (e) { /* ignore */ }
      cleanup();
      reject(err);
    }

    readable.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_SIZE) {
        return abort(Object.assign(new Error('文件超过 200MB 上限'), { code: 'TOO_BIG' }));
      }
      if (!ws.write(chunk) && typeof readable.pause === 'function') {
        readable.pause();
        ws.once('drain', function () {
          if (!settled && typeof readable.resume === 'function') readable.resume();
        });
      }
    });
    readable.on('end', function () {
      if (!settled) ws.end();
    });
    readable.on('error', abort);
    ws.on('error', abort);
    ws.on('finish', function () {
      if (settled) return;
      settled = true;
      if (size <= 0) {
        cleanup();
        return reject(Object.assign(new Error('文件为空'), { code: 'EMPTY' }));
      }
      const index = readIndex(DATA);
      index[id] = {
        id: id,
        name: cleanName(meta && meta.name),
        ext: ext,
        size: size,
        kind: meta && meta.kind === 'source' ? 'source' : 'preview',
        owner: String(actor && actor.id || ''),
        ownerName: String(actor && actor.name || ''),
        at: new Date().toISOString()
      };
      writeIndex(DATA, index);
      resolve(index[id]);
    });
  });
}

// 删除上传（下单失败或撤销草稿时清理）
function remove(DATA, id, actor) {
  const index = readIndex(DATA);
  const rec = index[id];
  if (!rec) return false;
  if (actor && rec.owner !== String(actor.id) && !(actor.role === 'central')) return false;
  const folder = path.join(dirOf(DATA), id);
  try { fs.rmSync(folder, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  delete index[id];
  writeIndex(DATA, index);
  return true;
}

// 判断某 uploadId 是否出现在可见订单里（用于下载鉴权）
function usedInVisibleOrders(id, visibleOrders) {
  const target = String(id || '');
  if (!target) return false;
  return (visibleOrders || []).some(function (o) {
    return (o.items || []).some(function (it) {
      return (it.custom && it.custom.uploads || []).some(function (u) { return u.uploadId === target; });
    });
  });
}

// 下载鉴权：上传者本人 / 能看到引用该文件的订单的人
function canRead(rec, actor, visibleOrders) {
  if (!rec || !actor) return false;
  if (rec.owner === String(actor.id)) return true;
  return usedInVisibleOrders(rec.id, visibleOrders);
}

function filePathFor(DATA, rec) {
  return path.join(dirOf(DATA), rec.id, 'file.' + rec.ext);
}

function contentTypeOf(rec) { return ALLOWED[rec.ext] || 'application/octet-stream'; }

function isPreview(rec) { return PREVIEW_EXT.indexOf(rec.ext) >= 0; }

module.exports = {
  DIR_NAME: DIR_NAME,
  MAX_SIZE: MAX_SIZE,
  ALLOWED: ALLOWED,
  dirOf: dirOf,
  ensure: ensure,
  readIndex: readIndex,
  writeIndex: writeIndex,
  safeExt: safeExt,
  save: save,
  saveStream: saveStream,
  remove: remove,
  canRead: canRead,
  usedInVisibleOrders: usedInVisibleOrders,
  filePathFor: filePathFor,
  contentTypeOf: contentTypeOf,
  isPreview: isPreview
};
