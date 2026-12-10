// REST API + статика. Только встроенные модули Node (>= 22.13).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, hashPassword, verifyPassword } = require('./db');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const LOAN_DAYS = 14;
const MAX_ACTIVE_LOANS = 5;
const DELIVERY_FEE = parseInt(process.env.DELIVERY_FEE ?? '990', 10); // ₸ за заказ
const SLOTS = ['09:00–12:00', '12:00–15:00', '15:00–18:00', '18:00–21:00'];
const PAY_METHODS = ['apple_pay', 'kaspi', 'card', 'cash'];
const ORDER_STATUSES = ['new', 'assembling', 'delivering', 'delivered', 'cancelled'];
const PUBLIC = path.join(__dirname, 'public');
if (SECRET === 'dev-secret-change-me') console.warn('⚠ JWT_SECRET не задан — используется dev-ключ. Задайте его в продакшене.');

/* ---------- JWT (HS256) ---------- */
const b64 = (b) => Buffer.from(b).toString('base64url');
function signToken(payload, ttl = 7 * 86400) {
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttl }));
  const sig = crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
function verifyToken(token) {
  const [h, b, s] = (token || '').split('.');
  if (!h || !b || !s) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url');
  if (s.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected))) return null;
  try {
    const p = JSON.parse(Buffer.from(b, 'base64url').toString());
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}

/* ---------- helpers ---------- */
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const send = (res, status, data) => {
  const body = data === undefined ? '' : JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
};
const redirect = (res, url) => { res.writeHead(302, { Location: url }); res.end(); };
function readRaw(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) { reject(new HttpError(413, 'Слишком большое тело запроса')); req.destroy(); } });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}
async function readBody(req) {
  const raw = await readRaw(req);
  if (!raw) return {};
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {}; } catch { throw new HttpError(400, 'Некорректный JSON'); }
}
const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readRaw(req)));
function auth(req, roles) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  const p = m && verifyToken(m[1]);
  if (!p || p.typ) throw new HttpError(401, 'Требуется авторизация');
  if (roles && !roles.includes(p.role)) throw new HttpError(403, 'Недостаточно прав');
  return p;
}
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const hits = new Map();
function limit(req, key, max = 10, ms = 60000) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  const k = key + ip; const now = Date.now();
  let h = hits.get(k);
  if (!h || h.reset < now) { h = { n: 0, reset: now + ms }; hits.set(k, h); }
  if (++h.n > max) throw new HttpError(429, 'Слишком много попыток. Попробуйте через минуту');
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset < now) hits.delete(k); }, 60000).unref();

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const PHONE_RE = /^\+?[0-9\s()-]{7,18}$/;
const EMAIL_RE = /^\S+@\S+\.\S+$/;
const publicUser = (u) => ({
  id: u.id, name: u.name, email: u.email, role: u.role, phone: u.phone || '', address: u.address || '',
  hasPassword: u.password_hash !== '!', isAdmin: u.email === 'admin',
  providers: db.prepare('SELECT provider FROM user_identities WHERE user_id = ?').all(u.id).map((r) => r.provider),
});
const session = (u) => ({ token: signToken({ id: u.id, role: u.role }), user: publicUser(u) });

function validateBook(b, partial = false) {
  const errors = [];
  const need = (k) => { if (!partial && (b[k] === undefined || b[k] === '')) errors.push(`Поле «${k}» обязательно`); };
  ['title', 'author', 'genre'].forEach(need);
  for (const k of ['title', 'author', 'genre']) if (b[k] !== undefined && (typeof b[k] !== 'string' || !b[k].trim())) errors.push(`Поле «${k}» должно быть непустой строкой`);
  if (b.year !== undefined && b.year !== null && (!Number.isInteger(b.year) || b.year < 0 || b.year > 2100)) errors.push('Поле «year» — целое число');
  if (b.copies_total !== undefined && (!Number.isInteger(b.copies_total) || b.copies_total < 0)) errors.push('Поле «copies_total» — целое число ≥ 0');
  if (b.cover_url && !/^https?:\/\/\S+$/i.test(b.cover_url)) errors.push('Ссылка на обложку должна начинаться с http:// или https://');
  if (errors.length) throw new HttpError(400, errors.join('; '));
}

