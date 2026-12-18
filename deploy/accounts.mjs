// Accounts for the ZOOM MultiStomp Studio: sign-up, sign-in, password reset, email confirmation, sign-out, /api/me,
// the account page (/account: password, export, sign out everywhere, delete), the user console for admins (/admin) and
// "Report a problem" (POST /api/report: the message goes to the administrator's Telegram bot, see mail.mjs).
// The site stays open to everyone; an account only keeps the user's data on the server.
// Environment: DB_FILE (default DATA_DIR/studio.db), SESSION_SECRET (64 hex; otherwise one is generated and kept in the
// database), SITE_URL (links in emails, see site-url.mjs), MAIL_FILE / TELEGRAM_FILE (see mail.mjs).

import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  EMAIL_RE, MIN_PASSWORD, SESSION_COOKIE, SESSION_DAYS, checkPassword, cleanEmail, cleanName, crossSite, fakeCheck, hashPassword,
  hashToken, isHttps, makeSession, newToken, newUserId, passwordProblem, rateLimiter, readCookie, safeNext, sessionCookie, sessionUser
} from './auth.mjs';
import { adminActivityPage, adminPage, adminUserPage } from './admin-pages.mjs';
import { ACTIVITY_DAYS } from './db.mjs';
import { openDb } from './db.mjs';
import { PEDALS } from './pedals.mjs';
import { mailConfig, mailHtml, sendMail, sendTelegram } from './mail.mjs';
import { SITE_URL } from './site-url.mjs';
import { accountPage, changeLogPage, forgotPage, loginPage, logoutPage, messagePage, registerPage, resetPage } from './pages.mjs';

const RESET_TTL = 3600; // seconds
const VERIFY_TTL = 24 * 3600;
const MAX_FORM = 16_384;
const MAX_REPORT_FORM = 48_000; // a report of 3000 characters can grow to 9 bytes per character once percent-encoded
const MAX_MESSAGE_FORM = 64_000;
const MAX_MESSAGE_TITLE = 160;
const MAX_MESSAGE_OBJECTS = 10_000;
const MAX_CHANGELOG_KIND = 40;
// Per 15 minutes: failed sign-ins per address and per email, sign-ups, reset requests, token links, problem reports
const LIMITS = { login: 10, loginEmail: 5, register: 5, forgot: 5, forgotEmail: 3, token: 20, report: 5 };
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer', // reset links carry their token in the URL
  'Content-Security-Policy': "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};

export const clientIp = request => request.headers['cf-connecting-ip'] || String(request.headers['x-forwarded-for'] || '').split(',')[0].trim() || request.socket.remoteAddress;

