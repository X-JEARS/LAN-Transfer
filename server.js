'use strict';

/**
 * LAN Transfer · 局域网文件互传服务
 * 零依赖 Node.js 实现：
 *   - 静态页面（public/）
 *   - SSE 长连接广播在线设备列表 / 传输事件
 *   - 浏览器之间的文件上传与下载（服务端中转落盘）
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const TRANSFER_DIR = path.join(os.tmpdir(), 'lan-transfer');
const PENDING_TTL = 15 * 60 * 1000;
const FINISHED_TTL = 60 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon'
};

const devices = new Map();   // deviceId  -> device
const transfers = new Map(); // transferId -> transfer

fs.mkdirSync(TRANSFER_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJSON(req, limit) {
  const max = limit || 64 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function safeName(raw) {
  const base = String(raw || 'file').replace(/\\/g, '/').split('/').pop() || 'file';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (cleaned || 'file').slice(0, 180);
}

function contentDisposition(name) {
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
  return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(name);
}

function lanAddresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const key of Object.keys(interfaces)) {
    for (const addr of interfaces[key] || []) {
      const isV4 = addr.family === 'IPv4' || addr.family === 4;
      if (isV4 && !addr.internal) result.push({ interface: key, address: addr.address });
    }
  }
  return result;
}

function platformFromUA(ua) {
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return '设备';
}

/* ------------------------------------------------------------------ */
/* SSE 通道                                                            */
/* ------------------------------------------------------------------ */

function sseSend(device, event, data) {
  if (!device || !device.res || device.res.writableEnded) return;
  try {
    device.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  } catch (err) { /* 连接已断开，等待 close 事件清理 */ }
}

function broadcast(event, data) {
  for (const device of devices.values()) sseSend(device, event, data);
}

function deviceList() {
  return Array.from(devices.values()).map((d) => ({
    id: d.id,
    name: d.name,
    ip: d.ip,
    platform: d.platform,
    connectedAt: d.connectedAt
  }));
}

function broadcastDevices() {
  broadcast('devices', { devices: deviceList() });
}

/* ------------------------------------------------------------------ */
/* 传输记录                                                            */
/* ------------------------------------------------------------------ */

function publicTransfer(t) {
  return {
    id: t.id,
    fromId: t.fromId,
    fromName: t.fromName,
    toId: t.toId,
    toName: t.toName,
    fileName: t.fileName,
    size: t.size,
    status: t.status,
    createdAt: t.createdAt,
    error: t.error || null
  };
}

async function removeTransferFiles(t) {
  if (!t) return;
  try { await fsp.rm(t.dir, { recursive: true, force: true }); } catch (err) { /* 忽略 */ }
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = decodeURIComponent(url.pathname);

  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method === 'GET' && pathname === '/events') return handleEvents(req, res, url);
    if (req.method === 'GET' && pathname === '/api/network') {
      return sendJSON(res, 200, { addresses: lanAddresses(), port: PORT });
    }
    if (req.method === 'POST' && pathname === '/api/transfer') return await handleUpload(req, res);
    if (req.method === 'POST' && pathname === '/api/devices/rename') return await handleRename(req, res);

    const downloadMatch = pathname.match(/^\/api\/transfer\/([\w-]+)\/download$/);
    if (req.method === 'GET' && downloadMatch) {
      return await handleDownload(req, res, downloadMatch[1], url);
    }

    const actionMatch = pathname.match(/^\/api\/transfer\/([\w-]+)\/(respond|cancel|progress|complete)$/);
    if (req.method === 'POST' && actionMatch) {
      const id = actionMatch[1];
      const action = actionMatch[2];
      if (action === 'respond') return await handleRespond(req, res, id);
      if (action === 'cancel') return await handleCancel(req, res, id);
      if (action === 'progress') return await handleProgress(req, res, id);
      if (action === 'complete') return await handleComplete(req, res, id);
    }

    if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, pathname);

    return sendJSON(res, 405, { error: '不支持的请求方法' });
  } catch (err) {
    console.error('[lan-transfer] 请求处理出错:', err);
    if (!res.headersSent) sendJSON(res, 500, { error: err.message });
    else res.end();
  }
});

/* ------------------------------------------------------------------ */
/* 静态资源                                                            */
/* ------------------------------------------------------------------ */

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const target = path.resolve(PUBLIC_DIR, '.' + rel);
  const root = path.resolve(PUBLIC_DIR);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return sendJSON(res, 403, { error: '非法路径' });
  }
  try {
    const stat = await fsp.stat(target);
    if (!stat.isFile()) return sendJSON(res, 404, { error: '文件不存在' });
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(target).pipe(res);
  } catch (err) {
    return sendJSON(res, 404, { error: '文件不存在' });
  }
}

/* ------------------------------------------------------------------ */
/* 设备接入 / 断开                                                     */
/* ------------------------------------------------------------------ */

