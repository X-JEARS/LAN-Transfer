'use strict';
/* 端到端自测：模拟两台设备完成一次文件传输 */
const http = require('http');
const { spawn } = require('child_process');

const PORT = process.env.TEST_PORT || '8099';
const BASE = 'http://127.0.0.1:' + PORT;
const log = (...a) => console.log('[selftest]', ...a);

function sse(deviceId, name) {
  return new Promise((resolve) => {
    const req = http.get(BASE + '/events?deviceId=' + encodeURIComponent(deviceId) + '&name=' + encodeURIComponent(name), (res) => {
      const handlers = {};
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (raw.charAt(0) === ':') continue;
          let ev = 'message';
          let data = '';
          for (const line of raw.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          const list = handlers[ev];
          if (list) list.slice().forEach((fn) => fn(JSON.parse(data)));
        }
      });
      resolve({
        on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
        wait(ev, pred, ms) {
          return new Promise((res2, rej2) => {
            const list = (handlers[ev] = handlers[ev] || []);
            const fn = (payload) => {
              if (pred && !pred(payload)) return;
              const i = list.indexOf(fn);
              if (i >= 0) list.splice(i, 1);
              res2(payload);
            };
            list.push(fn);
            setTimeout(() => rej2(new Error('等待事件超时: ' + ev)), ms || 8000);
          });
        },
        close() { req.destroy(); }
      });
    });
  });
}

function waitServer(tries) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const tick = () => {
      http.get(BASE + '/api/network', (res) => {
        res.resume();
        res.on('end', () => resolve());
      }).on('error', () => {
        if (++n > 60) return reject(new Error('服务未能启动'));
        setTimeout(tick, 200);
      });
    };
    tick();
  });
}

(async () => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: Object.assign({}, process.env, { PORT: PORT }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => console.error('[server]', String(d).trim()));

  const results = [];
  try {
    await waitServer();
    log('服务已启动，端口', PORT);

    const A = await sse('device-A', '测试机A');
    const B = await sse('device-B', '测试机B');
    global.__A = A;
    global.__B = B;
    log('两台设备已接入 SSE');

    const devicesSeen = await A.wait('devices', (p) => p.devices && p.devices.length >= 2);
    const names = devicesSeen.devices.map((d) => d.name).sort();
    if (names.length !== 2 || names[0] !== '测试机A' || names[1] !== '测试机B') {
      throw new Error('设备列表不正确: ' + JSON.stringify(names));
    }
    log('✓ 设备列表实时同步:', names);

    const payload = Buffer.from('LAN Transfer 端到端测试内容 ✓\n'.repeat(50), 'utf8');
    const uploadPromise = fetch(BASE + '/api/transfer', {
      method: 'POST',
      headers: {
        'x-device-id': 'device-A',
        'x-target-id': 'device-B',
        'x-file-name': encodeURIComponent('测试文件.txt'),
        'content-type': 'text/plain'
      },
      body: payload
    }).then((r) => r.json());

    const incoming = await B.wait('transfer:new', (p) => p.transfer && p.transfer.toId === 'device-B');
    const t = incoming.transfer;
    if (t.fileName !== '测试文件.txt') throw new Error('文件名错误: ' + t.fileName);
    if (t.size !== payload.length) throw new Error('文件大小错误: ' + t.size);
    log('✓ 接收方收到传输请求:', t.fileName, t.size + 'B');

    const uploadRes = await uploadPromise;
    if (!uploadRes.transfer || uploadRes.transfer.id !== t.id) throw new Error('上传响应与广播不一致');
    log('✓ 上传完成并落盘');

    const respondRes = await fetch(BASE + '/api/transfer/' + t.id + '/respond', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: 'device-B', accept: true })
    });
    if (!respondRes.ok) throw new Error('确认请求失败 HTTP ' + respondRes.status);

    const accepted = await B.wait('transfer:update', (p) => p.status === 'accepted');
    if (accepted.id !== t.id) throw new Error('accepted 事件不匹配');
    log('✓ 接受确认已广播');

    const dl = await fetch(BASE + '/api/transfer/' + t.id + '/download?deviceId=device-B');
    if (!dl.ok) throw new Error('下载失败 HTTP ' + dl.status);
    const got = Buffer.from(await dl.arrayBuffer());
    if (!got.equals(payload)) throw new Error('下载内容与原文件不一致');
    const cd = dl.headers.get('content-disposition') || '';
    if (!cd.includes('filename*=UTF-8')) throw new Error('Content-Disposition 缺少 UTF-8 文件名');
    log('✓ 下载内容与原文件逐字节一致，文件名头正确:', cd);

    await fetch(BASE + '/api/transfer/' + t.id + '/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: 'device-B' })
    });

    const done = await A.wait('transfer:update', (p) => p.status === 'completed' && p.id === t.id);
    log('✓ 发送方收到完成状态');

    const denied = await fetch(BASE + '/api/transfer/' + t.id + '/download?deviceId=device-A');
    if (denied.status !== 403) throw new Error('越权下载未被拦截, HTTP ' + denied.status);
    log('✓ 越权下载被拒绝 (403)');

    results.push('PASS');
  } catch (err) {
    results.push('FAIL: ' + err.message);
    console.error(err);
  } finally {
    if (global.__A) global.__A.close();
    if (global.__B) global.__B.close();
    server.kill();
    await new Promise((r2) => server.once('exit', r2));
  }
  console.log('[selftest] 结果:', results.join(' | '));
  process.exitCode = results[0] === 'PASS' ? 0 : 1;
})();
