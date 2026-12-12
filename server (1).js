const express = require('express'), http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { Server } = require('socket.io');
const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DIR + '/up', { recursive: true });
const FILE = DIR + '/db.json';
let db = { users: {}, chats: {} };
try { db = JSON.parse(fs.readFileSync(FILE)); } catch (e) {}
let timer;
const save = () => { clearTimeout(timer); timer = setTimeout(() => fs.writeFileSync(FILE, JSON.stringify(db)), 300); };
const rid = () => crypto.randomBytes(12).toString('hex');
const hash = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');

const app = express();
app.use(express.json());
app.use('/f', (q, r, n) => { r.setHeader('X-Content-Type-Options', 'nosniff'); r.setHeader('Content-Security-Policy', 'sandbox'); n(); }, express.static(DIR + '/up'));
app.get('/', (q, r) => r.sendFile(path.join(__dirname, 'index.html')));

app.post(['/api/register', '/api/login'], (q, r) => {
  const n = String(q.body.name || '').trim().toLowerCase(), p = String(q.body.pass || '');
  if (!/^[a-z0-9_]{3,20}$/.test(n)) return r.status(400).json({ error: 'Nome: 3 a 20 letras minúsculas, números ou _' });
  let u = db.users[n];
  if (q.path.endsWith('register')) {
    if (u) return r.status(400).json({ error: 'Esse nome já existe' });
    if (p.length < 4) return r.status(400).json({ error: 'Senha muito curta (mínimo 4)' });
    const salt = rid();
    u = db.users[n] = { salt, pass: hash(p, salt), token: rid() + rid(), contacts: [] };
    save();
  } else if (!u || u.pass !== hash(p, u.salt)) return r.status(400).json({ error: 'Nome ou senha errados' });
  r.json({ token: u.token, name: n });
});

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 15e6 });
io.use((s, n) => {
  const tk = s.handshake.auth.token;
  const u = tk && Object.keys(db.users).find(k => db.users[k].token === tk);
  if (!u) return n(new Error('auth'));
  s.me = u; n();
});

const online = {};
io.on('connection', s => {
  const me = s.me;
  s.join('u:' + me);
  online[me] = (online[me] || 0) + 1;
  io.emit('presence', Object.keys(online));
  s.on('disconnect', () => { if (--online[me] <= 0) delete online[me]; io.emit('presence', Object.keys(online)); });
  const poke = list => list.forEach(u => io.to('u:' + u).emit('refresh'));

  s.on('init', cb => cb({
    me, contacts: db.users[me].contacts, online: Object.keys(online),
    chats: Object.values(db.chats).filter(c => c.members.includes(me)).map(c => ({ ...c, msgs: c.msgs.slice(-200) }))
  }));

  s.on('addContact', (n, cb) => {
    n = String(n || '').trim().toLowerCase();
    if (!db.users[n] || n === me) return cb('Usuário não encontrado');
    for (const [a, b] of [[me, n], [n, me]]) if (!db.users[a].contacts.includes(b)) db.users[a].contacts.push(b);
    const id = 'd:' + [me, n].sort().join(':');
    db.chats[id] = db.chats[id] || { id, group: false, members: [me, n], msgs: [] };
    save(); poke([me, n]); cb(null, id);
  });

  s.on('newGroup', ({ name, members }, cb) => {
    members = [...new Set((members || []).filter(m => db.users[me].contacts.includes(m)))];
    if (!name || !members.length) return cb('Informe o nome do grupo e contatos seus');
    const id = 'g:' + rid();
    members.push(me);
    db.chats[id] = { id, group: true, name: String(name).slice(0, 40), members, msgs: [] };
    save(); poke(members); cb(null, id);
  });

  s.on('send', ({ chat, text, file }, cb) => {
    const c = db.chats[chat];
    if (!c || !c.members.includes(me)) return;
    const m = { id: rid(), from: me, t: Date.now(), text: String(text || '').slice(0, 4000) };
    if (file && file.data && file.data.length <= 1e7) {
      const fn = rid() + path.extname(String(file.name)).replace(/[^.\w]/g, '').slice(0, 10);
      fs.writeFileSync(DIR + '/up/' + fn, file.data);
      m.file = { url: '/f/' + fn, name: String(file.name).slice(0, 100), type: String(file.type) };
    }
    if (!m.text && !m.file) return;
    c.msgs.push(m); save();
    c.members.forEach(u => io.to('u:' + u).emit('msg', { chat, m }));
    if (cb) cb();
  });
});

server.listen(process.env.PORT || 3000, () => console.log('Carta Levada no ar'));
