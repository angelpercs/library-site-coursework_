// SQLite (встроенный node:sqlite, Node >= 22.13). Зависимостей не нужно.
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('node:path');

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'library.db'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,            -- у администратора здесь логин "admin"
  password_hash TEXT NOT NULL,           -- '!' = пароль не задан (вход только через соцсеть)
  role TEXT NOT NULL DEFAULT 'reader' CHECK (role IN ('reader','librarian')),
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_identities (
  provider TEXT NOT NULL,                -- google | facebook | apple
  provider_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (provider, provider_id)
);
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  genre TEXT NOT NULL,
  year INTEGER,
  isbn TEXT,
  description TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  copies_total INTEGER NOT NULL DEFAULT 1 CHECK (copies_total >= 0),
  copies_available INTEGER NOT NULL DEFAULT 1 CHECK (copies_available >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','assembling','delivering','delivered','cancelled')),
  city TEXT NOT NULL DEFAULT 'Алматы',
  street TEXT NOT NULL,
  apartment TEXT NOT NULL DEFAULT '',
  entrance TEXT NOT NULL DEFAULT '',
  floor TEXT NOT NULL DEFAULT '',
  intercom TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  slot TEXT NOT NULL DEFAULT '',
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','refunded')),
  payment_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  book_id INTEGER NOT NULL REFERENCES books(id),
  issued_at TEXT NOT NULL DEFAULT (datetime('now')),
  due_at TEXT NOT NULL,
  returned_at TEXT,
  order_id INTEGER
);
`);

/* Миграции для базы, созданной старой версией проекта */
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
function addColumn(table, col, def) { if (!cols(table).includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); }
addColumn('users', 'phone', "TEXT NOT NULL DEFAULT ''");
addColumn('users', 'address', "TEXT NOT NULL DEFAULT ''");
addColumn('books', 'cover_url', "TEXT NOT NULL DEFAULT ''");
addColumn('loans', 'order_id', 'INTEGER');

db.exec(`
CREATE INDEX IF NOT EXISTS idx_books_title ON books(title);
CREATE INDEX IF NOT EXISTS idx_loans_user ON loans(user_id);
CREATE INDEX IF NOT EXISTS idx_loans_order ON loans(order_id);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
`);

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false; // '!' — пароль не задан
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

function seed() {
  // Администратор: логин admin. Пароль по умолчанию admin123 (смените через ADMIN_PASSWORD).
  if (!db.prepare("SELECT 1 FROM users WHERE email = 'admin'").get()) {
    db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)')
      .run('Администратор', 'admin', hashPassword(process.env.ADMIN_PASSWORD || 'admin123'), 'librarian');
  }
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 1) {
    db.prepare('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)')
      .run('Айгерим Читатель', 'reader@library.kz', hashPassword('reader123'), 'reader');
  }
  if (db.prepare('SELECT COUNT(*) c FROM books').get().c === 0) {
    const books = [
      ['Путь Абая', 'Мухтар Ауэзов', 'Роман', 1942, '9786010001001', 'Эпопея о жизни великого казахского поэта и мыслителя Абая Кунанбаева.', 4],
      ['Слова назидания', 'Абай Кунанбаев', 'Философия', 1909, '9786010001002', 'Сорок пять размышлений о человеке, обществе и знании.', 3],
      ['Кочевники', 'Ильяс Есенберлин', 'Исторический роман', 1971, '9786010001003', 'Трилогия о судьбе казахского ханства.', 2],
      ['Мастер и Маргарита', 'Михаил Булгаков', 'Роман', 1967, '9786010001004', 'Визит дьявола в Москву 1930-х и история любви, которая сильнее страха.', 5],
      ['Преступление и наказание', 'Фёдор Достоевский', 'Роман', 1866, '9786010001005', 'Студент Раскольников и цена идеи, ради которой он переступил черту.', 3],
      ['Война и мир', 'Лев Толстой', 'Роман', 1869, '9786010001006', 'Россия эпохи наполеоновских войн глазами нескольких семей.', 2],
      ['1984', 'Джордж Оруэлл', 'Антиутопия', 1949, '9786010001007', 'Мир тотального наблюдения, где даже мысль может быть преступлением.', 4],
      ['Скотный двор', 'Джордж Оруэлл', 'Антиутопия', 1945, '9786010001008', 'Притча о революции, которая съела своих детей.', 3],
      ['Маленький принц', 'Антуан де Сент-Экзюпери', 'Сказка', 1943, '9786010001009', 'Философская сказка для детей и взрослых.', 6],
      ['Sapiens. Краткая история человечества', 'Юваль Ной Харари', 'Научпоп', 2011, '9786010001010', 'Как вид Homo sapiens завоевал мир.', 3],
      ['Чистый код', 'Роберт Мартин', 'Программирование', 2008, '9786010001011', 'Как писать код, который удобно читать и поддерживать.', 3],
      ['Совершенный код', 'Стив Макконнелл', 'Программирование', 1993, '9786010001012', 'Практическое руководство по разработке программного обеспечения.', 2],
      ['Проектирование REST API', 'Масса Марк', 'Программирование', 2011, '9786010001013', 'Принципы построения веб-API: ресурсы, методы, коды ответов.', 2],
      ['Три товарища', 'Эрих Мария Ремарк', 'Роман', 1936, '9786010001014', 'Дружба и любовь в Германии между двумя войнами.', 3],
      ['Звёздные дневники Ийона Тихого', 'Станислав Лем', 'Фантастика', 1957, '9786010001015', 'Юмористическая фантастика о космических путешествиях.', 2],
      ['Дюна', 'Фрэнк Герберт', 'Фантастика', 1965, '9786010001016', 'Борьба за пустынную планету Арракис и её пряность.', 4],
    ];
    const ins = db.prepare('INSERT INTO books (title,author,genre,year,isbn,description,copies_total,copies_available) VALUES (?,?,?,?,?,?,?,?)');
    for (const b of books) ins.run(...b, b[6]);
  }
}
seed();

module.exports = { db, hashPassword, verifyPassword };