function handleEvents(req, res, url) {
  const deviceId = String(url.searchParams.get('deviceId') || '').slice(0, 64);
  const name = String(url.searchParams.get('name') || '').trim().slice(0, 60) || '未命名设备';
  if (!deviceId) return sendJSON(res, 400, { error: '缺少 deviceId' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': connected\n\n');

  const ip = req.socket.remoteAddress ? String(req.socket.remoteAddress).replace(/^::ffff:/, '') : '';
  const previous = devices.get(deviceId);
  if (previous && previous.res) {
    try { previous.res.end(); } catch (err) { /* 忽略 */ }
  }

  const device = {
    id: deviceId,
    name: name,
    ip: ip,
    platform: platformFromUA(req.headers['user-agent'] || ''),
    connectedAt: previous ? previous.connectedAt : Date.now(),
    lastSeen: Date.now(),
    res: res
  };
  devices.set(deviceId, device);

  sseSend(device, 'devices', { devices: deviceList() });
  broadcastDevices();

  const heartbeat = setInterval(() => {
    device.lastSeen = Date.now();
    try { res.write(': ping\n\n'); } catch (err) { /* 忽略 */ }
  }, 20000);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    const current = devices.get(deviceId);
    if (current && current.res === res) {
      devices.delete(deviceId);
      broadcastDevices();
      failPendingFor(deviceId);
    }
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
}

function failPendingFor(deviceId) {
  for (const t of transfers.values()) {
    if (t.toId === deviceId && t.status === 'pending') {
      t.status = 'failed';
      t.error = '对方设备已离线';
      removeTransferFiles(t);
      broadcast('transfer:update', { id: t.id, status: t.status, error: t.error });
    }
  }
}

/* ------------------------------------------------------------------ */
/* 设备改名                                                            */
/* ------------------------------------------------------------------ */

async function handleRename(req, res) {
  const body = await readJSON(req);
  const device = devices.get(String(body.deviceId || ''));
  if (!device) return sendJSON(res, 404, { error: '设备未连接' });
  const name = String(body.name || '').trim().slice(0, 60);
  if (!name) return sendJSON(res, 400, { error: '名称不能为空' });
  device.name = name;
  for (const t of transfers.values()) {
    if (t.fromId === device.id) t.fromName = name;
    if (t.toId === device.id) t.toName = name;
  }
  broadcastDevices();
  sendJSON(res, 200, { ok: true, name: name });
}

/* ------------------------------------------------------------------ */
/* 文件上传                                                            */
/* ------------------------------------------------------------------ */

async function handleUpload(req, res) {
  const senderId = String(req.headers['x-device-id'] || '');
  const targetId = String(req.headers['x-target-id'] || '');
  let rawName = String(req.headers['x-file-name'] || 'file');
  try { rawName = decodeURIComponent(rawName); } catch (err) { /* 保留原始 */ }

  const sender = devices.get(senderId);
  if (!sender) return sendJSON(res, 401, { error: '发送方设备未连接' });
  const target = devices.get(targetId);
  if (!target) return sendJSON(res, 404, { error: '目标设备不在线' });
  if (senderId === targetId) return sendJSON(res, 400, { error: '不能发送给自己' });

  const declared = Number(req.headers['content-length'] || 0) || 0;
  const id = crypto.randomUUID();
  const fileName = safeName(rawName);
  const dir = path.join(TRANSFER_DIR, id);
  await fsp.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, fileName);

  const transfer = {
    id: id,
    fromId: senderId,
    fromName: sender.name,
    toId: targetId,
    toName: target.name,
    fileName: fileName,
    size: declared,
    dir: dir,
    path: filePath,
    status: 'uploading',
    createdAt: Date.now(),
    error: null
  };
  transfers.set(id, transfer);

  const ws = fs.createWriteStream(filePath);
  let received = 0;
  let lastPush = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (Date.now() - lastPush > 250) {
      lastPush = Date.now();
      broadcast('transfer:progress', { id: id, phase: 'upload', sent: received, total: declared || received });
    }
  });

  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err); else resolve();
      };
      ws.on('finish', () => done(null));
      ws.on('error', (err) => done(err));
      req.on('aborted', () => done(new Error('上传被中断')));
      req.on('error', (err) => done(err));
      req.on('close', () => { if (!req.complete) done(new Error('上传被中断')); });
      req.pipe(ws);
    });
  } catch (err) {
    transfer.status = 'failed';
    transfer.error = err.message;
    await removeTransferFiles(transfer);
    broadcast('transfer:update', { id: id, status: transfer.status, error: transfer.error });
    return sendJSON(res, 400, { error: '上传失败：' + err.message });
  }

  transfer.size = received;
  transfer.status = 'pending';
  const payload = { transfer: publicTransfer(transfer) };
  sendJSON(res, 200, payload);
  broadcast('transfer:new', payload);
}

/* ------------------------------------------------------------------ */
/* 传输确认 / 取消 / 进度 / 完成                                        */
/* ------------------------------------------------------------------ */

