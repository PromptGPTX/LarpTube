(function () {
  function getVisitorToken() {
    try {
      let tok = localStorage.getItem('lt_visitor_id');
      if (!tok) {
        tok = `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem('lt_visitor_id', tok);
      }
      document.cookie = `lt_visitor=${encodeURIComponent(tok)}; path=/; max-age=31536000; SameSite=Lax`;
      return tok;
    } catch { return 'v_anon'; }
  }

  const API = {
    async request(url, opts = {}) {
      const o = { ...opts };
      o.headers = { 'x-larptube-visitor': getVisitorToken(), ...(o.headers || {}) };
      if (o.body && typeof o.body === 'object') {
        o.headers = { 'Content-Type': 'application/json', ...o.headers };
        o.body = JSON.stringify(o.body);
      }
      const r = await fetch(url, o);
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Error');
      return data;
    },
    get: (u) => API.request(u),
    post: (u, b) => API.request(u, { method: 'POST', body: b }),
    put: (u, b) => API.request(u, { method: 'PUT', body: b }),
    del: (u, b) => API.request(u, { method: 'DELETE', body: b })
  };

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.getElementById('toastStack').appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const AGE_LABELS = {
    preschool: 'Preschool (≤ 4)',
    younger: 'Younger (5–8)',
    older: 'Older (9–12)',
    approved_only: 'Approved Only'
  };

  const state = {
    category: 'All',
    query: '',
    controls: null,
    videos: [],
    watchingId: null,
    activeTimerHandle: null,
    theme: (() => { try { return localStorage.getItem('lt_kids_theme') || 'light'; } catch { return 'light'; } })(),
    ports: { mainUrl: 'http://localhost:3000', studioUrl: 'http://localhost:3003' }
  };

  function applyTheme(t) {
    state.theme = t === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    const btn = document.getElementById('ykThemeBtn');
    if (btn) btn.textContent = state.theme === 'dark' ? '☀️' : '🌙';
    try { localStorage.setItem('lt_kids_theme', state.theme); } catch {}
  }

  function openModal(title, html) {
    document.getElementById('ykModalTitle').textContent = title;
    const body = document.getElementById('ykModalBody');
    body.innerHTML = html;
    document.getElementById('ykModalBackdrop').classList.remove('hidden');
    return body;
  }
  function closeModal() {
    document.getElementById('ykModalBackdrop').classList.add('hidden');
  }

  function openParentalGate() {
    const c = state.controls || {};
    const a = 3 + Math.floor(Math.random() * 6);
    const b = 2 + Math.floor(Math.random() * 7);
    const body = openModal('Parents Only 🔒', `
      <p style="margin:0;color:var(--muted);font-weight:700;">
        ${c.hasPin ? 'Enter your Parent PIN to open settings:' : `To continue, solve this problem: <b>What is ${WORDS[a]} × ${WORDS[b]}?</b>`}
      </p>
      <input type="password" id="gateInput" class="yk-input" placeholder="${c.hasPin ? 'Enter Parent PIN' : 'Enter number answer'}" />
      <button type="button" class="yk-big-btn" id="gateUnlockBtn">Unlock Parental Controls</button>
    `);
    body.querySelector('#gateUnlockBtn').addEventListener('click', async () => {
      const val = body.querySelector('#gateInput').value.trim();
      if (!c.hasPin && Number(val) !== a * b) {
        return toast('Wrong answer — try again!');
      }
      if (c.hasPin && !val) return toast('Enter your Parent PIN');
      await openParentalSettings(c.hasPin ? val : '');
    });
  }

  function openChildProfileEditor(pin, existingProfile = null) {
    const ages = [
      { id: 'preschool', title: 'Preschool', desc: 'Ages 4 & under' },
      { id: 'younger', title: 'Younger', desc: 'Ages 5–8' },
      { id: 'older', title: 'Older', desc: 'Ages 9–12' },
      { id: 'approved_only', title: 'Approve content', desc: 'Parent-picked only' }
    ];
    const avatars = ['🦊', '🐼', '🦁', '🚀', '🦄', '🦖'];
    let pickedAge = existingProfile?.age_group || 'younger';
    let pickedAvatar = existingProfile?.avatar_emoji || '🦊';
    const sub = openModal(existingProfile ? `Edit Profile — ${existingProfile.name}` : 'Create Child Profile 👶', `
      <div>
        <label style="font-weight:800;font-size:13px;">Child Name</label>
        <input type="text" id="nkName" class="yk-input" value="${esc(existingProfile?.name || '')}" placeholder="e.g. Leo" style="margin-top:4px;" />
      </div>
      <div>
        <label style="font-weight:800;font-size:13px;display:block;margin-bottom:6px;">Pick an Avatar</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${avatars.map((em) => `<button type="button" class="yk-cat-btn ${em === pickedAvatar ? 'active' : ''}" data-nk-em="${em}">${em}</button>`).join('')}
        </div>
      </div>
      <div>
        <label style="font-weight:800;font-size:13px;display:block;margin-bottom:6px;">Select Content Experience</label>
        <div class="yk-age-grid">
          ${ages.map((a) => `
            <button type="button" class="yk-age-card ${a.id === pickedAge ? 'selected' : ''}" data-nk-age="${a.id}">
              <div style="font-weight:900;">${esc(a.title)}</div>
              <div style="font-size:12px;color:var(--muted);">${esc(a.desc)}</div>
            </button>
          `).join('')}
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px;">
        <button type="button" class="yk-big-btn" id="nkBackBtn" style="background:#64748b;">← Back</button>
        <button type="button" class="yk-big-btn" id="nkSaveBtn">${existingProfile ? 'Save Profile' : 'Create Child Profile'}</button>
      </div>
    `);
    sub.querySelector('#nkBackBtn').addEventListener('click', () => openParentalSettings(pin));
    sub.querySelectorAll('[data-nk-em]').forEach((b) => {
      b.addEventListener('click', () => {
        pickedAvatar = b.dataset.nkEm;
        sub.querySelectorAll('[data-nk-em]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
      });
    });
    sub.querySelectorAll('[data-nk-age]').forEach((b) => {
      b.addEventListener('click', () => {
        pickedAge = b.dataset.nkAge;
        sub.querySelectorAll('[data-nk-age]').forEach((x) => x.classList.remove('selected'));
        b.classList.add('selected');
      });
    });
    sub.querySelector('#nkSaveBtn').addEventListener('click', async () => {
      const name = sub.querySelector('#nkName').value.trim();
      if (!name) return toast('Enter child name!');
      try {
        if (existingProfile) {
          await API.put(`/api/kids/profiles/${encodeURIComponent(existingProfile.id)}`, {
            name, ageGroup: pickedAge, avatarEmoji: pickedAvatar, pin
          });
          toast(`Updated "${name}"!`);
        } else {
          await API.post('/api/kids/profiles', { name, ageGroup: pickedAge, avatarEmoji: pickedAvatar, pin });
          toast(`Created profile "${name}"!`);
        }
        await openParentalSettings(pin);
      } catch (err) {
        toast(err.message);
      }
    });
  }

  async function openApprovedContentManager(pin, controls) {
    let allVideos = [];
    try {
      const feed = await API.get('/api/feed?sort=latest');
      allVideos = [...(feed.videos || []), ...(feed.shorts || [])];
    } catch { allVideos = [...state.videos]; }
    const approvedSet = new Set(controls.approvedVideoIds || []);
    const blockedVSet = new Set(controls.blockedVideoIds || []);
    const blockedCSet = new Set(controls.blockedChannelIds || []);

    const sub = openModal('Approved & Blocked Content 🛡️', `
      <p style="margin:0;color:var(--muted);font-size:13px;font-weight:700;">
        Toggle <b>Approved</b> (visible to "Approve content" kid profiles) or <b>Block Video / Channel</b> across LarpTube Kids.
      </p>
      <div style="display:grid;gap:8px;max-height:360px;overflow-y:auto;">
        ${allVideos.length ? allVideos.slice(0, 40).map((v) => {
          const isAppr = approvedSet.has(v.videoId);
          const isBlkV = blockedVSet.has(v.videoId);
          const isBlkC = v.channelId && blockedCSet.has(v.channelId);
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid #dbe5f3;border-radius:12px;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(v.title)}</div>
                <div style="font-size:11px;color:var(--muted);">${esc(v.channelName || 'Channel')}</div>
              </div>
              <div style="display:flex;gap:6px;flex-shrink:0;">
                <button type="button" class="yk-cat-btn ${isAppr ? 'active' : ''}" data-mgr-appr="${esc(v.videoId)}" style="padding:4px 10px;font-size:12px;">${isAppr ? '✓ Approved' : '+ Approve'}</button>
                <button type="button" class="yk-cat-btn ${isBlkV ? 'active' : ''}" data-mgr-blkv="${esc(v.videoId)}" style="padding:4px 10px;font-size:12px;">${isBlkV ? 'Blocked Video' : 'Block Video'}</button>
                ${v.channelId ? `<button type="button" class="yk-cat-btn ${isBlkC ? 'active' : ''}" data-mgr-blkc="${esc(v.channelId)}" style="padding:4px 10px;font-size:12px;">${isBlkC ? 'Unblock Ch' : 'Block Ch'}</button>` : ''}
              </div>
            </div>
          `;
        }).join('') : `<div style="color:var(--muted);font-weight:700;">No videos uploaded yet.</div>`}
      </div>
      <div style="display:flex;justify-content:space-between;gap:8px;">
        <button type="button" class="yk-big-btn" id="mgrBackBtn" style="background:#64748b;">← Back</button>
        <button type="button" class="yk-big-btn green" id="mgrSaveBtn">Save Rules</button>
      </div>
    `);
    sub.querySelector('#mgrBackBtn').addEventListener('click', () => openParentalSettings(pin));
    sub.querySelectorAll('[data-mgr-appr]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.mgrAppr;
        if (approvedSet.has(id)) approvedSet.delete(id); else approvedSet.add(id);
        b.classList.toggle('active', approvedSet.has(id));
        b.textContent = approvedSet.has(id) ? '✓ Approved' : '+ Approve';
      });
    });
    sub.querySelectorAll('[data-mgr-blkv]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.mgrBlkv;
        if (blockedVSet.has(id)) blockedVSet.delete(id); else blockedVSet.add(id);
        b.classList.toggle('active', blockedVSet.has(id));
        b.textContent = blockedVSet.has(id) ? 'Blocked Video' : 'Block Video';
      });
    });
    sub.querySelectorAll('[data-mgr-blkc]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.mgrBlkc;
        if (blockedCSet.has(id)) blockedCSet.delete(id); else blockedCSet.add(id);
        b.classList.toggle('active', blockedCSet.has(id));
        b.textContent = blockedCSet.has(id) ? 'Unblock Ch' : 'Block Ch';
      });
    });
    sub.querySelector('#mgrSaveBtn').addEventListener('click', async () => {
      try {
        await API.put('/api/kids/controls', {
          approvedVideoIds: [...approvedSet],
          blockedVideoIds: [...blockedVSet],
          blockedChannelIds: [...blockedCSet],
          pin
        });
        toast('Kids content filters saved!');
        loadFeed();
        await openParentalSettings(pin);
      } catch (err) {
        toast(err.message);
      }
    });
  }

  async function openParentalSettings(pin) {
    const { profiles, controls } = await API.get('/api/kids/profiles');
    const body = openModal('Parental Settings 🛡️', `
      <div>
        <label style="font-weight:800;font-size:13px;">Active Child Profile</label>
        <div style="display:flex;gap:6px;margin-top:4px;align-items:center;">
          <select id="psProf" class="yk-input" style="flex:1;">
            ${profiles.map((p) => `<option value="${esc(p.id)}" ${p.id === controls.activeProfileId ? 'selected' : ''}>${esc(p.avatar_emoji)} ${esc(p.name)} — ${esc(AGE_LABELS[p.age_group] || p.age_group)}</option>`).join('')}
          </select>
          <button type="button" class="yk-cat-btn" id="psEditKidBtn" title="Edit Selected Profile">✏️</button>
          ${profiles.length > 1 ? `<button type="button" class="yk-cat-btn" id="psDelKidBtn" title="Delete Selected Profile">🗑</button>` : ''}
        </div>
      </div>
      <label style="display:flex;justify-content:space-between;align-items:center;font-weight:800;">
        <span>Enable Kid Search</span>
        <input type="checkbox" id="psSearch" ${controls.searchEnabled ? 'checked' : ''} />
      </label>
      <div>
        <label style="font-weight:800;font-size:13px;">Screen-Time Timer (minutes, 0 = Off)</label>
        <input type="number" id="psTimer" class="yk-input" min="0" max="180" value="${controls.timerMinutes || 0}" style="margin-top:4px;" />
      </div>
      <div>
        <label style="font-weight:800;font-size:13px;">Parent PIN</label>
        <div style="display:flex;gap:8px;margin-top:4px;">
          <input type="password" id="psPin" class="yk-input" placeholder="${controls.hasPin ? 'Leave blank to keep current' : 'Optional PIN to lock settings'}" style="flex:1;" />
          ${controls.hasPin ? `<button type="button" class="yk-cat-btn" id="psClearPinBtn">Clear PIN</button>` : ''}
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:space-between;margin-top:6px;">
        <button type="button" class="yk-big-btn green" id="psAddKid">+ Add Profile</button>
        <button type="button" class="yk-big-btn" id="psManageContentBtn" style="background:#7c3aed;">✓ Approve / Block Videos</button>
        <button type="button" class="yk-big-btn" id="psSave">Save Settings</button>
      </div>
      <hr style="border:none;border-top:1px solid #e4ecf7;width:100%;" />
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a class="yk-big-btn red" href="${esc(state.ports.studioUrl)}" target="_blank">Upload Kids Video in Studio</a>
        <a class="yk-big-btn" href="${esc(state.ports.mainUrl)}">Exit to LarpTube</a>
      </div>
    `);

    body.querySelector('#psAddKid').addEventListener('click', () => openChildProfileEditor(pin, null));
    body.querySelector('#psEditKidBtn')?.addEventListener('click', () => {
      const selId = body.querySelector('#psProf').value;
      const prof = profiles.find((p) => p.id === selId);
      if (prof) openChildProfileEditor(pin, prof);
    });
    body.querySelector('#psDelKidBtn')?.addEventListener('click', async () => {
      const selId = body.querySelector('#psProf').value;
      const prof = profiles.find((p) => p.id === selId);
      if (!prof || !window.confirm(`Delete child profile "${prof.name}"?`)) return;
      try {
        await API.del(`/api/kids/profiles/${encodeURIComponent(selId)}`, { pin });
        toast(`Deleted profile "${prof.name}"`);
        await openParentalSettings(pin);
        loadFeed();
      } catch (err) {
        toast(err.message);
      }
    });
    body.querySelector('#psManageContentBtn')?.addEventListener('click', () => openApprovedContentManager(pin, controls));
    body.querySelector('#psClearPinBtn')?.addEventListener('click', async () => {
      try {
        await API.put('/api/kids/controls', { clearPin: true, pin });
        toast('Parent PIN removed');
        await openParentalSettings('');
        loadFeed();
      } catch (err) {
        toast(err.message);
      }
    });

    body.querySelector('#psSave').addEventListener('click', async () => {
      try {
        const newPin = body.querySelector('#psPin').value.trim();
        await API.put('/api/kids/controls', {
          activeProfileId: body.querySelector('#psProf').value,
          searchEnabled: body.querySelector('#psSearch').checked,
          timerMinutes: Number(body.querySelector('#psTimer').value || 0),
          pin: controls.hasPin ? pin : undefined,
          ...(newPin ? { newPin } : {})
        });
        closeModal();
        toast('Parental settings updated!');
        loadFeed();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  async function loadFeed() {
    try {
      state.ports = await API.get('/api/ports');
    } catch { /* ignore */ }

    let data;
    try {
      data = await API.get(`/api/kids/feed?category=${encodeURIComponent(state.category)}&q=${encodeURIComponent(state.query)}`);
    } catch (err) {
      document.getElementById('ykMain').innerHTML = `<div class="yk-empty"><h2>${esc(err.message)}</h2></div>`;
      return;
    }

    state.controls = data.controls;
    state.videos = data.videos || [];

    const prof = data.controls.activeProfile || { name: 'Explorer Kid', avatar_emoji: '🦊' };
    document.getElementById('ykProfileEmoji').textContent = prof.avatar_emoji;
    document.getElementById('ykProfileName').textContent = prof.name;
    document.getElementById('ykSearchForm').classList.toggle('hidden', !data.controls.searchEnabled);

    const timerBadge = document.getElementById('ykTimerBadge');
    if (state.activeTimerHandle) { clearInterval(state.activeTimerHandle); state.activeTimerHandle = null; }
    const updateTimerBadge = async () => {
      const c = state.controls;
      if (!c || !c.timerMinutes || c.timerMinutes <= 0) {
        timerBadge?.classList.add('hidden');
        return;
      }
      const started = Number(c.timerStartedAt || Date.now());
      const remMs = Math.max(0, (started + c.timerMinutes * 60000) - Date.now());
      const remMin = Math.ceil(remMs / 60000);
      if (timerBadge) {
        timerBadge.textContent = `⏰ ${remMin}m left`;
        timerBadge.classList.remove('hidden');
      }
      if (remMs <= 0) {
        clearInterval(state.activeTimerHandle);
        state.activeTimerHandle = null;
        document.getElementById('ykVideoEl')?.pause();
        loadFeed();
      }
    };
    if (data.controls.timerMinutes > 0 && !data.controls.timerExpired) {
      updateTimerBadge();
      state.activeTimerHandle = setInterval(async () => {
        try {
          const fresh = await API.get('/api/kids/controls');
          state.controls = fresh.controls;
        } catch {}
        updateTimerBadge();
      }, 15000);
    } else {
      timerBadge?.classList.add('hidden');
    }

    if (data.controls.timerExpired) {
      document.getElementById('ykMain').innerHTML = `
        <div class="yk-empty">
          <div class="yk-empty-inner">
            <div style="font-size:56px;">⏰</div>
            <h2>Time's Up!</h2>
            <p>Your screen time timer finished. Ask a grown-up to unlock the timer.</p>
            <button type="button" class="yk-big-btn red" id="expiredUnlockBtn">🔒 Grown-up Unlock</button>
          </div>
        </div>
      `;
      document.getElementById('expiredUnlockBtn').addEventListener('click', openParentalGate);
      return;
    }

    if (state.watchingId) renderWatch();
    else renderGrid();
  }

  function renderGrid() {
    const main = document.getElementById('ykMain');
    if (state.videos.length === 0) {
      main.innerHTML = `
        <div class="yk-empty">
          <div class="yk-empty-inner">
            <svg viewBox="0 0 180 110" width="170" height="104" aria-hidden="true" style="margin-bottom:10px;">
              <rect x="44" y="16" width="92" height="82" rx="44" fill="#ff2424" stroke="#161d29" stroke-width="3.5"/>
              <rect x="64" y="34" width="22" height="24" rx="4" fill="#ffffff" stroke="#161d29" stroke-width="2.5"/>
              <rect x="94" y="34" width="22" height="24" rx="4" fill="#ffffff" stroke="#161d29" stroke-width="2.5"/>
              <circle cx="122" cy="70" r="6" fill="#ffd23f" stroke="#161d29" stroke-width="2.5"/>
              <path d="M12 78 C20 58, 38 58, 44 74 L44 96 L12 96 Z" fill="#0d9488" stroke="#161d29" stroke-width="2.5"/>
              <circle cx="154" cy="48" r="18" fill="#0d9488" stroke="#161d29" stroke-width="2.5"/>
              <rect x="149" y="64" width="8" height="32" fill="#f59e0b" stroke="#161d29" stroke-width="2"/>
            </svg>
            <h2 style="font-size:24px;font-weight:800;margin:0 0 10px;">Get a parent to set up LarpTube Kids</h2>
            <p style="color:#5b677a;font-weight:700;margin:0 0 22px;">Ask a parent to unlock Settings or mark safe videos as <b>Made for kids</b> in LarpTube Studio — zero ads, zero tracking, with age levels &amp; screen timers.</p>
            <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;">
              <button type="button" class="yk-btn-black" id="emptyKidBtn">I'M A KID</button>
              <button type="button" class="yk-btn-black" id="emptyParentBtn">I'M A PARENT</button>
            </div>
          </div>
        </div>
      `;
      main.querySelector('#emptyKidBtn').addEventListener('click', () => {
        openModal('Ask a parent to set up LarpTube Kids 🦊', `
          <p style="margin:0;font-weight:700;color:#5b677a;">Have a grown-up click <b>I'M A PARENT</b> or upload safe kids videos marked <b>Yes, it's made for kids</b> in LarpTube Studio!</p>
          <button type="button" class="yk-big-btn" id="kidAckBtn" style="margin-top:10px;">OK</button>
        `);
        document.getElementById('kidAckBtn')?.addEventListener('click', closeModal);
      });
      main.querySelector('#emptyParentBtn').addEventListener('click', openParentalGate);
      return;
    }

    main.innerHTML = `
      <div class="yk-grid">
        ${state.videos.map((v) => `
          <div class="yk-card" data-kid-vid="${esc(v.videoId)}">
            <div class="yk-thumb">
              ${v.thumbnail ? `<img src="${esc(v.thumbnail)}" alt="${esc(v.title)}" />` : ''}
              ${v.duration ? `<span class="yk-dur">${esc(v.duration)}</span>` : ''}
            </div>
            <div class="yk-card-body">
              <h3 class="yk-card-title">${esc(v.title)}</h3>
              <div class="yk-card-meta">${esc(v.channelName)} · ${esc(v.kidsCategory || 'Kids')}</div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    main.querySelectorAll('[data-kid-vid]').forEach((c) => c.addEventListener('click', () => {
      state.watchingId = c.dataset.kidVid;
      renderWatch();
    }));
  }

  function renderWatch() {
    const v = state.videos.find((x) => x.videoId === state.watchingId) || state.videos[0];
    if (!v) { state.watchingId = null; return renderGrid(); }
    const others = state.videos.filter((x) => x.videoId !== v.videoId);

    const main = document.getElementById('ykMain');
    main.innerHTML = `
      <div style="margin-bottom:14px;">
        <button type="button" class="yk-big-btn" id="ykBackBtn">⬅ Back to Videos</button>
      </div>
      <div class="yk-watch-layout">
        <div>
          <div class="yk-player-card">
            <video id="ykVideoEl" src="/api/stream/${encodeURIComponent(v.videoId)}" autoplay controls playsinline></video>
          </div>
          <div class="yk-watch-controls">
            <div>
              <h2 style="margin:0 0 4px;">${esc(v.title)}</h2>
              <div style="color:#5b677a;font-weight:700;">${esc(v.channelName)} · ${esc(v.kidsCategory || 'Kids')}</div>
            </div>
            <button type="button" class="yk-big-btn green" id="ykReplayBtn">↺ Replay</button>
          </div>
        </div>
        <div style="display:grid;gap:14px;align-content:start;">
          ${others.map((o) => `
            <div class="yk-card" data-next-kid="${esc(o.videoId)}">
              <div class="yk-thumb">${o.thumbnail ? `<img src="${esc(o.thumbnail)}" alt="" />` : ''}<span class="yk-dur">${esc(o.duration)}</span></div>
              <div class="yk-card-body"><div class="yk-card-title" style="font-size:15px;">${esc(o.title)}</div></div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    const kVid = main.querySelector('#ykVideoEl');
    let kTick = 0;
    let kDelta = 0;
    let kFlush = 0;
    const flushKidView = (force = false) => {
      const now = Date.now();
      if (!force && (now - kFlush < 1500 || kDelta < 0.25)) return;
      if (kDelta <= 0) return;
      const d = kDelta;
      kDelta = 0;
      kFlush = now;
      API.post(`/api/video/${encodeURIComponent(v.videoId)}/view`, {
        deltaSeconds: d,
        durationSeconds: Number(kVid.duration || v.durationSeconds || 0)
      }).catch(() => {});
    };
    kVid.addEventListener('play', () => { kTick = Date.now(); });
    kVid.addEventListener('pause', () => { kTick = 0; flushKidView(true); });
    kVid.addEventListener('ended', () => { kTick = 0; flushKidView(true); });
    kVid.addEventListener('timeupdate', () => {
      if (!kVid.paused && !kVid.ended && kVid.readyState >= 2) {
        const now = Date.now();
        if (kTick > 0) kDelta += Math.min(1.5, Math.max(0, (now - kTick) / 1000));
        kTick = now;
        flushKidView(false);
      }
    });

    main.querySelector('#ykBackBtn').addEventListener('click', () => { flushKidView(true); state.watchingId = null; renderGrid(); });
    main.querySelector('#ykReplayBtn').addEventListener('click', () => {
      const vid = main.querySelector('#ykVideoEl');
      vid.currentTime = 0;
      vid.play().catch(() => {});
    });
    main.querySelectorAll('[data-next-kid]').forEach((c) => c.addEventListener('click', () => {
      flushKidView(true);
      state.watchingId = c.dataset.nextKid;
      renderWatch();
    }));
  }

  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(state.theme);
    document.getElementById('ykThemeBtn')?.addEventListener('click', () => {
      const next = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });
    document.getElementById('ykModalClose').addEventListener('click', closeModal);
    document.getElementById('ykParentLockBtn').addEventListener('click', openParentalGate);
    document.getElementById('ykProfilePill').addEventListener('click', openParentalGate);
    document.getElementById('ykHomeLogo').addEventListener('click', (e) => {
      e.preventDefault();
      state.watchingId = null;
      state.category = 'All';
      state.query = '';
      loadFeed();
    });
    document.querySelectorAll('#ykCatsNav .yk-cat-btn').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#ykCatsNav .yk-cat-btn').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.category = b.dataset.cat;
        state.watchingId = null;
        loadFeed();
      });
    });
    document.getElementById('ykSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      state.query = document.getElementById('ykSearchInput').value.trim();
      state.watchingId = null;
      loadFeed();
    });

    loadFeed();
  });
})();
