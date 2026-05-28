// ===== State =====
let currentUser = null;
let eventSource = null;
let streamRetries = 0;
const MAX_STREAM_RETRIES = 5;
let streamRetryTimer = null;

// ===== Init =====
(async () => {
  try {
    const res = await fetch('/api/me');
    if (!res.ok) { window.location.href = '/'; return; }
    const data = await res.json();
    currentUser = data.user;
    setupUI();
    loadCaptures();
    loadNotifications();
    updateUnreadCount();
    connectSSE();
    startClock();
    loadEsp32Config();
    startStream();
  } catch { window.location.href = '/'; }
})();

function setupUI() {
  document.getElementById('userName').textContent = currentUser.name;
  document.getElementById('userEmail').textContent = currentUser.email;
  document.getElementById('userAvatar').textContent = currentUser.name.charAt(0).toUpperCase();
  document.getElementById('settingsEmail').textContent = currentUser.email;
  document.getElementById('settingsName').textContent = currentUser.name;
}

// ===== Clock (cached DOM refs, skips hidden elements) =====
function startClock() {
  const headerTimeEl = document.getElementById('headerTime');
  const feedTimestampEl = document.getElementById('feedTimestamp');
  const timeOpts = { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true };
  const dateOpts = { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' };
  function update() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString('en-IN', timeOpts) + ' IST';
    headerTimeEl.textContent = now.toLocaleDateString('en-IN', dateOpts) + ' • ' + timeStr;
    // Only update feed timestamp if the live section is visible
    if (feedTimestampEl.offsetParent !== null) {
      feedTimestampEl.textContent = 'Live • ' + timeStr;
    }
  }
  update();
  setInterval(update, 1000);
}

// ===== Navigation =====
function switchSection(name, el) {
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const sectionMap = { live: 'sectionLive', captures: 'sectionCaptures', notifications: 'sectionNotifications', settings: 'sectionSettings' };
  const titleMap = { live: 'Live Feed', captures: 'Captures', notifications: 'Notifications', settings: 'Settings' };
  document.getElementById(sectionMap[name]).classList.add('active');
  if (el) el.classList.add('active');
  document.getElementById('sectionTitle').textContent = titleMap[name];
  if (name === 'captures') loadCaptures();
  if (name === 'notifications') loadNotifications();
}

function toggleSidebar() {
  document.getElementById('sidebar').classList.toggle('open');
}

// ===== ESP32-CAM Stream (with capped retries & backoff) =====
function startStream() {
  // Clear any pending retry
  if (streamRetryTimer) { clearTimeout(streamRetryTimer); streamRetryTimer = null; }

  const img = document.getElementById('streamImg');
  const overlay = document.getElementById('feedOverlay');
  const statusDot = document.getElementById('streamStatus');
  const statusText = document.getElementById('streamStatusText');

  // Clear old src first to abort any in-flight request
  img.onload = null;
  img.onerror = null;
  img.src = '';

  // Small delay to let the browser release the old connection
  setTimeout(() => {
    img.src = '/api/stream';

    img.onload = () => {
      streamRetries = 0; // Reset on successful connect
      img.classList.add('active');
      overlay.style.display = 'none';
      statusDot.className = 'status-dot connected';
      statusText.textContent = 'Connected';
    };

    img.onerror = () => {
      img.classList.remove('active');
      img.src = ''; // Stop the broken request
      overlay.style.display = '';
      statusDot.className = 'status-dot error';

      if (streamRetries < MAX_STREAM_RETRIES) {
        streamRetries++;
        const delay = Math.min(5000 * streamRetries, 30000); // Backoff: 5s, 10s, 15s...
        statusText.textContent = `Retry ${streamRetries}/${MAX_STREAM_RETRIES} in ${delay/1000}s`;
        streamRetryTimer = setTimeout(startStream, delay);
      } else {
        statusText.textContent = 'Disconnected — check Settings';
      }
    };
  }, 100);
}

async function loadEsp32Config() {
  try {
    const res = await fetch('/api/esp32/config');
    const data = await res.json();
    document.getElementById('esp32Ip').value = data.ip || '';
  } catch {}
}

async function saveEsp32Config() {
  const ip = document.getElementById('esp32Ip').value.trim();
  if (!ip) return;
  try {
    await fetch('/api/esp32/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip })
    });
    showToast('Settings Saved', `ESP32-CAM IP set to ${ip}. Reconnecting...`, 'settings');
    streamRetries = 0; // Reset retries on manual config change
    startStream();
  } catch {
    showToast('Error', 'Failed to save configuration', 'error');
  }
}

// ===== Manual Capture =====
async function manualCapture() {
  const btn = document.getElementById('captureBtn');
  btn.disabled = true;
  btn.querySelector('span').textContent = 'Capturing...';
  try {
    const res = await fetch('/api/capture/manual', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showToast('📷 Captured!', `Image saved at ${data.timestamp}`, 'capture');
      loadCaptures();
      updateUnreadCount();
    } else {
      showToast('Error', data.error || 'Capture failed', 'error');
    }
  } catch {
    showToast('Error', 'Could not reach ESP32-CAM', 'error');
  } finally {
    btn.disabled = false;
    btn.querySelector('span').textContent = 'Capture';
  }
}

