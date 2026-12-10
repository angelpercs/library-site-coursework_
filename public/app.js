/* Читальный зал — SPA на hash-роутинге поверх REST API */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  token: localStorage.getItem('token'),
  user: JSON.parse(localStorage.getItem('user') || 'null'),
  basket: JSON.parse(localStorage.getItem('basket') || '[]'), // [{id,title,author,cover_url}]
  filters: { q: '', genre: '', available: false, sort: 'title', page: 1 },
  genres: [],
  cfg: { deliveryFee: 990, slots: [], loanDays: 14, maxLoans: 5, providers: {} },
};
const save = () => {
  state.token ? localStorage.setItem('token', state.token) : localStorage.removeItem('token');
  state.user ? localStorage.setItem('user', JSON.stringify(state.user)) : localStorage.removeItem('user');
  localStorage.setItem('basket', JSON.stringify(state.basket));
};
const isAdmin = () => state.user?.role === 'librarian';

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('Нет связи с сервером. Проверьте интернет и попробуйте снова'); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) { state.token = null; state.user = null; save(); renderHeader(currentRoute); }
  if (!res.ok) throw new Error(data.error || 'Ошибка запроса');
  return data;
}
function toast(msg, bad) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 3200);
}
const parseDate = (d) => new Date(d.replace(' ', 'T') + 'Z');
const fmt = (d) => (d ? parseDate(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Asia/Almaty' }) : '—');
const fmtDT = (d) => parseDate(d).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' });
const money = (n) => `${Number(n).toLocaleString('ru-RU')} ₸`;
const PHONE_RE = /^\+?[0-9\s()-]{7,18}$/;
const STATUS = { new: 'Принят', assembling: 'Собираем', delivering: 'В пути', delivered: 'Доставлен', cancelled: 'Отменён' };
const STEPS = ['new', 'assembling', 'delivering', 'delivered'];
const PAY = {
  apple_pay: { title: 'Apple Pay', hint: 'Face ID или Touch ID' },
  kaspi: { title: 'Kaspi', hint: 'Счёт в приложении Kaspi.kz' },
  card: { title: 'Банковская карта', hint: 'Visa, Mastercard' },
  cash: { title: 'Наличными курьеру', hint: 'Оплата при получении' },
};
const PAY_STATUS = { paid: 'оплачено', pending: 'оплата курьеру', refunded: 'возвращено' };

/* ---------- обложки ---------- */
function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }
function gen(title, cls = '') {
  const h = hash(title);
  return `<div class="cover g${h % 5}${(h >> 3) % 2 ? ' inv' : ''} ${cls}" aria-hidden="true"><span>${esc(title)}</span></div>`;
}
const cover = (b, cls = '') => b.cover_url
  ? `<img class="cover ${cls}" src="${esc(b.cover_url)}" alt="" loading="lazy" data-gen="${esc(b.title)}" data-cls="${cls}">`
  : gen(b.title, cls);
function fixCovers(root = document) {
  $$('img.cover[data-gen]', root).forEach((i) => {
    i.onerror = () => { i.outerHTML = gen(i.dataset.gen, i.dataset.cls); };
    if (i.complete && !i.naturalWidth) i.onerror();
  });
}
const stockHtml = (b) => b.copies_available > 0
  ? `<p class="st">В наличии: ${b.copies_available}</p>`
  : `<p class="st no">Все экземпляры на руках</p>`;

/* ---------- шапка и подвал ---------- */
let currentRoute = 'catalog';
function renderHeader(route) {
  const u = state.user, admin = isAdmin();
  const cur = (r) => (route === r ? 'aria-current="page"' : '');
  $('#top').innerHTML = `<div class="bar">
    <a class="brand" href="#/">Читальный зал</a>
    <nav class="nav" aria-label="Основная навигация">
      <a href="#/" ${cur('catalog')}>Каталог</a>
      ${u && !admin ? `<a href="#/orders" ${cur('orders')}>Мои заказы</a>` : ''}
      ${admin ? `<a href="#/admin" ${cur('admin')}>Управление</a>` : ''}
    </nav>
    <div class="bar-r">
      ${admin ? '' : `<a class="cartlink" href="#/cart" ${cur('cart')}>Корзина <span class="count">${state.basket.length}</span></a>`}
      ${u ? `<a class="me" href="#/profile" ${cur('profile')} aria-label="Профиль"><span class="av">${esc((u.name || '?').trim()[0]?.toUpperCase())}</span><span class="me-name">${esc(u.name.split(' ')[0])}</span></a>`
          : `<a class="btn sm" href="#/login">Войти</a>`}
    </div></div>`;
}
function renderFooter() {
  $('#foot').innerHTML = `<div class="wrap">
    <div><a class="brand" href="#/">Читальный зал</a><p>Книги с доставкой по Алматы. Выдача на ${state.cfg.loanDays} дней, курьер приезжает ежедневно с 09:00 до 21:00.</p></div>
    <p>Доставка ${money(state.cfg.deliveryFee)} за заказ, до ${state.cfg.maxLoans} книг одновременно.</p></div>`;
}

/* ---------- диалоги ---------- */
function openDialog(html, wide) {
  const d = $('#dlg'); d.onclose = null; d.className = wide ? 'wide' : ''; d.innerHTML = html;
  if (!d.open) d.showModal();
  return d;
}

/* ---------- корзина ---------- */
const inBasket = (id) => state.basket.some((b) => b.id === id);
const bookCache = new Map();
function basketBtn(b) {
  bookCache.set(b.id, b);
  if (isAdmin()) return '';
  if (b.copies_available < 1) return `<button class="btn sm" disabled>Нет в наличии</button>`;
  return inBasket(b.id)
    ? `<button class="btn line sm" data-rm="${b.id}">Убрать из корзины</button>`
    : `<button class="btn sm" data-add="${b.id}">В корзину</button>`;
}
function bindBasket(root) {
  $$('[data-add]', root).forEach((btn) => (btn.onclick = () => {
    const b = bookCache.get(+btn.dataset.add);
    state.basket.push({ id: b.id, title: b.title, author: b.author, cover_url: b.cover_url || '' }); save();
    toast('Книга в корзине'); renderHeader(currentRoute);
    btn.outerHTML = basketBtn(b); bindBasket(root);
  }));
  $$('[data-rm]', root).forEach((btn) => (btn.onclick = () => {
    const b = bookCache.get(+btn.dataset.rm);
    state.basket = state.basket.filter((x) => x.id !== b.id); save(); renderHeader(currentRoute);
    btn.outerHTML = basketBtn(b); bindBasket(root);
  }));
}

/* ---------- каталог ---------- */
async function pageCatalog() {
  const f = state.filters;
  $('#main').innerHTML = `
    <section class="hero"><div class="wrap">
      <div class="stack" aria-hidden="true">${gen('Путь Абая')}${gen('1984')}${gen('Дюна')}</div>
      <h1>Книги с доставкой по Алматы</h1>
      <p>Выберите книги, укажите адрес и оплатите онлайн. Курьер привезёт заказ в удобное окно, а читать можно ${state.cfg.loanDays} дней.</p>
      <label class="search"><span class="sr">Поиск по каталогу</span>
        <input id="q" type="search" placeholder="Название, автор или ISBN" value="${esc(f.q)}" autocomplete="off"></label>
    </div></section>
    <section class="wrap sect">
      <div class="chips" id="chips" role="group" aria-label="Разделы"></div>
      <div class="tools">
        <select id="sort" aria-label="Сортировка" style="width:auto">
          <option value="title">По названию</option><option value="author">По автору</option><option value="year">Сначала новые</option>
        </select>
        <label class="check"><input type="checkbox" id="av" ${f.available ? 'checked' : ''}> Только в наличии</label>
        <span class="muted push" id="found" aria-live="polite"></span>
      </div>
      <div id="res" aria-live="polite"></div>
    </section>`;
  $('#sort').value = f.sort;
  const chips = () => {
    $('#chips').innerHTML = `<button class="chip" data-g="" aria-pressed="${f.genre === ''}">Все книги</button>` +
      state.genres.map((g) => `<button class="chip" data-g="${esc(g.genre)}" aria-pressed="${f.genre === g.genre}">${esc(g.genre)}<small>${g.count}</small></button>`).join('');
    $$('.chip', $('#chips')).forEach((c) => (c.onclick = () => { f.genre = c.dataset.g; f.page = 1; chips(); load(); }));
  };
  chips();
  let t;
  $('#q').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value.trim(); f.page = 1; load(); }, 250); };
  $('#sort').onchange = (e) => { f.sort = e.target.value; f.page = 1; load(); };
  $('#av').onchange = (e) => { f.available = e.target.checked; f.page = 1; load(); };
  load();

  async function load() {
    const p = new URLSearchParams({ page: f.page, limit: 12, sort: f.sort });
    if (f.q) p.set('q', f.q); if (f.genre) p.set('genre', f.genre); if (f.available) p.set('available', 'true');
    try {
      const d = await api('/books?' + p);
      if (!$('#res')) return; // пользователь уже ушёл со страницы
      $('#found').textContent = d.total ? `Найдено: ${d.total}` : '';
      $('#res').innerHTML = d.items.length ? `
        <div class="grid">${d.items.map((b) => `
          <article class="bk">
            <a class="cv" href="#/book/${b.id}" aria-label="${esc(b.title)}">${cover(b)}</a>
            <div><h3><a href="#/book/${b.id}">${esc(b.title)}</a></h3>
              <p class="by">${esc(b.author)}${b.year ? `, ${b.year}` : ''}</p>${stockHtml(b)}</div>
            ${basketBtn(b)}
          </article>`).join('')}</div>
        ${d.pages > 1 ? `<div class="pager">
          <button class="btn line sm" id="prev" ${d.page <= 1 ? 'disabled' : ''}>Назад</button>
          <span>Страница ${d.page} из ${d.pages}</span>
          <button class="btn line sm" id="next" ${d.page >= d.pages ? 'disabled' : ''}>Вперёд</button></div>` : ''}`
        : `<div class="empty">Ничего не найдено. Измените запрос или <a href="#/" id="reset">сбросьте фильтры</a>.</div>`;
      bindBasket($('#res')); fixCovers($('#res'));
      $('#prev')?.addEventListener('click', () => { f.page--; load(); scrollTo({ top: 0, behavior: 'smooth' }); });
      $('#next')?.addEventListener('click', () => { f.page++; load(); scrollTo({ top: 0, behavior: 'smooth' }); });
      $('#reset')?.addEventListener('click', (e) => { e.preventDefault(); Object.assign(f, { q: '', genre: '', available: false, page: 1 }); route_(); });
    } catch (e) { $('#res').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
}

/* ---------- книга ---------- */
async function pageBook(id) {
  try {
    const b = await api('/books/' + id);
    if (currentRoute !== 'book') return;
    $('#main').innerHTML = `<div class="wrap page">
      <a class="back" href="#/">← Назад в каталог</a>
      <article class="detail">
        ${cover(b)}
        <div>
          <span class="tag">${esc(b.genre)}</span>
          <h1 style="margin-top:1rem">${esc(b.title)}</h1>
          <p class="lead" style="margin-top:.4rem">${esc(b.author)}</p>
          <p style="max-width:60ch;margin-top:1.5rem;font-size:1.08rem">${esc(b.description) || 'Описание пока не добавлено.'}</p>
          <dl class="facts">
            <dt>Год издания</dt><dd>${b.year ?? '—'}</dd>
            <dt>ISBN</dt><dd>${esc(b.isbn) || '—'}</dd>
            <dt>Экземпляров</dt><dd>${b.copies_available} из ${b.copies_total} свободно</dd>
          </dl>
          <div style="max-width:260px">${basketBtn(b)}</div>
          ${isAdmin() ? `<p style="margin-top:1rem"><a href="#/admin">Изменить книгу в панели управления</a></p>`
            : `<div class="note">Доставка по Алматы — ${money(state.cfg.deliveryFee)} за заказ. Книга выдаётся на ${state.cfg.loanDays} дней.</div>`}
        </div>
      </article></div>`;
    bindBasket($('#main')); fixCovers($('#main'));
  } catch (e) { $('#main').innerHTML = `<div class="wrap page"><a class="back" href="#/">← Назад в каталог</a><div class="empty">${esc(e.message)}</div></div>`; }
}

/* ---------- корзина и оформление ---------- */
function summary(btnHtml, method) {
  const fee = state.cfg.deliveryFee;
  return `<aside class="sum" aria-label="Итог заказа">
    <h2>Ваш заказ</h2>
    <ul>${state.basket.map((b) => `<li>${cover(b, 'sm')}<span>${esc(b.title)}<span>${esc(b.author)}</span></span></li>`).join('')}</ul>
    <div class="ln"><span>Книги, ${state.basket.length} шт.</span><span>выдача на ${state.cfg.loanDays} дней</span></div>
    <div class="ln"><span>Доставка по Алматы</span><span>${money(fee)}</span></div>
    <div class="tot"><span>К оплате</span><b>${money(fee)}</b></div>
    ${btnHtml}
    ${method === 'cash' ? '<p class="fine">Оплата курьеру при получении</p>' : ''}</aside>`;
}
function pageCart() {
  const items = state.basket, over = items.length > state.cfg.maxLoans;
  $('#main').innerHTML = `<div class="wrap page"><h1>Корзина</h1>
    <p class="lead">Книги выдаются на ${state.cfg.loanDays} дней, не больше ${state.cfg.maxLoans} одновременно. Следующий шаг — адрес и оплата.</p>
    ${items.length ? `<div class="co" style="margin-top:2.2rem">
      <div class="rows">${items.map((b) => `<div class="crow">${cover(b, 'sm')}
        <div><h3><a href="#/book/${b.id}">${esc(b.title)}</a></h3><p class="by">${esc(b.author)}</p></div>
        <button class="btn line sm" data-del="${b.id}">Убрать</button></div>`).join('')}
        ${over ? `<p class="err" style="margin-top:1rem">В корзине больше ${state.cfg.maxLoans} книг — уберите лишние.</p>` : ''}</div>
      ${summary(`<button class="btn block" id="go" ${over ? 'disabled' : ''}>Оформить доставку</button>`)}</div>`
      : `<div class="empty" style="margin-top:2.2rem">В корзине пока пусто. <a href="#/">Выбрать книги в каталоге</a></div>`}</div>`;
  fixCovers($('#main'));
  $$('[data-del]').forEach((b) => (b.onclick = () => { state.basket = state.basket.filter((x) => x.id !== +b.dataset.del); save(); renderHeader('cart'); pageCart(); }));
  $('#go')?.addEventListener('click', () => { location.hash = '#/checkout'; });
}

function needAuth() {
  if (state.token && state.user) return false;
  sessionStorage.setItem('next', location.hash || '#/');
  toast('Войдите, чтобы продолжить');
  location.hash = '#/login';
  return true;
}
function luhn(num) {
  let s = 0, alt = false;
  for (let i = num.length - 1; i >= 0; i--) { let n = +num[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } s += n; alt = !alt; }
  return s % 10 === 0;
}
/* Окно оплаты. ДЕМО: деньги не списываются; номер карты никуда не отправляется. */
function payDialog(method, total, phone = '') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; d.close(); resolve(v); };
    const demo = '<p class="demo">Демо-режим: оплата имитируется, деньги не списываются.</p>';
    const cancel = '<button class="btn line" type="button" id="cn">Отмена</button>';
    const bodies = {
      apple_pay: `<h2>Apple Pay</h2><div class="sumline">${money(total)}</div>${demo}
        <div class="row2"><button class="btn apple" id="go">Оплатить с Apple Pay</button></div><div class="row2">${cancel}</div>`,
      kaspi: `<h2>Kaspi</h2><div class="sumline">${money(total)}</div>
        <label class="field"><span>Номер телефона в Kaspi.kz</span><input id="kp" inputmode="tel" placeholder="+7 700 000 00 00" value="${esc(phone || state.user?.phone || '')}" autocomplete="tel"></label>
        <p class="err" id="er"></p>${demo}<div class="row2">${cancel}<button class="btn" id="go">Выставить счёт</button></div>`,
      card: `<h2>Банковская карта</h2><div class="sumline">${money(total)}</div>
        <div class="form"><label class="field"><span>Номер карты</span><input id="cn1" inputmode="numeric" autocomplete="cc-number" placeholder="0000 0000 0000 0000" maxlength="23"></label>
        <div class="cols"><label class="field"><span>Срок действия</span><input id="cn2" inputmode="numeric" autocomplete="cc-exp" placeholder="ММ/ГГ" maxlength="5"></label>
        <label class="field"><span>CVC</span><input id="cn3" inputmode="numeric" autocomplete="cc-csc" placeholder="000" maxlength="4"></label></div></div>
        <p class="err" id="er"></p>${demo}<div class="row2">${cancel}<button class="btn" id="go">Оплатить</button></div>`,
    };
    const d = openDialog(bodies[method]);
    d.onclose = () => finish(false);
    $('#cn').onclick = () => finish(false);
    const work = (msg, ms) => { const g = $('#go'); g.disabled = true; g.innerHTML = `<span class="spin"></span>${msg}`; setTimeout(() => finish(true), ms); };
    if (method === 'card') {
      $('#cn1').oninput = (e) => (e.target.value = e.target.value.replace(/\D/g, '').slice(0, 19).replace(/(.{4})/g, '$1 ').trim());
      $('#cn2').oninput = (e) => { let v = e.target.value.replace(/\D/g, '').slice(0, 4); if (v.length > 2) v = v.slice(0, 2) + '/' + v.slice(2); e.target.value = v; };
    }
    $('#go').onclick = () => {
      const er = $('#er'); if (er) er.textContent = '';
      if (method === 'apple_pay') return work('Подтверждаем…', 900);
      if (method === 'kaspi') {
        if (!PHONE_RE.test($('#kp').value.trim())) { er.textContent = 'Введите номер телефона, привязанный к Kaspi'; return; }
        return work('Ждём подтверждения в Kaspi…', 2200);
      }
      const num = $('#cn1').value.replace(/\s/g, ''), [mm, yy] = $('#cn2').value.split('/').map(Number), cvc = $('#cn3').value;
      const now = new Date(), exp = new Date(2000 + (yy || 0), mm || 0, 1);
      if (num.length < 13 || !luhn(num)) { er.textContent = 'Проверьте номер карты'; return; }
      if (!mm || mm > 12 || !yy || exp <= now) { er.textContent = 'Проверьте срок действия карты'; return; }
      if (!/^\d{3,4}$/.test(cvc)) { er.textContent = 'Введите CVC с обратной стороны карты'; return; }
      work('Оплачиваем…', 1100);
    };
  });
}
function suggest(input, list) {
  let t, items = [], idx = -1;
  const hide = () => { list.hidden = true; idx = -1; input.setAttribute('aria-expanded', 'false'); };
  const render = () => {
    list.innerHTML = items.map((it, i) => `<button type="button" tabindex="-1" role="option" data-i="${i}" aria-selected="${i === idx}">${esc(it.text)}<small>${esc(it.sub)}</small></button>`).join('');
    list.hidden = !items.length; input.setAttribute('aria-expanded', String(!!items.length));
  };
  const pick = (i) => { input.value = /\d/.test(items[i].text) ? items[i].text : items[i].text + ' '; hide(); input.focus(); };
  input.addEventListener('input', () => {
    clearTimeout(t); const q = input.value.trim();
    if (q.length < 2) { items = []; render(); return; }
    t = setTimeout(async () => { try { items = await api('/geo/suggest?q=' + encodeURIComponent(q)); idx = -1; render(); } catch { /* не критично */ } }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); idx = (idx + 1) % items.length; render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); idx = (idx - 1 + items.length) % items.length; render(); }
    else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); pick(idx); }
    else if (e.key === 'Escape') hide();
  });
  list.addEventListener('mousedown', (e) => { const b = e.target.closest('button'); if (b) { e.preventDefault(); pick(+b.dataset.i); } });
  input.addEventListener('blur', () => setTimeout(hide, 120));
}
function pageCheckout() {
  if (needAuth()) return;
  if (isAdmin()) { $('#main').innerHTML = `<div class="wrap page"><div class="empty">Администратор не оформляет заказы. Войдите как читатель.</div></div>`; return; }
  if (!state.basket.length) { location.hash = '#/cart'; return; }
  const u = state.user;
  $('#main').innerHTML = `<div class="wrap page"><a class="back" href="#/cart">← Назад в корзину</a><h1>Доставка и оплата</h1>
    <form class="co" id="f" style="margin-top:2.2rem" novalidate>
      <div>
        <section class="panel"><h2>Адрес в Алматы</h2><div class="form">
          <div class="cols" style="grid-template-columns:1fr 2fr">
            <label class="field"><span>Город</span><input name="city" value="Алматы" autocomplete="address-level2"></label>
            <label class="field"><span>Улица и дом</span>
              <input name="street" id="street" value="${esc(u.address)}" placeholder="Например, проспект Абая 150" autocomplete="off" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="sg">
              <div class="sugg" id="sg" role="listbox" hidden></div></label>
          </div>
          <div class="cols c4">
            <label class="field"><span>Квартира <em>/ офис</em></span><input name="apartment" autocomplete="off"></label>
            <label class="field"><span>Подъезд</span><input name="entrance" autocomplete="off"></label>
            <label class="field"><span>Этаж</span><input name="floor" autocomplete="off"></label>
            <label class="field"><span>Домофон</span><input name="intercom" autocomplete="off"></label>
          </div>
          <p class="muted small" style="margin:0">Начните вводить улицу — подскажем адреса Алматы. Можно написать любой адрес вручную.</p>
        </div></section>
        <section class="panel"><h2>Контакты</h2><div class="form">
          <label class="field"><span>Телефон для курьера</span><input name="phone" type="tel" value="${esc(u.phone)}" placeholder="+7 700 000 00 00" autocomplete="tel"></label>
          <label class="field"><span>Комментарий <em>/ необязательно</em></span><textarea name="comment" rows="2" maxlength="300" placeholder="Позвонить за 15 минут, код от подъезда…"></textarea></label>
        </div></section>
        <section class="panel"><h2>Время доставки</h2><div class="opts" role="radiogroup" aria-label="Время доставки">
          ${state.cfg.slots.map((s, i) => `<label class="opt"><input type="radio" name="slot" value="${esc(s)}" ${i === 1 ? 'checked' : ''}>${esc(s)}<small>завтра или позже</small></label>`).join('')}
        </div></section>
        <section class="panel"><h2>Способ оплаты</h2><div class="opts" role="radiogroup" aria-label="Способ оплаты">
          ${Object.entries(PAY).map(([k, v], i) => `<label class="opt"><input type="radio" name="method" value="${k}" ${i === 0 ? 'checked' : ''}>${v.title}<small>${v.hint}</small></label>`).join('')}
        </div></section>
        <p class="err" id="err" role="alert" style="margin-top:1rem"></p>
      </div>
      ${summary(`<button class="btn block" id="pay" type="submit">Оплатить ${money(state.cfg.deliveryFee)}</button>`)}
    </form></div>`;
  fixCovers($('#main'));
  suggest($('#street'), $('#sg'));
  const f = $('#f');
  const label = () => { $('#pay').textContent = new FormData(f).get('method') === 'cash' ? 'Оформить заказ' : `Оплатить ${money(state.cfg.deliveryFee)}`; };
  $$('input[name=method]').forEach((r) => (r.onchange = label));
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f)), err = $('#err');
    err.textContent = '';
    if (d.street.trim().length < 3) { err.textContent = 'Укажите улицу и номер дома'; f.street.focus(); return; }
    if (!PHONE_RE.test(d.phone.trim())) { err.textContent = 'Укажите телефон, чтобы курьер мог связаться с вами'; f.phone.focus(); return; }
    if (d.method !== 'cash' && !(await payDialog(d.method, state.cfg.deliveryFee, d.phone.trim()))) return;
    const btn = $('#pay'); btn.disabled = true;
    try {
      const o = await api('/orders', { method: 'POST', body: {
        bookIds: state.basket.map((b) => b.id), phone: d.phone, comment: d.comment, slot: d.slot, payment: { method: d.method },
        address: { city: d.city, street: d.street, apartment: d.apartment, entrance: d.entrance, floor: d.floor, intercom: d.intercom },
      } });
      state.basket = []; save();
      location.hash = `#/orders?new=${o.id}`;
    } catch (er) { err.textContent = er.message; btn.disabled = false; }
  };
}

