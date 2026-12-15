/* 邮件发送模块（腾讯企业邮 / 通用 SMTP-SSL）
 *
 * 设计要点：
 *  1. 零依赖：Node 内置 tls + crypto 实现 SMTP over SSL（465 端口），不引入 nodemailer
 *  2. 凭证不进 git：配置放数据目录 mail-config.json，授权码单独放 mail-secret.txt
 *  3. 只做发送：纯文本 + HTML 正文，多个 base64 附件（画面源文件）
 *  4. 发信失败由调用方捕获，不影响订单主流程
 */
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const net = require('node:net');
const crypto = require('node:crypto');

const CONFIG_FILE = 'mail-config.json';
const SECRET_FILE = 'mail-secret.txt';

function configPath(DATA) { return path.join(DATA, CONFIG_FILE); }
function secretPath(DATA) { return path.join(DATA, SECRET_FILE); }

function loadConfig(DATA) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configPath(DATA), 'utf8')) || {}; }
  catch (e) { cfg = {}; }
  let pass = '';
  try { pass = fs.readFileSync(secretPath(DATA), 'utf8').trim(); }
  catch (e) { pass = ''; }
  return {
    host: String(cfg.host || 'smtp.exmail.qq.com'),
    port: Number(cfg.port || 465),
    secure: cfg.secure === undefined ? true : !!cfg.secure,
    user: String(cfg.user || ''),
    from: String(cfg.from || cfg.user || ''),
    fromName: String(cfg.fromName || '安居乐寓物资采购'),
    pass: pass,
    configured: !!(cfg.user && pass)
  };
}

function saveConfig(DATA, input) {
  const cur = loadConfig(DATA);
  const rawUser = String(input.user || '').trim();
  const safeUser = (!rawUser || rawUser.indexOf('***') >= 0) ? cur.user : rawUser;
  const rawFrom = String(input.from || '').trim();
  const safeFrom = (!rawFrom || rawFrom.indexOf('***') >= 0) ? (cur.from || safeUser) : rawFrom;
  const cfg = {
    host: String(input.host || cur.host),
    port: Number(input.port || cur.port),
    secure: input.secure === undefined ? cur.secure : !!input.secure,
    user: safeUser,
    from: safeFrom,
    fromName: String(input.fromName || cur.fromName)
  };
  fs.writeFileSync(configPath(DATA), JSON.stringify(cfg, null, 2), { mode: 0o600 });
  if (input.pass !== undefined && String(input.pass).length) {
    fs.writeFileSync(secretPath(DATA), String(input.pass), { mode: 0o600 });
  }
  return loadConfig(DATA);
}

/* RFC2047：中文主题 / 附件名 */
function encodeWord(s) {
  const str = String(s || '');
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  return '=?UTF-8?B?' + Buffer.from(str, 'utf8').toString('base64') + '?=';
}

function foldBase64(b64) {
  const m = b64.match(/.{1,76}/g);
  return m ? m.join('\r\n') : '';
}

function buildMessage(cfg, msg) {
  const boundary = '----AJLY_' + crypto.randomBytes(10).toString('hex');
  const lines = [];
  lines.push('From: ' + encodeWord(cfg.fromName) + ' <' + cfg.from + '>');
  lines.push('To: ' + (msg.to || []).map(function (x) { return '<' + x + '>'; }).join(', '));
  if (msg.cc && msg.cc.length) lines.push('Cc: ' + msg.cc.map(function (x) { return '<' + x + '>'; }).join(', '));
  lines.push('Subject: ' + encodeWord(msg.subject || ''));
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: multipart/mixed; boundary="' + boundary + '"');
  lines.push('');
  lines.push('This is a multi-part message in MIME format.');
  lines.push('');

  lines.push('--' + boundary);
  lines.push('Content-Type: multipart/alternative; boundary="' + boundary + '_body"');
  lines.push('');
  lines.push('--' + boundary + '_body');
  lines.push('Content-Type: text/plain; charset=UTF-8');
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('');
  lines.push(foldBase64(Buffer.from(msg.text || '', 'utf8').toString('base64')));
  lines.push('');
  if (msg.html) {
    lines.push('--' + boundary + '_body');
    lines.push('Content-Type: text/html; charset=UTF-8');
    lines.push('Content-Transfer-Encoding: base64');
    lines.push('');
    lines.push(foldBase64(Buffer.from(msg.html, 'utf8').toString('base64')));
    lines.push('');
  }
  lines.push('--' + boundary + '_body--');
  lines.push('');

  (msg.attachments || []).forEach(function (att) {
    const buf = Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content || '');
    lines.push('--' + boundary);
    lines.push('Content-Type: ' + (att.contentType || 'application/octet-stream') + '; name="' + encodeWord(att.filename) + '"');
    lines.push('Content-Transfer-Encoding: base64');
    lines.push('Content-Disposition: attachment; filename="' + encodeWord(att.filename) + '"');
    lines.push('');
    lines.push(foldBase64(buf.toString('base64')));
    lines.push('');
  });
  lines.push('--' + boundary + '--');
  lines.push('');

  // SMTP 点号填充：行首的 . 变成 ..
  return lines.join('\r\n').replace(/(^|\r\n)\./g, '$1..');
}

