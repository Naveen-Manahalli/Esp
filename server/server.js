const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const cookieParser = require('cookie-parser');
const initSqlJs = require('sql.js');

const app = express();
const PORT = 3000;
const JWT_SECRET = 'smart-doorbell-secret-key-2024';

// Ensure directories exist
const capturesDir = path.join(__dirname, 'captures');
const dbDir = path.join(__dirname, 'data');
if (!fs.existsSync(capturesDir)) fs.mkdirSync(capturesDir, { recursive: true });
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const DB_PATH = path.join(dbDir, 'doorbell.db');
let db;

// SSE clients for real-time notifications
let sseClients = [];

// Helper: persist DB to disk
function saveDb() { fs.writeFileSync(DB_PATH, Buffer.from(db.export())); }

// Helper: Get IST formatted timestamps
function formatIST() {
  const now = new Date();
  const opts = { timeZone: 'Asia/Kolkata' };
  const dateStr = now.toLocaleDateString('en-IN', { ...opts, day: '2-digit', month: '2-digit', year: 'numeric' });
  const timeStr = now.toLocaleTimeString('en-IN', { ...opts, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  const fullStr = now.toLocaleString('en-IN', { ...opts, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  return { date: dateStr, time: timeStr, full: fullStr };
}

// Auth middleware
function authenticateToken(req, res, next) {
  const token = req.cookies.token || req.headers['authorization']?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access denied' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch { res.status(403).json({ error: 'Invalid token' }); }
}

// Multer setup
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, capturesDir),
  filename: (req, file, cb) => {
    const filename = `capture_${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
    cb(null, filename);
  }
});
const upload = multer({ storage });

async function main() {
  // Init sql.js
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL, name TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS captures (
      id INTEGER PRIMARY KEY AUTOINCREMENT, filename TEXT NOT NULL,
      timestamp TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
      capture_id INTEGER NOT NULL, message TEXT NOT NULL, timestamp TEXT NOT NULL,
      read INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  saveDb();

  // Middleware
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/captures', express.static(capturesDir));

  // ==================== AUTH ====================
  app.post('/api/signup', async (req, res) => {
    try {
      const { email, password, name } = req.body;
      if (!email || !email.endsWith('@gmail.com'))
        return res.status(400).json({ error: 'Only @gmail.com email addresses are allowed' });
      if (!password || password.length < 6)
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      if (!name || name.trim().length === 0)
        return res.status(400).json({ error: 'Name is required' });

      const existing = db.exec('SELECT id FROM users WHERE email = ?', [email]);
      if (existing.length > 0 && existing[0].values.length > 0)
        return res.status(400).json({ error: 'Email already registered' });

      const hashed = await bcrypt.hash(password, 10);
      db.run('INSERT INTO users (email, password, name) VALUES (?, ?, ?)', [email, hashed, name.trim()]);
      saveDb();

      const row = db.exec('SELECT last_insert_rowid() as id');
      const userId = row[0].values[0][0];
      const token = jwt.sign({ id: userId, email, name: name.trim() }, JWT_SECRET, { expiresIn: '7d' });
      res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
      res.json({ success: true, user: { id: userId, email, name: name.trim() } });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Server error' });
    }
  });

  app.post('/api/login', async (req, res) => {
    try {
      const { email, password } = req.body;
      if (!email || !email.endsWith('@gmail.com'))
        return res.status(400).json({ error: 'Only @gmail.com email addresses are allowed' });

      const result = db.exec('SELECT id, email, password, name FROM users WHERE email = ?', [email]);
      if (result.length === 0 || result[0].values.length === 0)
        return res.status(400).json({ error: 'Invalid email or password' });

      const [id, userEmail, hashedPw, name] = result[0].values[0];
      const valid = await bcrypt.compare(password, hashedPw);
      if (!valid) return res.status(400).json({ error: 'Invalid email or password' });

      const token = jwt.sign({ id, email: userEmail, name }, JWT_SECRET, { expiresIn: '7d' });
      res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
      res.json({ success: true, user: { id, email: userEmail, name } });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Server error' });
    }
  });

  app.post('/api/logout', (req, res) => { res.clearCookie('token'); res.json({ success: true }); });
  app.get('/api/me', authenticateToken, (req, res) => { res.json({ user: req.user }); });

  // ==================== ESP32-CAM ====================
  let ESP32_CAM_IP = process.env.ESP32_IP || '192.168.1.100';

  app.post('/api/esp32/config', authenticateToken, (req, res) => {
    const { ip } = req.body;
    if (!ip) return res.status(400).json({ error: 'IP required' });
    ESP32_CAM_IP = ip;
    res.json({ success: true, ip: ESP32_CAM_IP });
  });
  app.get('/api/esp32/config', authenticateToken, (req, res) => {
    res.json({ ip: ESP32_CAM_IP });
  });

  // Proxy MJPEG stream
  app.get('/api/stream', authenticateToken, (req, res) => {
    const http = require('http');
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    const request = http.get(`http://${ESP32_CAM_IP}:81/stream`, (streamRes) => { streamRes.pipe(res); });
    request.on('error', () => res.end());
    req.on('close', () => request.destroy());
  });

  // ESP32 uploads a capture (doorbell pressed)
  app.post('/api/capture', upload.single('image'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No image' });
      const ist = formatIST();
      db.run('INSERT INTO captures (filename, timestamp, date, time) VALUES (?,?,?,?)',
        [req.file.filename, ist.full, ist.date, ist.time]);
      const capId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];

      const users = db.exec('SELECT id FROM users');
      const message = `🔔 Doorbell pressed! Image captured at ${ist.time} on ${ist.date}`;
      if (users.length > 0) {
        users[0].values.forEach(([uid]) => {
          db.run('INSERT INTO notifications (user_id, capture_id, message, timestamp) VALUES (?,?,?,?)', [uid, capId, message, ist.full]);
        });
      }
      saveDb();

      const notifData = { type: 'doorbell', captureId: capId, filename: req.file.filename, message, timestamp: ist.full, date: ist.date, time: ist.time };
      sseClients.forEach(c => c.res.write(`data: ${JSON.stringify(notifData)}\n\n`));

      console.log(`📸 Capture: ${req.file.filename} at ${ist.full}`);
      res.json({ success: true, filename: req.file.filename, timestamp: ist.full });
    } catch (err) { console.error(err); res.status(500).json({ error: 'Failed' }); }
  });

  // Manual capture from dashboard
  app.post('/api/capture/manual', authenticateToken, (req, res) => {
    const http = require('http');
    const request = http.get(`http://${ESP32_CAM_IP}/capture`, (camRes) => {
      const chunks = [];
      camRes.on('data', c => chunks.push(c));
      camRes.on('end', () => {
        const buf = Buffer.concat(chunks);
        const ist = formatIST();
        const filename = `capture_${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
        fs.writeFileSync(path.join(capturesDir, filename), buf);

        db.run('INSERT INTO captures (filename, timestamp, date, time) VALUES (?,?,?,?)', [filename, ist.full, ist.date, ist.time]);
        const capId = db.exec('SELECT last_insert_rowid()')[0].values[0][0];

        const users = db.exec('SELECT id FROM users');
        const message = `📷 Manual capture at ${ist.time} on ${ist.date}`;
        if (users.length > 0) users[0].values.forEach(([uid]) => {
          db.run('INSERT INTO notifications (user_id, capture_id, message, timestamp) VALUES (?,?,?,?)', [uid, capId, message, ist.full]);
        });
        saveDb();

        const notifData = { type: 'manual_capture', captureId: capId, filename, message, timestamp: ist.full, date: ist.date, time: ist.time };
        sseClients.forEach(c => c.res.write(`data: ${JSON.stringify(notifData)}\n\n`));
        res.json({ success: true, filename, timestamp: ist.full });
      });
    });
    request.on('error', (err) => res.status(500).json({ error: `Could not reach ESP32-CAM: ${err.message}` }));
  });

  // ==================== NOTIFICATIONS ====================
  app.get('/api/notifications/stream', authenticateToken, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
    const clientId = Date.now();
    sseClients.push({ id: clientId, userId: req.user.id, res });
    req.on('close', () => { sseClients = sseClients.filter(c => c.id !== clientId); });
  });

  app.get('/api/notifications', authenticateToken, (req, res) => {
    const result = db.exec(`
      SELECT n.id, n.user_id, n.capture_id, n.message, n.timestamp, n.read, c.filename
      FROM notifications n LEFT JOIN captures c ON n.capture_id = c.id
      WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 50
    `, [req.user.id]);
    const notifications = result.length > 0 ? result[0].values.map(r => ({
      id: r[0], user_id: r[1], capture_id: r[2], message: r[3], timestamp: r[4], read: r[5], filename: r[6]
    })) : [];
    res.json({ notifications });
  });

  app.put('/api/notifications/:id/read', authenticateToken, (req, res) => {
    db.run('UPDATE notifications SET read=1 WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    saveDb(); res.json({ success: true });
  });

  app.put('/api/notifications/read-all', authenticateToken, (req, res) => {
    db.run('UPDATE notifications SET read=1 WHERE user_id=?', [req.user.id]);
    saveDb(); res.json({ success: true });
  });

  app.get('/api/notifications/unread-count', authenticateToken, (req, res) => {
    const result = db.exec('SELECT COUNT(*) FROM notifications WHERE user_id=? AND read=0', [req.user.id]);
    res.json({ count: result.length > 0 ? result[0].values[0][0] : 0 });
  });

  // ==================== CAPTURES ====================
  app.get('/api/captures', authenticateToken, (req, res) => {
    const result = db.exec('SELECT id, filename, timestamp, date, time FROM captures ORDER BY created_at DESC LIMIT 50');
    const captures = result.length > 0 ? result[0].values.map(r => ({
      id: r[0], filename: r[1], timestamp: r[2], date: r[3], time: r[4]
    })) : [];
    res.json({ captures });
  });

  app.delete('/api/captures/:id', authenticateToken, (req, res) => {
    const result = db.exec('SELECT filename FROM captures WHERE id=?', [req.params.id]);
    if (result.length > 0 && result[0].values.length > 0) {
      const fp = path.join(capturesDir, result[0].values[0][0]);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
      db.run('DELETE FROM captures WHERE id=?', [req.params.id]);
      db.run('DELETE FROM notifications WHERE capture_id=?', [req.params.id]);
      saveDb();
    }
    res.json({ success: true });
  });

  // ==================== PAGES ====================
  app.get('/', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
  app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.html')));

  app.listen(PORT, () => {
    console.log(`\n🚪 Smart Vision Doorbell Server`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`🌐 Web: http://localhost:${PORT}`);
    console.log(`📡 ESP32-CAM IP: ${ESP32_CAM_IP}`);
    console.log(`📁 Captures: ${capturesDir}`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
  });
}

main().catch(console.error);
