'use strict';
// Cadence Checklist server. No dependencies: Node 18 or newer.
// Stores every activity in one JSON file so all systems see the same list.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const DATA_FILE = path.join(DATA_DIR, 'activities.json');
const PAGE_FILE = path.join(__dirname, 'public', 'index.html');
const USER = process.env.CADENCE_USER || '';
const PASS = process.env.CADENCE_PASS || '';
const MAX_BODY = 64 * 1024;
const MAX_ITEMS = 5000;
const INTERVALS = new Set(['hourly', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'once']);
const KINDS = new Set(['scheduled', 'daily', 'todo']);
const CHANGES = new Set(['more', 'less', 'skip']);
const ACTIONS = new Set(['done', 'skipped']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// ---------- storage ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
let state = { rev: 0, items: {} };
try {
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  if (raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object') {
    state = { rev: Number(raw.rev) || 0, items: raw.items };
  }
} catch (e) {
  if (e.code !== 'ENOENT') {
    // Refuse to start rather than overwrite a file we could not read.
    console.error('Could not read ' + DATA_FILE + ': ' + e.message);
    process.exit(1);
  }
}
function save() {
  state.rev += 1;
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, DATA_FILE);
}

// ---------- validation ----------
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isDate = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const FIELDS = {
  name: v => typeof v === 'string' && v.trim().length >= 1 && v.length <= 120,
  tag: v => typeof v === 'string' && v.length <= 40,
  interval: v => INTERVALS.has(v),
  start: isNum,
  end: v => v === null || isDate(v),
  handled: v => v === null || isNum(v),
  handledAction: v => v === null || ACTIONS.has(v),
  prevHandled: v => v === null || isNum(v),
  prevAction: v => v === null || ACTIONS.has(v),
  created: isNum,
  example: v => typeof v === 'boolean',
  kind: v => KINDS.has(v),
  perDay: v => Number.isInteger(v) && v >= 1 && v <= 3,
  count: v => Number.isInteger(v) && v >= 0 && v <= 3,
  day: v => v === null || isDate(v),
  skipped: v => typeof v === 'boolean',
  change: v => CHANGES.has(v)
};
// Counts one daily activity for `day`. Keep in step with dailyFields() in public/index.html.
function dailyFields(it, day, change) {
  const perDay = it.perDay || 1;
  let count = it.day === day ? (it.count || 0) : 0;
  let skipped = it.day === day && !!it.skipped;
  if (change === 'skip') skipped = true;
  else if (change === 'more') { count = Math.min(perDay, count + 1); skipped = false; }
  else if (skipped) skipped = false;
  else count = Math.max(0, count - 1);
  return { day, count, skipped };
}
// Keeps only known fields. Returns {value} or {error}.
function clean(input, allowed, required) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Body must be a JSON object.' };
  const value = {};
  for (const key of allowed) {
    if (!(key in input)) continue;
    if (!FIELDS[key](input[key])) return { error: 'Invalid value for "' + key + '".' };
    value[key] = typeof input[key] === 'string' ? input[key].trim() : input[key];
  }
  for (const key of required) if (!(key in value)) return { error: 'Missing "' + key + '".' };
  return { value };
}
const ALL = Object.keys(FIELDS).filter(k => k !== 'change');
const PATCHABLE = ['handled', 'handledAction', 'prevHandled', 'prevAction', 'day', 'change'];