/* ---------- мои заказы ---------- */
async function pageOrders(q) {
  if (needAuth()) return;
  $('#main').innerHTML = `<div class="wrap page"><h1>Мои заказы</h1><p class="lead">Загрузка…</p></div>`;
  try {
    const orders = await api('/orders');
    if (currentRoute !== 'orders') return;
    const fresh = q.get('new');
    $('#main').innerHTML = `<div class="wrap page"><h1>Мои заказы</h1>
      ${fresh ? `<div class="note" style="margin-top:1.5rem" role="status"><b>Заказ №${esc(fresh)} принят.</b> Мы соберём книги и свяжемся с вами для подтверждения времени.</div>` : ''}
      <div style="margin-top:2rem">${orders.length ? orders.map(orderCard).join('') : `<div class="empty">Заказов пока нет. <a href="#/">Выбрать книги</a></div>`}</div></div>`;
    fixCovers($('#main'));
    $$('[data-cancel]').forEach((b) => (b.onclick = async () => {
      if (!confirm('Отменить заказ? Оплата будет возвращена.')) return;
      try { await api(`/orders/${b.dataset.cancel}/cancel`, { method: 'POST' }); toast('Заказ отменён'); pageOrders(new URLSearchParams()); } catch (e) { toast(e.message, true); }
    }));
  } catch (e) { $('#main').innerHTML = `<div class="wrap page"><h1>Мои заказы</h1><div class="empty">${esc(e.message)}</div></div>`; }
}
function orderCard(o) {
  const idx = STEPS.indexOf(o.status), addr = [o.street, o.apartment && `кв. ${o.apartment}`, o.entrance && `подъезд ${o.entrance}`, o.floor && `этаж ${o.floor}`, o.intercom && `домофон ${o.intercom}`].filter(Boolean).join(', ');
  return `<article class="order">
    <div class="oh"><h3>Заказ №${o.id}</h3><span class="muted small">${fmtDT(o.created_at)}</span></div>
    <div><span class="pill ${o.status === 'cancelled' ? 'g' : ''}">${STATUS[o.status]}</span> <span class="pill o">${PAY_STATUS[o.payment_status]}</span></div>
    ${o.status !== 'cancelled' ? `<ol class="steps" aria-label="Статус заказа">${STEPS.map((s, i) => `<li class="${i < idx ? 'done' : i === idx ? 'now' : ''}">${STATUS[s]}</li>`).join('')}</ol>` : ''}
    <dl class="ob" style="margin:0">
      <div><dt>Адрес</dt><dd>${esc(addr)}, ${esc(o.city)}</dd></div>
      <div><dt>Время</dt><dd>${esc(o.slot)}</dd></div>
      <div><dt>Телефон</dt><dd>${esc(o.phone)}</dd></div>
      <div><dt>Оплата</dt><dd>${PAY[o.payment_method]?.title || ''}, ${money(o.delivery_fee)}</dd></div>
      ${o.comment ? `<div><dt>Комментарий</dt><dd>${esc(o.comment)}</dd></div>` : ''}
    </dl>
    <div class="mini">${o.items.map((i) => `<a href="#/book/${i.book_id}">${cover(i, 'sm')}<span><b>${esc(i.title)}</b><small>${o.status === 'delivered' ? (i.returned_at ? 'возвращена' : `вернуть до ${fmt(i.due_at)}`) : esc(i.author)}</small></span></a>`).join('')}</div>
    ${o.status === 'new' ? `<div><button class="btn line sm" data-cancel="${o.id}">Отменить заказ</button></div>` : ''}</article>`;
}

