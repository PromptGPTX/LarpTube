window.YTApp = window.YTApp || {};

function getVisitorToken() {
  try {
    let tok = localStorage.getItem('lt_visitor_id');
    if (!tok) {
      tok = `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem('lt_visitor_id', tok);
    }
    document.cookie = `lt_visitor=${encodeURIComponent(tok)}; path=/; max-age=31536000; SameSite=Lax`;
    return tok;
  } catch {
    return 'v_anon';
  }
}

const API = {
  async request(url, options = {}) {
    const opts = { ...options };
    opts.headers = { 'x-larptube-visitor': getVisitorToken(), ...(opts.headers || {}) };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === 'object') {
      opts.headers = { 'Content-Type': 'application/json', ...opts.headers };
      opts.body = JSON.stringify(opts.body);
    }
    const resp = await fetch(url, opts);
    let data = {};
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await resp.json();
    } else {
      const txt = await resp.text();
      data = { error: txt };
    }
    if (!resp.ok) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
  },

  get(url) { return this.request(url); },
  post(url, body) { return this.request(url, { method: 'POST', body }); },
  put(url, body) { return this.request(url, { method: 'PUT', body }); },
  patch(url, body) { return this.request(url, { method: 'PATCH', body }); },
  del(url) { return this.request(url, { method: 'DELETE' }); }
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s, window.location.origin);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch { /* ignore */ }
  return '';
}

function formatTime(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function showToast(msg, type = 'info') {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3600);
}

function openModal(title, htmlContent) {
  const backdrop = document.getElementById('modalBackdrop');
  document.getElementById('modalTitle').textContent = title;
  const body = document.getElementById('modalBody');
  body.innerHTML = htmlContent;
  backdrop.classList.remove('hidden');
  return body;
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.add('hidden');
}

function openLightbox(src) {
  const lb = document.getElementById('lightboxBackdrop');
  document.getElementById('lightboxImg').src = src;
  lb.classList.remove('hidden');
}

function avatarHtml(avatarUrl, name = 'Y', className = 'channel-avatar-sm') {
  const letter = esc((name || 'Y').trim().charAt(0).toUpperCase() || 'Y');
  if (avatarUrl) {
    return `<div class="${className}"><img src="${esc(avatarUrl)}" alt="${esc(name)}" referrerpolicy="no-referrer" loading="lazy" onerror="const p=this.parentElement;this.remove();if(p&&!p.textContent.trim())p.textContent='${letter}';"/></div>`;
  }
  return `<div class="${className}">${letter}</div>`;
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('modalCloseBtn')?.addEventListener('click', closeModal);
  document.getElementById('modalBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });
  document.getElementById('lightboxClose')?.addEventListener('click', () => {
    document.getElementById('lightboxBackdrop').classList.add('hidden');
  });
  document.getElementById('lightboxBackdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'lightboxBackdrop') e.target.classList.add('hidden');
  });
});

window.YTApp.API = API;
window.YTApp.esc = esc;
window.YTApp.safeHttpUrl = safeHttpUrl;
window.YTApp.formatTime = formatTime;
window.YTApp.showToast = showToast;
window.YTApp.openModal = openModal;
window.YTApp.closeModal = closeModal;
window.YTApp.openLightbox = openLightbox;
window.YTApp.avatarHtml = avatarHtml;