// ===== Captures =====
async function loadCaptures() {
  try {
    const res = await fetch('/api/captures');
    const data = await res.json();
    const grid = document.getElementById('capturesGrid');
    const empty = document.getElementById('capturesEmpty');
    document.getElementById('totalCaptures').textContent = data.captures.length;
    document.getElementById('captureCount').textContent = data.captures.length + ' images';

    if (data.captures.length === 0) {
      grid.innerHTML = '';
      grid.appendChild(empty);
      empty.style.display = '';
      return;
    }

    grid.innerHTML = data.captures.map(c => `
      <div class="capture-card" onclick="openModal('/captures/${c.filename}', '${c.timestamp}')">
        <img src="/captures/${c.filename}" alt="Capture ${c.date}" loading="lazy">
        <div class="capture-info">
          <div class="capture-date">${c.date}</div>
          <div class="capture-time">${c.time}</div>
        </div>
        <div class="capture-actions" onclick="event.stopPropagation()">
          <button onclick="deleteCapture(${c.id})">Delete</button>
        </div>
      </div>
    `).join('');

    if (data.captures.length > 0) {
      document.getElementById('lastActivity').textContent = data.captures[0].time;
    }
  } catch {}
}

async function deleteCapture(id) {
  if (!confirm('Delete this capture?')) return;
  await fetch(`/api/captures/${id}`, { method: 'DELETE' });
  loadCaptures();
  loadNotifications();
}

// ===== Notifications =====
async function loadNotifications() {
  try {
    const res = await fetch('/api/notifications');
    const data = await res.json();
    const list = document.getElementById('notificationsList');
    const empty = document.getElementById('notifsEmpty');

    if (data.notifications.length === 0) {
      list.innerHTML = '';
      list.appendChild(empty);
      empty.style.display = '';
      return;
    }

    list.innerHTML = data.notifications.map(n => `
      <div class="notif-item ${n.read ? '' : 'unread'}" onclick="markRead(${n.id}, '/captures/${n.filename}', '${n.timestamp}')">
        <div class="notif-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>
          </svg>
        </div>
        <div class="notif-content">
          <div class="notif-message">${n.message}</div>
          <div class="notif-time">${n.timestamp}</div>
        </div>
        ${n.filename ? `<img class="notif-thumb" src="/captures/${n.filename}" alt="Capture">` : ''}
      </div>
    `).join('');
  } catch {}
}

async function markRead(id, imgSrc, timestamp) {
  await fetch(`/api/notifications/${id}/read`, { method: 'PUT' });
  updateUnreadCount();
  loadNotifications();
  if (imgSrc && imgSrc !== '/captures/undefined') openModal(imgSrc, timestamp);
}

async function markAllRead() {
  await fetch('/api/notifications/read-all', { method: 'PUT' });
  updateUnreadCount();
  loadNotifications();
}

async function updateUnreadCount() {
  try {
    const res = await fetch('/api/notifications/unread-count');
    const data = await res.json();
    const count = data.count;
    document.getElementById('unreadNotifs').textContent = count;
    ['navBadge', 'headerBadge'].forEach(id => {
      const el = document.getElementById(id);
      if (count > 0) { el.style.display = ''; el.textContent = count; }
      else { el.style.display = 'none'; }
    });
  } catch {}
}

// ===== SSE Real-time =====
function connectSSE() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource('/api/notifications/stream');
  eventSource.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.type === 'connected') return;
      showToast('🔔 Doorbell Alert', data.message, 'doorbell');
      updateUnreadCount();
      loadCaptures();
      loadNotifications();
      // Play notification sound
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = 800; osc.type = 'sine';
        gain.gain.setValueAtTime(0.3, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.5);
        osc.start(); osc.stop(ctx.currentTime + 0.5);
      } catch {}
    } catch {}
  };
  eventSource.onerror = () => {
    eventSource.close();
    setTimeout(connectSSE, 3000);
  };
}

// ===== Toast =====
function showToast(title, msg, type) {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${type === 'doorbell' ? '🔔' : type === 'capture' ? '📷' : type === 'error' ? '❌' : '⚙️'}</span>
    <div class="toast-body">
      <div class="toast-title">${title}</div>
      <div class="toast-msg">${msg}</div>
    </div>
    <button class="toast-close" onclick="this.parentElement.classList.add('removing'); setTimeout(() => this.parentElement.remove(), 300)">&times;</button>
  `;
  container.appendChild(toast);
  setTimeout(() => { toast.classList.add('removing'); setTimeout(() => toast.remove(), 300); }, 5000);
}

// ===== Modal =====
function openModal(src, timestamp) {
  document.getElementById('modalImage').src = src;
  document.getElementById('modalTimestamp').textContent = timestamp || '';
  document.getElementById('imageModal').classList.add('active');
}
function closeModal() {
  document.getElementById('imageModal').classList.remove('active');
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ===== Logout =====
async function logout() {
  await fetch('/api/logout', { method: 'POST' });
  if (eventSource) eventSource.close();
  window.location.href = '/';
}