// ---------- http helpers ----------
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'"
};
function send(res, status, body, type, extra) {
  const headers = Object.assign({ 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, SECURITY, extra);
  res.writeHead(status, headers);
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj));
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', c => {
      if (tooBig) return;
      size += c.length;
      if (size > MAX_BODY) { tooBig = true; chunks.length = 0; reject(Object.assign(new Error('Body too large.'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); }
      catch (e) { reject(Object.assign(new Error('Body is not valid JSON.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
const sha = s => crypto.createHash('sha256').update(s).digest();
function authorized(req) {
  if (!USER && !PASS) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const decoded = Buffer.from(h.slice(6), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  const okUser = crypto.timingSafeEqual(sha(decoded.slice(0, i)), sha(USER));
  const okPass = crypto.timingSafeEqual(sha(decoded.slice(i + 1)), sha(PASS));
  return okUser && okPass;
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/healthz') return send(res, 200, 'ok', 'text/plain; charset=utf-8');
    if (!authorized(req)) {
      return send(res, 401, 'Sign in required.', 'text/plain; charset=utf-8', { 'WWW-Authenticate': 'Basic realm="Cadence Checklist", charset="UTF-8"' });
    }

    if (p === '/' || p === '/index.html') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
      return fs.readFile(PAGE_FILE, (err, buf) => err
        ? send(res, 500, 'Page file is missing.', 'text/plain; charset=utf-8')
        : send(res, 200, buf, 'text/html; charset=utf-8'));
    }

    if (p === '/api/activities') {
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed.' });
      return json(res, 200, { rev: state.rev, items: Object.values(state.items) });
    }

    const m = p.match(/^\/api\/activities\/([^/]+)$/);
    if (m) {
      let id;
      try { id = decodeURIComponent(m[1]); } catch (e) { return json(res, 400, { error: 'Bad id.' }); }
      if (!ID_RE.test(id)) return json(res, 400, { error: 'Bad id.' });

      if (req.method === 'PUT') {
        const r = clean(await readBody(req), ALL, ['name']);
        if (r.error) return json(res, 400, { error: r.error });
        const v = r.value;
        const kind = v.kind || 'scheduled';
        if (kind === 'scheduled' && (!v.interval || v.interval === 'once' || !('start' in v))) return json(res, 400, { error: 'A scheduled activity needs an interval and a start.' });
        if (kind === 'daily') {
          if (!('perDay' in v) || !('start' in v)) return json(res, 400, { error: 'A daily activity needs "perDay" and a start.' });
          v.interval = 'daily';
        }
        if (kind === 'todo') { v.interval = 'once'; if (!('start' in v)) v.start = v.created || Date.now(); }
        if (!state.items[id] && Object.keys(state.items).length >= MAX_ITEMS) return json(res, 409, { error: 'Activity limit reached.' });
        state.items[id] = Object.assign({
          tag: '', end: null, handled: null, handledAction: null, prevHandled: null, prevAction: null,
          kind: 'scheduled', perDay: 1, count: 0, day: null, skipped: false
        }, v, { id });
        save();
        return json(res, 200, { rev: state.rev });
      }
      if (req.method === 'PATCH') {
        if (!state.items[id]) return json(res, 404, { error: 'That activity no longer exists.' });
        const r = clean(await readBody(req), PATCHABLE, []);
        if (r.error) return json(res, 400, { error: r.error });
        const item = state.items[id];
        const v = r.value;
        if ('change' in v) {
          if (item.kind !== 'daily') return json(res, 400, { error: 'Only daily activities can be counted.' });
          if (typeof v.day !== 'string') return json(res, 400, { error: 'Missing "day".' });
          Object.assign(item, dailyFields(item, v.day, v.change));
        }
        delete v.change; delete v.day;
        Object.assign(item, v);
        save();
        return json(res, 200, { rev: state.rev });
      }
      if (req.method === 'DELETE') {
        if (state.items[id]) { delete state.items[id]; save(); }
        return json(res, 200, { rev: state.rev });
      }
      return json(res, 405, { error: 'Method not allowed.' });
    }

    return json(res, 404, { error: 'Not found.' });
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (status === 413) res.on('finish', () => req.destroy());
    if (!res.headersSent) send(res, status, JSON.stringify({ error: status === 500 ? 'Server error.' : e.message }), undefined, status === 413 ? { Connection: 'close' } : undefined);
  }
});

server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is already in use. Set PORT to another number.' : e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log('Cadence Checklist is running. Data file: ' + DATA_FILE);
  console.log('Open it at:');
  if (HOST === '0.0.0.0' || HOST === '::') {
    console.log('  http://localhost:' + PORT);
    Object.values(os.networkInterfaces()).flat().filter(n => n && n.family === 'IPv4' && !n.internal)
      .forEach(n => console.log('  http://' + n.address + ':' + PORT));
  } else {
    console.log('  http://' + HOST + ':' + PORT);
  }
  if (!USER && !PASS) console.log('No password is set: anyone who can reach this port can edit the list. See README.md.');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
