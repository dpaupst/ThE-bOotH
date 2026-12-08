// The Booth — public guest/DJ song-request server.
// Zero dependencies, Node built-ins only. In-memory store (events live
// while this process runs; restart the server and events are gone).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8471;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---- store ----
const events = new Map(); // code -> event
let seq = 0;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

function newCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (events.has(code));
  return code;
}

function publicEvent(ev) {
  return { code: ev.code, name: ev.name, createdAt: ev.createdAt, ended: !!ev.endedAt, requestCount: ev.requests.length , tipEmail: ev.tipEmail || ''};
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 20000) req.destroy(); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function findEvent(code) {
  if (!code) return null;
  return events.get(String(code).toUpperCase()) || null;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // ---- API ----
    if (p === '/api/events' && req.method === 'GET') {
      const q = (url.searchParams.get('search') || '').trim().toLowerCase();
      const list = [...events.values()]
        .filter((ev) => !ev.endedAt)
        .filter((ev) => !q || ev.name.toLowerCase().includes(q) || ev.code.toLowerCase().startsWith(q))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(publicEvent);
      return sendJson(res, 200, { events: list });
    }

    if (p === '/api/events' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 80);
      if (!name) return sendJson(res, 400, { error: 'Event name is required.' });
      const code = newCode();
      const ev = { code, name, createdAt: Date.now(), endedAt: null, requests: [] , tipEmail: String(body.tipEmail || '').trim().slice(0, 120)};
      events.set(code, ev);
      return sendJson(res, 201, { event: publicEvent(ev) });
    }

    const m = p.match(/^\/api\/events\/([A-Za-z0-9]+)(\/requests(?:\/([A-Za-z0-9-]+))?(?:\/(accept|decline|play|played|skip|requeue|remove))?|\/end)?$/);
    if (m) {
      const ev = findEvent(m[1]);
      if (!ev) return sendJson(res, 404, { error: 'Event not found. Check the party code.' });
      const sub = m[2] || '';

      if (sub === '/end' && req.method === 'POST') {
        ev.endedAt = Date.now();
        return sendJson(res, 200, { event: publicEvent(ev) });
      }

      if (sub === '' && req.method === 'GET') {
        return sendJson(res, 200, { event: publicEvent(ev) });
      }

      if (sub === '/requests' && req.method === 'GET') {
        return sendJson(res, 200, { event: publicEvent(ev), requests: ev.requests });
      }

      if (sub === '/requests' && req.method === 'POST') {
        if (ev.endedAt) return sendJson(res, 410, { error: 'This event has ended.' });
        const body = await readBody(req);
        const song = String(body.song || '').trim().slice(0, 120);
        const artist = String(body.artist || '').trim().slice(0, 120);
        const from = String(body.from || '').trim().slice(0, 60);
        if (!song) return sendJson(res, 400, { error: 'Song title is required.' });
        const r = {
          id: 'r' + (++seq) + Date.now().toString(36),
          song, artist, from, status: 'pending', createdAt: Date.now(),
        };
        ev.requests.push(r);
        return sendJson(res, 201, { request: r });
      }

      if (m[3] && m[4] && req.method === 'POST') {
        const r = ev.requests.find((x) => x.id === m[3]);
        if (!r) return sendJson(res, 404, { error: 'Request not found.' });
        const action = m[4];
        if (action === 'accept') r.status = 'accepted';
        else if (action === 'decline') r.status = 'declined';
        else if (action === 'play') r.status = 'playing';
        else if (action === 'played') r.status = 'played';
        else if (action === 'skip') r.status = 'skipped';
        else if (action === 'requeue') r.status = 'pending';
        else if (action === 'remove') ev.requests = ev.requests.filter((x) => x.id !== r.id);
        return sendJson(res, 200, { request: r, event: publicEvent(ev) });
      }

      return sendJson(res, 404, { error: 'Not found.' });
    }

    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found.' });

    // ---- static ----
    let file = p === '/' ? '/index.html' : p;
    const filePath = path.join(PUBLIC_DIR, decodeURIComponent(file));
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
    const ext = path.extname(filePath);
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
    fs.readFile(filePath, (err, data) => {
      if (err) {
        // SPA fallback: unknown paths go to the home page so ?event= links work
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, data2) => {
          if (err2) { res.writeHead(404); return res.end('Not found'); }
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(data2);
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (e) {
    sendJson(res, 500, { error: 'Server error.' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`The Booth listening on http://0.0.0.0:${PORT}`);
});