/* 解析 SMTP 多行响应；返回 {code, lines} */
function feed(st, chunk) {
  st.buf += chunk;
  while (true) {
    const idx = st.buf.indexOf('\r\n');
    if (idx < 0) break;
    const line = st.buf.slice(0, idx);
    st.buf = st.buf.slice(idx + 2);
    if (!st.greeted) {
      if (/^220[ -]/.test(line)) {
        st.greeted = true;
        clearTimeout(st.greetTimer);
        st.greetResolve(st);
      }
      continue;
    }
    if (!st.pending) continue;
    st.pending.lines.push(line);
    // XXX- 表示还有后续行；XXX<空格> 或更短表示结束
    const isLast = line.length < 4 || line[3] === ' ';
    if (isLast) {
      const w = st.pending;
      st.pending = null;
      clearTimeout(w.timer);
      w.resolve({ code: parseInt(line.slice(0, 3), 10), lines: w.lines });
    }
  }
}

function connect(cfg) {
  return new Promise(function (resolve, reject) {
    const opts = { host: cfg.host, port: cfg.port, servername: cfg.host };
    if (!cfg.secure) opts.rejectUnauthorized = false;
    let socket;
    try { socket = cfg.secure ? tls.connect(opts) : net.connect(opts); }
    catch (e) { return reject(e); }

    const st = {
      socket: socket, buf: '', greeted: false, pending: null,
      greetResolve: null, greetTimer: null,
      cmd: function (command, expected) {
        const self = this;
        const want = expected || 250;
        return new Promise(function (res, rej) {
          if (self.pending) return rej(new Error('SMTP 上一条命令未完成'));
          const w = {
            lines: [],
            timer: setTimeout(function () {
              if (self.pending === w) self.pending = null;
              rej(new Error('SMTP 命令响应超时'));
            }, 30000),
            resolve: function (resp) {
              if (resp.code !== want) {
                return rej(new Error('SMTP 返回 ' + resp.code + '：' + resp.lines.join(' | ').slice(0, 160)));
              }
              res(resp);
            }
          };
          self.pending = w;
          self.socket.write(command + '\r\n');
        });
      },
      // 只等待服务器回执、不发送命令（用于 DATA 正文结束后的 250）
      wait: function (expected) {
        const self = this;
        const want = expected || 250;
        return new Promise(function (res, rej) {
          if (self.pending) return rej(new Error('SMTP 上一条命令未完成'));
          const w = {
            lines: [],
            timer: setTimeout(function () {
              if (self.pending === w) self.pending = null;
              rej(new Error('SMTP 回执响应超时'));
            }, 30000),
            resolve: function (resp) {
              if (resp.code !== want) {
                return rej(new Error('SMTP 回执 ' + resp.code + '：' + resp.lines.join(' | ').slice(0, 160)));
              }
              res(resp);
            }
          };
          self.pending = w;
        });
      },
      raw: function (data) { this.socket.write(data); },
      close: function () { try { this.socket.end(); } catch (e) {} }
    };

    st.greetTimer = setTimeout(function () {
      socket.destroy();
      reject(new Error('连接邮件服务器超时'));
    }, 20000);
    st.greetResolve = function () { resolve(st); };
    socket.on('data', function (d) { feed(st, d.toString('utf8')); });
    socket.on('error', function (e) {
      clearTimeout(st.greetTimer);
      if (st.pending) { clearTimeout(st.pending.timer); st.pending = null; }
      reject(e);
    });
  });
}

async function login(st, cfg) {
  await st.cmd('EHLO AJLY-PURCHASE', 250);
  await st.cmd('AUTH LOGIN', 334);
  await st.cmd(Buffer.from(cfg.user, 'utf8').toString('base64'), 334);
  await st.cmd(Buffer.from(cfg.pass, 'utf8').toString('base64'), 235);
}

async function send(DATA, msg) {
  const cfg = loadConfig(DATA);
  if (!cfg.configured) throw new Error('邮件未配置：请在中台填写发件邮箱与授权码');
  const st = await connect(cfg);
  try {
    await login(st, cfg);
    await st.cmd('MAIL FROM:<' + cfg.from + '>', 250);
    const recipients = (msg.to || []).concat(msg.cc || []);
    for (const rcpt of recipients) await st.cmd('RCPT TO:<' + rcpt + '>', 250);
    await st.cmd('DATA', 354);
    const waiter = st.wait(250); // 先挂上等待，再发正文，避免竞态
    st.raw(buildMessage(cfg, msg) + '\r\n.\r\n');
    await waiter;
    await st.cmd('QUIT', 221);
    return { ok: true, to: recipients };
  } finally {
    st.close();
  }
}

async function verify(DATA) {
  const cfg = loadConfig(DATA);
  if (!cfg.configured) throw new Error('邮件未配置');
  const st = await connect(cfg);
  try {
    await login(st, cfg);
    await st.cmd('QUIT', 221);
    return { ok: true, host: cfg.host, user: cfg.user };
  } finally {
    st.close();
  }
}

module.exports = {
  CONFIG_FILE: CONFIG_FILE,
  SECRET_FILE: SECRET_FILE,
  configPath: configPath,
  secretPath: secretPath,
  loadConfig: loadConfig,
  saveConfig: saveConfig,
  encodeWord: encodeWord,
  buildMessage: buildMessage,
  send: send,
  verify: verify
};
