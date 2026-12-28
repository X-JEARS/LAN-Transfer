(function () {
  'use strict';

  var LS_ID = 'lanTransfer.deviceId';
  var LS_NAME = 'lanTransfer.deviceName';

  var el = {
    deviceList: document.getElementById('deviceList'),
    deviceCount: document.getElementById('deviceCount'),
    deviceEmpty: document.getElementById('deviceEmpty'),
    transferList: document.getElementById('transferList'),
    transferEmpty: document.getElementById('transferEmpty'),
    clearBtn: document.getElementById('clearBtn'),
    dropzone: document.getElementById('dropzone'),
    pickBtn: document.getElementById('pickBtn'),
    fileInput: document.getElementById('fileInput'),
    dzTarget: document.getElementById('dzTarget'),
    dzTargetName: document.getElementById('dzTargetName'),
    addrPrimary: document.getElementById('addrPrimary'),
    addrMore: document.getElementById('addrMore'),
    copyBtn: document.getElementById('copyBtn'),
    toasts: document.getElementById('toasts'),
    modalBackdrop: document.getElementById('modalBackdrop'),
    modalSub: document.getElementById('modalSub'),
    modalFileName: document.getElementById('modalFileName'),
    modalFileSize: document.getElementById('modalFileSize'),
    modalIcon: document.getElementById('modalIcon'),
    acceptBtn: document.getElementById('acceptBtn'),
    rejectBtn: document.getElementById('rejectBtn'),
    footPort: document.getElementById('footPort')
  };

  var state = {
    deviceId: '',
    deviceName: '',
    devices: [],
    rows: [],
    targetId: null,
    es: null,
    modalId: null,
    renderQueued: false
  };

  /* ---------------- 工具 ---------------- */

  function guessPlatform() {
    var ua = navigator.userAgent || '';
    if (/Windows/i.test(ua)) return 'Windows 设备';
    if (/Android/i.test(ua)) return 'Android 设备';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS 设备';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac 设备';
    if (/Linux/i.test(ua)) return 'Linux 设备';
    return '我的设备';
  }

  function formatSize(bytes) {
    if (bytes === undefined || bytes === null || isNaN(bytes)) return '—';
    if (bytes < 1024) return bytes + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var v = bytes / 1024;
    var i = 0;
    while (v >= 1024 && i < units.length - 1) { v = v / 1024; i++; }
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
  }

  function fileIcon(name) {
    var ext = String(name || '').split('.').pop().toLowerCase();
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'].indexOf(ext) >= 0) return '🖼';
    if (['mp4', 'mov', 'avi', 'mkv', 'webm', 'flv'].indexOf(ext) >= 0) return '🎬';
    if (['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg'].indexOf(ext) >= 0) return '🎵';
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].indexOf(ext) >= 0) return '🗜';
    if (ext === 'pdf') return '📕';
    if (['doc', 'docx', 'rtf'].indexOf(ext) >= 0) return '📘';
    if (['xls', 'xlsx', 'csv'].indexOf(ext) >= 0) return '📗';
    if (['ppt', 'pptx'].indexOf(ext) >= 0) return '📙';
    return '📄';
  }

  function avatarClass(seed) {
    var sum = 0;
    for (var i = 0; i < seed.length; i++) sum += seed.charCodeAt(i);
    return 'g' + (sum % 4);
  }

  function toast(message, type) {
    var node = document.createElement('div');
    node.className = 'toast' + (type ? ' ' + type : '');
    node.textContent = message;
    el.toasts.appendChild(node);
    setTimeout(function () {
      node.style.transition = 'opacity .25s, transform .25s';
      node.style.opacity = '0';
      node.style.transform = 'translateX(16px)';
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 260);
    }, 3600);
  }

  function scheduleRender() {
    if (state.renderQueued) return;
    state.renderQueued = true;
    requestAnimationFrame(function () {
      state.renderQueued = false;
      renderTransfers();
    });
  }

  function findRow(id) {
    for (var i = 0; i < state.rows.length; i++) {
      if (state.rows[i].id === id) return state.rows[i];
    }
    return null;
  }

  /* ---------------- 设备列表 ---------------- */

  function renderDevices() {
    el.deviceCount.textContent = state.devices.length + ' 台';
    el.deviceList.innerHTML = '';

    var self = null;
    var others = [];
    for (var i = 0; i < state.devices.length; i++) {
      if (state.devices[i].id === state.deviceId) self = state.devices[i];
      else others.push(state.devices[i]);
    }
    if (!self) {
      self = { id: state.deviceId, name: state.deviceName, ip: '', platform: '' };
    }

    el.deviceList.appendChild(buildSelfCard(self));
    for (var j = 0; j < others.length; j++) {
      el.deviceList.appendChild(buildDeviceCard(others[j]));
    }

    el.deviceEmpty.hidden = others.length > 0;

    if (state.targetId && !findDevice(state.targetId)) {
      state.targetId = null;
      renderTarget();
    }
  }

  function findDevice(id) {
    for (var i = 0; i < state.devices.length; i++) {
      if (state.devices[i].id === id) return state.devices[i];
    }
    return null;
  }

  function buildSelfCard(self) {
    var card = document.createElement('div');
    card.className = 'device self';

    var avatar = document.createElement('span');
    avatar.className = 'avatar self';
    avatar.textContent = (self.name || '我').trim().charAt(0).toUpperCase() || '我';
    card.appendChild(avatar);

    var main = document.createElement('div');
    main.className = 'dev-main';

    var input = document.createElement('input');
    input.className = 'dev-rename';
    input.value = self.name || '';
    input.title = '点击可修改本机名称';
    input.addEventListener('change', function () {
      var name = input.value.trim();
      if (!name) { input.value = self.name || ''; return; }
      state.deviceName = name;
      try { localStorage.setItem(LS_NAME, name); } catch (e) {}
      postJSON('/api/devices/rename', { deviceId: state.deviceId, name: name })
        .then(function () { toast('已改名为「' + name + '」', 'ok'); })
        .catch(function (err) { toast('改名失败：' + err.message, 'error'); });
    });
    main.appendChild(input);

    var meta = document.createElement('span');
    meta.className = 'dev-meta';
    meta.textContent = (self.ip || '本机') + (self.platform ? ' · ' + self.platform : '');
    main.appendChild(meta);
    card.appendChild(main);

    var badge = document.createElement('span');
    badge.className = 'badge-self';
    badge.textContent = '本机';
    card.appendChild(badge);

    return card;
  }

  function buildDeviceCard(device) {
    var selected = device.id === state.targetId;
    var card = document.createElement('button');
    card.type = 'button';
    card.className = 'device' + (selected ? ' selected' : '');

    var avatar = document.createElement('span');
    avatar.className = 'avatar ' + avatarClass(device.id);
    avatar.textContent = (device.name || '?').trim().charAt(0).toUpperCase();
    card.appendChild(avatar);

    var main = document.createElement('div');
    main.className = 'dev-main';

    var name = document.createElement('span');
    name.className = 'dev-name';
    name.textContent = device.name;
    name.title = device.name;
    main.appendChild(name);

    var meta = document.createElement('span');
    meta.className = 'dev-meta';
    meta.textContent = (device.ip || '') + (device.platform ? ' · ' + device.platform : '');
    main.appendChild(meta);
    card.appendChild(main);

    var action = document.createElement('span');
    action.className = 'dev-action';
    action.textContent = selected ? '已选择' : '选择';
    card.appendChild(action);

    card.addEventListener('click', function () {
      state.targetId = (state.targetId === device.id) ? null : device.id;
      renderDevices();
      renderTarget();
    });

    return card;
  }

  function renderTarget() {
    var device = state.targetId ? findDevice(state.targetId) : null;
    if (device) {
      el.dzTarget.classList.add('ready');
      el.dzTargetName.textContent = device.name;
    } else {
      el.dzTarget.classList.remove('ready');
      el.dzTargetName.textContent = '尚未选择';
    }
  }

  /* ---------------- 传输记录 ---------------- */

  var STATUS = {
    uploading: '上传中…',
    pending: '等待对方确认',
    accepted: '对方已同意',
    receiving: '接收中…',
    completed: '已完成',
    rejected: '对方已拒绝',
    cancelled: '已取消',
    failed: '传输失败'
  };

  var STATUS_CLASS = {
    uploading: 'warn',
    pending: 'warn',
    accepted: '',
    receiving: '',
    completed: 'ok',
    rejected: 'err',
    cancelled: '',
    failed: 'err'
  };

  function renderTransfers() {
    el.transferList.innerHTML = '';
    var rows = state.rows.slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    el.transferEmpty.hidden = rows.length > 0;
    for (var i = 0; i < rows.length; i++) {
      el.transferList.appendChild(buildRow(rows[i]));
    }
  }

  function buildRow(row) {
    var outgoing = row.fromId === state.deviceId;
    var node = document.createElement('div');
    var active = row.status === 'uploading' || row.status === 'pending' || row.status === 'accepted' || row.status === 'receiving';
    node.className = 'trow' + (active ? ' active' : '') +
      (row.status === 'completed' ? ' done' : '') +
      (row.status === 'failed' || row.status === 'rejected' ? ' failed' : '');

    var icon = document.createElement('div');
    icon.className = 'ticon';
    icon.textContent = fileIcon(row.fileName);
    node.appendChild(icon);

    var body = document.createElement('div');
    body.className = 'tbody';

    var line = document.createElement('div');
    line.className = 'tline';
    var name = document.createElement('strong');
    name.className = 'tname';
    name.textContent = row.fileName;
    name.title = row.fileName;
    line.appendChild(name);
    var size = document.createElement('span');
    size.className = 'tsize';
    size.textContent = formatSize(row.size);
    line.appendChild(size);
    body.appendChild(line);

    var meta = document.createElement('div');
    meta.className = 'tmeta';
    var peer = document.createElement('span');
    peer.textContent = (outgoing ? '→ ' : '← ') + (outgoing ? (row.toName || '目标设备') : (row.fromName || '对方'));
    meta.appendChild(peer);
    var status = document.createElement('span');
    status.className = 'tstatus ' + (STATUS_CLASS[row.status] || '');
    status.textContent = STATUS[row.status] || row.status;
    meta.appendChild(status);
    if (row.error) {
      var err = document.createElement('span');
      err.textContent = row.error;
      meta.appendChild(err);
    }
    body.appendChild(meta);

    var bar = document.createElement('div');
    bar.className = 'tbar';
    var fill = document.createElement('i');
    fill.style.width = Math.round(Math.max(0, Math.min(1, row.progress || 0)) * 100) + '%';
    bar.appendChild(fill);
    body.appendChild(bar);

    node.appendChild(body);

    var actions = document.createElement('div');
    actions.className = 'tactions';
    if (outgoing && (row.status === 'pending' || row.status === 'uploading')) {
      var cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn tiny danger';
      cancel.textContent = '取消';
      cancel.addEventListener('click', function () {
        postJSON('/api/transfer/' + row.id + '/cancel', { deviceId: state.deviceId })
          .then(function () { toast('已取消发送', 'warn'); })
          .catch(function (err) { toast('取消失败：' + err.message, 'error'); });
      });
      actions.appendChild(cancel);
    }
    if (actions.childNodes.length) node.appendChild(actions);

    return node;
  }

  /* ---------------- SSE ---------------- */

  function connect() {
    var query = 'deviceId=' + encodeURIComponent(state.deviceId) + '&name=' + encodeURIComponent(state.deviceName);
    var es = new EventSource('/events?' + query);
    state.es = es;

    es.addEventListener('devices', function (e) {
      try {
        var data = JSON.parse(e.data);
        state.devices = data.devices || [];
        renderDevices();
        renderTarget();
      } catch (err) { /* 忽略脏数据 */ }
    });

    es.addEventListener('transfer:new', function (e) {
      try { onTransferNew(JSON.parse(e.data)); } catch (err) {}
    });

    es.addEventListener('transfer:update', function (e) {
      try { onTransferUpdate(JSON.parse(e.data)); } catch (err) {}
    });

    es.addEventListener('transfer:progress', function (e) {
      try { onProgress(JSON.parse(e.data)); } catch (err) {}
    });

    es.onerror = function () {
      /* EventSource 会自动重连 */
    };
  }

  function onTransferNew(payload) {
    var t = payload && payload.transfer;
    if (!t) return;

    var existing = findRow(t.id);
    if (existing) {
      mergeRow(existing, t);
      renderTransfers();
      return;
    }

    var temp = null;
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i];
      if (r.temp && r.fromId === t.fromId && r.fileName === t.fileName) { temp = r; break; }
    }
    if (temp) {
      delete temp.temp;
      mergeRow(temp, t);
      renderTransfers();
      return;
    }

    var row = { id: t.id, progress: 0 };
    mergeRow(row, t);
    state.rows.push(row);
    renderTransfers();

    if (t.toId === state.deviceId) showModal(t);
  }

  function mergeRow(row, t) {
    row.id = t.id;
    row.fileName = t.fileName;
    row.size = t.size || row.size;
    row.fromId = t.fromId;
    row.fromName = t.fromName;
    row.toId = t.toId;
    row.toName = t.toName;
    row.status = t.status;
    row.createdAt = t.createdAt || row.createdAt;
    if (t.error) row.error = t.error;
    if (row.status === 'completed') row.progress = 1;
  }

  function onTransferUpdate(payload) {
    var row = findRow(payload.id);
    if (!row) return;
    row.status = payload.status;
    if (payload.error) row.error = payload.error;
    if (payload.status === 'completed') row.progress = 1;
    renderTransfers();

    if (payload.status === 'accepted' && row.toId === state.deviceId) {
      startDownload(row);
    }
    if (payload.status === 'rejected') {
      toast('对方拒绝了文件传输', 'warn');
    }
    if (payload.status === 'completed') {
      toast('传输完成：' + row.fileName, 'ok');
    }
  }

  function onProgress(payload) {
    var row = findRow(payload.id);
    if (!row) return;
    var total = payload.total || row.size || 0;
    if (payload.phase === 'upload') {
      row.progress = total ? payload.sent / total : 0;
      if (total) row.size = total;
    } else if (payload.phase === 'download') {
      row.progress = total ? payload.sent / total : 0;
      row.status = 'receiving';
    }
    scheduleRender();
  }

  /* ---------------- 发送 ---------------- */

  function uploadFiles(files) {
    if (!files || !files.length) return;

    if (!state.targetId) {
      toast('请先在「在线设备」里选择接收方', 'warn');
      shakeDropzone();
      return;
    }
    var target = findDevice(state.targetId);
    if (!target) {
      toast('目标设备已离线，请重新选择', 'warn');
      state.targetId = null;
      renderDevices();
      renderTarget();
      shakeDropzone();
      return;
    }

    for (var i = 0; i < files.length; i++) {
      uploadOne(files[i], target);
    }
  }

  function uploadOne(file, target) {
    var row = {
      id: 'temp-' + Math.random().toString(36).slice(2),
      temp: true,
      fileName: file.name,
      size: file.size,
      fromId: state.deviceId,
      fromName: state.deviceName,
      toId: target.id,
      toName: target.name,
      status: 'uploading',
      createdAt: Date.now(),
      progress: 0
    };
    state.rows.push(row);
    renderTransfers();

    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/transfer');
    xhr.setRequestHeader('x-device-id', state.deviceId);
    xhr.setRequestHeader('x-target-id', target.id);
    xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    xhr.responseType = 'json';

    xhr.upload.onprogress = function (e) {
      if (!e.lengthComputable) return;
      row.progress = e.loaded / e.total;
      scheduleRender();
    };
    xhr.onload = function () {
      var data = xhr.response || {};
      if (xhr.status >= 200 && xhr.status < 300 && data.transfer) {
        delete row.temp;
        mergeRow(row, data.transfer);
        renderTransfers();
        toast('已向「' + target.name + '」发起传输：' + file.name, 'ok');
      } else {
        row.status = 'failed';
        row.error = data.error || ('HTTP ' + xhr.status);
        renderTransfers();
        toast('发送失败：' + row.error, 'error');
      }
    };
    xhr.onerror = function () {
      row.status = 'failed';
      row.error = '网络错误';
      renderTransfers();
    };
    xhr.onabort = function () {
      row.status = 'cancelled';
      renderTransfers();
    };
    xhr.send(file);
  }

  /* ---------------- 接收 ---------------- */

  function startDownload(row) {
    if (row._downloading) return;
    row._downloading = true;
    row.status = 'receiving';
    row.progress = 0;
    renderTransfers();

    var lastReport = 0;

    fetch('/api/transfer/' + row.id + '/download?deviceId=' + encodeURIComponent(state.deviceId))
      .then(function (res) {
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            throw new Error(data.error || ('HTTP ' + res.status));
          });
        }
        var total = Number(res.headers.get('content-length') || row.size || 0);
        var reader = res.body.getReader();
        var chunks = [];
        var received = 0;

        function pump() {
          return reader.read().then(function (part) {
            if (part.done) return null;
            chunks.push(part.value);
            received += part.value.length;
            if (total) row.progress = received / total;
            var now = Date.now();
            if (now - lastReport > 300) {
              lastReport = now;
              scheduleRender();
              postJSON('/api/transfer/' + row.id + '/progress', {
                deviceId: state.deviceId, sent: received, total: total
              }).catch(function () {});
            }
            return pump();
          });
        }
        return pump().then(function () {
          var blob = new Blob(chunks, { type: 'application/octet-stream' });
          saveBlob(blob, row.fileName);
          row.status = 'completed';
          row.progress = 1;
          return postJSON('/api/transfer/' + row.id + '/complete', { deviceId: state.deviceId });
        });
      })
      .then(function () {
        toast('已接收并保存：' + row.fileName, 'ok');
      })
      .catch(function (err) {
        row.status = 'failed';
        row.error = err.message;
        toast('接收失败：' + err.message, 'error');
      })
      .then(function () {
        row._downloading = false;
        renderTransfers();
      });
  }

  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  /* ---------------- 接收确认弹窗 ---------------- */

  function showModal(t) {
    state.modalId = t.id;
    el.modalSub.textContent = t.fromName + ' 想发送一个文件给你，是否允许接收？';
    el.modalFileName.textContent = t.fileName;
    el.modalFileName.title = t.fileName;
    el.modalFileSize.textContent = formatSize(t.size);
    el.modalIcon.textContent = fileIcon(t.fileName);
    el.modalBackdrop.hidden = false;
  }

  function closeModal() {
    state.modalId = null;
    el.modalBackdrop.hidden = true;
  }

  el.acceptBtn.addEventListener('click', function () {
    var id = state.modalId;
    if (!id) return;
    closeModal();
    postJSON('/api/transfer/' + id + '/respond', { deviceId: state.deviceId, accept: true })
      .then(function () {
        var row = findRow(id);
        if (row) startDownload(row);
      })
      .catch(function (err) { toast('操作失败：' + err.message, 'error'); });
  });

  el.rejectBtn.addEventListener('click', function () {
    var id = state.modalId;
    if (!id) return;
    closeModal();
    postJSON('/api/transfer/' + id + '/respond', { deviceId: state.deviceId, accept: false })
      .catch(function (err) { toast('操作失败：' + err.message, 'error'); });
  });

  /* ---------------- 拖拽 / 选择文件 ---------------- */

  function shakeDropzone() {
    el.dropzone.classList.remove('shake');
    void el.dropzone.offsetWidth;
    el.dropzone.classList.add('shake');
    setTimeout(function () { el.dropzone.classList.remove('shake'); }, 500);
  }

  var dragDepth = 0;

  el.dropzone.addEventListener('dragenter', function (e) {
    e.preventDefault();
    dragDepth++;
    el.dropzone.classList.add('over');
  });

  el.dropzone.addEventListener('dragover', function (e) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  el.dropzone.addEventListener('dragleave', function (e) {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dropzone.classList.remove('over');
  });

  el.dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    el.dropzone.classList.remove('over');
    var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files) : [];
    uploadFiles(files);
  });

  document.addEventListener('dragover', function (e) { e.preventDefault(); });
  document.addEventListener('drop', function (e) {
    e.preventDefault();
    if (el.dropzone.contains(e.target)) return;
    var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files) : [];
    if (files.length) uploadFiles(files);
  });

  el.dropzone.addEventListener('click', function (e) {
    if (e.target.closest('button')) return;
    el.fileInput.click();
  });

  el.pickBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    el.fileInput.click();
  });

  el.fileInput.addEventListener('change', function () {
    var files = Array.prototype.slice.call(el.fileInput.files || []);
    el.fileInput.value = '';
    uploadFiles(files);
  });

  document.addEventListener('paste', function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    var files = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file') {
        var f = items[i].getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) { e.preventDefault(); uploadFiles(files); }
  });

  /* ---------------- 其它 ---------------- */

  el.clearBtn.addEventListener('click', function () {
    state.rows = state.rows.filter(function (r) {
      return r.status !== 'completed' && r.status !== 'cancelled' && r.status !== 'failed' && r.status !== 'rejected';
    });
    renderTransfers();
  });

  el.copyBtn.addEventListener('click', function () {
    var text = el.addrPrimary.textContent;
    if (!text || text === '正在获取…') return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('已复制访问地址', 'ok');
      }).catch(function () {
        toast('复制失败，请手动选择地址', 'warn');
      });
    } else {
      toast('请手动复制地址栏内容', 'warn');
    }
  });

  function postJSON(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        return data;
      });
    });
  }

  function loadNetwork() {
    fetch('/api/network').then(function (r) { return r.json(); }).then(function (data) {
      var addresses = data.addresses || [];
      el.footPort.textContent = data.port;
      if (addresses.length) {
        el.addrPrimary.textContent = 'http://' + addresses[0].address + ':' + data.port + '/';
        var rest = addresses.slice(1).map(function (a) {
          return '<code>http://' + a.address + ':' + data.port + '/</code>';
        });
        el.addrMore.innerHTML = rest.join('');
      } else {
        el.addrPrimary.textContent = 'http://localhost:' + data.port + '/';
      }
    }).catch(function () {
      el.addrPrimary.textContent = '获取地址失败';
    });
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    var savedId = '';
    var savedName = '';
    try {
      savedId = localStorage.getItem(LS_ID) || '';
      savedName = localStorage.getItem(LS_NAME) || '';
    } catch (e) {}

    state.deviceId = savedId || (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
    state.deviceName = savedName || guessPlatform();
    try {
      localStorage.setItem(LS_ID, state.deviceId);
      localStorage.setItem(LS_NAME, state.deviceName);
    } catch (e) {}

    renderDevices();
    renderTransfers();
    renderTarget();
    loadNetwork();
    connect();
  }

  init();
})();