/* ---------- маршруты ---------- */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler });

route('GET', '/api/health', async (req, res) => send(res, 200, { status: 'ok' }));
route('GET', '/api/config', async (req, res) => send(res, 200, {
  deliveryFee: DELIVERY_FEE, slots: SLOTS, payMethods: PAY_METHODS, loanDays: LOAN_DAYS, maxLoans: MAX_ACTIVE_LOANS,
  providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.configured()])),
}));

/* ----- вход по email/логину и паролю ----- */
route('POST', '/api/auth/register', async (req, res) => {
  limit(req, 'reg', 10);
  const { name, email, password } = await readBody(req);
  if (!name || !email || !password) throw new HttpError(400, 'Укажите имя, email и пароль');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Некорректный email');
  if (String(password).length < 6) throw new HttpError(400, 'Пароль — минимум 6 символов');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email.toLowerCase())) throw new HttpError(409, 'Email уже зарегистрирован');
  const r = db.prepare('INSERT INTO users (name,email,password_hash) VALUES (?,?,?)').run(str(name, 80), email.trim().toLowerCase(), hashPassword(String(password)));
  send(res, 201, session(db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid)));
});
route('POST', '/api/auth/login', async (req, res) => {
  limit(req, 'login', 10);
  const b = await readBody(req);
  const ident = String(b.email ?? b.login ?? '').trim().toLowerCase(); // email или логин (admin)
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(ident);
  if (!user || !verifyPassword(String(b.password || ''), user.password_hash)) throw new HttpError(401, 'Неверный логин или пароль');
  send(res, 200, session(user));
});
route('GET', '/api/auth/me', async (req, res) => {
  const p = auth(req);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(p.id);
  if (!user) throw new HttpError(401, 'Пользователь не найден');
  send(res, 200, publicUser(user));
});
route('PUT', '/api/auth/me', async (req, res) => {
  const p = auth(req);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(p.id);
  if (!u) throw new HttpError(401, 'Пользователь не найден');
  const b = await readBody(req);
  const next = { name: u.name, email: u.email, phone: u.phone, address: u.address, password_hash: u.password_hash };
  if (b.name !== undefined) {
    next.name = str(b.name, 80);
    if (next.name.length < 2) throw new HttpError(400, 'Имя — минимум 2 символа');
  }
  if (b.phone !== undefined) {
    next.phone = str(b.phone, 25);
    if (next.phone && !PHONE_RE.test(next.phone)) throw new HttpError(400, 'Некорректный номер телефона');
  }
  if (b.address !== undefined) next.address = str(b.address, 200);
  if (b.email !== undefined && String(b.email).trim().toLowerCase() !== u.email) {
    if (u.email === 'admin') throw new HttpError(400, 'Логин администратора изменить нельзя');
    const e = String(b.email).trim().toLowerCase();
    if (!EMAIL_RE.test(e)) throw new HttpError(400, 'Некорректный email');
    if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(e, u.id)) throw new HttpError(409, 'Этот email уже занят');
    next.email = e;
  }
  if (b.newPassword) {
    if (String(b.newPassword).length < 6) throw new HttpError(400, 'Новый пароль — минимум 6 символов');
    if (u.password_hash !== '!' && !verifyPassword(String(b.currentPassword || ''), u.password_hash)) throw new HttpError(400, 'Текущий пароль указан неверно');
    next.password_hash = hashPassword(String(b.newPassword));
  }
  db.prepare('UPDATE users SET name=?, email=?, phone=?, address=?, password_hash=? WHERE id=?')
    .run(next.name, next.email, next.phone, next.address, next.password_hash, u.id);
  send(res, 200, publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)));
});

/* ----- вход через Google / Facebook / Apple (iCloud) -----
   Нужны ключи приложений — см. README и .env.example. Без ключей кнопка вернёт понятное сообщение. */
