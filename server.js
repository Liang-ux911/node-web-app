const http = require('http');
const net = require('net');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const UUID = (process.env.UUID || '00000000-0000-4000-8000-000000000000').replace(/-/g, '');
const WS_PATH = process.env.WS_PATH || '/ws';

function uuidBytes(hex) {
  const b = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
}
const UUID_BUF = uuidBytes(UUID);

function subLink(host, remark) {
  const uuid = process.env.UUID || '00000000-0000-4000-8000-000000000000';
  const params = new URLSearchParams({
    encryption: 'none',
    security: 'tls',
    sni: host,
    type: 'ws',
    host: host,
    path: WS_PATH,
  });
  return `vless://${uuid}@${host}:443?${params.toString()}#${encodeURIComponent(remark)}`;
}

function clashYaml(entries) {
  const uuid = process.env.UUID || '00000000-0000-4000-8000-000000000000';
  const proxies = entries.map(e => [
    `  - name: "${e.remark}"`,
    '    type: vless',
    `    server: ${e.host}`,
    '    port: 443',
    `    uuid: ${uuid}`,
    '    network: ws',
    '    tls: true',
    '    udp: false',
    `    servername: ${e.host}`,
    '    ws-opts:',
    `      path: ${WS_PATH}`,
    '      headers:',
    `        Host: ${e.host}`,
  ].join('\n')).join('\n');
  const names = entries.map(e => `      - "${e.remark}"`).join('\n');
  return [
    'mixed-port: 7890',
    'allow-lan: false',
    'mode: rule',
    'log-level: info',
    'proxies:',
    proxies,
    'proxy-groups:',
    '  - name: "节点选择"',
    '    type: select',
    '    proxies:',
    names,
    '      - DIRECT',
    'rules:',
    '  - MATCH,节点选择',
    '',
  ].join('\n');
}

function subEntries(req) {
  const hostsEnv = process.env.SUB_HOSTS || '';
  let entries = hostsEnv.split(',').map(s => s.trim()).filter(Boolean).map(pair => {
    const [host, remark] = pair.split('|');
    return { host, remark: remark || host };
  });
  if (entries.length === 0) {
    const own = process.env.RAILWAY_PUBLIC_DOMAIN || req.headers.host;
    entries = [{ host: own, remark: '节点' }];
  }
  return entries;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  } else if (url.pathname === '/sub') {
    const entries = subEntries(req);
    const body = entries.map(e => subLink(e.host, e.remark)).join('\n');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(Buffer.from(body).toString('base64'));
  } else if (url.pathname === '/clash') {
    res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
    res.end(clashYaml(subEntries(req)));
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== WS_PATH) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

wss.on('connection', ws => {
  let tcp = null;
  let headerBuf = Buffer.alloc(0);
  let established = false;

  ws.on('message', data => {
    if (established) {
      if (tcp && !tcp.destroyed) tcp.write(data);
      return;
    }
    headerBuf = Buffer.concat([headerBuf, data]);
    if (headerBuf.length < 1 + 16 + 1) return;
    const version = headerBuf[0];
    const uuid = headerBuf.subarray(1, 17);
    if (!uuid.equals(UUID_BUF)) { ws.close(); return; }
    const addonsLen = headerBuf[17];
    let off = 18 + addonsLen;
    if (headerBuf.length < off + 1 + 2 + 1) return;
    const cmd = headerBuf[off]; off += 1;
    if (cmd !== 1) { ws.close(); return; }
    const port = headerBuf.readUInt16BE(off); off += 2;
    const addrType = headerBuf[off]; off += 1;
    let host;
    if (addrType === 1) {
      if (headerBuf.length < off + 4) return;
      host = Array.from(headerBuf.subarray(off, off + 4)).join('.'); off += 4;
    } else if (addrType === 2) {
      if (headerBuf.length < off + 1) return;
      const len = headerBuf[off]; off += 1;
      if (headerBuf.length < off + len) return;
      host = headerBuf.subarray(off, off + len).toString('utf8'); off += len;
    } else if (addrType === 3) {
      if (headerBuf.length < off + 16) return;
      const parts = [];
      for (let i = 0; i < 16; i += 2) parts.push(headerBuf.readUInt16BE(off + i).toString(16));
      host = parts.join(':'); off += 16;
    } else { ws.close(); return; }

    const payload = headerBuf.subarray(off);
    established = true;
    tcp = net.connect(port, host, () => {
      ws.send(Buffer.from([version, 0]));
      if (payload.length) tcp.write(payload);
    });
    tcp.on('data', chunk => { if (ws.readyState === ws.OPEN) ws.send(chunk); });
    tcp.on('error', () => { try { ws.close(); } catch {} });
    tcp.on('close', () => { try { ws.close(); } catch {} });
  });

  ws.on('close', () => { if (tcp) tcp.destroy(); });
  ws.on('error', () => { if (tcp) tcp.destroy(); });
});

server.listen(PORT, () => console.log('listening on ' + PORT));