/* ---------- вход, регистрация ---------- */
function pageAuth(mode, q) {
  const reg = mode === 'register', pr = state.cfg.providers;
  const social = [['google', 'G', 'Google'], ['apple', 'A', 'Apple (iCloud)'], ['facebook', 'f', 'Facebook']];
  $('#main').innerHTML = `<div class="wrap page"><div class="authbox">
    <h1>${reg ? 'Регистрация' : 'Вход'}</h1>
    <p class="lead">${reg ? 'Создайте аккаунт, чтобы заказывать книги с доставкой.' : 'Войдите, чтобы оформить заказ и следить за доставкой.'}</p>
    <div class="social">${social.map(([k, ch, t]) => `<a href="/api/auth/${k}/start" ${pr[k] ? '' : 'title="Нужны ключи приложения — см. README"'}><i aria-hidden="true">${ch}</i>Продолжить через ${t}</a>`).join('')}</div>
    <div class="or">или по почте</div>
    <form class="form" id="f">
      ${reg ? '<label class="field"><span>Имя</span><input name="name" required autocomplete="name"></label>' : ''}
      <label class="field"><span>${reg ? 'Email' : 'Email или логин'}</span><input name="email" ${reg ? 'type="email"' : 'type="text"'} required autocomplete="${reg ? 'email' : 'username'}" autocapitalize="none"></label>
      <label class="field"><span>Пароль</span><input name="password" type="password" required ${reg ? 'minlength="6"' : ''} autocomplete="${reg ? 'new-password' : 'current-password'}"></label>
      <p class="err" id="err" role="alert">${esc(q.get('error') || '')}</p>
      <button class="btn block">${reg ? 'Создать аккаунт' : 'Войти'}</button>
      <p class="muted small" style="margin:0">${reg ? 'Уже есть аккаунт? <a href="#/login">Войти</a>' : 'Нет аккаунта? <a href="#/register">Зарегистрироваться</a>'}</p>
    </form></div></div>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = await api(reg ? '/auth/register' : '/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      state.token = d.token; state.user = d.user; save(); toast(`Здравствуйте, ${d.user.name}!`); goNext();
    } catch (er) { $('#err').textContent = er.message; }
  };
}
function goNext() {
  const next = sessionStorage.getItem('next'); sessionStorage.removeItem('next');
  location.hash = next || (isAdmin() ? '#/admin' : '#/');
}
async function pageAuthDone(q) {
  $('#main').innerHTML = `<div class="wrap page"><p class="lead">Входим…</p></div>`;
  const token = q.get('token');
  if (!token) { location.hash = '#/login'; return; }
  state.token = token;
  try { state.user = await api('/auth/me'); save(); toast(`Здравствуйте, ${state.user.name}!`); goNext(); }
  catch { state.token = null; state.user = null; save(); location.hash = '#/login?error=' + encodeURIComponent('Не удалось войти. Попробуйте ещё раз'); }
}

/* ---------- профиль ---------- */
function pageProfile() {
  if (needAuth()) return;
  const u = state.user, adm = u.isAdmin;
  const names = { google: 'Google', apple: 'Apple', facebook: 'Facebook' };
  $('#main').innerHTML = `<div class="wrap page" style="max-width:820px"><div style="display:flex;gap:1.4rem;align-items:center;flex-wrap:wrap">
      <span class="av lg">${esc(u.name.trim()[0]?.toUpperCase())}</span>
      <div><h1>${esc(u.name)}</h1><p class="lead" style="margin:.3rem 0 0">${adm ? 'Администратор' : isAdmin() ? 'Библиотекарь' : 'Читатель'}</p></div></div>
    <form class="panel" id="pf" style="margin-top:2rem"><h2>Личные данные</h2><div class="form">
      <label class="field"><span>Имя</span><input name="name" value="${esc(u.name)}" required autocomplete="name"></label>
      <div class="cols">
        <label class="field"><span>${adm ? 'Логин' : 'Email'}</span><input name="email" value="${esc(u.email)}" ${adm ? 'readonly' : ''} autocomplete="email"></label>
        <label class="field"><span>Телефон</span><input name="phone" type="tel" value="${esc(u.phone)}" placeholder="+7 700 000 00 00" autocomplete="tel"></label>
      </div>
      <label class="field"><span>Адрес доставки по умолчанию</span><input name="address" id="paddr" value="${esc(u.address)}" placeholder="Улица и дом в Алматы" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="sg">
        <div class="sugg" id="sg" role="listbox" hidden></div></label>
      <p class="err" id="e1" role="alert"></p>
      <div><button class="btn">Сохранить изменения</button></div></div></form>
    <form class="panel" id="pw"><h2>${u.hasPassword ? 'Смена пароля' : 'Задайте пароль'}</h2><div class="form">
      ${u.hasPassword ? '<label class="field"><span>Текущий пароль</span><input name="currentPassword" type="password" autocomplete="current-password" required></label>' : '<p class="muted" style="margin:0">Сейчас вы входите через соцсеть. С паролем можно входить и по почте.</p>'}
      <label class="field"><span>Новый пароль <em>/ минимум 6 символов</em></span><input name="newPassword" type="password" minlength="6" autocomplete="new-password" required></label>
      <p class="err" id="e2" role="alert"></p>
      <div><button class="btn line">${u.hasPassword ? 'Сменить пароль' : 'Сохранить пароль'}</button></div></div></form>
    <section class="panel"><h2>Способы входа</h2>
      <p style="margin:0 0 1rem">${u.hasPassword ? 'Почта и пароль' : 'Только соцсети'}${u.providers.length ? ', ' + u.providers.map((p) => names[p] || p).join(', ') : ''}</p>
      <button class="btn line" id="out">Выйти из аккаунта</button></section></div>`;
  suggest($('#paddr'), $('#sg'));
  const submit = (formId, errId, build, ok) => ($(formId).onsubmit = async (e) => {
    e.preventDefault(); $(errId).textContent = '';
    try { state.user = await api('/auth/me', { method: 'PUT', body: build(Object.fromEntries(new FormData(e.target))) }); save(); renderHeader('profile'); toast(ok); pageProfile(); }
    catch (er) { $(errId).textContent = er.message; }
  });
  submit('#pf', '#e1', (d) => (adm ? { name: d.name, phone: d.phone, address: d.address } : d), 'Профиль сохранён');
  submit('#pw', '#e2', (d) => d, 'Пароль обновлён');
  $('#out').onclick = () => { state.token = null; state.user = null; save(); renderHeader('catalog'); toast('Вы вышли из аккаунта'); location.hash = '#/'; };
}

/* ---------- панель администратора ---------- */
let adminTab = 'books';
async function pageAdmin() {
  if (!isAdmin()) {
    if (!state.token) { sessionStorage.setItem('next', '#/admin'); location.hash = '#/login'; return; }
    $('#main').innerHTML = `<div class="wrap page"><h1>Управление</h1><div class="empty" style="margin-top:2rem">Раздел доступен только администратору.</div></div>`; return;
  }
  try {
    const stats = await api('/stats');
    if (currentRoute !== 'admin') return;
    $('#main').innerHTML = `<div class="wrap page"><h1>Управление</h1>
      <div class="stats">
        <div class="stat"><b>${stats.books}</b><span>названий</span></div>
        <div class="stat"><b>${stats.copies}</b><span>экземпляров</span></div>
        <div class="stat"><b>${stats.openOrders}</b><span>заказов в работе</span></div>
        <div class="stat"><b>${stats.activeLoans}</b><span>книг на руках</span></div>
        <div class="stat"><b>${stats.overdue}</b><span>просрочено</span></div>
        <div class="stat"><b>${money(stats.revenue)}</b><span>оплачено за доставку</span></div>
      </div>
      <div class="tabs" role="tablist">
        ${[['books', 'Книги'], ['orders', 'Заказы'], ['loans', 'Выданные книги']].map(([k, t]) => `<button class="tab" role="tab" data-tab="${k}" aria-selected="${adminTab === k}">${t}</button>`).join('')}
        ${adminTab === 'books' ? '<button class="btn sm push" id="add">Добавить книгу</button>' : ''}
      </div><div id="tab"></div></div>`;
    $$('[data-tab]').forEach((b) => (b.onclick = () => { adminTab = b.dataset.tab; pageAdmin(); }));
    await ({ books: adminBooks, orders: adminOrders, loans: adminLoans }[adminTab])();
  } catch (e) { $('#main').innerHTML = `<div class="wrap page"><h1>Управление</h1><div class="empty">${esc(e.message)}</div></div>`; }
}
async function adminBooks() {
  const books = await api('/books?limit=100&sort=title');
  if (!$('#tab')) return;
  $('#tab').innerHTML = `<div class="tw"><table><thead><tr><th></th><th>Книга</th><th>Раздел</th><th>Свободно</th><th></th></tr></thead><tbody>
    ${books.items.map((b) => `<tr><td style="width:64px">${cover(b, 'sm')}</td><td><b>${esc(b.title)}</b><br><span class="muted">${esc(b.author)}</span></td>
      <td>${esc(b.genre)}</td><td>${b.copies_available} / ${b.copies_total}</td>
      <td style="text-align:right;white-space:nowrap"><button class="btn line sm" data-edit="${b.id}">Изменить</button><button class="btn line sm" data-del="${b.id}">Удалить</button></td></tr>`).join('')}
    </tbody></table></div>`;
  fixCovers($('#tab'));
  $('#add').onclick = () => bookDialog();
  $$('[data-edit]').forEach((b) => (b.onclick = () => bookDialog(books.items.find((x) => x.id === +b.dataset.edit))));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    const bk = books.items.find((x) => x.id === +b.dataset.del);
    if (!confirm(`Удалить «${bk.title}» из каталога?`)) return;
    try { await api('/books/' + bk.id, { method: 'DELETE' }); toast('Книга удалена'); await loadGenres(); pageAdmin(); } catch (er) { toast(er.message, true); }
  }));
}
function bookDialog(b = {}) {
  const edit = !!b.id;
  const d = openDialog(`<h2>${edit ? 'Изменить книгу' : 'Новая книга'}</h2>
    <form class="form" id="bf" style="margin-top:1rem">
      <div class="cols">
        <label class="field"><span>Название</span><input name="title" value="${esc(b.title)}" required></label>
        <label class="field"><span>Автор</span><input name="author" value="${esc(b.author)}" required></label>
        <label class="field"><span>Раздел</span><input name="genre" value="${esc(b.genre)}" required list="gl"></label>
        <datalist id="gl">${state.genres.map((g) => `<option value="${esc(g.genre)}">`).join('')}</datalist>
        <label class="field"><span>Год</span><input name="year" type="number" min="0" max="2100" value="${b.year ?? ''}"></label>
        <label class="field"><span>ISBN</span><input name="isbn" value="${esc(b.isbn)}"></label>
        <label class="field"><span>Экземпляров</span><input name="copies_total" type="number" min="0" value="${b.copies_total ?? 1}" required></label>
        <label class="field full"><span>Ссылка на обложку <em>/ необязательно</em></span><input name="cover_url" type="url" placeholder="https://…" value="${esc(b.cover_url)}"></label>
        <label class="field full"><span>Описание</span><textarea name="description" rows="3">${esc(b.description)}</textarea></label>
      </div>
      <p class="err" id="err" role="alert"></p>
      <div class="row2" style="margin-top:0"><button class="btn line" type="button" id="cn">Отмена</button><button class="btn">${edit ? 'Сохранить' : 'Добавить книгу'}</button></div>
    </form>`, true);
  $('#cn').onclick = () => d.close();
  $('#bf').onsubmit = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    v.year = v.year ? +v.year : null; v.copies_total = +v.copies_total;
    try {
      await api(edit ? '/books/' + b.id : '/books', { method: edit ? 'PUT' : 'POST', body: v });
      d.close(); toast(edit ? 'Книга обновлена' : 'Книга добавлена'); await loadGenres(); pageAdmin();
    } catch (er) { $('#err').textContent = er.message; }
  };
}
async function adminOrders() {
  const orders = await api('/orders');
  if (!$('#tab')) return;
  $('#tab').innerHTML = orders.length ? `<div class="tw"><table><thead><tr><th>Заказ</th><th>Клиент</th><th>Адрес и время</th><th>Книги</th><th>Оплата</th><th>Статус</th></tr></thead><tbody>
    ${orders.map((o) => {
      const closed = ['delivered', 'cancelled'].includes(o.status);
      return `<tr><td><b>№${o.id}</b><br><span class="muted small">${fmtDT(o.created_at)}</span></td>
      <td>${esc(o.user_name)}<br><span class="muted small">${esc(o.phone)}</span></td>
      <td>${esc(o.street)}${o.apartment ? `, кв. ${esc(o.apartment)}` : ''}<br><span class="muted small">${esc(o.slot)}${o.comment ? ` · ${esc(o.comment)}` : ''}</span></td>
      <td>${o.items.map((i) => esc(i.title)).join('<br>')}</td>
      <td>${PAY[o.payment_method]?.title}<br><span class="muted small">${PAY_STATUS[o.payment_status]}, ${money(o.delivery_fee)}</span></td>
      <td><select data-st="${o.id}" ${closed ? 'disabled' : ''} aria-label="Статус заказа ${o.id}">
        ${Object.entries(STATUS).map(([k, t]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${t}</option>`).join('')}</select></td></tr>`;
    }).join('')}</tbody></table></div>` : '<div class="empty">Заказов пока нет.</div>';
  $$('[data-st]').forEach((s) => (s.onchange = async () => {
    if (s.value === 'cancelled' && !confirm('Отменить заказ? Книги вернутся в каталог, оплата будет возвращена.')) { pageAdmin(); return; }
    try { await api(`/orders/${s.dataset.st}/status`, { method: 'PUT', body: { status: s.value } }); toast('Статус обновлён'); pageAdmin(); }
    catch (er) { toast(er.message, true); pageAdmin(); }
  }));
}
async function adminLoans() {
  const loans = await api('/loans?status=active');
  if (!$('#tab')) return;
  $('#tab').innerHTML = loans.length ? `<div class="tw"><table><thead><tr><th>Книга</th><th>Читатель</th><th>Вернуть до</th><th></th></tr></thead><tbody>
    ${loans.map((l) => `<tr><td><b>${esc(l.title)}</b></td><td>${esc(l.user_name)}<br><span class="muted small">${esc(l.user_email)}</span></td>
      <td class="${l.overdue ? 'late' : ''}">${fmt(l.due_at)}${l.overdue ? ' · просрочено' : ''}</td>
      <td style="text-align:right"><button class="btn line sm" data-ret="${l.id}">Принять возврат</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Нет активных выдач.</div>';
  $$('[data-ret]').forEach((b) => (b.onclick = async () => {
    try { await api(`/loans/${b.dataset.ret}/return`, { method: 'POST' }); toast('Возврат принят'); pageAdmin(); } catch (er) { toast(er.message, true); }
  }));
}

/* ---------- роутер ---------- */
async function loadGenres() { try { state.genres = await api('/genres'); } catch { /* каталог покажет ошибку */ } }
const TITLES = { catalog: 'книги с доставкой по Алматы', book: 'книга', cart: 'корзина', checkout: 'доставка и оплата', orders: 'мои заказы', profile: 'профиль', login: 'вход', register: 'регистрация', admin: 'управление', done: 'вход' };
function route_() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [h, qs] = raw.split('?'); const q = new URLSearchParams(qs || ''); let m;
  const pages = {
    book: () => pageBook(m[1]), cart: pageCart, checkout: pageCheckout, orders: () => pageOrders(q), profile: pageProfile,
    login: () => pageAuth('login', q), register: () => pageAuth('register', q), admin: pageAdmin, done: () => pageAuthDone(q), catalog: pageCatalog,
  };
  if ((m = /^\/book\/(\d+)$/.exec(h))) currentRoute = 'book';
  else if (h === '/cart' || h === '/shelf') currentRoute = 'cart';
  else if (['/checkout', '/orders', '/profile', '/login', '/register', '/admin'].includes(h)) currentRoute = h.slice(1);
  else if (h === '/auth-done') currentRoute = 'done';
  else currentRoute = 'catalog';
  renderHeader(currentRoute);
  pages[currentRoute]();
  document.title = 'Читальный зал — ' + TITLES[currentRoute];
}
window.addEventListener('hashchange', () => { route_(); $('#main').focus({ preventScroll: true }); window.scrollTo(0, 0); });
(async () => {
  try { Object.assign(state.cfg, await api('/config')); } catch { /* значения по умолчанию */ }
  renderFooter();
  await loadGenres();
  if (state.token) { try { state.user = await api('/auth/me'); save(); } catch { state.token = null; state.user = null; save(); } }
  route_();
})();