const env = process.env;
const redirectUri = (p) => `${BASE_URL}/api/auth/${p}/callback`;
async function postForm(url, data) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || `OAuth ${r.status}`);
  return j;
}
function appleClientSecret() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: 'ES256', kid: env.APPLE_KEY_ID }));
  const body = b64(JSON.stringify({ iss: env.APPLE_TEAM_ID, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: env.APPLE_CLIENT_ID }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key: env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n'), dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${sig.toString('base64url')}`;
}
const PROVIDERS = {
  google: {
    title: 'Google',
    configured: () => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    url: (state) => 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri('google'), response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account',
    }),
    async profile({ code }) {
      const t = await postForm('https://oauth2.googleapis.com/token', {
        code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri('google'), grant_type: 'authorization_code',
      });
      const u = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` } })).json();
      return { id: u.sub, email: u.email_verified ? u.email : null, name: u.name };
    },
  },
  facebook: {
    title: 'Facebook',
    configured: () => !!(env.FACEBOOK_APP_ID && env.FACEBOOK_APP_SECRET),
    url: (state) => 'https://www.facebook.com/v21.0/dialog/oauth?' + new URLSearchParams({
      client_id: env.FACEBOOK_APP_ID, redirect_uri: redirectUri('facebook'), state, scope: 'email,public_profile',
    }),
    async profile({ code }) {
      const t = await (await fetch('https://graph.facebook.com/v21.0/oauth/access_token?' + new URLSearchParams({
        client_id: env.FACEBOOK_APP_ID, client_secret: env.FACEBOOK_APP_SECRET, redirect_uri: redirectUri('facebook'), code,
      }))).json();
      if (!t.access_token) throw new Error('Facebook не выдал токен');
      const u = await (await fetch('https://graph.facebook.com/me?fields=id,name,email&access_token=' + encodeURIComponent(t.access_token))).json();
      return { id: u.id, email: u.email || null, name: u.name };
    },
  },
  apple: {
    title: 'Apple',
    configured: () => !!(env.APPLE_CLIENT_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY),
    url: (state) => 'https://appleid.apple.com/auth/authorize?' + new URLSearchParams({
      client_id: env.APPLE_CLIENT_ID, redirect_uri: redirectUri('apple'), response_type: 'code', response_mode: 'form_post', scope: 'name email', state,
    }),
    async profile({ code, user }) {
      const t = await postForm('https://appleid.apple.com/auth/token', {
        code, client_id: env.APPLE_CLIENT_ID, client_secret: appleClientSecret(), redirect_uri: redirectUri('apple'), grant_type: 'authorization_code',
      });
      // id_token получен напрямую от Apple по TLS — подпись можно не перепроверять (OpenID Connect Core 3.1.3.7)
      const claims = JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString());
      if (claims.iss !== 'https://appleid.apple.com' || claims.aud !== env.APPLE_CLIENT_ID) throw new Error('Неверный id_token Apple');
      let name = '';
      try { const n = JSON.parse(user || '{}').name || {}; name = [n.firstName, n.lastName].filter(Boolean).join(' '); } catch {}
      return { id: claims.sub, email: claims.email_verified === 'true' || claims.email_verified === true ? claims.email : null, name };
    },
  },
};
function findOrCreateOAuthUser(provider, { id, email, name }) {
  if (!id) throw new HttpError(400, 'Провайдер не вернул идентификатор пользователя');
  const existing = db.prepare('SELECT u.* FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.provider_id = ?').get(provider, String(id));
  if (existing) return existing;
  let user = email ? db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase()) : null;
  if (user && user.role === 'librarian') throw new HttpError(403, 'Для этого аккаунта вход через соцсети недоступен');
  if (!user) {
    const r = db.prepare("INSERT INTO users (name,email,password_hash) VALUES (?,?,'!')")
      .run(str(name, 80) || 'Читатель', (email || `${provider}-${id}@oauth.local`).toLowerCase());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid);
  }
  db.prepare('INSERT INTO user_identities (provider, provider_id, user_id) VALUES (?,?,?)').run(provider, String(id), user.id);
  return user;
}
const loginRedirect = (res, msg) => redirect(res, `/#/login?error=${encodeURIComponent(msg)}`);
route('GET', '/api/auth/:provider/start', async (req, res, { params }) => {
  const prov = PROVIDERS[params.provider];
  if (!prov) throw new HttpError(404, 'Неизвестный способ входа');
  if (!prov.configured()) return loginRedirect(res, `Вход через ${prov.title} ещё не подключён: владельцу сайта нужно добавить ключи в .env (см. README)`);
  redirect(res, prov.url(signToken({ typ: 'oauth', p: params.provider }, 600)));
});
async function oauthCallback(res, provider, params) {
  try {
    const prov = PROVIDERS[provider];
    if (!prov || !prov.configured()) throw new HttpError(404, 'Неизвестный способ входа');
    if (params.error) throw new HttpError(400, 'Вход отменён');
    const st = verifyToken(params.state);
    if (!st || st.typ !== 'oauth' || st.p !== provider) throw new HttpError(400, 'Сессия входа устарела — попробуйте ещё раз');
    const user = findOrCreateOAuthUser(provider, await prov.profile(params));
    redirect(res, `/#/auth-done?token=${signToken({ id: user.id, role: user.role })}`);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error('OAuth:', e);
    loginRedirect(res, e instanceof HttpError ? e.message : 'Не удалось войти. Попробуйте другой способ');
  }
}
route('GET', '/api/auth/:provider/callback', (req, res, { params, query }) => oauthCallback(res, params.provider, query));
route('POST', '/api/auth/:provider/callback', async (req, res, { params }) => oauthCallback(res, params.provider, await readForm(req))); // Apple: form_post

/* ----- книги ----- */
route('GET', '/api/genres', async (req, res) => {
  send(res, 200, db.prepare('SELECT genre, COUNT(*) AS count FROM books GROUP BY genre ORDER BY genre').all());
});
route('GET', '/api/books', async (req, res, { query }) => {
  const where = []; const args = [];
  if (query.q) { where.push('(title LIKE ? OR author LIKE ? OR isbn LIKE ?)'); const l = `%${query.q}%`; args.push(l, l, l); }
  if (query.genre) { where.push('genre = ?'); args.push(query.genre); }
  if (query.available === 'true') where.push('copies_available > 0');
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitN = Math.min(Math.max(parseInt(query.limit) || 12, 1), 100);
  const page = Math.max(parseInt(query.page) || 1, 1);
  const total = db.prepare(`SELECT COUNT(*) c FROM books ${w}`).get(...args).c;
  const order = { title: 'title COLLATE NOCASE', author: 'author COLLATE NOCASE, title COLLATE NOCASE', year: 'year DESC, title COLLATE NOCASE' }[query.sort] || 'title COLLATE NOCASE';
  const items = db.prepare(`SELECT * FROM books ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limitN, (page - 1) * limitN);
  send(res, 200, { items, total, page, pages: Math.max(Math.ceil(total / limitN), 1) });
});
route('GET', '/api/books/:id', async (req, res, { params }) => {
  const b = db.prepare('SELECT * FROM books WHERE id = ?').get(params.id);
  if (!b) throw new HttpError(404, 'Книга не найдена');
  send(res, 200, b);
});
route('POST', '/api/books', async (req, res) => {
  auth(req, ['librarian']);
  const b = await readBody(req);
  validateBook(b);
  const total = b.copies_total ?? 1;
  const r = db.prepare('INSERT INTO books (title,author,genre,year,isbn,description,cover_url,copies_total,copies_available) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(b.title.trim(), b.author.trim(), b.genre.trim(), b.year ?? null, b.isbn || null, b.description ?? '', (b.cover_url || '').trim(), total, total);
  send(res, 201, db.prepare('SELECT * FROM books WHERE id = ?').get(r.lastInsertRowid));
});
route('PUT', '/api/books/:id', async (req, res, { params }) => {
  auth(req, ['librarian']);
  const cur = db.prepare('SELECT * FROM books WHERE id = ?').get(params.id);
  if (!cur) throw new HttpError(404, 'Книга не найдена');
  const b = await readBody(req);
  validateBook(b, true);
  const m = { ...cur, ...b };
  const out = cur.copies_total - cur.copies_available; // сейчас на руках
  if (m.copies_total < out) throw new HttpError(409, `Нельзя поставить меньше ${out}: столько экземпляров на руках`);
  db.prepare('UPDATE books SET title=?,author=?,genre=?,year=?,isbn=?,description=?,cover_url=?,copies_total=?,copies_available=? WHERE id=?')
    .run(String(m.title).trim(), String(m.author).trim(), String(m.genre).trim(), m.year ?? null, m.isbn || null, m.description ?? '', (m.cover_url || '').trim(), m.copies_total, m.copies_total - out, cur.id);
  send(res, 200, db.prepare('SELECT * FROM books WHERE id = ?').get(cur.id));
});
route('DELETE', '/api/books/:id', async (req, res, { params }) => {
  auth(req, ['librarian']);
  if (db.prepare('SELECT 1 FROM loans WHERE book_id = ? AND returned_at IS NULL').get(params.id)) throw new HttpError(409, 'Книга на руках, удалить нельзя');
  const r = tx(() => {
    db.prepare('DELETE FROM loans WHERE book_id = ?').run(params.id); // история возвращённых выдач
    return db.prepare('DELETE FROM books WHERE id = ?').run(params.id);
  });
  if (!r.changes) throw new HttpError(404, 'Книга не найдена');
  send(res, 204);
});

/* ----- адреса Алматы (подсказки) -----
   Источник: Photon (OpenStreetMap) в рамках Алматы; если сервис недоступен — встроенный список улиц.
   В поле можно ввести и любой другой адрес вручную. */
const STREETS = ['проспект Абая', 'проспект Аль-Фараби', 'проспект Достык', 'проспект Назарбаева', 'проспект Райымбека', 'проспект Сейфуллина', 'проспект Суюнбая', 'проспект Гагарина',
  'улица Сатпаева', 'улица Толе би', 'улица Тимирязева', 'улица Розыбакиева', 'улица Жандосова', 'улица Байтурсынова', 'улица Жарокова', 'улица Маметовой', 'улица Кабанбай батыра',
  'улица Фурманова', 'улица Богенбай батыра', 'улица Желтоксан', 'улица Масанчи', 'улица Пушкина', 'улица Карасай батыра', 'улица Курмангазы', 'улица Шевченко', 'улица Радостовца',
  'улица Навои', 'улица Рыскулова', 'улица Жибек Жолы', 'улица Тулебаева', 'улица Казыбек би', 'улица Макатаева', 'улица Утепова', 'улица Мынбаева', 'улица Ходжанова', 'улица Манаса',
  'улица Левитана', 'улица Наурызбай батыра', 'улица Гоголя', 'улица Муканова', 'улица Брусиловского', 'улица Ауэзова', 'улица Айманова', 'улица Нурмакова', 'улица Березовского',
  'микрорайон Самал-2', 'микрорайон Самал-3', 'микрорайон Аксай-4', 'микрорайон Аксай-1', 'микрорайон Орбита-1', 'микрорайон Орбита-3', 'микрорайон Мамыр-3', 'микрорайон Мамыр-4',
  'микрорайон Жетысу-2', 'микрорайон Жетысу-4', 'микрорайон Тастак-1', 'микрорайон Таугуль-1', 'микрорайон Кок-Тобе', 'микрорайон Алатау', 'микрорайон Шугыла', 'микрорайон Ожет'];
const geoCache = new Map();
route('GET', '/api/geo/suggest', async (req, res, { query }) => {
  const q = str(query.q, 100);
  if (q.length < 2) return send(res, 200, []);
  const key = q.toLowerCase();
  if (geoCache.has(key)) return send(res, 200, geoCache.get(key));
  limit(req, 'geo', 60);
  let items = [];
  try {
    const r = await fetch('https://photon.komoot.io/api/?' + new URLSearchParams({
      q: /алматы|almaty/i.test(q) ? q : `${q} Алматы`, limit: '8', lat: '43.238', lon: '76.945', bbox: '76.75,43.10,77.15,43.45',
    }), { signal: AbortSignal.timeout(2500), headers: { 'User-Agent': 'chitalny-zal/1.0' } });
    const j = await r.json();
    for (const f of j.features || []) {
      const p = f.properties || {};
      const hn = p.housenumber ? `, ${p.housenumber}` : '';
      const text = p.street ? (p.name && p.name !== p.street ? `${p.name}, ${p.street}${hn}` : `${p.street}${hn}`) : p.name;
      if (!text) continue;
      items.push({ text, sub: [p.district || p.suburb, p.city || 'Алматы'].filter(Boolean).join(', ') });
    }
  } catch { /* офлайн — используем локальный список */ }
  const local = STREETS.filter((s) => s.toLowerCase().includes(key)).map((text) => ({ text, sub: 'Алматы' }));
  const seen = new Set();
  items = [...items, ...local].filter((i) => !seen.has(i.text.toLowerCase()) && seen.add(i.text.toLowerCase())).slice(0, 8);
  if (geoCache.size > 500) geoCache.clear();
  geoCache.set(key, items);
  send(res, 200, items);
});

/* ----- выдачи ----- */
const LOAN_SELECT = `SELECT l.*, b.title, b.author, u.name AS user_name, u.email AS user_email,
  CASE WHEN l.returned_at IS NULL AND l.due_at < datetime('now') THEN 1 ELSE 0 END AS overdue
  FROM loans l JOIN books b ON b.id = l.book_id JOIN users u ON u.id = l.user_id`;
route('GET', '/api/loans', async (req, res, { query }) => {
  const p = auth(req);
  const where = []; const args = [];
  if (p.role !== 'librarian') { where.push('l.user_id = ?'); args.push(p.id); }
  if (query.status === 'active') where.push('l.returned_at IS NULL');
  if (query.status === 'returned') where.push('l.returned_at IS NOT NULL');
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  send(res, 200, db.prepare(`${LOAN_SELECT} ${w} ORDER BY l.id DESC`).all(...args));
});
route('POST', '/api/loans/:id/return', async (req, res, { params }) => {
  const p = auth(req);
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(params.id);
  if (!loan) throw new HttpError(404, 'Выдача не найдена');
  if (p.role !== 'librarian' && loan.user_id !== p.id) throw new HttpError(403, 'Это не ваша выдача');
  if (loan.returned_at) throw new HttpError(409, 'Книга уже возвращена');
  tx(() => {
    db.prepare("UPDATE loans SET returned_at = datetime('now') WHERE id = ?").run(loan.id);
    db.prepare('UPDATE books SET copies_available = copies_available + 1 WHERE id = ?').run(loan.book_id);
  });
  send(res, 200, db.prepare(`${LOAN_SELECT} WHERE l.id = ?`).get(loan.id));
});

/* ----- заказы с доставкой и оплатой ----- */
/* ДЕМО-ОПЛАТА. Здесь подключается настоящий платёжный провайдер:
   - apple_pay / card — через эквайринг (Halyk Pay, Kaspi Pay для бизнеса, Stripe и т.п.) с проверкой Apple Pay merchant;
   - kaspi — Kaspi Pay API (счёт на номер телефона или QR).
   Функция должна вернуть { status: 'paid' | 'pending', ref } или бросить HttpError(402). */
function processPayment(method, amount, order) {
  if (method === 'cash') return { status: 'pending', ref: null };
  return { status: 'paid', ref: `DEMO-${crypto.randomBytes(4).toString('hex').toUpperCase()}` };
}
const orderItems = (id) => db.prepare(`SELECT l.id AS loan_id, l.book_id, b.title, b.author, b.cover_url, l.due_at, l.returned_at
  FROM loans l JOIN books b ON b.id = l.book_id WHERE l.order_id = ?`).all(id);
const orderFull = (o) => ({ ...o, items: orderItems(o.id) });
const ORDER_SELECT = 'SELECT o.*, u.name AS user_name, u.email AS user_email FROM orders o JOIN users u ON u.id = o.user_id';

route('POST', '/api/orders', async (req, res) => {
  const p = auth(req);
  const b = await readBody(req);
  const ids = [...new Set((Array.isArray(b.bookIds) ? b.bookIds : []).map(Number))];
  if (!ids.length || ids.some((n) => !Number.isInteger(n))) throw new HttpError(400, 'Корзина пуста');
  const a = b.address || {};
  const addr = { city: str(a.city || 'Алматы', 60), street: str(a.street, 150), apartment: str(a.apartment, 20), entrance: str(a.entrance, 10), floor: str(a.floor, 10), intercom: str(a.intercom, 20) };
  if (addr.street.length < 3) throw new HttpError(400, 'Укажите адрес доставки');
  const phone = str(b.phone, 25);
  if (!PHONE_RE.test(phone)) throw new HttpError(400, 'Укажите телефон для связи с курьером');
  const slot = SLOTS.includes(b.slot) ? b.slot : SLOTS[0];
  const method = b.payment?.method;
  if (!PAY_METHODS.includes(method)) throw new HttpError(400, 'Выберите способ оплаты');
  const active = db.prepare('SELECT COUNT(*) c FROM loans WHERE user_id = ? AND returned_at IS NULL').get(p.id).c;
  if (active + ids.length > MAX_ACTIVE_LOANS) throw new HttpError(409, `Лимит — ${MAX_ACTIVE_LOANS} книг одновременно (на руках: ${active})`);

  const orderId = tx(() => {
    const o = db.prepare(`INSERT INTO orders (user_id, city, street, apartment, entrance, floor, intercom, phone, comment, slot, delivery_fee, payment_method)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.id, addr.city, addr.street, addr.apartment, addr.entrance, addr.floor, addr.intercom, phone, str(b.comment, 300), slot, DELIVERY_FEE, method);
    const id = Number(o.lastInsertRowid);
    for (const bookId of ids) {
      const book = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
      if (!book) throw new HttpError(404, `Книга #${bookId} не найдена`);
      if (book.copies_available < 1) throw new HttpError(409, `Нет свободных экземпляров: «${book.title}»`);
      if (db.prepare('SELECT 1 FROM loans WHERE user_id=? AND book_id=? AND returned_at IS NULL').get(p.id, bookId)) throw new HttpError(409, `«${book.title}» уже у вас на руках`);
      db.prepare('UPDATE books SET copies_available = copies_available - 1 WHERE id = ?').run(bookId);
      db.prepare(`INSERT INTO loans (user_id, book_id, due_at, order_id) VALUES (?, ?, datetime('now', '+${LOAN_DAYS} days'), ?)`).run(p.id, bookId, id);
    }
    const pay = processPayment(method, DELIVERY_FEE, { id, userId: p.id });
    db.prepare('UPDATE orders SET payment_status = ?, payment_ref = ? WHERE id = ?').run(pay.status, pay.ref, id);
    return id;
  });
  // запоминаем телефон и адрес в профиле, если там пусто
  const u = db.prepare('SELECT phone, address FROM users WHERE id = ?').get(p.id);
  if (!u.phone || !u.address) db.prepare('UPDATE users SET phone = ?, address = ? WHERE id = ?').run(u.phone || phone, u.address || addr.street, p.id);
  send(res, 201, orderFull(db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(orderId)));
});
route('GET', '/api/orders', async (req, res, { query }) => {
  const p = auth(req);
  const where = []; const args = [];
  if (p.role !== 'librarian') { where.push('o.user_id = ?'); args.push(p.id); }
  if (ORDER_STATUSES.includes(query.status)) { where.push('o.status = ?'); args.push(query.status); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  send(res, 200, db.prepare(`${ORDER_SELECT} ${w} ORDER BY o.id DESC LIMIT 200`).all(...args).map(orderFull));
});
function ownOrder(req, id) {
  const p = auth(req);
  const o = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(id);
  if (!o || (p.role !== 'librarian' && o.user_id !== p.id)) throw new HttpError(404, 'Заказ не найден');
  return { p, o };
}
route('GET', '/api/orders/:id', async (req, res, { params }) => send(res, 200, orderFull(ownOrder(req, params.id).o)));
function cancelOrder(o) {
  tx(() => {
    for (const l of db.prepare('SELECT * FROM loans WHERE order_id = ? AND returned_at IS NULL').all(o.id)) {
      db.prepare("UPDATE loans SET returned_at = datetime('now') WHERE id = ?").run(l.id);
      db.prepare('UPDATE books SET copies_available = copies_available + 1 WHERE id = ?').run(l.book_id);
    }
    db.prepare("UPDATE orders SET status = 'cancelled', payment_status = CASE WHEN payment_status = 'paid' THEN 'refunded' ELSE payment_status END WHERE id = ?").run(o.id);
  });
}
route('POST', '/api/orders/:id/cancel', async (req, res, { params }) => {
  const { p, o } = ownOrder(req, params.id);
  if (o.status === 'cancelled') throw new HttpError(409, 'Заказ уже отменён');
  if (p.role !== 'librarian' && o.status !== 'new') throw new HttpError(409, 'Заказ уже передан в работу — свяжитесь с библиотекой');
  if (o.status === 'delivered') throw new HttpError(409, 'Заказ уже доставлен');
  cancelOrder(o);
  send(res, 200, orderFull(db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id)));
});
route('PUT', '/api/orders/:id/status', async (req, res, { params }) => {
  auth(req, ['librarian']);
  const o = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(params.id);
  if (!o) throw new HttpError(404, 'Заказ не найден');
  const { status } = await readBody(req);
  if (!ORDER_STATUSES.includes(status)) throw new HttpError(400, 'Неизвестный статус');
  if (['cancelled', 'delivered'].includes(o.status)) throw new HttpError(409, 'Статус завершённого заказа менять нельзя');
  if (status === 'cancelled') cancelOrder(o);
  else tx(() => {
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, o.id);
    if (status === 'delivered') {
      db.prepare(`UPDATE loans SET issued_at = datetime('now'), due_at = datetime('now', '+${LOAN_DAYS} days') WHERE order_id = ? AND returned_at IS NULL`).run(o.id);
      db.prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ? AND payment_status = 'pending'").run(o.id); // наличные получены
    }
  });
  send(res, 200, orderFull(db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id)));
});