export function createAccounts({ dataDir }) {
  const dbFile = process.env.DB_FILE || join(dataDir, 'studio.db');
  const store = openDb(dbFile);
  const siteUrl = SITE_URL;
  let secretHex = process.env.SESSION_SECRET || store.meta('session_secret');
  if (!/^[a-f0-9]{64}$/.test(secretHex || '')) {
    if (process.env.SESSION_SECRET) throw new Error('SESSION_SECRET must be 64 hex characters');
    secretHex = newToken().hash; // 64 hex from 32 random bytes
    store.setMeta('session_secret', secretHex);
  }
  const secret = Buffer.from(secretHex, 'hex');
  const limits = rateLimiter(LIMITS);
  store.purgeTokens();
  setInterval(() => store.purgeTokens(), 3600_000).unref();

  // ---- helpers ----------------------------------------------------------------------------------
  const current = request => sessionUser(secret, readCookie(request.headers.cookie, SESSION_COOKIE), store.userById);
  const signIn = (request, user) => sessionCookie(makeSession(secret, user), SESSION_DAYS * 86400, isHttps(request.headers));
  const html = (response, status, body, headers = {}) => { response.writeHead(status, { ...PAGE_HEADERS, ...headers }); response.end(body); };
  const redirect = (response, location, headers = {}) => { response.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...headers }); response.end(); };
  const json = (response, status, data, headers = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    response.end(JSON.stringify(data));
  };
  const tooManyPage = response => html(response, 429, messagePage('Too many attempts', 'Too many attempts. Try again in a few minutes.'));

  async function readForm(request, limit = MAX_FORM) {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) { const big = new Error('too large'); big.status = 413; throw big; }
      chunks.push(chunk);
    }
    return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
  }

  function welcome(user) {
    const hello = user.name ? `Hi ${user.name}, welcome` : 'Welcome';
    sendMail(user.email, 'Welcome to ZOOM MultiStomp Studio',
      `${hello} to ZOOM MultiStomp Studio!\n\nYour account is ready and your patches can be kept on every device.\n\nOpen the studio: ${siteUrl}/\n`,
      mailHtml({ title: `${hello}!`, intro: 'Your account is ready: open the studio to build patches and keep them in your account.',
        button: 'Open the studio', url: `${siteUrl}/`, outro: "If you didn't create this account, ignore this email." }));
  }

  function resetMail(user, token) {
    const url = `${siteUrl}/reset?token=${token}`;
    sendMail(user.email, 'ZOOM MultiStomp Studio: new password',
      `To choose a new password open this link (valid for one hour, it works only once):\n${url}\n\n` +
      "If you didn't ask for this, ignore this email: your password stays the same.\n",
      mailHtml({ title: 'Choose a new password', intro: 'Use the button below to choose a new password. The link is valid for one hour and works only once.',
        button: 'Choose a new password', url, outro: "If you didn't ask for this, ignore this email: your password stays the same." }));
  }

  const patchCounts = userId => Object.fromEntries(store.db.prepare('SELECT pedal, COUNT(*) AS n FROM patches WHERE user_id = ? AND deleted_at IS NULL GROUP BY pedal').all(userId).map(r => [r.pedal, r.n]));
  const takeMessages = userId => {
    const messages = store.unreadMessages(userId);
    if (messages.length) store.markMessagesRead(userId);
    return messages;
  };
  // JSON account checks only peek. The browser acknowledges after the dialog is on screen.
  const peekMessages = userId => store.unreadMessages(userId);
  const publicMessages = messages => messages.map(m => ({ id: m.id, message_date: m.message_date, title: m.title, objects: m.objects,
    sender_name: m.sender_name || '', sender_email: m.sender_email || '', created_at: m.created_at }));
  function exportData(user) {
    const pedals = {};
    for (const row of store.db.prepare('SELECT pedal, data FROM patches WHERE user_id = ? AND deleted_at IS NULL ORDER BY pedal, pos').all(user.id)) {
      (pedals[row.pedal] ||= { patches: [], docs: {} }).patches.push(JSON.parse(row.data));
    }
    for (const row of store.db.prepare('SELECT pedal, kind, data, updated_at FROM docs WHERE user_id = ?').all(user.id)) {
      (pedals[row.pedal] ||= { patches: [], docs: {} }).docs[row.kind] = { data: JSON.parse(row.data), updatedAt: row.updated_at };
    }
    return { format: 'zoom-patch-studio-account', exportedAt: new Date().toISOString(),
      account: { email: user.email, name: user.name, createdAt: user.created_at, emailConfirmedAt: user.email_verified_at }, pedals };
  }

  // ---- user console (admins only) --------------------------------------------------------------
  const SORTS = { email: 'u.email', name: 'u.name', created: 'u.created_at', login: 'u.last_login', ...Object.fromEntries(PEDALS.map(({ id }) => [id, id])), change: 'last_change' };
  const PAGE_SIZES = [25, 50, 100];
  const ACTIVITY_PERIODS = [7, 30, 90];
  const pageSizeOf = value => value === 'all' ? 0 : PAGE_SIZES.includes(Number(value)) ? Number(value) : 25;
  const pageOf = value => Math.max(1, Math.floor(Number(value)) || 1);
  const countOf = pedal => `(SELECT COUNT(*) FROM patches p WHERE p.user_id = u.id AND p.pedal = '${pedal}' AND p.deleted_at IS NULL)`;
  const USERS_SQL = `SELECT u.*, ${PEDALS.map(({ id }) => `${countOf(id)} AS ${id}`).join(', ')},
    MAX(COALESCE((SELECT MAX(updated_at) FROM patches WHERE user_id = u.id), ''), COALESCE((SELECT MAX(updated_at) FROM docs WHERE user_id = u.id), '')) AS last_change
    FROM users u WHERE (u.email LIKE :q ESCAPE '\\' OR u.name LIKE :q ESCAPE '\\')`;
  const xml = value => String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
  const usersXlsx = users => {
    const rows = [
      ['Email', 'Name', 'Role', 'Email confirmed', 'Signed up', 'Last sign-in', ...PEDALS.map(({ name }) => name), 'Last change'],
      ...users.map(u => [u.email, u.name || '', u.role, u.email_verified_at ? 'Yes' : 'No', u.created_at || '', u.last_login || '', ...PEDALS.map(({ id }) => u[id]), u.last_change || ''])
    ];
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((value, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
    const files = [
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Users" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
      ['xl/worksheets/sheet1.xml', sheet]
    ];
    const table = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc32 = data => { let crc = 0xffffffff; for (const byte of data) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; };
    const local = [], central = [];
    let offset = 0;
    for (const [name, text] of files) {
      const filename = Buffer.from(name);
      const data = Buffer.from(text);
      const crc = crc32(data);
      const header = Buffer.alloc(30 + filename.length);
      header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0, 6); header.writeUInt16LE(0, 8);
      header.writeUInt16LE(0, 10); header.writeUInt16LE(0, 12); header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22);
      header.writeUInt16LE(filename.length, 26); header.writeUInt16LE(0, 28); filename.copy(header, 30);
      local.push(header, data);
      const directory = Buffer.alloc(46 + filename.length);
      directory.writeUInt32LE(0x02014b50, 0); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(0, 8); directory.writeUInt16LE(0, 10);
      directory.writeUInt16LE(0, 12); directory.writeUInt16LE(0, 14); directory.writeUInt32LE(crc, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24);
      directory.writeUInt16LE(filename.length, 28); directory.writeUInt16LE(0, 30); directory.writeUInt16LE(0, 32); directory.writeUInt16LE(0, 34); directory.writeUInt16LE(0, 36); directory.writeUInt32LE(0, 38); directory.writeUInt32LE(offset, 42); filename.copy(directory, 46);
      central.push(directory);
      offset += header.length + data.length;
    }
    const centralData = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralData.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(0, 20);
    return Buffer.concat([...local, centralData, end]);
  };
  const logAdmin = (admin, action, target) => store.db.prepare('INSERT INTO admin_log (at, admin_id, action, target_id) VALUES (?, ?, ?, ?)')
    .run(new Date().toISOString(), admin.id, action, target?.id ?? null);

  function adminOnly(request, response, next = '/admin') {
    const session = current(request);
    if (!session) { redirect(response, `/login?next=${encodeURIComponent(next)}`); return null; }
    if (session.user.role !== 'admin') { html(response, 403, messagePage('Administrators only', 'This page is for the administrators of the site.')); return null; }
    return session.user;
  }

  function showAdmin(response, me, { status = 200, query = '', sort = 'created', dir = 'desc', pageNumber = 1, pageSize = 25, keepInboxUnread = false, ...rest } = {}) {
    if (!SORTS[sort]) sort = 'created';
    dir = dir === 'asc' ? 'asc' : 'desc';
    pageSize = pageSizeOf(pageSize);
    pageNumber = pageOf(pageNumber);
    const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const totalUsers = store.db.prepare(`SELECT COUNT(*) AS n FROM (${USERS_SQL}) AS filtered`).get({ q: like }).n;
    const pageCount = pageSize ? Math.max(1, Math.ceil(totalUsers / pageSize)) : 1;
    pageNumber = Math.min(pageNumber, pageCount);
    const users = store.db.prepare(`${USERS_SQL} ORDER BY ${SORTS[sort]} ${dir}, u.email LIMIT :limit OFFSET :offset`).all({ q: like, limit: pageSize || -1, offset: pageSize ? (pageNumber - 1) * pageSize : 0 });
    const recipients = store.db.prepare('SELECT id, email, name, role FROM users ORDER BY email LIMIT 1000').all();
    const inbox = keepInboxUnread ? peekMessages(me.id) : takeMessages(me.id);
    const log = store.db.prepare(`SELECT l.*, a.email AS admin_email, t.email AS target_email FROM admin_log l
      LEFT JOIN users a ON a.id = l.admin_id LEFT JOIN users t ON t.id = l.target_id ORDER BY l.at DESC LIMIT 100`).all();
    const changelogEntries = store.allChangelog();
    html(response, status, adminPage({ me, users, recipients, query, sort, dir, pageNumber, pageSize, pageCount, totalUsers, log, inbox, changelogEntries, ...rest }));
  }

  const cleanMessageText = (value, max) => String(value || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, max);
  const validMessageDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };

  // The account an admin action is about; never the admin's own (so an admin cannot lock themselves out)
  function adminTarget(response, me, id) {
    const target = typeof id === 'string' ? store.userById(id) : null;
    if (!target) { showAdmin(response, me, { status: 404, error: 'This account does not exist (any more).' }); return null; }
    if (target.id === me.id) { showAdmin(response, me, { status: 400, error: 'You cannot do this to your own account.' }); return null; }
    return target;
  }

  const adminRoutes = {
    'GET /admin': (request, response, url) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const p = url.searchParams;
      showAdmin(response, me, { query: (p.get('q') || '').slice(0, 100), sort: p.get('sort') || 'created', dir: p.get('dir') || 'desc', pageNumber: p.get('page') || 1, pageSize: p.get('size') || 25 });
    },
    // The most active accounts of the last N days: days with activity, syncs and the changes they brought,
    // page loads, and patches whose own date falls in the period (also before the activity table existed)
    'GET /admin/activity': (request, response, url) => {
      const me = adminOnly(request, response, url.pathname);
      if (!me) return;
      const days = ACTIVITY_PERIODS.includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
      const since = new Date(Date.now() - days * 864e5).toISOString();
      const users = store.db.prepare(`SELECT u.id, u.email, u.name, u.role, u.last_login,
          COALESCE(a.active_days, 0) AS active_days, COALESCE(a.visits, 0) AS visits, COALESCE(a.syncs, 0) AS syncs, COALESCE(a.changes, 0) AS changes,
          (SELECT COUNT(*) FROM patches p WHERE p.user_id = u.id AND p.updated_at >= :since) AS edited,
          (SELECT MAX(day) FROM activity WHERE user_id = u.id) AS last_active
        FROM users u LEFT JOIN (SELECT user_id, COUNT(*) AS active_days, SUM(visits) AS visits, SUM(syncs) AS syncs, SUM(changes) AS changes
          FROM activity WHERE day >= :day GROUP BY user_id) a ON a.user_id = u.id
        WHERE a.active_days > 0 OR u.last_login >= :since OR edited > 0
        ORDER BY active_days DESC, changes DESC, edited DESC, visits DESC, u.last_login DESC LIMIT 200`).all({ since, day: since.slice(0, 10) });
      // The pedals each account keeps patches for (saved patches, not deleted ones): a count per pedal
      const held = store.db.prepare('SELECT user_id, pedal, COUNT(*) AS n FROM patches WHERE deleted_at IS NULL GROUP BY user_id, pedal').all();
      for (const u of users) u.pedals = held.filter(h => h.user_id === u.id).map(h => ({ pedal: h.pedal, n: h.n }));
      const firstDay = store.db.prepare('SELECT MIN(day) AS day FROM activity').get().day;
      html(response, 200, adminActivityPage({ me, users, days, periods: ACTIVITY_PERIODS, firstDay, keptDays: ACTIVITY_DAYS }));
    },
    'GET /admin/users.xlsx': (request, response, url) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const p = url.searchParams;
      const query = (p.get('q') || '').slice(0, 100);
      const sort = SORTS[p.get('sort')] ? p.get('sort') : 'created';
      const dir = p.get('dir') === 'asc' ? 'asc' : 'desc';
      const like = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
      const users = store.db.prepare(`${USERS_SQL} ORDER BY ${SORTS[sort]} ${dir}, u.email`).all({ q: like });
      logAdmin(me, 'download users xlsx', null);
      response.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment; filename="zoom-multistomp-users.xlsx"' });
      response.end(usersXlsx(users));
    },
    'GET /admin/user': (request, response, url) => {
      const me = adminOnly(request, response, url.pathname);
      if (!me) return;
      const user = store.userById(url.adminTarget);
      if (!user) return html(response, 404, messagePage('Not found', 'This account does not exist (any more).', '/admin', 'Back to the users'));
      html(response, 200, adminUserPage({ user, pedals: Object.fromEntries(Object.entries(exportData(user).pedals).map(([pedal, d]) => [pedal, d.patches])) }));
    },
    'GET /admin/user/export': (request, response, url) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const user = store.userById(url.adminTarget);
      if (!user) return json(response, 404, { error: 'not found' });
      logAdmin(me, 'download data', user);
      json(response, 200, exportData(user), { 'Content-Disposition': `attachment; filename="zoom-patch-studio-${user.id.slice(0, 8)}.json"` });
    },
    'POST /admin/reset': (request, response, form) => {
      const me = adminOnly(request, response);
      const target = me && adminTarget(response, me, form.id);
      if (!target) return;
      store.dropTokens(target.id, 'reset');
      const { token, hash } = newToken();
      store.addToken(hash, target.id, 'reset', RESET_TTL);
      logAdmin(me, 'reset link', target);
      if (mailConfig()) { resetMail(target, token); return showAdmin(response, me, { note: `A new-password link was sent to ${target.email}.` }); }
      showAdmin(response, me, { note: `Email is not configured: send this link to ${target.email} yourself (valid for one hour, works once).`, link: `${siteUrl}/reset?token=${token}` });
    },
    'POST /admin/message': (request, response, form) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const recipient = String(form.recipient || 'all');
      const date = String(form.date || '');
      const rawTitle = String(form.title || '');
      const rawObjects = String(form.objects || '');
      const title = cleanMessageText(rawTitle, MAX_MESSAGE_TITLE);
      const objects = cleanMessageText(rawObjects, MAX_MESSAGE_OBJECTS);
      const message = { recipient, date, title, objects };
      const fail = error => showAdmin(response, me, { status: 400, message: { ...message, error } });
      if (!validMessageDate(date)) return fail('Choose a valid date.');
      if (!title || rawTitle.length > MAX_MESSAGE_TITLE) return fail(`Title is required and must be at most ${MAX_MESSAGE_TITLE} characters.`);
      if (!objects || rawObjects.length > MAX_MESSAGE_OBJECTS) return fail(`Objects are required and must be at most ${MAX_MESSAGE_OBJECTS} characters.`);
      if (recipient !== 'all' && !/^[a-f0-9]{32}$/.test(recipient)) return fail('Choose a valid recipient.');
      const targets = recipient === 'all' ? store.db.prepare('SELECT * FROM users ORDER BY email').all() : [store.userById(recipient)].filter(Boolean);
      if (!targets.length) return fail('That account does not exist (any more).');
      for (const target of targets) store.addMessage({ id: newUserId(), senderId: me.id, recipientId: target.id, audience: recipient === 'all' ? 'all' : target.id, date, title, objects });
      const action = recipient === 'all' ? `message to all users (${targets.length}): ${title}` : `message: ${title}`;
      logAdmin(me, action, recipient === 'all' ? null : targets[0]);
      showAdmin(response, me, { note: `Message saved for ${targets.length} account${targets.length === 1 ? '' : 's'}. It will appear on their next access.`, keepInboxUnread: true });
    },
    'POST /admin/message/update': (request, response, form) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const id = String(form.id || '');
      const date = String(form.date || '');
      const rawTitle = String(form.title || '');
      const rawObjects = String(form.objects || '');
      const title = cleanMessageText(rawTitle, MAX_MESSAGE_TITLE);
      const objects = cleanMessageText(rawObjects, MAX_MESSAGE_OBJECTS);
      const message = { id, date, title, objects };
      const fail = error => showAdmin(response, me, { status: 400, message: { ...message, error } });
      const entry = /^[a-f0-9]{32}$/.test(id) ? store.messageById(id) : null;
      if (!entry) return fail('That message does not exist (any more).');
      if (!validMessageDate(date)) return fail('Choose a valid date.');
      if (!title || rawTitle.length > MAX_MESSAGE_TITLE) return fail(`Title is required and must be at most ${MAX_MESSAGE_TITLE} characters.`);
      if (!objects || rawObjects.length > MAX_MESSAGE_OBJECTS) return fail(`Objects are required and must be at most ${MAX_MESSAGE_OBJECTS} characters.`);
      store.updateMessage({ id, date, title, objects });
      logAdmin(me, `edit message: ${title}`, store.userById(entry.recipient_id));
      if (form.returnTo === '/change-log') return redirect(response, '/change-log');
      showAdmin(response, me, { note: `Message updated: ${title}.`, keepInboxUnread: true });
    },
    'POST /admin/message/delete': (request, response, form) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const id = String(form.id || '');
      const entry = /^[a-f0-9]{32}$/.test(id) ? store.messageById(id) : null;
      if (!entry) return showAdmin(response, me, { status: 404, error: 'That message does not exist (any more).' });
      store.removeMessage(id);
      logAdmin(me, `delete message: ${entry.title}`, store.userById(entry.recipient_id));
      if (form.returnTo === '/change-log') return redirect(response, '/change-log');
      showAdmin(response, me, { note: `Message deleted: ${entry.title}.`, keepInboxUnread: true });
    },
    'POST /admin/changelog': (request, response, form) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const date = String(form.date || '');
      const rawKind = String(form.kind || '');
      const rawTitle = String(form.title || '');
      const rawObjects = String(form.objects || '');
      const kind = cleanMessageText(rawKind, MAX_CHANGELOG_KIND) || 'Change log';
      const title = cleanMessageText(rawTitle, MAX_MESSAGE_TITLE);
      const objects = cleanMessageText(rawObjects, MAX_MESSAGE_OBJECTS);
      const changelog = { date, kind, title, objects };
      const fail = error => showAdmin(response, me, { status: 400, changelog: { ...changelog, error } });
      if (!validMessageDate(date)) return fail('Choose a valid date.');
      if (rawKind.length > MAX_CHANGELOG_KIND) return fail(`Type is too long (maximum ${MAX_CHANGELOG_KIND} characters).`);
      if (!title || rawTitle.length > MAX_MESSAGE_TITLE) return fail(`Title is required and must be at most ${MAX_MESSAGE_TITLE} characters.`);
      if (!objects || rawObjects.length > MAX_MESSAGE_OBJECTS) return fail(`Objects are required and must be at most ${MAX_MESSAGE_OBJECTS} characters.`);
      store.addChangelog({ id: newUserId(), createdBy: me.id, date, kind, title, objects });
      logAdmin(me, `change log: ${kind}: ${title}`, null);
      showAdmin(response, me, { note: `Change-log entry saved: ${title}. It was not sent as a message.` });
    },
    'POST /admin/changelog/update': (request, response, form) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const id = String(form.id || '');
      const date = String(form.date || '');
      const rawKind = String(form.kind || '');
      const rawTitle = String(form.title || '');
      const rawObjects = String(form.objects || '');
      const kind = cleanMessageText(rawKind, MAX_CHANGELOG_KIND) || 'Change log';
      const title = cleanMessageText(rawTitle, MAX_MESSAGE_TITLE);
      const objects = cleanMessageText(rawObjects, MAX_MESSAGE_OBJECTS);
      const changelog = { id, date, kind, title, objects };
      const fail = error => showAdmin(response, me, { status: 400, changelog: { ...changelog, error } });
      const entry = /^[a-f0-9]{32}$/.test(id) ? store.changelogById(id) : null;
      if (!entry) return fail('That change-log entry does not exist (any more).');
      if (!validMessageDate(date)) return fail('Choose a valid date.');
      if (rawKind.length > MAX_CHANGELOG_KIND) return fail(`Type is too long (maximum ${MAX_CHANGELOG_KIND} characters).`);
      if (!title || rawTitle.length > MAX_MESSAGE_TITLE) return fail(`Title is required and must be at most ${MAX_MESSAGE_TITLE} characters.`);
      if (!objects || rawObjects.length > MAX_MESSAGE_OBJECTS) return fail(`Objects are required and must be at most ${MAX_MESSAGE_OBJECTS} characters.`);
      store.updateChangelog({ id, date, kind, title, objects });
      logAdmin(me, `edit change log: ${title}`, null);
      if (form.returnTo === '/change-log') return redirect(response, '/change-log');
      showAdmin(response, me, { note: `Change-log entry updated: ${title}.` });
    },
    'POST /admin/changelog/delete': (request, response, form) => {
      const me = adminOnly(request, response);
      if (!me) return;
      const id = String(form.id || '');
      const entry = /^[a-f0-9]{32}$/.test(id) ? store.changelogById(id) : null;
      if (!entry) return showAdmin(response, me, { status: 404, error: 'That change-log entry does not exist (any more).' });
      store.removeChangelog(id);
      logAdmin(me, `delete change log: ${entry.title}`, null);
      if (form.returnTo === '/change-log') return redirect(response, '/change-log');
      showAdmin(response, me, { note: `Change-log entry deleted: ${entry.title}.` });
    },
    'POST /admin/signout': (request, response, form) => {
      const me = adminOnly(request, response);
      const target = me && adminTarget(response, me, form.id);
      if (!target) return;
      store.signOutEverywhere(target.id);
      logAdmin(me, 'sign out everywhere', target);
      showAdmin(response, me, { note: `${target.email} is signed out on every device.` });
    },
    'POST /admin/role': (request, response, form) => {
      const me = adminOnly(request, response);
      const target = me && adminTarget(response, me, form.id);
      if (!target) return;
      const role = form.role === 'admin' ? 'admin' : 'user';
      store.setRole(target.id, role);
      logAdmin(me, role === 'admin' ? 'make admin' : 'remove admin', target);
      showAdmin(response, me, { note: `${target.email} is now ${role === 'admin' ? 'an administrator' : 'a normal user'}.` });
    },
    'POST /admin/delete': (request, response, form) => {
      const me = adminOnly(request, response);
      const target = me && adminTarget(response, me, form.id);
      if (!target) return;
      logAdmin(me, `delete account ${target.email}`, target);
      store.removeUser(target.id);
      showAdmin(response, me, { note: `The account of ${target.email} has been deleted.` });
    }
  };

  // ---- routes -----------------------------------------------------------------------------------
  const routes = {
    'GET /login': (request, response, url) => {
      const next = safeNext(url.searchParams.get('next'));
      if (current(request)) return redirect(response, next);
      html(response, 200, loginPage({ next }));
    },
    'POST /login': async (request, response, form, ip) => {
      const email = cleanEmail(form.email);
      const next = safeNext(form.next);
      const key = email.toLowerCase();
      if (limits.tooMany('login', ip) || limits.tooMany('loginEmail', key)) {
        return html(response, 429, loginPage({ error: 'Too many attempts. Try again in a few minutes.', email, next }));
      }
      const user = email ? store.userByEmail(email) : null;
      const ok = user ? await checkPassword(user, String(form.password || '')) : await fakeCheck(String(form.password || ''));
      if (!ok) {
        limits.note('login', ip);
        limits.note('loginEmail', key);
        await sleep(400);
        return html(response, 401, loginPage({ error: 'Incorrect email address or password.', email, next }));
      }
      store.touchLogin(user.id);
      redirect(response, next, { 'Set-Cookie': signIn(request, user) });
    },
    'GET /register': (request, response, url) => {
      const next = safeNext(url.searchParams.get('next'));
      if (current(request)) return redirect(response, next);
      html(response, 200, registerPage({ next, minPassword: MIN_PASSWORD }));
    },
    'POST /register': async (request, response, form, ip) => {
      const email = cleanEmail(form.email);
      const name = cleanName(form.name);
      const next = safeNext(form.next);
      const password = String(form.password || '');
      const passwordConfirm = String(form.passwordConfirm || '');
      const again = (status, error) => html(response, status, registerPage({ error, email, name, next, minPassword: MIN_PASSWORD }));
      if (limits.tooMany('register', ip)) return again(429, 'Too many sign-ups from this network. Try again in a few minutes.');
      if (!EMAIL_RE.test(email)) return again(400, 'Enter a valid email address.');
      const problem = passwordProblem(password);
      if (problem) return again(400, problem);
      if (password !== passwordConfirm) return again(400, 'The passwords do not match.');
      const taken = 'An account with this email address already exists: sign in, or reset your password if you forgot it.';
      if (store.userByEmail(email)) return again(409, taken);
      let user;
      try { user = store.createUser({ id: newUserId(), email, name, hashed: await hashPassword(password) }); }
      catch (error) { if (String(error.message).includes('UNIQUE')) return again(409, taken); throw error; }
      limits.note('register', ip);
      welcome(user);
      sendTelegram(`New user signed up on ZOOM MultiStomp Studio\nEmail: ${user.email}${user.name ? `\nName: ${user.name}` : ''}\nDate: ${user.created_at}`);
      redirect(response, next, { 'Set-Cookie': signIn(request, user) });
    },
    'GET /forgot': (request, response) => html(response, 200, forgotPage()),
    'POST /forgot': async (request, response, form, ip) => {
      const email = cleanEmail(form.email);
      const key = email.toLowerCase();
      if (limits.tooMany('forgot', ip) || limits.tooMany('forgotEmail', key)) {
        return html(response, 429, forgotPage({ error: 'Too many requests. Try again in a few minutes.', email }));
      }
      limits.note('forgot', ip);
      limits.note('forgotEmail', key);
      if (!mailConfig()) return html(response, 503, forgotPage({ error: 'Password recovery by email is not active: ask the site administrator.', email }));
      const user = EMAIL_RE.test(email) ? store.userByEmail(email) : null;
      if (user) {
        store.dropTokens(user.id, 'reset');
        const { token, hash } = newToken();
        store.addToken(hash, user.id, 'reset', RESET_TTL);
        resetMail(user, token);
      }
      html(response, 200, forgotPage({ done: true })); // the same answer whether the account exists or not
    },
    'GET /reset': (request, response, url, ip) => {
      if (limits.tooMany('token', ip)) return tooManyPage(response);
      limits.note('token', ip);
      const token = url.searchParams.get('token') || '';
      const user = store.tokenUser(hashToken(token), 'reset');
      html(response, user ? 200 : 400, resetPage({ token, email: user?.email, minPassword: MIN_PASSWORD }));
    },
    'POST /reset': async (request, response, form, ip) => {
      if (limits.tooMany('token', ip)) return tooManyPage(response);
      limits.note('token', ip);
      const token = String(form.token || '');
      const user = store.tokenUser(hashToken(token), 'reset');
      if (!user) return html(response, 400, resetPage());
      const problem = passwordProblem(String(form.password || ''));
      if (problem) return html(response, 400, resetPage({ token, email: user.email, error: problem, minPassword: MIN_PASSWORD }));
      const hashed = await hashPassword(String(form.password));
      if (!store.tokenUser(hashToken(token), 'reset', true)) return html(response, 400, resetPage()); // used meanwhile
      store.setPassword(user.id, hashed); // closes the sessions on every other device
      store.dropTokens(user.id, 'reset');
      store.markVerified(user.id); // the link reached the inbox: the address works
      store.touchLogin(user.id);
      redirect(response, '/', { 'Set-Cookie': signIn(request, store.userById(user.id)) });
    },
    'GET /verify': (request, response, url, ip) => {
      if (limits.tooMany('token', ip)) return tooManyPage(response);
      limits.note('token', ip);
      const user = store.tokenUser(hashToken(url.searchParams.get('token') || ''), 'verify', true);
      if (!user) return html(response, 400, messagePage('Link not valid', 'This confirmation link is invalid, already used or expired (it is valid for 24 hours).'));
      store.markVerified(user.id);
      html(response, 200, messagePage('Email confirmed', `Thank you: ${user.email} is confirmed.`, '/', 'Open the site'));
    },
    'GET /logout': (request, response, url) => html(response, 200, logoutPage(safeNext(url.searchParams.get('next')))),
    'POST /logout': (request, response, form) => redirect(response, safeNext(form.next), { 'Set-Cookie': sessionCookie('', 0, isHttps(request.headers)) }),
    'GET /account': (request, response, url) => {
      const session = current(request);
      if (!session) return redirect(response, '/login?next=/account');
      html(response, 200, accountPage({ user: session.user, counts: patchCounts(session.user.id), messages: takeMessages(session.user.id), done: url.searchParams.get('done') || '', minPassword: MIN_PASSWORD }));
    },
    'GET /change-log': (request, response) => {
      const session = current(request);
      const timeline = [
        ...(session ? store.allMessages(session.user.id) : []).map(message => ({
          id: message.id,
          source: 'message',
          type: 'Message',
          recipient: message.audience === 'all' ? 'all' : (message.recipient_email || session.user.email),
          date: message.message_date,
          title: message.title,
          objects: message.objects,
          created_at: message.created_at
        })),
        ...store.allChangelog().map(entry => ({
          id: entry.id,
          source: 'changelog',
          type: entry.kind || 'Change log',
          date: entry.entry_date,
          title: entry.title,
          objects: entry.objects,
          created_at: entry.created_at
        }))
      ].sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
      html(response, 200, changeLogPage({ timeline, isAdmin: session?.user.role === 'admin', isPublic: !session }));
    },
    'POST /account/password': async (request, response, form) => {
      const session = current(request);
      if (!session) return redirect(response, '/login?next=/account');
      const { user } = session;
      const key = user.email.toLowerCase();
      const again = (status, error) => html(response, status, accountPage({ user, counts: patchCounts(user.id), error, minPassword: MIN_PASSWORD }));
      if (limits.tooMany('loginEmail', key)) return again(429, 'Too many attempts. Try again in a few minutes.');
      if (!(await checkPassword(user, String(form.current || '')))) { limits.note('loginEmail', key); return again(400, 'The current password is not correct.'); }
      const problem = passwordProblem(String(form.password || ''));
      if (problem) return again(400, problem);
      store.setPassword(user.id, await hashPassword(String(form.password)));
      redirect(response, '/account?done=password', { 'Set-Cookie': signIn(request, store.userById(user.id)) });
    },
    'POST /account/signout-everywhere': (request, response) => {
      const session = current(request);
      if (session) store.signOutEverywhere(session.user.id);
      redirect(response, '/login', { 'Set-Cookie': sessionCookie('', 0, isHttps(request.headers)) });
    },
    'GET /account/export': (request, response) => {
      const session = current(request);
      if (!session) return json(response, 401, { error: 'sign in first' });
      const date = new Date().toISOString().slice(0, 10);
      json(response, 200, exportData(session.user), { 'Content-Disposition': `attachment; filename="zoom-patch-studio-${date}.json"` });
    },
    'POST /account/delete': async (request, response, form) => {
      const session = current(request);
      if (!session) return redirect(response, '/login?next=/account');
      const { user } = session;
      const key = user.email.toLowerCase();
      const again = (status, error) => html(response, status, accountPage({ user, counts: patchCounts(user.id), error, minPassword: MIN_PASSWORD }));
      if (limits.tooMany('loginEmail', key)) return again(429, 'Too many attempts. Try again in a few minutes.');
      if (!(await checkPassword(user, String(form.password || '')))) { limits.note('loginEmail', key); return again(400, 'The password is not correct: the account was not deleted.'); }
      store.removeUser(user.id);
      html(response, 200, messagePage('Account deleted', 'Your account and everything kept in it have been deleted. Patches stored in your browsers stay there.'),
        { 'Set-Cookie': sessionCookie('', 0, isHttps(request.headers)) });
    },
    // "Report a problem", "Contact us" and beta feedback (kind=contact: the MS-50G+ help page, a reply address is needed): open to everyone,
    // answered in JSON. The message goes to the Telegram bot (nothing is stored here).
    'POST /api/report': async (request, response, form, ip) => {
      if (limits.tooMany('report', ip)) return json(response, 429, { error: 'Too many reports from this network. Try again in a few minutes.' });
      const line = (key, max) => String(form[key] || '').replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim().slice(0, max);
      const message = String(form.message || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 3000);
      const name = line('name', 80);
      const email = line('email', 200);
      const page = line('page', 300);
      const info = line('info', 600);
      const contact = form.kind === 'contact';
      const feedback = form.kind === 'feedback';
      if (!message) return json(response, 400, { error: 'Write your message.' });
      if (contact && !email) return json(response, 400, { error: 'Add your email address, so we can answer you.' });
      if (email && !EMAIL_RE.test(email)) return json(response, 400, { error: 'The email address does not look valid.' });
      limits.note('report', ip);
      const session = current(request);
      const text = [feedback ? 'Beta feedback from ZOOM MultiStomp Studio' : contact ? 'Message from ZOOM MultiStomp Studio (Contact us)' : 'Problem report from ZOOM MultiStomp Studio',
        `From: ${[name || '(no name)', email && `<${email}>`].filter(Boolean).join(' ')} (${session ? `account ${session.user.email}` : 'not signed in'})`,
        ...(page ? [`Page: ${page}`] : []), '', message, ...(info ? ['', '---', info] : [])].join('\n');
      if (await sendTelegram(text)) return json(response, 200, { ok: true });
      json(response, 503, { error: 'Reports are not available right now. Please open an issue on GitHub instead.' });
    },
    'GET /api/me': (request, response) => {
      const session = current(request);
      if (!session) return json(response, 200, { signedIn: false });
      const { user, expires } = session;
      store.noteActivity(user.id, { visits: 1 });
      const messages = peekMessages(user.id);
      // A session used in its last week is renewed for another 30 days
      const renew = expires - Date.now() < 7 * 864e5 ? { 'Set-Cookie': signIn(request, user) } : {};
      json(response, 200, { signedIn: true, email: user.email, name: user.name, verified: !!user.email_verified_at, admin: user.role === 'admin', messages: publicMessages(messages) }, renew);
    },
    'POST /api/messages/read': (request, response) => {
      const session = current(request);
      if (!session) return json(response, 401, { error: 'sign in first' });
      store.markMessagesRead(session.user.id);
      json(response, 200, { ok: true });
    }
  };

  Object.assign(routes, adminRoutes);

  // Answers the request if it belongs to the accounts and returns true; false lets the server go on.
  async function handle(request, response, url) {
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    let path = url.pathname;
    const userPage = path.match(/^\/admin\/user\/([a-f0-9]{32})(\/export)?$/);
    if (userPage) { path = `/admin/user${userPage[2] || ''}`; url.adminTarget = userPage[1]; }
    const route = routes[`${method} ${path}`];
    if (!route) {
      if (!Object.keys(routes).some(key => key.endsWith(` ${path}`))) return false;
      response.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Method not allowed');
      return true;
    }
    const ip = clientIp(request);
    if (method === 'GET') { await route(request, response, url, ip); return true; }
    if (crossSite(request.headers)) {
      if (path.startsWith('/api/')) json(response, 403, { error: 'This request came from another site and was refused.' });
      else html(response, 403, messagePage('Request refused', 'This request came from another site and was refused.'));
      return true;
    }
    const formLimit = path === '/api/report' ? MAX_REPORT_FORM : (path.startsWith('/admin/message') || path.startsWith('/admin/changelog')) ? MAX_MESSAGE_FORM : MAX_FORM;
    await route(request, response, await readForm(request, formLimit), ip);
    return true;
  }

  return { handle, current, store };
}
