#!/usr/bin/env node
// Loopback reverse proxy for the Hermes web dashboard (TASK-280).
// Hermes refuses any Host that is not loopback and turns on its password gate once a public URL is declared. Tailscale Serve
// keeps the browser's Host, so this proxy sits between Serve and the ssh tunnel and presents Hermes a loopback Host and Origin.
// Listens on 127.0.0.1 only; the tailnet is the gate (same as the dashboard). Usage: host-proxy.js [listenPort] [targetPort]
import http from 'node:http';
import net from 'node:net';
const LISTEN = Number(process.argv[2] || process.env.HERMES_PROXY_PORT || 19120);
const TARGET = Number(process.argv[3] || process.env.HERMES_TUNNEL_PORT || 19119);
const LOCAL = `127.0.0.1:${TARGET}`;

function rewrite(headers) {
  const h = { ...headers, host: LOCAL };
  if (h.origin) h.origin = `http://${LOCAL}`;
  delete h['x-forwarded-for']; delete h['x-forwarded-host']; delete h['x-forwarded-proto'];
  return h;
}

const server = http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: TARGET, method: req.method, path: req.url, headers: rewrite(req.headers) }, (r) => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('hermes tunnel down'); });
  req.pipe(up);
});

server.on('upgrade', (req, sock, head) => {
  const up = net.connect(TARGET, '127.0.0.1', () => {
    const h = rewrite(req.headers);
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    sock.pipe(up).pipe(sock);
  });
  up.on('error', () => sock.destroy());
  sock.on('error', () => up.destroy());
});

server.listen(LISTEN, '127.0.0.1');
