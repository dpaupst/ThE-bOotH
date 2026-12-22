// The Booth — public guest/DJ song-request server.
// Zero dependencies, Node built-ins only. Events are persisted to
// data/events.json (local file + GitHub repo copy) so a server restart or
// redeploy no longer wipes the live event. If persistence fails, the app
// keeps serving from memory — it never breaks because a save failed.
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8471;
const PUBLIC_DIR = path.join(__dirname, 'public');

// ---- persistence config (env vars; never commit secrets) ----
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'events.json'); // data/events.json
const GH_TOKEN = process.env.GH_TOKEN || '';
const GH_REPO = process.env.GH_REPO || 'dpaupst/ThE-bOotH';
const GH_BRANCH = process.env.GH_BRANCH || 'main';
const GH_PATH = process.env.GH_PATH || 'data/events.json';
// Raw base is overridable for local testing only; production default is raw.githubusercontent.com.
const GH_RAW_BASE = process.env.GH_RAW_BASE || 'https://raw.githubusercontent.com';
const MAX_EVENTS = 20; // prune store to the latest ~20 events
const SAVE_DEBOUNCE_MS = 3000;

// ---- store ----
const events = new Map(); // code -> event
let seq = 0;

// ---- persistence ----
// Store shape on disk / in the repo: { "seq": 0, "events": [ ...event objects... ] }
// Events are pruned to the latest MAX_EVENTS by createdAt.

function snapshot() {
  const list = [...events.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_EVENTS);
  return { seq, events: list };
}

function loadSnapshot(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.events)) return false;
  events.clear();
  for (const ev of data.events) {
    if (!ev || typeof ev.code !== 'string' || typeof ev.name !== 'string') continue;
    if (!Array.isArray(ev.requests)) ev.requests = [];
    if (!Array.isArray(ev.blockedGuests)) ev.blockedGuests = [];
    if (typeof ev.createdAt !== 'number') ev.createdAt = Date.now();
    if (typeof ev.updatedAt !== 'number') ev.updatedAt = ev.createdAt;
    events.set(String(ev.code).toUpperCase(), ev);
  }
  if (typeof data.seq === 'number' && data.seq > seq) seq = data.seq;
  // Make sure seq is ahead of any request id counter embedded in stored ids.
  for (const ev of events.values()) {
    for (const r of ev.requests) {
      const m = /^r(\d+)/.exec(String(r && r.id || ''));
      if (m && Number(m[1]) > seq) seq = Number(m[1]);
    }
  }
  return true;
}

function newestUpdatedAt(data) {
  if (!data || !Array.isArray(data.events) || !data.events.length) return 0;
  return Math.max(...data.events.map((ev) => (ev && typeof ev.updatedAt === 'number' ? ev.updatedAt : ev && ev.createdAt) || 0));
}

function loadLocal() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return loadSnapshot(JSON.parse(raw));
  } catch (e) {
    return false; // missing or corrupt file: start empty, never crash boot
  }
}

function saveLocal() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = DATA_FILE + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(snapshot()));
    fs.renameSync(tmp, DATA_FILE); // atomic: readers never see a half-written file
    return true;
  } catch (e) {
    console.error('[persist] local save failed:', e.message);
    return false;
  }
}

