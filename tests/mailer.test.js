const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const mailer = require('../server/mailer');

function tempData() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-mail-')); }

/* 本地假 SMTP 服务器：走完 EHLO/AUTH/MAIL/RCPT/DATA/QUIT，记录会话 */
function fakeSmtp(onSession) {
  return new Promise(function (resolve) {
    const transcript = [];
    const server = net.createServer(function (sock) {
      sock.setEncoding('utf8');
      sock.write('220 fake.local ESMTP\r\n');
      let inData = false;
      let authStep = 0;
      let body = '';
      let dataBuf = '';
      let dataLines = [];
      sock.on('data', function (chunk) {
        if (inData) {
          body += chunk;
          // 逐行扫描，只有独立一行 "." 才表示正文结束
          let e;
          while ((e = body.indexOf('\r\n')) >= 0) {
            const line = body.slice(0, e);
            body = body.slice(e + 2);
            if (line === '.') {
              transcript.push('[DATA-BODY-LINES] ' + (dataLines.length));
              inData = false;
              sock.write('250 2.0.0 OK queued\r\n');
              break;
            }
            dataLines.push(line);
          }
          return;
        }
        dataBuf += chunk;
        let idx;
        while ((idx = dataBuf.indexOf('\r\n')) >= 0) {
          const line = dataBuf.slice(0, idx);
          dataBuf = dataBuf.slice(idx + 2);
          transcript.push(line);
          const cmd = line.toUpperCase();
          if (cmd.startsWith('EHLO')) sock.write('250-fake.local\r\n250 AUTH LOGIN\r\n');
          else if (cmd === 'AUTH LOGIN') sock.write('334 VXNlcm5hbWU6\r\n');
          else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
          else if (cmd === 'DATA') { inData = true; sock.write('354 go ahead\r\n'); }
          else if (cmd.startsWith('MAIL FROM') || cmd.startsWith('RCPT TO')) sock.write('250 ok\r\n');
          else if (/^[A-Za-z0-9+/=]+$/.test(line)) {
            authStep++;
            sock.write(authStep === 1 ? '334 UGFzc3dvcmQ6\r\n' : '235 2.7.0 OK\r\n');
          } else sock.write('250 ok\r\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', function () {
      resolve({ server: server, port: server.address().port, transcript: transcript });
    });
  });
}

test('1. 配置读写：凭证单独存放，不混入配置文件', () => {
  const D = tempData();
  const cfg = mailer.saveConfig(D, { host: 'smtp.test.com', port: 465, user: 'a@test.com', pass: 'secret123', fromName: '测试' });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.user, 'a@test.com');
  assert.ok(fs.readFileSync(mailer.secretPath(D), 'utf8').includes('secret123'));
  assert.ok(!fs.readFileSync(mailer.configPath(D), 'utf8').includes('secret123'));
  fs.rmSync(D, { recursive: true, force: true });
});

test('2. MIME：中文主题编码、附件、multipart 结构正确', () => {
  const D = tempData();
  mailer.saveConfig(D, { user: 'a@test.com', pass: 'x' });
  const cfg = mailer.loadConfig(D);
  const msg = mailer.buildMessage(cfg, {
    to: ['b@test.com'], subject: '采购订单通知',
    text: '您好，有一笔新订单', html: '<b>新订单</b>',
    attachments: [{ filename: '画面.ai', content: Buffer.from('abc'), contentType: 'application/octet-stream' }]
  });
  assert.match(msg, /Subject: =\?UTF-8\?B\?/);
  assert.match(msg, /Content-Type: multipart\/mixed/);
  assert.match(msg, /Content-Disposition: attachment/);
  assert.match(msg, /filename="=\?UTF-8\?B\?/);
  assert.match(msg, /Content-Transfer-Encoding: base64/);
  fs.rmSync(D, { recursive: true, force: true });
});

test('3. 完整 SMTP 发信流程（本地假服务器）', async () => {
  const smtp = await fakeSmtp();
  const D = tempData();
  mailer.saveConfig(D, { host: '127.0.0.1', port: smtp.port, secure: false, user: 'a@test.com', pass: 'pw', from: 'a@test.com' });
  const result = await mailer.send(D, {
    to: ['buyer@test.com'], subject: '订单 PO-1', text: '有新的待接单订单',
    attachments: [{ filename: '源文件.psd', content: Buffer.from('fakepsd'), contentType: 'application/octet-stream' }]
  });
  assert.equal(result.ok, true);
  const joined = smtp.transcript.join('\n');
  assert.match(joined, /EHLO AJLY-PURCHASE/);
  assert.match(joined, /AUTH LOGIN/);
  assert.match(joined, /MAIL FROM:<a@test.com>/);
  assert.match(joined, /RCPT TO:<buyer@test.com>/);
  assert.match(joined, /DATA/);
  assert.match(joined, /\[DATA-BODY-LINES\] 28/);
  assert.match(joined, /QUIT/);
  smtp.server.close();
  fs.rmSync(D, { recursive: true, force: true });
});

test('4. 未配置时发信抛出明确错误', async () => {
  const D = tempData();
  await assert.rejects(function () { return mailer.send(D, { to: ['x@t.com'], subject: 'x', text: 'x' }); }, /邮件未配置/);
  fs.rmSync(D, { recursive: true, force: true });
});