/* ----- сводка (администратор) ----- */
route('GET', '/api/stats', async (req, res) => {
  auth(req, ['librarian']);
  const n = (sql) => db.prepare(sql).get().c;
  send(res, 200, {
    books: n('SELECT COUNT(*) c FROM books'),
    copies: n('SELECT COALESCE(SUM(copies_total),0) c FROM books'),
    activeLoans: n('SELECT COUNT(*) c FROM loans WHERE returned_at IS NULL'),
    overdue: n("SELECT COUNT(*) c FROM loans WHERE returned_at IS NULL AND due_at < datetime('now')"),
    readers: n("SELECT COUNT(*) c FROM users WHERE role='reader'"),
    openOrders: n("SELECT COUNT(*) c FROM orders WHERE status IN ('new','assembling','delivering')"),
    revenue: n("SELECT COALESCE(SUM(delivery_fee),0) c FROM orders WHERE payment_status = 'paid'"),
  });
});

/* ---------- сервер ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
  const stream = fs.createReadStream(file);
  stream.on('error', () => { if (!res.headersSent) res.writeHead(404); res.end('Not found'); });
  stream.on('open', () => {
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    stream.pipe(res);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE', 'Access-Control-Allow-Headers': 'Content-Type,Authorization' });
    return res.end();
  }
  if (!url.pathname.startsWith('/api/')) {
    let p = url.pathname; try { p = decodeURIComponent(p); } catch {}
    return serveStatic(req, res, p);
  }
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (m) return await r.handler(req, res, { params: m.groups || {}, query: Object.fromEntries(url.searchParams) });
    }
    throw new HttpError(404, 'Маршрут не найден');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Внутренняя ошибка сервера' });
  }
}).listen(PORT, () => console.log(`Читальный зал: ${BASE_URL}`));