// Minimal promise wrapper around Node's built-in http/https.
// Picks the client from the URL scheme (https in production; http only
// when GH_RAW_BASE points at a local test server).
function httpsJson(url, options, body) {
  const client = String(url).startsWith('http://') ? http : https;
  return new Promise((resolve, reject) => {
    const req = client.request(url, { ...options, timeout: 8000 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// Fetch the repo copy of the store (public repo: no auth needed for reads).
async function fetchRemoteSnapshot() {
  const url = `${GH_RAW_BASE}/${GH_REPO}/${GH_BRANCH}/${GH_PATH}`;
  const { status, body } = await httpsJson(url, { method: 'GET' });
  if (status !== 200) throw new Error(`remote store fetch failed: HTTP ${status}`);
  const data = JSON.parse(body);
  if (!data || !Array.isArray(data.events)) throw new Error('remote store has bad shape');
  return data;
}

// Compare the repo copy with what we loaded locally; adopt the repo copy
// when it is newer. Runs in the background after boot — never blocks startup.
async function syncFromRemote() {
  try {
    const remote = await fetchRemoteSnapshot();
    const local = snapshot();
    if (remote.events.length && newestUpdatedAt(remote) > newestUpdatedAt(local)) {
      if (loadSnapshot(remote)) {
        saveLocal();
        console.log(`[persist] restored ${remote.events.length} event(s) from GitHub`);
      }
    }
  } catch (e) {
    console.error('[persist] remote restore skipped:', e.message);
  }
}

// Push the current store to the repo via the GitHub Contents API.
// Serialized + debounced; a failure only logs — the app keeps serving.
let saveTimer = null;
let saveRunning = false;
let saveQueued = false;

async function pushRemoteOnce() {
  const baseOpts = {
    headers: {
      'User-Agent': 'the-booth-server',
      Authorization: `Bearer ${GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
  };
  const url = `https://api.github.com/repos/${GH_REPO}/contents/${GH_PATH}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const get = await httpsJson(`${url}?ref=${encodeURIComponent(GH_BRANCH)}`, { method: 'GET', ...baseOpts });
    let sha;
    if (get.status === 200) {
      try { sha = JSON.parse(get.body).sha; } catch (e) { /* fall through */ }
    } else if (get.status !== 404) {
      throw new Error(`GitHub read failed: HTTP ${get.status}`);
    }
    const putBody = JSON.stringify({
      message: 'booth: save live event',
      content: Buffer.from(JSON.stringify(snapshot())).toString('base64'),
      branch: GH_BRANCH,
      ...(sha ? { sha } : {}),
    });
    const put = await httpsJson(url, { method: 'PUT', ...baseOpts }, putBody);
    if (put.status === 200 || put.status === 201) return;
    if (put.status === 409 && attempt === 0) continue; // SHA changed under us: re-read and retry once
    throw new Error(`GitHub write failed: HTTP ${put.status}`);
  }
}

async function runRemotePush() {
  if (!GH_TOKEN) return; // local-file-only mode
  if (saveRunning) { saveQueued = true; return; }
  saveRunning = true;
  try {
    await pushRemoteOnce();
  } catch (e) {
    console.error('[persist] GitHub save failed (serving from memory + local file):', e.message);
  } finally {
    saveRunning = false;
    if (saveQueued) { saveQueued = false; schedulePersist(); }
  }
}

function schedulePersist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(runRemotePush, SAVE_DEBOUNCE_MS);
}

// Call after every mutation: local save now, GitHub save debounced.
function persist() {
  saveLocal();
  schedulePersist();
}

function touch(ev) {
  ev.updatedAt = Date.now();
}

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion

function newCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (events.has(code));
  return code;
}

// Requests carry the sending phone's identity (guestKey) server-side so
// the DJ can block that phone; never expose it in API responses.
function publicRequest(r) {
  if (!r || typeof r !== 'object') return r;
  const { guestKey, ...rest } = r;
  return rest;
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

// ---- per-phone request rate limit ----
// Max 6 accepted request submissions per guest per rolling hour, per
// event (Doug's rule, Dec 13). Duplicates that bump the ×count count
// toward the 6. Guests are identified by the persistent guest id the
// guest page keeps in localStorage (same phone = same id); requests
// without one fall back to IP. Counters live in memory only — a
// restart resets them, which is fine for a party.
const RATE_LIMIT = 6;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const rateHits = new Map(); // "CODE|guest" -> [timestamps]

// Per-phone identity: the persistent guest id from localStorage when the
// guest page sends one, IP as fallback. Shared by the rate limit and by
// DJ blocking, so a refresh keeps the same identity for both.
function guestIdentity(req, body) {
  const gid = String((body && body.guestId) || '').trim().slice(0, 64);
  if (gid) return 'g:' + gid;
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return 'ip:' + (fwd || req.socket.remoteAddress || 'unknown');
}

function rateKey(req, ev, body) {
  return ev.code + '|' + guestIdentity(req, body);
}

function rateLimited(key) {
  const now = Date.now();
  const hits = (rateHits.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  rateHits.set(key, hits);
  return hits.length >= RATE_LIMIT;
}

function rateRecord(key) {
  const hits = rateHits.get(key) || [];
  hits.push(Date.now());
  rateHits.set(key, hits);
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
      const ev = { code, name, createdAt: Date.now(), updatedAt: Date.now(), endedAt: null, requests: [], blockedGuests: [], tipEmail: String(body.tipEmail || '').trim().slice(0, 120)};
      events.set(code, ev);
      persist();
      return sendJson(res, 201, { event: publicEvent(ev) });
    }

    const m = p.match(/^\/api\/events\/([A-Za-z0-9]+)(\/requests(?:\/([A-Za-z0-9-]+))?(?:\/(accept|decline|play|played|skip|requeue|remove|block))?|\/end)?$/);
    if (m) {
      const ev = findEvent(m[1]);
      if (!ev) return sendJson(res, 404, { error: 'Event not found. Check the party code.' });
      const sub = m[2] || '';

      if (sub === '/end' && req.method === 'POST') {
        ev.endedAt = Date.now();
        touch(ev);
        persist();
        return sendJson(res, 200, { event: publicEvent(ev) });
      }

      if (sub === '' && req.method === 'GET') {
        return sendJson(res, 200, { event: publicEvent(ev) });
      }

      if (sub === '/requests' && req.method === 'GET') {
        return sendJson(res, 200, { event: publicEvent(ev), requests: ev.requests.map(publicRequest) });
      }

      if (sub === '/requests' && req.method === 'POST') {
        if (ev.endedAt) return sendJson(res, 410, { error: 'This event has ended.' });
        const body = await readBody(req);
        const song = String(body.song || '').trim().slice(0, 120);
        const artist = String(body.artist || '').trim().slice(0, 120);
        const from = String(body.from || '').trim().slice(0, 60);
        if (!song) return sendJson(res, 400, { error: 'Song title is required.' });
        const identity = guestIdentity(req, body);
        if (!Array.isArray(ev.blockedGuests)) ev.blockedGuests = [];
        if (ev.blockedGuests.includes(identity)) {
          return sendJson(res, 403, { error: "You can't send requests to this event." });
        }
        const rKey = rateKey(req, ev, body);
        if (rateLimited(rKey)) {
          return sendJson(res, 429, { error: "You've hit 6 requests this hour — try again in a bit." });
        }
        // Duplicate handling: same song+artist already pending/accepted
        // stays in its spot — bump its count (×2, ×3, ...) instead of
        // adding a second queue entry. Same id/status, so anything keyed
        // on request ids (e.g. the Spotify sync) still sees it once.
        const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const dup = ev.requests.find((x) =>
          (x.status === 'pending' || x.status === 'accepted') &&
          norm(x.song) === norm(song) && norm(x.artist) === norm(artist));
        if (dup) {
          dup.count = (typeof dup.count === 'number' && dup.count >= 1 ? dup.count : 1) + 1;
          rateRecord(rKey);
          touch(ev);
          persist();
          return sendJson(res, 201, { request: publicRequest(dup), duplicate: true });
        }
        const r = {
          id: 'r' + (++seq) + Date.now().toString(36),
          song, artist, from, status: 'pending', createdAt: Date.now(), count: 1, guestKey: identity,
        };
        ev.requests.push(r);
        rateRecord(rKey);
        touch(ev);
        persist();
        return sendJson(res, 201, { request: publicRequest(r) });
      }

      if (m[3] && m[4] && req.method === 'POST') {
        const r = ev.requests.find((x) => x.id === m[3]);
        if (!r) return sendJson(res, 404, { error: 'Request not found.' });
        const action = m[4];
        if (action === 'block') {
          // Ban the phone that sent this request for the rest of the
          // event. Requests from before blocking existed have no stored
          // identity, so there is no phone to ban for those.
          if (!r.guestKey) {
            return sendJson(res, 400, { error: "Can't block this guest \u2014 this request came in before blocking was added. New requests can be blocked." });
          }
          if (!Array.isArray(ev.blockedGuests)) ev.blockedGuests = [];
          if (!ev.blockedGuests.includes(r.guestKey)) ev.blockedGuests.push(r.guestKey);
          const before = ev.requests.length;
          ev.requests = ev.requests.filter((x) => !(x.guestKey === r.guestKey && x.status === 'pending'));
          touch(ev);
          persist();
          return sendJson(res, 200, { blocked: true, removed: before - ev.requests.length, request: publicRequest(r), event: publicEvent(ev) });
        }
        if (action === 'accept') r.status = 'accepted';
        else if (action === 'decline') r.status = 'declined';
        else if (action === 'play') r.status = 'playing';
        else if (action === 'played') r.status = 'played';
        else if (action === 'skip') r.status = 'skipped';
        else if (action === 'requeue') r.status = 'pending';
        else if (action === 'remove') ev.requests = ev.requests.filter((x) => x.id !== r.id);
        touch(ev);
        persist();
        return sendJson(res, 200, { request: publicRequest(r), event: publicEvent(ev) });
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

// ---- boot: restore from the local file first, then the repo copy ----
const restoredLocal = loadLocal();
if (restoredLocal) console.log(`[persist] restored ${events.size} event(s) from local data/events.json`);
if (!GH_TOKEN) console.log('[persist] GH_TOKEN not set — running in local-file-only mode (events survive restarts, but not redeploys)');

server.listen(PORT, '0.0.0.0', () => {
  console.log(`The Booth listening on http://0.0.0.0:${PORT}`);
  syncFromRemote(); // background: adopt the repo copy if it is newer
});