async function handleRespond(req, res, id) {
  const body = await readJSON(req);
  const deviceId = String(body.deviceId || '');
  const transfer = transfers.get(id);
  if (!transfer) return sendJSON(res, 404, { error: '传输请求不存在或已过期' });
  if (transfer.toId !== deviceId) return sendJSON(res, 403, { error: '这不是发给当前设备的请求' });
  if (transfer.status !== 'pending') return sendJSON(res, 409, { error: '该请求已被处理' });

  if (body.accept) {
    transfer.status = 'accepted';
  } else {
    transfer.status = 'rejected';
    transfer.error = '对方拒绝接收';
    await removeTransferFiles(transfer);
  }
  broadcast('transfer:update', { id: id, status: transfer.status, error: transfer.error || null });
  sendJSON(res, 200, { transfer: publicTransfer(transfer) });
}

async function handleCancel(req, res, id) {
  const body = await readJSON(req);
  const deviceId = String(body.deviceId || '');
  const transfer = transfers.get(id);
  if (!transfer) return sendJSON(res, 404, { error: '传输请求不存在' });
  if (transfer.fromId !== deviceId && transfer.toId !== deviceId) {
    return sendJSON(res, 403, { error: '无权取消该传输' });
  }
  if (transfer.status === 'completed') return sendJSON(res, 409, { error: '传输已完成' });
  transfer.status = 'cancelled';
  await removeTransferFiles(transfer);
  broadcast('transfer:update', { id: id, status: transfer.status, error: null });
  sendJSON(res, 200, { transfer: publicTransfer(transfer) });
}

async function handleProgress(req, res, id) {
  const body = await readJSON(req);
  const deviceId = String(body.deviceId || '');
  const transfer = transfers.get(id);
  if (!transfer) return sendJSON(res, 404, { error: '传输请求不存在' });
  if (transfer.toId !== deviceId) return sendJSON(res, 403, { error: '无权更新该传输' });
  broadcast('transfer:progress', {
    id: id,
    phase: 'download',
    sent: Number(body.sent) || 0,
    total: Number(body.total) || transfer.size || 0
  });
  sendJSON(res, 200, { ok: true });
}

async function handleComplete(req, res, id) {
  const body = await readJSON(req);
  const deviceId = String(body.deviceId || '');
  const transfer = transfers.get(id);
  if (!transfer) return sendJSON(res, 404, { error: '传输请求不存在' });
  if (transfer.toId !== deviceId) return sendJSON(res, 403, { error: '无权完成该传输' });
  transfer.status = 'completed';
  broadcast('transfer:update', { id: id, status: transfer.status, error: null });
  setTimeout(() => { removeTransferFiles(transfer); }, 60 * 1000);
  sendJSON(res, 200, { transfer: publicTransfer(transfer) });
}

/* ------------------------------------------------------------------ */
/* 文件下载                                                            */
/* ------------------------------------------------------------------ */

async function handleDownload(req, res, id, url) {
  const deviceId = String(url.searchParams.get('deviceId') || '');
  const transfer = transfers.get(id);
  if (!transfer) return sendJSON(res, 404, { error: '文件不存在或已过期' });
  if (transfer.toId !== deviceId) return sendJSON(res, 403, { error: '无权下载该文件' });
  if (transfer.status !== 'accepted') return sendJSON(res, 409, { error: '传输尚未被接受' });

  let stat;
  try { stat = await fsp.stat(transfer.path); }
  catch (err) { return sendJSON(res, 404, { error: '文件已失效' }); }

  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': contentDisposition(transfer.fileName),
    'Cache-Control': 'no-store'
  });
  fs.createReadStream(transfer.path).pipe(res);
}

/* ------------------------------------------------------------------ */
/* 定时清理                                                            */
/* ------------------------------------------------------------------ */

setInterval(() => {
  const now = Date.now();
  for (const [id, t] of transfers) {
    if (t.status === 'pending' && now - t.createdAt > PENDING_TTL) {
      t.status = 'failed';
      t.error = '等待确认超时';
      await0(removeTransferFiles(t));
      broadcast('transfer:update', { id: id, status: t.status, error: t.error });
    } else if (t.status === 'completed' && now - t.createdAt > FINISHED_TTL) {
      await0(removeTransferFiles(t));
      transfers.delete(id);
    }
  }
}, 60 * 1000);

function await0(promise) { promise.catch(() => {}); }

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用，请用 PORT=其它端口 启动，或关闭占用该端口的程序。');
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  const urls = lanAddresses();
  console.log('');
  console.log('  ╭──────────────────────────────────────────╮');
  console.log('  │  LAN Transfer · 局域网文件互传已启动       │');
  console.log('  ╰──────────────────────────────────────────╯');
  if (urls.length) {
    for (const u of urls) console.log('  访问地址:  http://' + u.address + ':' + PORT + '/');
  } else {
    console.log('  访问地址:  http://localhost:' + PORT + '/');
  }
  console.log('  在同一局域网的其他设备浏览器中打开上面的地址即可互传文件。');
  console.log('  按 Ctrl+C 停止服务。');
  console.log('');
});
