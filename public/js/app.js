window.YTApp = window.YTApp || {};

(function () {
  const {
    API,
    esc,
    showToast,
    openModal,
    closeModal,
    avatarHtml,
    ProPlayer,
    renderCommentsWidget,
    renderVideoCardHTML,
    renderShortCardHTML,
    renderPostCardHTML,
    renderChannelPage,
    openMembershipModal,
    openCreatePostModal,
    bindPostAndCardInteractions
  } = window.YTApp;

  const CATEGORIES = ['All', 'Gaming', 'Coding', 'Music', 'Podcasts', 'Tech', 'Live', 'Education', 'Entertainment'];

  const state = {
    settings: {
      ambient_mode: true,
      default_speed: 1,
      autoplay: true,
      theater_mode: false,
      loop_default: false,
      accent_color: '#ff0033',
      active_channel_id: ''
    },
    ports: {
      mainUrl: 'http://localhost:3000',
      kidsUrl: 'http://localhost:3001',
      musicUrl: 'http://localhost:3002',
      studioUrl: 'http://localhost:3003'
    },
    activeCategory: 'All',
    activeSort: 'recommended',
    activeChannel: null,
    player: null,
    currentWatchVideo: null,
    suggestionsTimer: null,
    suggestionIndex: -1,
    subsExpanded: false,
    queue: (() => {
      try { return JSON.parse(localStorage.getItem('lt_watch_queue') || '[]'); } catch { return []; }
    })()
  };
  window.YTApp.state = state;

  function saveQueue() {
    try { localStorage.setItem('lt_watch_queue', JSON.stringify(state.queue || [])); } catch {}
  }

  function addToQueue(video) {
    if (!video?.videoId) return;
    if (!state.queue.some((q) => q.videoId === video.videoId)) {
      state.queue.push(video);
      saveQueue();
    }
    showToast(`Added "${video.title || 'video'}" to queue (${state.queue.length})`, 'success');
  }

  function openQueueModal() {
    const body = openModal(`Watch Queue (${state.queue.length})`, `
      ${state.queue.length ? `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <span class="muted" style="font-size:13px;">Plays next automatically</span>
          <button type="button" class="pill-btn" id="clearQueueBtn">Clear queue</button>
        </div>
        <div style="display:grid;gap:8px;max-height:380px;overflow-y:auto;">
          ${state.queue.map((q, idx) => `
            <div style="display:flex;align-items:center;gap:10px;background:#161616;padding:8px 10px;border-radius:8px;">
              <span class="muted" style="width:18px;">${idx + 1}</span>
              <img src="${esc(q.thumbnail || '')}" alt="" style="width:68px;height:38px;border-radius:6px;object-fit:cover;background:#272727;" />
              <div style="flex:1;min-width:0;cursor:pointer;" data-play-q="${esc(q.videoId)}">
                <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(q.title)}</div>
                <div class="muted" style="font-size:12px;">${esc(q.channelName || '')}</div>
              </div>
              <button type="button" class="icon-btn-sm" data-rm-q="${idx}" title="Remove">&times;</button>
            </div>
          `).join('')}
        </div>
      ` : `<p class="muted">Your watch queue is empty. Click ⋮ on any video card and choose "Add to queue".</p>`}
    `);
    body.querySelector('#clearQueueBtn')?.addEventListener('click', () => {
      state.queue = [];
      saveQueue();
      openQueueModal();
    });
    body.querySelectorAll('[data-play-q]').forEach((el) => {
      el.addEventListener('click', () => {
        closeModal();
        navigate(`/watch?v=${encodeURIComponent(el.dataset.playQ)}`);
      });
    });
    body.querySelectorAll('[data-rm-q]').forEach((el) => {
      el.addEventListener('click', () => {
        state.queue.splice(Number(el.dataset.rmQ), 1);
        saveQueue();
        openQueueModal();
      });
    });
  }
  window.YTApp.addToQueue = addToQueue;
  window.YTApp.openQueueModal = openQueueModal;

  function navigate(path) {
    if (window.location.pathname + window.location.search !== path) {
      window.history.pushState({}, '', path);
    }
    routeCurrentPath();
  }
  window.YTApp.navigate = navigate;

  function openCreateChannelModal(onCreated) {
    const body = openModal('Create LarpTube Channel', `
      <div class="field-group"><label>Channel Name</label><input type="text" id="ccName" class="input-dark" placeholder="e.g. PixelCraft" /></div>
      <div class="field-group"><label>Handle</label><input type="text" id="ccHandle" class="input-dark" placeholder="@PixelCraft" /></div>
      <div class="field-group"><label>Bio</label><textarea id="ccBio" class="textarea-dark" rows="3" placeholder="Tell viewers about your channel..."></textarea></div>
      <div style="display:flex;justify-content:flex-end;">
        <button type="button" class="pill-btn primary" id="ccSubmitBtn">Create Channel</button>
      </div>
    `);
    const nEl = body.querySelector('#ccName');
    const hEl = body.querySelector('#ccHandle');
    nEl.addEventListener('input', () => {
      if (!hEl.dataset.touched) {
        const clean = nEl.value.replace(/[^a-zA-Z0-9_]/g, '');
        hEl.value = clean ? `@${clean}` : '';
      }
    });
    hEl.addEventListener('input', () => { hEl.dataset.touched = '1'; });

    body.querySelector('#ccSubmitBtn').addEventListener('click', async () => {
      const name = nEl.value.trim();
      if (!name) return showToast('Channel name is required', 'error');
      try {
        const res = await API.post('/api/channels', { name, handle: hEl.value.trim(), bio: body.querySelector('#ccBio').value });
        showToast(`Channel "${res.channel.name}" created!`, 'success');
        closeModal();
        await refreshActiveChannelUI();
        onCreated?.(res.channel);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
  window.YTApp.openCreateChannelModal = openCreateChannelModal;

  async function openSwitchOrCreateChannelModal(onSwitched) {
    let channels = [];
    let activeId = state.activeChannel?.id || '';
    try {
      const res = await API.get('/api/channels');
      channels = res.channels || [];
      activeId = res.activeChannelId || activeId;
    } catch { /* ignore */ }

    if (!channels.length) {
      return openCreateChannelModal(onSwitched);
    }

    const body = openModal('Switch or Create Channel', `
      <p class="muted" style="margin-top:0;font-size:13px;">Choose which channel identity you use for commenting, subscribing, and Studio uploads.</p>
      <div style="display:grid;gap:8px;max-height:300px;overflow-y:auto;margin-bottom:14px;">
        ${channels.map((c) => {
          const active = c.id === activeId;
          return `
            <button type="button" class="pill-btn ${active ? 'primary' : ''}" data-pick-ch="${esc(c.id)}" style="height:auto;padding:10px 12px;justify-content:space-between;width:100%;">
              <span style="display:flex;align-items:center;gap:10px;text-align:left;">
                ${avatarHtml(c.avatar, c.name, 'sub-avatar-xs')}
                <span>
                  <strong style="display:block;">${esc(c.name)} ${c.isOfficial ? '✔' : ''}</strong>
                  <span style="font-size:12px;opacity:0.75;">${esc(c.handle || '')} · ${esc(c.subscribersText || '0 subscribers')}</span>
                </span>
              </span>
              <span>${active ? '✓ Active' : 'Switch'}</span>
            </button>
          `;
        }).join('')}
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="pill-btn" id="swCloseBtn">Close</button>
        <button type="button" class="pill-btn primary" id="swNewChBtn">+ Create New Channel</button>
      </div>
    `);

    body.querySelector('#swCloseBtn')?.addEventListener('click', closeModal);
    body.querySelector('#swNewChBtn')?.addEventListener('click', () => {
      closeModal();
      openCreateChannelModal(onSwitched);
    });
    body.querySelectorAll('[data-pick-ch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await API.post(`/api/channels/${encodeURIComponent(btn.dataset.pickCh)}/select`, {});
          closeModal();
          await Promise.all([refreshActiveChannelUI(), refreshSidebarSubs(), refreshNotifications()]);
          showToast('Switched active channel!', 'success');
          if (typeof onSwitched === 'function') {
            const nextCh = channels.find((c) => c.id === btn.dataset.pickCh);
            onSwitched(nextCh);
          } else {
            await routeCurrentPath();
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }
  window.YTApp.openSwitchOrCreateChannelModal = openSwitchOrCreateChannelModal;

  async function refreshNotifications() {
    const badge = document.getElementById('notifBadgeCount');
    const pop = document.getElementById('notifPopover');
    try {
      const data = await API.get('/api/notifications');
      const items = data.notifications || [];
      const unread = Number(data.unreadCount || 0);
      state.notifications = items;
      if (badge) {
        badge.textContent = unread > 99 ? '99+' : String(unread);
        badge.classList.toggle('hidden', unread <= 0);
      }
      if (pop) {
        pop.innerHTML = `
          <div class="notif-header">
            <span>Notifications</span>
            ${unread > 0 ? `<button type="button" class="pill-btn" id="markAllNotifsReadBtn" style="height:26px;font-size:11px;">Mark all read</button>` : ''}
          </div>
          ${items.length ? items.map((n) => `
            <div class="notif-item ${n.isRead ? '' : 'unread'}" data-notif-id="${esc(n.id)}" data-notif-link="${esc(n.link || '/')}">
              <div style="flex:1;min-width:0;">
                <div style="font-size:13px;font-weight:${n.isRead ? '400' : '600'};">${esc(n.title || 'Update')}</div>
                ${n.body ? `<div class="muted" style="font-size:12px;margin-top:2px;">${esc(n.body)}</div>` : ''}
                <div class="muted" style="font-size:11px;margin-top:4px;">${esc(n.publishedText || '')}</div>
              </div>
              ${!n.isRead ? '<span class="sub-blue-dot" style="margin-top:4px;"></span>' : ''}
            </div>
          `).join('') : `<div class="muted" style="padding:20px;text-align:center;font-size:13px;">No notifications yet. Subscribe to creators or receive Super Thanks!</div>`}
        `;
        pop.querySelector('#markAllNotifsReadBtn')?.addEventListener('click', async (e) => {
          e.stopPropagation();
          await API.post('/api/notifications/mark-read', {}).catch(() => {});
          await refreshNotifications();
        });
        pop.querySelectorAll('[data-notif-id]').forEach((row) => {
          row.addEventListener('click', async () => {
            const nid = String(row.dataset.notifId || '');
            const link = row.dataset.notifLink || '/';
            pop.classList.add('hidden');
            if (nid) await API.post('/api/notifications/mark-read', { id: nid }).catch(() => {});
            refreshNotifications();
            if (link.startsWith('/')) navigate(link);
          });
        });
      }
    } catch { /* ignore */ }
  }
  window.YTApp.refreshNotifications = refreshNotifications;

  function openPublishVideoModal() {
    window.open(state.ports.studioUrl, '_blank');
  }
  window.YTApp.openPublishVideoModal = openPublishVideoModal;

  function applySettingsToUI() {
    const s = state.settings;
    let theme = s.appearance_theme || 'dark';
    if (theme === 'device') {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.setAttribute('data-theme', theme);
    if (state.player) {
      state.player.setAmbient(s.ambient_mode !== false);
    }
  }

  async function refreshPortsUI() {
    try {
      state.ports = await API.get('/api/ports');
      const setHref = (id, url) => { const el = document.getElementById(id); if (el) el.href = url; };
      setHref('createStudioUploadLink', `${state.ports.studioUrl}/?action=upload&kind=video`);
      setHref('createStudioShortLink', `${state.ports.studioUrl}/?action=upload&kind=short`);
      setHref('createStudioLiveLink', `${state.ports.studioUrl}/?action=upload&kind=live`);
      setHref('popStudioLink', state.ports.studioUrl);
      setHref('popMusicLink', state.ports.musicUrl);
      setHref('popKidsLink', state.ports.kidsUrl);
      setHref('sideStudioLink', state.ports.studioUrl);
      setHref('sideMusicLink', state.ports.musicUrl);
      setHref('sideKidsLink', state.ports.kidsUrl);
      if (state.ports.siteName && state.ports.siteName !== 'LarpTube') {
        const bw = document.getElementById('brandWordmark');
        if (bw) bw.textContent = state.ports.siteName;
      }
    } catch { /* ignore */ }
  }

  async function refreshActiveChannelUI() {
    try {
      const mine = await API.get('/api/channels');
      const channels = mine.channels || [];
      state.ownedChannelIds = new Set(channels.map((c) => c.id));
      const ch = channels.find((c) => c.id === mine.activeChannelId) || channels[0] || null;
      state.activeChannel = ch;
      if (ch) {
        state.settings.active_channel_id = ch.id;
      } else {
        state.settings.active_channel_id = '';
      }

      const profBtn = document.getElementById('profileMenuBtn');
      const hdr = document.getElementById('headerAvatarContent');
      const pop = document.getElementById('popoverAvatar');
      const pName = document.getElementById('popoverChannelName');
      const pHandle = document.getElementById('popoverChannelHandle');

      if (ch) {
        const letter = (ch.name || 'L').charAt(0).toUpperCase();
        const hasAvatar = Boolean(ch.avatar);
        profBtn?.classList.toggle('has-img', hasAvatar);
        pop?.classList.toggle('has-img', hasAvatar);
        if (hdr) hdr.innerHTML = hasAvatar ? `<img src="${esc(ch.avatar)}" alt="${esc(ch.name)}" />` : esc(letter);
        if (pop) pop.innerHTML = hasAvatar ? `<img src="${esc(ch.avatar)}" alt="${esc(ch.name)}" />` : esc(letter);
        if (pName) pName.textContent = ch.name;
        if (pHandle) pHandle.textContent = ch.handle;
      } else {
        profBtn?.classList.remove('has-img');
        pop?.classList.remove('has-img');
        if (hdr) hdr.textContent = 'L';
        if (pop) pop.textContent = 'L';
        if (pName) pName.textContent = 'No Channel Yet';
        if (pHandle) pHandle.textContent = 'Create a channel to start';
      }
    } catch { /* ignore */ }
  }
  window.YTApp.refreshActiveChannelUI = refreshActiveChannelUI;

  async function refreshSidebarSubs() {
    const listEl = document.getElementById('sidebarSubscriptionsList');
    const toggleBtn = document.getElementById('sidebarSubsToggleBtn');
    if (!listEl) return;
    try {
      const res = await API.get('/api/subscriptions');
      const subs = res.subscriptions || [];
      if (subs.length === 0) {
        listEl.innerHTML = `<div class="muted" style="padding:6px 12px;font-size:12px;">No subscriptions yet</div>`;
        toggleBtn?.classList.add('hidden');
        return;
      }
      const limit = state.subsExpanded ? subs.length : 7;
      const shown = subs.slice(0, limit);
      listEl.innerHTML = shown.map((s) => `
        <div class="sub-row" data-sub-channel="${esc(s.channel_id)}">
          ${s.avatar
            ? `<img class="sub-avatar-xs" src="${esc(s.avatar)}" alt="" />`
            : `<span class="sub-avatar-xs">${esc((s.name || 'C').charAt(0).toUpperCase())}</span>`}
          <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(s.name)}</span>
          ${s.hasNewVideos ? `<span class="sub-blue-dot" title="New uploads"></span>` : ''}
        </div>
      `).join('');
      if (toggleBtn) {
        toggleBtn.classList.toggle('hidden', subs.length <= 7);
        const lbl = toggleBtn.querySelector('.nav-label');
        if (lbl) lbl.textContent = state.subsExpanded ? 'Show less' : `Show more (${subs.length - 7})`;
      }
      listEl.querySelectorAll('[data-sub-channel]').forEach((row) => {
        row.addEventListener('click', () => navigate(`/channel/${encodeURIComponent(row.dataset.subChannel)}`));
      });
    } catch { /* ignore */ }
  }
  window.YTApp.refreshSidebarSubs = refreshSidebarSubs;

  function openSaveToPlaylistModal(video) {
    API.get('/api/playlists').then(({ playlists }) => {
      const body = openModal('Save to...', `
        <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:16px;">
          <button type="button" class="pill-btn" id="modalWatchLaterBtn" style="justify-content:space-between;">
            <span>🕒 Watch Later</span><span>Toggle</span>
          </button>
          ${playlists.map((pl) => {
            const has = pl.items.some((it) => it.videoId === video.videoId);
            return `
              <button type="button" class="pill-btn ${has ? 'primary' : ''}" data-toggle-pl="${pl.id}" style="justify-content:space-between;">
                <span>📚 ${esc(pl.name)} (${pl.itemCount})</span>
                <span>${has ? '✓ Saved' : '+ Add'}</span>
              </button>
            `;
          }).join('')}
        </div>
        <div style="display:flex;gap:8px;">
          <input type="text" id="newPlNameInput" class="input-dark" placeholder="Create new playlist..." style="flex:1;" />
          <button type="button" class="pill-btn primary" id="createPlBtn">Create</button>
        </div>
      `);

      body.querySelector('#modalWatchLaterBtn').addEventListener('click', async () => {
        const res = await API.post('/api/watch-later', { videoId: video.videoId });
        showToast(res.saved ? 'Added to Watch Later' : 'Removed from Watch Later', 'success');
      });

      body.querySelectorAll('[data-toggle-pl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const plId = btn.dataset.togglePl;
          const res = await API.post(`/api/playlists/${plId}/items`, { videoId: video.videoId });
          showToast(res.added ? 'Saved to playlist' : 'Removed from playlist', 'success');
          openSaveToPlaylistModal(video);
        });
      });

      body.querySelector('#createPlBtn').addEventListener('click', async () => {
        const name = body.querySelector('#newPlNameInput').value.trim();
        if (!name) return;
        const created = await API.post('/api/playlists', { name });
        await API.post(`/api/playlists/${created.playlist.id}/items`, { videoId: video.videoId });
        showToast(`Created "${name}" & saved!`, 'success');
        openSaveToPlaylistModal(video);
      });
    });
  }

  function openKeyboardShortcutsModal() {
    const shortcuts = [
      ['k or Space', 'Play / Pause'],
      ['j', 'Rewind 10 seconds'],
      ['l', 'Fast-forward 10 seconds'],
      ['← / →', 'Seek 5 seconds back / forward'],
      ['m', 'Mute / Unmute'],
      ['f', 'Toggle Fullscreen'],
      ['t', 'Toggle Theater mode'],
      ['i', 'Toggle Mini-player'],
      ['0 – 9', 'Jump to 0% – 90% of video']
    ];
    openModal('Keyboard shortcuts', `
      <div style="display:grid;gap:10px;">
        ${shortcuts.map(([k, desc]) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border-subtle);">
            <span>${esc(desc)}</span>
            <kbd style="background:var(--bg-card);border:1px solid var(--border-subtle);border-radius:6px;padding:3px 9px;font-family:monospace;font-size:12px;">${esc(k)}</kbd>
          </div>
        `).join('')}
      </div>
    `);
  }

  function renderQuickSettingsMenu() {
    const pop = document.getElementById('quickSettingsPopover');
    if (!pop) return;
    const s = state.settings;
    const themeLabel = s.appearance_theme === 'light' ? 'Light theme' : s.appearance_theme === 'device' ? 'Device theme' : 'Dark theme';
    pop.innerHTML = `
      <button type="button" class="menu-item" id="qsDataBtn">🛡️ <span>Your data in LarpTube</span></button>
      <div class="menu-divider"></div>
      <button type="button" class="menu-item" id="qsThemeBtn">🌙 <span>Appearance: <strong>${esc(themeLabel)}</strong></span></button>
      <button type="button" class="menu-item" id="qsLangBtn">🌐 <span>Language: <strong>${esc(s.language || 'English')}</strong></span></button>
      <button type="button" class="menu-item" id="qsRestrictBtn">🔒 <span>Restricted Mode: <strong>${s.restricted_mode ? 'On' : 'Off'}</strong></span></button>
      <button type="button" class="menu-item" id="qsLocBtn">📍 <span>Location: <strong>${esc(s.location || 'Global')}</strong></span></button>
      <button type="button" class="menu-item" id="qsShortcutsBtn">⌨️ <span>Keyboard shortcuts</span></button>
      <div class="menu-divider"></div>
      <button type="button" class="menu-item" id="qsFullSettingsBtn">⚙️ <span>Settings</span></button>
    `;

    pop.querySelector('#qsDataBtn').addEventListener('click', () => {
      pop.classList.add('hidden');
      navigate('/settings?section=privacy');
    });
    pop.querySelector('#qsThemeBtn').addEventListener('click', async () => {
      const order = ['dark', 'light', 'device'];
      const cur = s.appearance_theme || 'dark';
      const next = order[(order.indexOf(cur) + 1) % order.length];
      const res = await API.patch('/api/settings', { appearance_theme: next });
      state.settings = res.settings;
      applySettingsToUI();
      renderQuickSettingsMenu();
      showToast(`Appearance: ${next === 'light' ? 'Light theme' : next === 'device' ? 'Device theme' : 'Dark theme'}`, 'success');
    });
    pop.querySelector('#qsRestrictBtn').addEventListener('click', async () => {
      const res = await API.patch('/api/settings', { restricted_mode: !s.restricted_mode });
      state.settings = res.settings;
      pop.classList.add('hidden');
      showToast(`Restricted Mode: ${state.settings.restricted_mode ? 'On' : 'Off'}`, 'info');
      await routeCurrentPath();
    });
    pop.querySelector('#qsLangBtn').addEventListener('click', async () => {
      const next = window.prompt('Display language:', s.language || 'English');
      if (!next) return;
      const res = await API.patch('/api/settings', { language: next.trim() });
      state.settings = res.settings;
      renderQuickSettingsMenu();
    });
    pop.querySelector('#qsLocBtn').addEventListener('click', async () => {
      const next = window.prompt('Content location / region:', s.location || 'Global');
      if (!next) return;
      const res = await API.patch('/api/settings', { location: next.trim() });
      state.settings = res.settings;
      renderQuickSettingsMenu();
    });
    pop.querySelector('#qsShortcutsBtn').addEventListener('click', () => {
      pop.classList.add('hidden');
      openKeyboardShortcutsModal();
    });
    pop.querySelector('#qsFullSettingsBtn').addEventListener('click', () => {
      pop.classList.add('hidden');
      navigate('/settings');
    });
  }

  async function renderSettingsPage(mainEl, initialSection = 'playback') {
    const sections = [
      { id: 'account', label: 'Account' },
      { id: 'playback', label: 'Playback and performance' },
      { id: 'downloads', label: 'Downloads' },
      { id: 'privacy', label: 'Privacy' },
      { id: 'advanced', label: 'Advanced settings' }
    ];
    let activeSec = sections.some((s) => s.id === initialSection) ? initialSection : 'playback';
    const s = state.settings;
    const ch = state.activeChannel;

    async function paint() {
      mainEl.innerHTML = `
        <div class="yt-settings-layout">
          <nav class="yt-settings-nav">
            <h2 style="margin:0 0 12px 12px;font-size:20px;">Settings</h2>
            ${sections.map((sec) => `<button type="button" class="yt-settings-nav-btn ${activeSec === sec.id ? 'active' : ''}" data-set-sec="${sec.id}">${sec.label}</button>`).join('')}
          </nav>
          <div id="ytSettingsPane"></div>
        </div>
      `;

      mainEl.querySelectorAll('[data-set-sec]').forEach((b) => {
        b.addEventListener('click', () => { activeSec = b.dataset.setSec; paint(); });
      });

      const pane = mainEl.querySelector('#ytSettingsPane');
      if (activeSec === 'account') {
        pane.innerHTML = `
          <h2 style="margin-top:0;">Account</h2>
          <p class="muted">Choose how you appear and what you see on LarpTube</p>
          <div class="yt-settings-section">
            <div class="yt-settings-row">
              <div>
                <strong>Your LarpTube channel</strong>
                <div class="muted" style="font-size:13px;">${ch ? `${esc(ch.name)} (${esc(ch.handle)}) · ${esc(ch.subscribersText || '')}` : 'No active channel yet'}</div>
              </div>
              <button type="button" class="pill-btn primary" id="stGoChBtn">${ch ? 'View channel' : 'Create channel'}</button>
            </div>
            <div class="yt-settings-row">
              <div>
                <strong>Appearance</strong>
                <div class="muted" style="font-size:13px;">Choose Dark, Light, or Device theme across LarpTube</div>
              </div>
              <select id="stThemeSel" class="select-dark" style="width:auto;">
                <option value="dark" ${(s.appearance_theme || 'dark') === 'dark' ? 'selected' : ''}>Dark theme</option>
                <option value="light" ${s.appearance_theme === 'light' ? 'selected' : ''}>Light theme</option>
                <option value="device" ${s.appearance_theme === 'device' ? 'selected' : ''}>Use device theme</option>
              </select>
            </div>
            <div class="yt-settings-row">
              <div><strong>Creator Studio</strong><div class="muted" style="font-size:13px;">Upload videos, view analytics, Content detection &amp; Channel customization</div></div>
              <a href="${esc(state.ports.studioUrl)}" target="_blank" class="pill-btn">Open LT Studio ↗</a>
            </div>
          </div>
        `;
        pane.querySelector('#stGoChBtn').addEventListener('click', () => {
          if (ch) navigate(`/channel/${encodeURIComponent(ch.id)}`);
          else openCreateChannelModal(() => routeCurrentPath());
        });
        pane.querySelector('#stThemeSel').addEventListener('change', async (e) => {
          const res = await API.patch('/api/settings', { appearance_theme: e.target.value });
          state.settings = res.settings;
          applySettingsToUI();
          showToast('Theme updated!', 'success');
        });
      } else if (activeSec === 'playback') {
        pane.innerHTML = `
          <h2 style="margin-top:0;">Playback and performance</h2>
          <p class="muted">Control your video viewing experience</p>
          <div class="yt-settings-section">
            <label class="yt-settings-row" style="cursor:pointer;">
              <div><strong>Autoplay next video</strong><div class="muted" style="font-size:13px;">Automatically play related videos or queue items</div></div>
              <input type="checkbox" id="spAutoplay" ${s.autoplay !== false ? 'checked' : ''} />
            </label>
            <label class="yt-settings-row" style="cursor:pointer;">
              <div><strong>Info cards</strong><div class="muted" style="font-size:13px;">Show in-video Creator cards and end screen links</div></div>
              <input type="checkbox" id="spCards" ${s.show_info_cards !== false ? 'checked' : ''} />
            </label>
            <label class="yt-settings-row" style="cursor:pointer;">
              <div><strong>Subtitles and Closed Captions</strong><div class="muted" style="font-size:13px;">Always show uploaded subtitles on watch pages</div></div>
              <input type="checkbox" id="spCaptions" ${s.always_show_captions ? 'checked' : ''} />
            </label>
            <label class="yt-settings-row" style="cursor:pointer;">
              <div><strong>Ambient mode</strong><div class="muted" style="font-size:13px;">Subtle cinematic glow behind the video player</div></div>
              <input type="checkbox" id="spAmbient" ${s.ambient_mode !== false ? 'checked' : ''} />
            </label>
            <label class="yt-settings-row" style="cursor:pointer;">
              <div><strong>Inline previews</strong><div class="muted" style="font-size:13px;">Preview videos in browse feeds</div></div>
              <input type="checkbox" id="spPreviews" ${s.inline_previews !== false ? 'checked' : ''} />
            </label>
            <div class="yt-settings-row">
              <div><strong>AV1 playback quality preference</strong><div class="muted" style="font-size:13px;">Choose stream decoding mode</div></div>
              <select id="spAv1" class="select-dark" style="width:auto;">
                <option value="auto" ${(s.av1_mode || 'auto') === 'auto' ? 'selected' : ''}>Auto (Recommended)</option>
                <option value="prefer_av1" ${s.av1_mode === 'prefer_av1' ? 'selected' : ''}>Always prefer AV1</option>
                <option value="prefer_hd" ${s.av1_mode === 'prefer_hd' ? 'selected' : ''}>Prefer high resolution</option>
              </select>
            </div>
            <div class="yt-settings-row">
              <div><strong>Default playback speed</strong><div class="muted" style="font-size:13px;">Applied automatically when starting videos</div></div>
              <select id="spSpeed" class="select-dark" style="width:auto;">
                ${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4].map((r) => `<option value="${r}" ${Number(s.default_speed || 1) === r ? 'selected' : ''}>${r}x</option>`).join('')}
              </select>
            </div>
          </div>
        `;
        const savePlayback = async () => {
          const res = await API.patch('/api/settings', {
            autoplay: pane.querySelector('#spAutoplay').checked,
            show_info_cards: pane.querySelector('#spCards').checked,
            always_show_captions: pane.querySelector('#spCaptions').checked,
            ambient_mode: pane.querySelector('#spAmbient').checked,
            inline_previews: pane.querySelector('#spPreviews').checked,
            av1_mode: pane.querySelector('#spAv1').value,
            default_speed: Number(pane.querySelector('#spSpeed').value)
          });
          state.settings = res.settings;
          if (state.player) state.player.setSpeed(state.settings.default_speed || 1);
          applySettingsToUI();
          showToast('Playback settings saved', 'success');
        };
        pane.querySelectorAll('input, select').forEach((el) => el.addEventListener('change', savePlayback));
      } else if (activeSec === 'downloads') {
        pane.innerHTML = `
          <h2 style="margin-top:0;">Downloads</h2>
          <p class="muted">Configure offline MP4/MP3 download format on LarpTube</p>
          <div class="yt-settings-section">
            <div class="yt-settings-row">
              <div><strong>Download quality</strong><div class="muted" style="font-size:13px;">Default format when downloading videos</div></div>
              <select id="stDlQual" class="select-dark" style="width:auto;">
                <option value="1080p" ${(s.download_quality || '1080p') === '1080p' ? 'selected' : ''}>Full HD (1080p MP4)</option>
                <option value="720p" ${s.download_quality === '720p' ? 'selected' : ''}>High (720p MP4)</option>
                <option value="mp3" ${s.download_quality === 'mp3' ? 'selected' : ''}>Audio only (MP3)</option>
              </select>
            </div>
            <div class="yt-settings-row">
              <div><strong>Manage Downloads</strong><div class="muted" style="font-size:13px;">Open saved offline media files</div></div>
              <button type="button" class="pill-btn" id="stOpenDlPageBtn">Open Downloads</button>
            </div>
          </div>
        `;
        pane.querySelector('#stDlQual').addEventListener('change', async (e) => {
          const res = await API.patch('/api/settings', { download_quality: e.target.value });
          state.settings = res.settings;
          showToast('Download preference saved', 'success');
        });
        pane.querySelector('#stOpenDlPageBtn').addEventListener('click', () => navigate('/feed/downloads'));
      } else if (activeSec === 'privacy') {
        pane.innerHTML = `
          <h2 style="margin-top:0;">Privacy &amp; Safety</h2>
          <p class="muted">Manage your history and viewing restrictions</p>
          <div class="yt-settings-section">
            <label class="yt-settings-row" style="cursor:pointer;">
              <div><strong>Restricted Mode</strong><div class="muted" style="font-size:13px;">Hides age-restricted videos from feeds</div></div>
              <input type="checkbox" id="spRestrict" ${s.restricted_mode ? 'checked' : ''} />
            </label>
            <div class="yt-settings-row">
              <div><strong>Watch history</strong><div class="muted" style="font-size:13px;">Clear your LarpTube watch history</div></div>
              <button type="button" class="pill-btn" id="spClearHistBtn">🗑 Clear watch history</button>
            </div>
          </div>
        `;
        pane.querySelector('#spRestrict').addEventListener('change', async (e) => {
          const res = await API.patch('/api/settings', { restricted_mode: e.target.checked });
          state.settings = res.settings;
          showToast(`Restricted Mode: ${state.settings.restricted_mode ? 'On' : 'Off'}`, 'info');
        });
        pane.querySelector('#spClearHistBtn').addEventListener('click', async () => {
          await API.del('/api/history');
          showToast('Watch history cleared', 'success');
        });
      } else {
        const authInfo = state.authStatus || await API.get('/api/auth/status').catch(() => ({}));
        const studioUrl = state.ports?.studioUrl || 'http://localhost:3003';
        pane.innerHTML = `
          <h2 style="margin-top:0;">Advanced &amp; Developer API settings</h2>
          <div class="yt-settings-section">
            <div class="yt-settings-row">
              <div><strong>Active Channel ID</strong><div class="muted" style="font-size:12px;">Used for channel actions, uploads &amp; comments</div></div>
              <code>${esc(ch?.id || 'None')}</code>
            </div>
            <div class="yt-settings-row">
              <div>
                <strong>Developer REST API (<code>/api/v1</code>) &amp; Keys</strong>
                <div class="muted" style="font-size:12px;">${authInfo.developerApiEnabled !== false ? (authInfo.developerApiRequireKey ? 'Enabled · API key required' : 'Enabled · Open reads / Key required for writes') : 'Disabled in .env'}</div>
              </div>
              <div style="display:flex;gap:8px;">
                <a class="pill-btn" href="/api/v1" target="_blank">View JSON</a>
                <a class="pill-btn primary" href="${esc(studioUrl)}/?open=api" target="_blank">🔑 Manage API Keys</a>
              </div>
            </div>
            <div class="yt-settings-row">
              <div>
                <strong>Google OAuth 2.0 Sign-In</strong>
                <div class="muted" style="font-size:12px;">${authInfo.authenticated ? `Connected as ${esc(authInfo.user?.email || authInfo.user?.name)}` : (authInfo.googleConfigured ? 'Configured in .env — ready to sign in' : 'Set GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET in .env')}</div>
              </div>
              <button type="button" class="pill-btn" id="advGoogleAuthBtn">${authInfo.authenticated ? 'Sign out' : (authInfo.googleConfigured ? 'Sign in with Google' : 'Setup Guide')}</button>
            </div>
            <div class="yt-settings-row">
              <div><strong>Keyboard shortcuts</strong><div class="muted" style="font-size:12px;">Inspect full player hotkeys</div></div>
              <button type="button" class="pill-btn" id="advKeysBtn">View shortcuts</button>
            </div>
          </div>
        `;
        pane.querySelector('#advKeysBtn').addEventListener('click', openKeyboardShortcutsModal);
        pane.querySelector('#advGoogleAuthBtn').addEventListener('click', () => handleGoogleAuthClick(authInfo));
      }
    }
    paint();
  }

  function openPromoteVideoModal(video, onDone) {
    const vid = video.videoId || video.id;
    const isPromoted = Boolean(video.promoted);
    const body = openModal(`Promote Video — ${video.title || ''}`, `
      <p class="muted" style="margin-top:0;line-height:1.5;">Owner-only LarpTube Promotion boosts this video across the <strong>For You</strong> discovery feed and <strong>Up Next</strong> recommendations cleanly without ads.</p>
      <div class="field-group">
        <label>Promotion Headline (optional)</label>
        <input type="text" id="promHeadline" class="input-dark" maxlength="100" value="${esc(video.promoteHeadline || '')}" placeholder="e.g. Watch my newest showcase!" />
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
        ${isPromoted ? `<button type="button" class="pill-btn" id="promPauseBtn">Pause Promotion</button>` : ''}
        <button type="button" class="pill-btn primary" id="promLaunchBtn">${isPromoted ? 'Update Promotion' : '📣 Boost / Promote Video'}</button>
      </div>
    `);
    body.querySelector('#promLaunchBtn').addEventListener('click', async () => {
      try {
        const res = await API.post(`/api/videos/${encodeURIComponent(vid)}/promote`, {
          promoted: true,
          headline: body.querySelector('#promHeadline').value.trim()
        });
        showToast('Video promotion enabled across LarpTube discovery!', 'success');
        closeModal();
        if (typeof onDone === 'function') onDone(res.video);
        else await routeCurrentPath();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    body.querySelector('#promPauseBtn')?.addEventListener('click', async () => {
      try {
        const res = await API.post(`/api/videos/${encodeURIComponent(vid)}/promote`, { promoted: false });
        showToast('Promotion paused', 'info');
        closeModal();
        if (typeof onDone === 'function') onDone(res.video);
        else await routeCurrentPath();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
  window.YTApp.openPromoteVideoModal = openPromoteVideoModal;

  function openQuickEditVideoModal(video, onSaved) {
    const vid = video.videoId || video.id;
    const body = openModal('Edit Video Details', `
      <div class="field-group"><label>Title</label><input type="text" id="qeTitle" class="input-dark" value="${esc(video.title || '')}" /></div>
      <div class="field-group"><label>Description</label><textarea id="qeDesc" class="textarea-dark" rows="3">${esc(video.description || '')}</textarea></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div class="field-group">
          <label>Visibility</label>
          <select id="qeVis" class="select-dark">
            ${['public', 'unlisted', 'private'].map((v) => `<option value="${v}" ${video.visibility === v ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Category</label>
          <select id="qeCat" class="select-dark">
            ${['Gaming', 'Coding', 'Music', 'Tech', 'Education', 'Entertainment', 'People & Blogs'].map((c) => `<option value="${c}" ${video.category === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;gap:10px;flex-wrap:wrap;">
        <a class="pill-btn" href="${esc(state.ports.studioUrl)}?tab=content" target="_blank">🎬 Open Full Details in LT Studio</a>
        <div style="display:flex;gap:8px;">
          <button type="button" class="pill-btn" id="qeCancelBtn">Cancel</button>
          <button type="button" class="pill-btn primary" id="qeSaveBtn">Save changes</button>
        </div>
      </div>
    `);
    body.querySelector('#qeCancelBtn').addEventListener('click', closeModal);
    body.querySelector('#qeSaveBtn').addEventListener('click', async () => {
      try {
        const res = await API.put(`/api/studio/videos/${encodeURIComponent(vid)}`, {
          title: body.querySelector('#qeTitle').value.trim(),
          description: body.querySelector('#qeDesc').value,
          visibility: body.querySelector('#qeVis').value,
          category: body.querySelector('#qeCat').value
        });
        showToast('Video details updated!', 'success');
        closeModal();
        if (typeof onSaved === 'function') onSaved(res.video);
        else await routeCurrentPath();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }
  window.YTApp.openQuickEditVideoModal = openQuickEditVideoModal;

  function openReportModal(targetType, targetId, targetTitle) {
    const reasons = [
      'Spam or misleading',
      'Copyright infringement / stolen upload',
      'Harmful or dangerous content',
      'Hateful or abusive content',
      'Other'
    ];
    const body = openModal('Report Content', `
      <p class="muted" style="margin-top:0;">Reporting: <strong>${esc(targetTitle || targetId)}</strong></p>
      <div class="field-group">
        <label>Reason</label>
        <select id="repReason" class="select-dark">
          ${reasons.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}
        </select>
      </div>
      <div class="field-group">
        <label>Additional details (optional)</label>
        <textarea id="repDetails" class="textarea-dark" rows="3" placeholder="Provide timestamps or details..."></textarea>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" class="pill-btn" id="repCancel">Cancel</button>
        <button type="button" class="pill-btn primary" id="repSubmit">Submit Report</button>
      </div>
    `);
    body.querySelector('#repCancel').addEventListener('click', closeModal);
    body.querySelector('#repSubmit').addEventListener('click', async () => {
      await API.post('/api/reports', {
        targetType,
        targetId,
        targetTitle,
        reason: body.querySelector('#repReason').value,
        details: body.querySelector('#repDetails').value.trim()
      });
      showToast('Report submitted — view it in Report history', 'success');
      closeModal();
    });
  }
  window.YTApp.openReportModal = openReportModal;

  function closeCardMenuPopover() {
    document.getElementById('cardActionPopover')?.remove();
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#cardActionPopover') && !e.target.closest('[data-card-menu]') && !e.target.closest('[data-post-menu]')) {
      closeCardMenuPopover();
    }
  });

  function confirmDeleteVideoModal(video, onDeleted) {
    const vid = video.videoId || video.id;
    const title = video.title || 'this video';
    const body = openModal('Delete Video Permanently?', `
      <p style="margin-top:0;line-height:1.5;">Are you sure you want to permanently delete <strong>"${esc(title)}"</strong>?</p>
      <p class="muted" style="font-size:13px;margin-bottom:20px;">This will permanently remove the video, view stats, subtitles, and comments. This action cannot be undone.</p>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" class="pill-btn" id="confirmDelCancelBtn">Cancel</button>
        <button type="button" class="pill-btn" id="confirmDelProceedBtn" style="background:#d93025;color:#fff;font-weight:700;">🗑 Delete permanently</button>
      </div>
    `);
    body.querySelector('#confirmDelCancelBtn').addEventListener('click', closeModal);
    body.querySelector('#confirmDelProceedBtn').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Deleting...';
      try {
        await API.del(`/api/videos/${encodeURIComponent(vid)}`);
        closeModal();
        showToast(`Deleted "${title}"`, 'success');
        if (state.player?.currentVideo?.videoId === vid) {
          state.player.park();
        }
        if (typeof onDeleted === 'function') onDeleted();
        else await routeCurrentPath();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '🗑 Delete permanently';
        showToast(err.message, 'error');
      }
    });
  }
  window.YTApp.confirmDeleteVideoModal = confirmDeleteVideoModal;

  function bindVideoCardClicks(container, videoList = []) {
    const mapById = new Map(videoList.map((v) => [v.videoId, v]));

    container.querySelectorAll('.video-card[data-video-id]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-channel-id]') || e.target.closest('[data-card-menu]')) return;
        const vid = card.dataset.videoId;
        if (card.dataset.isShort === '1') navigate(`/shorts?v=${encodeURIComponent(vid)}`);
        else navigate(`/watch?v=${encodeURIComponent(vid)}`);
      });
    });

    container.querySelectorAll('.short-card[data-short-id]').forEach((card) => {
      card.addEventListener('click', () => navigate(`/shorts?v=${encodeURIComponent(card.dataset.shortId)}`));
    });

    container.querySelectorAll('[data-channel-id]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (el.dataset.channelId) navigate(`/channel/${encodeURIComponent(el.dataset.channelId)}`);
      });
    });

    container.querySelectorAll('[data-card-menu]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeCardMenuPopover();
        const vid = btn.dataset.cardMenu;
        const v = mapById.get(vid) || { videoId: vid };
        const isOwner = Boolean(
          v.isOwner ||
          (v.channelId && (v.channelId === state.activeChannel?.id || v.channelId === state.settings?.active_channel_id || state.ownedChannelIds?.has(v.channelId)))
        );
        const prefDl = state.settings?.download_quality || '1080p';
        const dlHref = prefDl === 'mp3'
          ? `/api/download/${encodeURIComponent(vid)}?format=mp3`
          : `/api/download/${encodeURIComponent(vid)}?format=mp4${prefDl === '720p' ? '&quality=720p' : ''}`;
        const pop = document.createElement('div');
        pop.id = 'cardActionPopover';
        pop.className = 'card-menu-popover';
        pop.innerHTML = `
          ${isOwner ? `
            <button type="button" class="menu-item" id="popPromoteBtn">📣 <span>${v.promoted ? 'Promoted (Manage)' : 'Promote'}</span></button>
            <button type="button" class="menu-item" id="popEditBtn">✏️ <span>Edit</span></button>
            <button type="button" class="menu-item danger" id="popDeleteBtn">🗑 <span>Delete</span></button>
            <div class="menu-divider"></div>
          ` : ''}
          <button type="button" class="menu-item" id="popQueueBtn">≣ <span>Add to queue</span></button>
          <button type="button" class="menu-item" id="popWatchLaterBtn">🕒 <span>Save to Watch later</span></button>
          <button type="button" class="menu-item" id="popPlaylistBtn">📚 <span>Save to playlist</span></button>
          <a class="menu-item" href="${esc(dlHref)}" id="popDownloadBtn">⬇ <span>Download (${esc(prefDl.toUpperCase())})</span></a>
          <button type="button" class="menu-item" id="popShareBtn">↗ <span>Share</span></button>
          ${v.channelId ? `<button type="button" class="menu-item" id="popGoChannelBtn">📺 <span>Go to channel</span></button>` : ''}
          ${!isOwner ? `<button type="button" class="menu-item" id="popReportBtn">🏳 <span>Report</span></button>` : ''}
        `;
        document.body.appendChild(pop);

        const rect = btn.getBoundingClientRect();
        const popRect = pop.getBoundingClientRect();
        const left = Math.min(window.innerWidth - popRect.width - 12, Math.max(12, rect.right - popRect.width));
        const top = (rect.bottom + popRect.height + 12 > window.innerHeight)
          ? Math.max(12, rect.top - popRect.height - 6)
          : rect.bottom + 6;
        pop.style.left = `${left}px`;
        pop.style.top = `${top}px`;

        pop.querySelector('#popPromoteBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          openPromoteVideoModal(v);
        });
        pop.querySelector('#popEditBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          openQuickEditVideoModal(v);
        });
        pop.querySelector('#popDeleteBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          confirmDeleteVideoModal(v);
        });
        pop.querySelector('#popQueueBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          addToQueue(v);
        });
        pop.querySelector('#popWatchLaterBtn')?.addEventListener('click', async () => {
          closeCardMenuPopover();
          const res = await API.post('/api/watch-later', { videoId: vid });
          showToast(res.saved ? 'Saved to Watch later' : 'Removed from Watch later', 'success');
        });
        pop.querySelector('#popPlaylistBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          openSaveToPlaylistModal({ videoId: vid });
        });
        pop.querySelector('#popDownloadBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
        });
        pop.querySelector('#popShareBtn')?.addEventListener('click', async () => {
          closeCardMenuPopover();
          const shareUrl = `${window.location.origin}/watch?v=${encodeURIComponent(vid)}`;
          try { await navigator.clipboard.writeText(shareUrl); } catch {}
          showToast('Video link copied!', 'success');
        });
        pop.querySelector('#popGoChannelBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          navigate(`/channel/${encodeURIComponent(v.channelId)}`);
        });
        pop.querySelector('#popReportBtn')?.addEventListener('click', () => {
          closeCardMenuPopover();
          openReportModal('video', vid, v.title);
        });
      });
    });

    container.querySelectorAll('.related-card[data-video-id]').forEach((card) => {
      card.addEventListener('click', () => navigate(`/watch?v=${encodeURIComponent(card.dataset.videoId)}`));
    });
  }
  window.YTApp.bindVideoCardClicks = bindVideoCardClicks;

  async function renderHomePage(mainEl) {
    const sortOptions = [
      { id: 'recommended', label: 'For You' },
      { id: 'trending', label: 'Trending' },
      { id: 'latest', label: 'Latest' },
      { id: 'top', label: 'Top' }
    ];
    mainEl.innerHTML = `
      <div class="chips-bar-wrap" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div class="chips-scroll" id="categoryChipsBar" style="flex:1;">
          ${CATEGORIES.map((c) => `<button type="button" class="chip ${state.activeCategory === c ? 'active' : ''}" data-cat="${c}">${c}</button>`).join('')}
        </div>
        <div style="flex-shrink:0;">
          <select id="feedSortSelect" class="sort-chip-select" title="Sort feed">
            ${sortOptions.map((s) => `<option value="${s.id}" ${state.activeSort === s.id ? 'selected' : ''}>${s.label}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="page-container" id="homeFeedContainer"><div class="muted">Loading LarpTube...</div></div>
    `;

    mainEl.querySelectorAll('#categoryChipsBar .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.activeCategory = chip.dataset.cat;
        renderHomePage(mainEl);
      });
    });
    mainEl.querySelector('#feedSortSelect')?.addEventListener('change', (e) => {
      state.activeSort = e.target.value;
      renderHomePage(mainEl);
    });

    const container = mainEl.querySelector('#homeFeedContainer');
    const data = await API.get(`/api/feed?category=${encodeURIComponent(state.activeCategory)}&sort=${encodeURIComponent(state.activeSort)}`);
    const videos = data.videos || [];
    const shorts = data.shorts || [];

    if (videos.length === 0 && shorts.length === 0) {
      container.innerHTML = `
        <div class="empty-hero">
          <h2>Welcome to LarpTube</h2>
          <p>Clean standalone ad-free video platform — zero pre-loaded external videos. Create a channel, upload videos with the 4-step workflow in <strong>LarpTube Studio</strong>, or explore <strong>LarpTube Music</strong> and <strong>LarpTube Kids</strong>.</p>
          <div class="empty-actions">
            <button type="button" class="pill-btn primary" id="homeCreateChBtn">+ Create Channel</button>
            <a class="pill-btn" href="${esc(state.ports.studioUrl)}" target="_blank">🎬 Open LarpTube Studio</a>
            <a class="pill-btn" href="${esc(state.ports.musicUrl)}" target="_blank">🎵 Open LarpTube Music</a>
            <a class="pill-btn" href="${esc(state.ports.kidsUrl)}" target="_blank">🧸 Open LarpTube Kids</a>
          </div>
        </div>
      `;
      container.querySelector('#homeCreateChBtn').addEventListener('click', () => openCreateChannelModal(() => renderHomePage(mainEl)));
      return;
    }

    const topRow = videos.slice(0, 8);
    const restRows = videos.slice(8);

    container.innerHTML = `
      ${topRow.length ? `<div class="video-grid">${topRow.map(renderVideoCardHTML).join('')}</div>` : ''}
      ${shorts.length ? `
        <section class="shorts-shelf">
          <div class="shelf-header">
            <div class="shelf-title">
              <svg viewBox="0 0 24 24" width="24" height="24"><path d="M17.77 10.32l-1.2-.5L18 9.06a3.74 3.74 0 0 0-3.5-6.62l-7 3.73A3.74 3.74 0 0 0 7.6 13.7l1.2.5-1.43.76a3.74 3.74 0 0 0 3.5 6.62l7-3.73a3.74 3.74 0 0 0-.1-7.53zM10 15V9l5 3-5 3z" fill="#ff0033"/></svg>
              <span>Shorts</span>
            </div>
          </div>
          <div class="shorts-grid">${shorts.slice(0, 10).map(renderShortCardHTML).join('')}</div>
        </section>
      ` : ''}
      ${restRows.length ? `<div class="video-grid">${restRows.map(renderVideoCardHTML).join('')}</div>` : ''}
    `;

    bindVideoCardClicks(container, [...videos, ...shorts]);
  }

  async function renderSearchPage(mainEl, q, filter = 'all') {
    document.getElementById('searchInput').value = q;
    const urlParams = new URL(window.location.href).searchParams;
    const sortVal = urlParams.get('sort') || 'relevance';
    const durVal = urlParams.get('duration') || 'any';
    const dateVal = urlParams.get('date') || 'any';
    const subVal = urlParams.get('subtitles') === '1';

    mainEl.innerHTML = `
      <div class="chips-bar-wrap">
        <div class="chips-scroll" style="align-items:center;">
          ${[
            { id: 'all', label: 'All' },
            { id: 'video', label: 'Videos' },
            { id: 'short', label: 'Shorts' },
            { id: 'music', label: 'Music' },
            { id: 'live', label: 'Live' }
          ].map((f) => `<button type="button" class="chip ${filter === f.id ? 'active' : ''}" data-filter="${f.id}">${f.label}</button>`).join('')}
          <select id="srchSortSel" class="select-dark" style="width:auto;height:32px;font-size:12px;">
            <option value="relevance" ${sortVal === 'relevance' ? 'selected' : ''}>Relevance</option>
            <option value="latest" ${sortVal === 'latest' ? 'selected' : ''}>Upload date</option>
            <option value="views" ${sortVal === 'views' ? 'selected' : ''}>View count</option>
          </select>
          <select id="srchDurSel" class="select-dark" style="width:auto;height:32px;font-size:12px;">
            <option value="any" ${durVal === 'any' ? 'selected' : ''}>Any duration</option>
            <option value="short" ${durVal === 'short' ? 'selected' : ''}>Under 4 min</option>
            <option value="medium" ${durVal === 'medium' ? 'selected' : ''}>4–20 min</option>
            <option value="long" ${durVal === 'long' ? 'selected' : ''}>Over 20 min</option>
          </select>
          <select id="srchDateSel" class="select-dark" style="width:auto;height:32px;font-size:12px;">
            <option value="any" ${dateVal === 'any' ? 'selected' : ''}>Any time</option>
            <option value="today" ${dateVal === 'today' ? 'selected' : ''}>Today</option>
            <option value="week" ${dateVal === 'week' ? 'selected' : ''}>This week</option>
            <option value="month" ${dateVal === 'month' ? 'selected' : ''}>This month</option>
          </select>
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;cursor:pointer;white-space:nowrap;">
            <input type="checkbox" id="srchSubCheck" ${subVal ? 'checked' : ''} /> Subtitles
          </label>
        </div>
      </div>
      <div class="page-container" id="searchResultsContainer"><div class="muted">Searching LarpTube...</div></div>
    `;

    const applySearchFilters = (nextFilter = filter) => {
      const p = new URLSearchParams();
      p.set('search_query', q);
      p.set('filter', nextFilter);
      const sv = mainEl.querySelector('#srchSortSel').value;
      const dv = mainEl.querySelector('#srchDurSel').value;
      const dt = mainEl.querySelector('#srchDateSel').value;
      const sb = mainEl.querySelector('#srchSubCheck').checked;
      if (sv !== 'relevance') p.set('sort', sv);
      if (dv !== 'any') p.set('duration', dv);
      if (dt !== 'any') p.set('date', dt);
      if (sb) p.set('subtitles', '1');
      navigate(`/results?${p.toString()}`);
    };

    mainEl.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => applySearchFilters(btn.dataset.filter));
    });
    ['#srchSortSel', '#srchDurSel', '#srchDateSel', '#srchSubCheck'].forEach((sel) => {
      mainEl.querySelector(sel)?.addEventListener('change', () => applySearchFilters(filter));
    });

    const container = mainEl.querySelector('#searchResultsContainer');
    const apiQs = new URLSearchParams({ q, filter, sort: sortVal, duration: durVal, date: dateVal });
    if (subVal) apiQs.set('subtitles', '1');
    const data = await API.get(`/api/search?${apiQs.toString()}`);

    let html = `<div class="search-results-list">`;
    if (data.channels?.length) {
      html += data.channels.map((c) => `
        <div class="channel-search-card" data-channel-id="${esc(c.channelId || c.id)}">
          ${avatarHtml(c.avatar, c.name, 'channel-avatar-lg')}
          <div>
            <h3 style="margin:0 0 4px;">${esc(c.name)}</h3>
            <div class="muted" style="font-size:13px;margin-bottom:4px;">${esc([c.handle, c.subscribersText].filter(Boolean).join(' · '))}</div>
            <div class="muted" style="font-size:13px;">${esc(c.bio || c.description || '')}</div>
          </div>
        </div>
      `).join('');
    }
    if (data.playlists?.length) {
      html += `
        <section style="margin:12px 0;">
          <h3 style="margin:0 0 10px;">Playlists matching "${esc(q)}"</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;">
            ${data.playlists.map((pl) => `
              <div class="studio-card" style="cursor:pointer;" data-channel-id="${esc(pl.channelId || '')}">
                <div style="font-weight:700;margin-bottom:4px;">📚 ${esc(pl.name)}</div>
                <div class="muted" style="font-size:12px;">${esc([pl.channelName, `${pl.itemCount || 0} videos`].filter(Boolean).join(' · '))}</div>
              </div>
            `).join('')}
          </div>
        </section>
      `;
    }
    if (data.shorts?.length) {
      html += `
        <section class="shorts-shelf" style="margin:12px 0;">
          <div class="shelf-header"><div class="shelf-title">Shorts matching "${esc(q)}"</div></div>
          <div class="shorts-grid">${data.shorts.slice(0, 6).map(renderShortCardHTML).join('')}</div>
        </section>
      `;
    }
    html += (data.videos || []).map((v) => `
      <div class="search-result-row video-card" data-video-id="${esc(v.videoId)}" data-is-short="${v.isShort ? '1' : '0'}">
        <div class="thumb-wrap">
          ${v.thumbnail ? `<img src="${esc(v.thumbnail)}" alt="${esc(v.title)}" />` : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#1a1a1a;">${esc(v.title)}</div>`}
          ${v.duration ? `<span class="duration-badge ${v.isLive ? 'live' : ''}">${esc(v.duration)}</span>` : ''}
        </div>
        <div class="search-result-info">
          <h3>${esc(v.title)}</h3>
          <div class="muted" style="font-size:13px;margin-bottom:10px;">${esc([v.viewsText, v.publishedText].filter(Boolean).join(' · '))}</div>
          <div class="card-channel-name" data-channel-id="${esc(v.channelId || '')}" style="margin-bottom:10px;">
            ${avatarHtml(v.channelAvatar, v.channelName, 'sub-avatar-xs')}
            <span>${esc(v.channelName || '')}</span>
          </div>
        </div>
      </div>
    `).join('');
    html += `</div>`;

    if (!data.videos?.length && !data.channels?.length && !data.shorts?.length && !data.playlists?.length) {
      html = `<div class="empty-hero"><h2>No results for "${esc(q)}"</h2><p>Upload videos in LarpTube Studio so they appear in search.</p></div>`;
    }
    container.innerHTML = html;
    bindVideoCardClicks(container, [...(data.videos || []), ...(data.shorts || [])]);
  }

  async function renderWatchPage(mainEl, videoId) {
    if (!videoId) return navigate('/');
    state.player.mini = false;
    state.player.miniDock.classList.add('hidden');

    mainEl.innerHTML = `
      <div class="watch-layout ${state.player.theater ? 'theater' : ''}" id="watchLayout">
        <div class="watch-theater-slot" id="watchTheaterSlot" style="grid-column: 1 / -1;"></div>
        <div class="watch-primary">
          <div class="watch-player-slot" id="watchPlayerSlot"></div>
          <div id="watchMetaSlot" style="padding-top:12px;"><div class="muted">Loading video...</div></div>
          <div id="watchCommentsSlot"></div>
        </div>
        <aside class="watch-secondary">
          <div class="related-header">
            <strong style="font-size:16px;">Up Next</strong>
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-secondary);cursor:pointer;">
              <input type="checkbox" id="autoplayNextCheck" ${state.settings.autoplay !== false ? 'checked' : ''} />
              Autoplay
            </label>
          </div>
          <div class="related-list" id="watchRelatedList"></div>
        </aside>
      </div>
    `;

    const targetSlot = state.player.theater
      ? mainEl.querySelector('#watchTheaterSlot')
      : mainEl.querySelector('#watchPlayerSlot');
    state.player.mountTo(targetSlot);

    let video;
    try {
      video = await API.get(`/api/video/${encodeURIComponent(videoId)}`);
      state.currentWatchVideo = video;
    } catch (err) {
      mainEl.querySelector('#watchMetaSlot').innerHTML = `<div class="empty-hero"><h2>Video not found</h2><p>${esc(err.message)}</p></div>`;
      return;
    }

    if (video.strikeBlocked) {
      state.player.park();
      mainEl.querySelector('#watchPlayerSlot').innerHTML = `
        <div class="empty-hero" style="background:var(--bg-secondary);border:1px solid var(--border-subtle);border-radius:12px;">
          <h2>Video unavailable</h2>
          <p class="muted">This video is no longer available due to a copyright claim/strike (${esc(video.activeStrike?.claimant_name || 'Copyright holder')}).</p>
        </div>
      `;
      mainEl.querySelector('#watchMetaSlot').innerHTML = '';
      return;
    }

    const ch = video.channel || {};
    const membersLocked = Boolean(video.membersOnly && !video.isOwner && !video.membership && !video.mediaUrl);
    if (membersLocked) {
      state.player.park();
      targetSlot.innerHTML = `
        <div class="members-lock-box">
          <div style="font-size:40px;margin-bottom:8px;">🔒</div>
          <h2 style="margin:0 0 8px;">Members-Only Content</h2>
          <p class="muted" style="max-width:460px;margin:0 auto 16px;">Join <strong>${esc(ch.name || 'this channel')}</strong> to unlock exclusive VIP videos, loyalty badges, and custom emojis.</p>
          <button type="button" class="pill-btn gold" id="lockJoinNowBtn">★ Join ${esc(ch.name || 'Channel')}</button>
        </div>
      `;
      targetSlot.querySelector('#lockJoinNowBtn')?.addEventListener('click', () => {
        openMembershipModal(ch, ch.membershipTiers || [], video.membership, async () => {
          await renderWatchPage(mainEl, video.videoId);
        });
      });
    } else {
      const tParam = Number(new URL(window.location.href).searchParams.get('t') || 0);
      if (state.player.currentVideo?.videoId !== video.videoId || tParam > 0) {
        await state.player.loadVideo(video, { startTime: tParam > 0 ? tParam : 0 });
        if (state.settings.default_speed) state.player.setSpeed(state.settings.default_speed);
      }

      // Attach WebVTT subtitles if uploaded in Studio
      const vidEl = document.getElementById('mainVideo');
      vidEl.querySelectorAll('track').forEach((t) => t.remove());
      (video.subtitles || []).forEach((s, idx) => {
        const tr = document.createElement('track');
        tr.kind = 'subtitles';
        tr.label = s.label || `Subtitles ${idx + 1}`;
        tr.srclang = s.lang || 'en';
        tr.src = s.url;
        if (idx === 0 && state.settings.always_show_captions) tr.default = true;
        vidEl.appendChild(tr);
      });
      setTimeout(() => {
        if (vidEl.textTracks?.length && state.settings.always_show_captions) {
          vidEl.textTracks[0].mode = 'showing';
        }
      }, 150);

      API.post('/api/history', { videoId: video.videoId }).catch(() => {});
    }

    const related = video.related || [];
    state.player.onEndedCallback = () => {
      if (state.queue.length > 0) {
        const nextItem = state.queue.shift();
        saveQueue();
        if (nextItem?.videoId) {
          navigate(`/watch?v=${encodeURIComponent(nextItem.videoId)}`);
          return;
        }
      }
      const autoCheck = document.getElementById('autoplayNextCheck');
      if (autoCheck?.checked && related[0]) {
        navigate(`/watch?v=${encodeURIComponent(related[0].videoId)}`);
      }
    };

    const metaSlot = mainEl.querySelector('#watchMetaSlot');
    let superchats = [];
    let transcriptOpen = false;
    let transcriptCues = [];

    function parseVttCues(vttText) {
      const lines = String(vttText || '').replace(/\r/g, '').split('\n');
      const cues = [];
      let curTime = null;
      let curText = [];
      const toSec = (ts) => {
        const p = ts.split(':').map(Number);
        if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2];
        if (p.length === 2) return p[0] * 60 + p[1];
        return 0;
      };
      for (const ln of lines) {
        if (ln.includes('-->')) {
          if (curTime !== null && curText.length) cues.push({ sec: curTime, label: curText.join(' ').trim() });
          const startStr = ln.split('-->')[0].trim();
          curTime = Math.floor(toSec(startStr));
          curText = [];
        } else if (!ln.trim()) {
          if (curTime !== null && curText.length) cues.push({ sec: curTime, label: curText.join(' ').trim() });
          curTime = null;
          curText = [];
        } else if (curTime !== null && !/^\d+$/.test(ln.trim())) {
          curText.push(ln.trim());
        }
      }
      if (curTime !== null && curText.length) cues.push({ sec: curTime, label: curText.join(' ').trim() });
      return cues;
    }

    async function refreshSuperchats() {
      try {
        const scRes = await API.get(`/api/videos/${encodeURIComponent(video.videoId)}/superchats`);
        superchats = scRes.superChats || [];
        const strip = metaSlot.querySelector('#watchSuperchatsStrip');
        if (strip) {
          strip.classList.toggle('hidden', superchats.length === 0);
          strip.innerHTML = superchats.map((sc) => `
            <span class="superchat-pill" style="${sc.color ? `background:${esc(sc.color)};color:#fff;` : ''}" title="${esc(sc.message || '')}">
              💸 ${esc(sc.amountLabel || '$5')} · ${esc(sc.senderName || 'Fan')}${sc.message ? `: ${esc(sc.message)}` : ''}
            </span>
          `).join('');
        }
      } catch { /* ignore */ }
    }

    function openShareAndClipModal() {
      const curSec = Math.floor(state.player?.getActiveMedia?.()?.currentTime || 0);
      const baseUrl = `${window.location.origin}/watch?v=${encodeURIComponent(video.videoId)}`;
      const embedUrl = `${window.location.origin}/embed/${encodeURIComponent(video.videoId)}`;
      const body = openModal('Share, Embed & Clip', `
        <div class="field-group">
          <label>Share URL</label>
          <div style="display:flex;gap:8px;">
            <input type="text" id="shUrlInput" class="input-dark" readonly value="${esc(baseUrl)}" style="flex:1;" />
            <button type="button" class="pill-btn primary" id="shCopyUrlBtn">Copy</button>
          </div>
          <label style="display:flex;align-items:center;gap:8px;margin-top:8px;font-size:13px;cursor:pointer;">
            <input type="checkbox" id="shStartAtCheck" />
            <span>Start at ${Math.floor(curSec / 60)}:${String(curSec % 60).padStart(2, '0')} (<code>?t=${curSec}</code>)</span>
          </label>
        </div>
        <div class="field-group">
          <label>✂️ Create Clip Start Time (seconds)</label>
          <div style="display:flex;gap:8px;">
            <input type="number" id="shClipSec" class="input-dark" min="0" value="${curSec}" style="width:110px;" />
            <button type="button" class="pill-btn" id="shCopyClipBtn">Copy Clip URL</button>
          </div>
        </div>
        <div class="field-group" style="margin-bottom:0;">
          <label>&lt;/&gt; Embed Code</label>
          <textarea id="shEmbedCode" class="textarea-dark" rows="2" readonly>&lt;iframe width="640" height="360" src="${esc(embedUrl)}" title="${esc(video.title)}" frameborder="0" allowfullscreen&gt;&lt;/iframe&gt;</textarea>
          <button type="button" class="pill-btn" id="shCopyEmbedBtn" style="margin-top:6px;">Copy Embed Iframe</button>
        </div>
      `);
      const urlInp = body.querySelector('#shUrlInput');
      const chk = body.querySelector('#shStartAtCheck');
      chk?.addEventListener('change', () => {
        urlInp.value = chk.checked && curSec > 0 ? `${baseUrl}&t=${curSec}` : baseUrl;
      });
      body.querySelector('#shCopyUrlBtn')?.addEventListener('click', () => {
        navigator.clipboard?.writeText(urlInp.value).catch(() => {});
        showToast('Share URL copied!', 'success');
      });
      body.querySelector('#shCopyClipBtn')?.addEventListener('click', () => {
        const s = Math.max(0, Math.floor(Number(body.querySelector('#shClipSec').value || 0)));
        navigator.clipboard?.writeText(`${baseUrl}&t=${s}`).catch(() => {});
        showToast(`Clip link copied (?t=${s})!`, 'success');
      });
      body.querySelector('#shCopyEmbedBtn')?.addEventListener('click', () => {
        navigator.clipboard?.writeText(body.querySelector('#shEmbedCode').value).catch(() => {});
        showToast('Embed HTML copied!', 'success');
      });
    }

    function renderWatchMeta() {
      const disclosures = [];
      if (video.paidPromotion) disclosures.push('<span class="gold-tag">Includes paid promotion</span>');
      if (video.aiAltered) disclosures.push('<span class="gold-tag">Altered or synthetic content</span>');
      if (video.madeForKids) disclosures.push('<span class="gold-tag">Made for Kids</span>');

      const ownerControlsHtml = video.isOwner ? `
        <a href="${esc(state.ports.studioUrl)}?tab=content" target="_blank" class="pill-btn primary">🎬 Edit in Studio</a>
        <a href="${esc(state.ports.studioUrl)}?tab=analytics" target="_blank" class="pill-btn">📊 Analytics</a>
        <button type="button" class="pill-btn" id="watchOwnerDelBtn" style="background:rgba(217,48,37,0.16);color:#ff6b6b;border:1px solid rgba(217,48,37,0.4);">🗑 Delete</button>
      ` : `
        <button type="button" class="pill-btn ${video.membership ? 'gold' : ''}" id="watchJoinBtn">
          ${video.membership ? `★ ${esc(video.membership.badge_label)}` : 'Join'}
        </button>
        <button type="button" class="pill-btn ${video.isSubscribed ? '' : 'primary'}" id="watchSubBtn">
          ${video.isSubscribed ? '🔔 Subscribed' : 'Subscribe'}
        </button>
      `;

      const chapters = video.seo?.chapters || [];
      const showCards = state.settings.show_info_cards !== false && (video.cards || []).length > 0;
      const prefDl = state.settings.download_quality || '1080p';

      metaSlot.innerHTML = `
        <h1 class="watch-title">${esc(video.title)}</h1>
        ${disclosures.length ? `<div style="display:flex;gap:8px;margin-bottom:10px;">${disclosures.join('')}</div>` : ''}
        <div class="watch-owner-bar">
          <div class="owner-left">
            <div data-watch-ch>${avatarHtml(ch.avatar, ch.name, 'owner-avatar')}</div>
            <div class="owner-info" data-watch-ch>
              <span class="owner-name">${esc(ch.name)}</span>
              <span class="owner-subs" id="watchOwnerSubs">${esc(ch.subscribersText || '0 subscribers')}</span>
            </div>
            ${ownerControlsHtml}
          </div>

          <div class="actions-right">
            <div class="segmented-pill">
              <button type="button" id="watchLikeBtn" class="${video.userReaction === 'like' ? 'active' : ''}">
                👍 <span>${esc(video.likeCountText || 'Like')}</span>
              </button>
              <span class="seg-divider"></span>
              <button type="button" id="watchDislikeBtn" class="${video.userReaction === 'dislike' ? 'active' : ''}">👎</button>
            </div>

            <button type="button" class="pill-btn" id="watchShareBtn">↗ Share</button>
            <button type="button" class="pill-btn" id="watchSaveBtn">➕ Save</button>
            ${!video.isOwner ? `<button type="button" class="pill-btn" id="watchThanksBtn">💸 Thanks</button>` : ''}
            ${(video.subtitles || []).length ? `<button type="button" class="pill-btn" id="watchTranscriptBtn">📄 Transcript</button>` : ''}

            ${!membersLocked ? `
              <div class="dropdown-anchor">
                <button type="button" class="pill-btn" id="watchDownloadBtn">⬇ Download</button>
                <div class="menu-popover hidden" id="watchDownloadMenu">
                  <a class="menu-item" href="/api/download/${encodeURIComponent(video.videoId)}?format=mp4" download>🎬 Video (Original MP4)${prefDl === '1080p' ? ' ✓' : ''}</a>
                  <a class="menu-item" href="/api/download/${encodeURIComponent(video.videoId)}?format=mp4&quality=720p" download>🎬 Video (720p MP4)${prefDl === '720p' ? ' ✓' : ''}</a>
                  <a class="menu-item" href="/api/download/${encodeURIComponent(video.videoId)}?format=mp3" download>🎵 Audio (MP3)${prefDl === 'mp3' ? ' ✓' : ''}</a>
                </div>
              </div>
            ` : ''}
          </div>
        </div>

        <div class="superchat-strip ${superchats.length ? '' : 'hidden'}" id="watchSuperchatsStrip">
          ${superchats.map((sc) => `<span class="superchat-pill" style="${sc.color ? `background:${esc(sc.color)};color:#fff;` : ''}">💸 ${esc(sc.amountLabel || '$5')} · ${esc(sc.senderName || 'Fan')}${sc.message ? `: ${esc(sc.message)}` : ''}</span>`).join('')}
        </div>

        <div class="transcript-drawer ${transcriptOpen ? '' : 'hidden'}" id="watchTranscriptDrawer">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong>Transcript</strong>
            <button type="button" class="icon-btn-sm" id="closeTranscriptBtn">&times;</button>
          </div>
          <div id="transcriptLinesBox"></div>
        </div>

        ${chapters.length ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            ${chapters.map((cp) => `<button type="button" class="pill-btn" data-card-seek="${cp.startOffset}" style="height:28px;font-size:12px;">📑 ${esc(cp.timeText)} ${esc(cp.name)}</button>`).join('')}
          </div>
        ` : ''}

        <div class="description-box" id="watchDescBox">
          <div class="desc-stats">
            <span id="watchViewsSpan">${esc(video.viewsText)}</span>
            <span>${esc(video.publishedText)}</span>
            ${(video.tags || []).slice(0, 6).map((t) => `<a href="/results?search_query=${encodeURIComponent(t)}" data-nav="/results?search_query=${encodeURIComponent(t)}" style="color:var(--accent-blue);">#${esc(t)}</a>`).join('')}
          </div>
          <div class="desc-text collapsed" id="watchDescText">${formatDescriptionWithTimestamps(video.description || 'No description.')}</div>
          <button type="button" class="desc-toggle-btn" id="watchDescToggleBtn">...more</button>
        </div>

        ${showCards ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
            ${video.cards.map((c) => `<button type="button" class="pill-btn" data-card-seek="${Number(c.timeSeconds || 0)}" style="height:30px;font-size:12px;">ⓘ ${Number(c.timeSeconds || 0)}s · ${esc(c.title)}</button>`).join('')}
          </div>
        ` : ''}
      `;

      metaSlot.querySelectorAll('[data-card-seek]').forEach((b) => {
        b.addEventListener('click', () => state.player.seekTo(Number(b.dataset.cardSeek)));
      });
      metaSlot.querySelectorAll('[data-watch-ch]').forEach((el) => {
        el.addEventListener('click', () => {
          if (ch.id) navigate(`/channel/${encodeURIComponent(ch.id)}`);
        });
      });

      metaSlot.querySelector('#watchSubBtn')?.addEventListener('click', async () => {
        if (!ch.id) return;
        try {
          if (video.isSubscribed) {
            const res = await API.del(`/api/subscriptions/${encodeURIComponent(ch.id)}`);
            video.isSubscribed = false;
            if (res.subscribersText) ch.subscribersText = res.subscribersText;
            showToast(`Unsubscribed from ${ch.name}`);
          } else {
            const res = await API.post('/api/subscriptions', { channelId: ch.id });
            video.isSubscribed = true;
            if (res.subscribersText) ch.subscribersText = res.subscribersText;
            showToast(`Subscribed to ${ch.name}!`, 'success');
          }
          refreshSidebarSubs();
          renderWatchMeta();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      metaSlot.querySelector('#watchJoinBtn')?.addEventListener('click', () => {
        openMembershipModal(ch, ch.membershipTiers || [], video.membership, async (m) => {
          video.membership = m;
          if (membersLocked) await renderWatchPage(mainEl, video.videoId);
          else renderWatchMeta();
        });
      });

      metaSlot.querySelector('#watchOwnerDelBtn')?.addEventListener('click', () => {
        confirmDeleteVideoModal(video, () => navigate('/'));
      });

      metaSlot.querySelector('#watchLikeBtn').addEventListener('click', async () => {
        const res = await API.post('/api/reactions', { videoId: video.videoId, reaction: 'like' });
        video.userReaction = res.reaction;
        const fresh = await API.get(`/api/video/${encodeURIComponent(video.videoId)}`);
        video.likeCountText = fresh.likeCountText;
        renderWatchMeta();
      });

      metaSlot.querySelector('#watchDislikeBtn').addEventListener('click', async () => {
        const res = await API.post('/api/reactions', { videoId: video.videoId, reaction: 'dislike' });
        video.userReaction = res.reaction;
        const fresh = await API.get(`/api/video/${encodeURIComponent(video.videoId)}`);
        video.likeCountText = fresh.likeCountText;
        renderWatchMeta();
      });

      metaSlot.querySelector('#watchShareBtn').addEventListener('click', openShareAndClipModal);

      metaSlot.querySelector('#watchThanksBtn')?.addEventListener('click', () => {
        let pickedTier = '$5';
        const body = openModal(`Send Super Thanks to ${ch.name || 'Creator'}`, `
          <div class="field-group">
            <label>Amount Tier</label>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              ${['$2', '$5', '$10', '$20', '$50'].map((amt) => `<button type="button" class="pill-btn ${amt === pickedTier ? 'primary' : ''}" data-sc-amt="${amt}">${amt}</button>`).join('')}
            </div>
          </div>
          <div class="field-group">
            <label>Display Name</label>
            <input type="text" id="scAuthorInput" class="input-dark" value="${esc(state.activeChannel?.name || 'Supporter')}" />
          </div>
          <div class="field-group">
            <label>Message (optional)</label>
            <input type="text" id="scMsgInput" class="input-dark" maxlength="140" placeholder="Great video!" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="pill-btn primary" id="scSendBtn">💸 Send Thanks</button>
          </div>
        `);
        body.querySelectorAll('[data-sc-amt]').forEach((b) => {
          b.addEventListener('click', () => {
            pickedTier = b.dataset.scAmt;
            body.querySelectorAll('[data-sc-amt]').forEach((x) => x.classList.remove('primary'));
            b.classList.add('primary');
          });
        });
        body.querySelector('#scSendBtn').addEventListener('click', async () => {
          try {
            await API.post(`/api/videos/${encodeURIComponent(video.videoId)}/superchats`, {
              amountLabel: pickedTier,
              senderName: body.querySelector('#scAuthorInput').value.trim(),
              message: body.querySelector('#scMsgInput').value.trim()
            });
            closeModal();
            showToast('Super Thanks sent!', 'success');
            await refreshSuperchats();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      const drawer = metaSlot.querySelector('#watchTranscriptDrawer');
      const linesBox = metaSlot.querySelector('#transcriptLinesBox');
      const paintTranscript = () => {
        if (!linesBox) return;
        linesBox.innerHTML = transcriptCues.length
          ? transcriptCues.map((c) => `
              <div class="transcript-line" data-tr-sec="${c.sec}">
                <span style="color:var(--accent-blue);min-width:48px;">${Math.floor(c.sec / 60)}:${String(c.sec % 60).padStart(2, '0')}</span>
                <span>${esc(c.label)}</span>
              </div>
            `).join('')
          : `<div class="muted" style="font-size:13px;">No spoken transcript cues detected in VTT file.</div>`;
        linesBox.querySelectorAll('[data-tr-sec]').forEach((row) => {
          row.addEventListener('click', () => state.player.seekTo(Number(row.dataset.trSec || 0)));
        });
      };
      if (transcriptOpen) paintTranscript();
      metaSlot.querySelector('#closeTranscriptBtn')?.addEventListener('click', () => {
        transcriptOpen = false;
        drawer?.classList.add('hidden');
      });
      metaSlot.querySelector('#watchTranscriptBtn')?.addEventListener('click', async () => {
        transcriptOpen = !transcriptOpen;
        drawer?.classList.toggle('hidden', !transcriptOpen);
        if (transcriptOpen && !transcriptCues.length && video.subtitles?.[0]?.url) {
          try {
            const raw = await fetch(video.subtitles[0].url).then((r) => r.text());
            transcriptCues = parseVttCues(raw);
          } catch { transcriptCues = []; }
        }
        if (transcriptOpen) paintTranscript();
      });

      metaSlot.querySelector('#watchSaveBtn').addEventListener('click', () => openSaveToPlaylistModal(video));

      const dlBtn = metaSlot.querySelector('#watchDownloadBtn');
      const dlMenu = metaSlot.querySelector('#watchDownloadMenu');
      dlBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        dlMenu?.classList.toggle('hidden');
      });

      const descText = metaSlot.querySelector('#watchDescText');
      const descToggle = metaSlot.querySelector('#watchDescToggleBtn');
      descToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const collapsed = descText.classList.toggle('collapsed');
        descToggle.textContent = collapsed ? '...more' : 'Show less';
      });
      descText.querySelectorAll('[data-seek-sec]').forEach((a) => {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          state.player.seekTo(Number(a.dataset.seekSec));
        });
      });
    }

    renderWatchMeta();
    refreshSuperchats();
    state.player.onViewUpdatedCallback = (vRes) => {
      if (vRes?.viewsText) {
        video.views = vRes.views;
        video.viewsText = vRes.viewsText;
        const span = document.getElementById('watchViewsSpan');
        if (span) span.textContent = vRes.viewsText;
      }
    };

    const relatedEl = mainEl.querySelector('#watchRelatedList');
    relatedEl.innerHTML = related.length
      ? related.map((r) => `
          <div class="related-card" data-video-id="${esc(r.videoId)}">
            <div class="related-thumb">
              ${r.thumbnail ? `<img src="${esc(r.thumbnail)}" alt="${esc(r.title)}" loading="lazy" />` : ''}
              ${r.duration ? `<span class="duration-badge ${r.isLive ? 'live' : ''}">${esc(r.duration)}</span>` : ''}
            </div>
            <div class="related-meta">
              <div class="related-title">${esc(r.title)}</div>
              <div class="related-sub">${esc(r.channelName)}</div>
              <div class="related-sub">${esc([r.viewsText, r.publishedText].filter(Boolean).join(' · '))}</div>
            </div>
          </div>
        `).join('')
      : `<div class="muted">No other videos uploaded yet.</div>`;
    bindVideoCardClicks(relatedEl, related);

    const cmtSlot = mainEl.querySelector('#watchCommentsSlot');
    if (video.madeForKids || video.commentsMode === 'off') {
      cmtSlot.innerHTML = `<div class="muted" style="padding:18px 0;">Comments are turned off for this video.</div>`;
    } else {
      await renderCommentsWidget(cmtSlot, {
        targetType: 'video',
        targetId: video.videoId,
        channelId: ch.id || '',
        customEmojis: ch.customEmojis || []
      });
    }
  }

  function formatDescriptionWithTimestamps(text) {
    const escaped = esc(text);
    return escaped.replace(/\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b/g, (match, h, m, s) => {
      const total = (Number(h || 0) * 3600) + (Number(m) * 60) + Number(s);
      return `<a href="#" data-seek-sec="${total}" style="color:var(--accent-blue);">${match}</a>`;
    });
  }

  async function renderLibraryPage(mainEl, mode) {
    mainEl.innerHTML = `<div class="page-container"><div class="muted">Loading...</div></div>`;

    if (mode === 'history') {
      const { history } = await API.get('/api/history');
      mainEl.innerHTML = `
        <div class="page-container">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;">
            <h1 style="margin:0;">Watch History</h1>
            ${history.length ? `<button type="button" class="pill-btn" id="clearHistoryBtn">🗑 Clear All History</button>` : ''}
          </div>
          ${history.length ? `<div class="video-grid">${history.map(renderVideoCardHTML).join('')}</div>` : `<p class="muted">Your watch history is empty.</p>`}
        </div>
      `;
      mainEl.querySelector('#clearHistoryBtn')?.addEventListener('click', async () => {
        await API.del('/api/history');
        renderLibraryPage(mainEl, 'history');
      });
      bindVideoCardClicks(mainEl, history);
    } else if (mode === 'watch-later') {
      const { videos } = await API.get('/api/watch-later');
      mainEl.innerHTML = `
        <div class="page-container">
          <h1 style="margin-top:0;">Watch Later (${videos.length})</h1>
          ${videos.length ? `<div class="video-grid">${videos.map(renderVideoCardHTML).join('')}</div>` : `<p class="muted">No videos saved in Watch Later yet.</p>`}
        </div>
      `;
      bindVideoCardClicks(mainEl, videos);
    } else if (mode === 'liked') {
      const { videos } = await API.get('/api/likes');
      mainEl.innerHTML = `
        <div class="page-container">
          <h1 style="margin-top:0;">Liked Videos (${videos.length})</h1>
          ${videos.length ? `<div class="video-grid">${videos.map(renderVideoCardHTML).join('')}</div>` : `<p class="muted">Videos you like will appear here.</p>`}
        </div>
      `;
      bindVideoCardClicks(mainEl, videos);
    } else if (mode === 'playlists') {
      const { playlists } = await API.get('/api/playlists');
      mainEl.innerHTML = `
        <div class="page-container">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;">
            <h1 style="margin:0;">Your Playlists</h1>
            <button type="button" class="pill-btn primary" id="newPlPageBtn">+ New Playlist</button>
          </div>
          ${playlists.length ? `
            <div style="display:grid;gap:24px;">
              ${playlists.map((pl) => `
                <div class="studio-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
                    <h3 style="margin:0;">${esc(pl.name)} <span class="muted" style="font-size:13px;">(${pl.itemCount} videos)</span></h3>
                    <button type="button" class="pill-btn" data-del-pl="${pl.id}">🗑 Delete Playlist</button>
                  </div>
                  ${pl.items.length ? `<div class="video-grid">${pl.items.map(renderVideoCardHTML).join('')}</div>` : `<p class="muted">Empty playlist.</p>`}
                </div>
              `).join('')}
            </div>
          ` : `<p class="muted">Create playlists to organize videos.</p>`}
        </div>
      `;
      mainEl.querySelector('#newPlPageBtn').addEventListener('click', async () => {
        const name = window.prompt('Playlist name:');
        if (!name) return;
        await API.post('/api/playlists', { name });
        renderLibraryPage(mainEl, 'playlists');
      });
      mainEl.querySelectorAll('[data-del-pl]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await API.del(`/api/playlists/${btn.dataset.delPl}`);
          renderLibraryPage(mainEl, 'playlists');
        });
      });
      bindVideoCardClicks(mainEl, playlists.flatMap((p) => p.items));
    } else if (mode === 'subscriptions') {
      const { videos, subscriptions } = await API.get('/api/subscriptions/feed');
      mainEl.innerHTML = `
        <div class="page-container">
          <h1 style="margin-top:0;">Subscriptions</h1>
          ${subscriptions.length ? `
            <div style="display:flex;gap:12px;overflow-x:auto;padding-bottom:14px;margin-bottom:20px;">
              ${subscriptions.map((s) => `
                <button type="button" class="pill-btn" data-channel-id="${esc(s.channel_id)}">
                  ${avatarHtml(s.avatar, s.name, 'sub-avatar-xs')} ${esc(s.name)}
                </button>
              `).join('')}
            </div>
          ` : `<p class="muted">Subscribe to channels on LarpTube to see their uploads here.</p>`}
          <div class="video-grid">${videos.map(renderVideoCardHTML).join('')}</div>
        </div>
      `;
      bindVideoCardClicks(mainEl, videos);
    } else if (mode === 'community') {
      const { posts } = await API.get('/api/posts');
      mainEl.innerHTML = `
        <div class="page-container">
          <div style="display:flex;justify-content:space-between;align-items:center;max-width:680px;margin-bottom:18px;">
            <h1 style="margin:0;">Community Posts</h1>
            <button type="button" class="pill-btn primary" id="globalNewPostBtn">+ Create Post</button>
          </div>
          <div class="posts-feed">
            ${posts.length ? posts.map((p) => {
              const owner = Boolean(p.isOwner || state.ownedChannelIds?.has(p.channelId));
              return renderPostCardHTML(p, Boolean(owner || p.hasMembership), owner);
            }).join('') : `<p class="muted">No community posts yet.</p>`}
          </div>
        </div>
      `;
      mainEl.querySelector('#globalNewPostBtn').addEventListener('click', () => {
        openCreatePostModal(state.settings.active_channel_id, () => renderLibraryPage(mainEl, 'community'));
      });
      bindPostAndCardInteractions(mainEl, { posts, activeMembership: false }, { isOwner: false, id: state.settings.active_channel_id });
    } else if (mode === 'your-videos') {
      const chId = state.settings.active_channel_id || state.activeChannel?.id;
      if (!chId) {
        mainEl.innerHTML = `<div class="page-container"><div class="empty-hero"><h2>Your Videos</h2><p>Create or select a channel to manage your uploads.</p><button type="button" class="pill-btn primary" id="yvCreateCh">+ Create Channel</button></div></div>`;
        mainEl.querySelector('#yvCreateCh').addEventListener('click', () => openCreateChannelModal(() => routeCurrentPath()));
        return;
      }
      const res = await API.get(`/api/studio/overview?channelId=${encodeURIComponent(chId)}`);
      const videos = res.videos || [];
      mainEl.innerHTML = `
        <div class="page-container">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;flex-wrap:wrap;gap:10px;">
            <div>
              <h1 style="margin:0;">Your Videos (${videos.length})</h1>
              <div class="muted" style="font-size:13px;">Manage your channel uploads or open full tools in LarpTube Studio</div>
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" class="pill-btn" id="yvQueueBtn">≣ Queue (${state.queue.length})</button>
              <a class="pill-btn primary" href="${esc(state.ports.studioUrl)}?tab=content" target="_blank">🎬 Open in LT Studio</a>
            </div>
          </div>
          ${videos.length ? `<div class="video-grid">${videos.map(renderVideoCardHTML).join('')}</div>` : `<p class="muted">No videos uploaded yet.</p>`}
        </div>
      `;
      mainEl.querySelector('#yvQueueBtn')?.addEventListener('click', openQueueModal);
      bindVideoCardClicks(mainEl, videos);
    } else if (mode === 'downloads') {
      const [wlRes, feedRes] = await Promise.all([API.get('/api/watch-later'), API.get('/api/feed?sort=latest')]);
      const items = [];
      const seen = new Set();
      for (const v of [...(wlRes.videos || []), ...(feedRes.videos || [])]) {
        if (!seen.has(v.videoId)) {
          seen.add(v.videoId);
          items.push(v);
        }
      }
      mainEl.innerHTML = `
        <div class="page-container">
          <h1 style="margin-top:0;">Downloads & Offline Files</h1>
          <p class="muted" style="margin-top:0;">Download clean MP4 video or MP3 audio directly to your device.</p>
          ${items.length ? `
            <div style="display:grid;gap:12px;max-width:920px;">
              ${items.slice(0, 30).map((v) => `
                <div style="display:flex;align-items:center;gap:14px;background:var(--bg-secondary);border:1px solid var(--border-subtle);border-radius:12px;padding:10px 14px;flex-wrap:wrap;">
                  <img src="${esc(v.thumbnail || '')}" alt="" style="width:120px;height:68px;border-radius:8px;object-fit:cover;background:#272727;" />
                  <div style="flex:1;min-width:200px;">
                    <div style="font-weight:600;">${esc(v.title)}</div>
                    <div class="muted" style="font-size:12px;">${esc(v.channelName)} · ${esc(v.duration)}</div>
                  </div>
                  <div style="display:flex;gap:8px;">
                    <a class="pill-btn primary" href="/api/download/${encodeURIComponent(v.videoId)}?format=mp4">⬇ MP4</a>
                    <a class="pill-btn" href="/api/download/${encodeURIComponent(v.videoId)}?format=mp3">🎵 MP3</a>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : `<p class="muted">No downloadable videos available yet.</p>`}
        </div>
      `;
    } else if (mode === 'reports') {
      const { reports } = await API.get('/api/reports');
      mainEl.innerHTML = `
        <div class="page-container" style="max-width:940px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;">
            <div>
              <h1 style="margin:0;">Report history</h1>
              <div class="muted" style="font-size:13px;">Videos, comments, and channels you've reported on LarpTube</div>
            </div>
            <button type="button" class="pill-btn primary" id="newReportBtn">+ Report Content</button>
          </div>
          ${reports.length ? `
            <div style="display:grid;gap:10px;">
              ${reports.map((r) => `
                <div style="display:flex;justify-content:space-between;align-items:center;background:var(--bg-secondary);border:1px solid var(--border-subtle);border-radius:10px;padding:12px 16px;gap:12px;flex-wrap:wrap;">
                  <div>
                    <div style="font-weight:600;">${esc(r.targetTitle || r.targetId)} <span class="chip" style="padding:2px 8px;font-size:11px;">${esc(r.targetType)}</span></div>
                    <div class="muted" style="font-size:13px;">Reason: ${esc(r.reason)}${r.details ? ` — ${esc(r.details)}` : ''}</div>
                    <div class="muted" style="font-size:11px;margin-top:4px;">${esc(r.reportedText)} · Status: <span style="color:#4ce369;">${esc(r.status)}</span></div>
                  </div>
                  <button type="button" class="pill-btn" data-del-rep="${esc(r.id)}">Remove</button>
                </div>
              `).join('')}
            </div>
          ` : `<p class="muted">You haven't submitted any reports yet.</p>`}
        </div>
      `;
      mainEl.querySelector('#newReportBtn').addEventListener('click', () => {
        const tid = window.prompt('Enter Video / Channel ID or URL to report:') || '';
        if (!tid.trim()) return;
        openReportModal('video', tid.trim(), tid.trim());
      });
      mainEl.querySelectorAll('[data-del-rep]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await API.del(`/api/reports/${encodeURIComponent(btn.dataset.delRep)}`);
          renderLibraryPage(mainEl, 'reports');
        });
      });
    }
  }

  function applyHeadMetaTag(selector, attrName, attrVal, content) {
    let el = document.head.querySelector(selector);
    if (!content) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement(selector.startsWith('link') ? 'link' : 'meta');
      if (selector.startsWith('link')) el.setAttribute('rel', 'canonical');
      else el.setAttribute(attrName, attrVal);
      document.head.appendChild(el);
    }
    el.setAttribute(selector.startsWith('link') ? 'href' : 'content', content);
  }

  async function syncSeoForRoute(fullPath) {
    try {
      const m = await API.get(`/api/seo?app=LarpTube&path=${encodeURIComponent(fullPath)}`);
      if (m.title) document.title = m.title;
      applyHeadMetaTag('meta[name="description"]', 'name', 'description', m.description);
      applyHeadMetaTag('meta[name="keywords"]', 'name', 'keywords', m.keywords);
      applyHeadMetaTag('meta[name="robots"]', 'name', 'robots', m.robots);
      applyHeadMetaTag('link[rel="canonical"]', 'rel', 'canonical', m.canonical);
      applyHeadMetaTag('meta[property="og:title"]', 'property', 'og:title', m.title);
      applyHeadMetaTag('meta[property="og:description"]', 'property', 'og:description', m.description);
      applyHeadMetaTag('meta[property="og:url"]', 'property', 'og:url', m.canonical);
      applyHeadMetaTag('meta[property="og:type"]', 'property', 'og:type', m.ogType);
      applyHeadMetaTag('meta[property="og:image"]', 'property', 'og:image', m.ogImage);
      let ldEl = document.getElementById('dynamicJsonLd');
      if (m.jsonLd) {
        if (!ldEl) {
          ldEl = document.createElement('script');
          ldEl.type = 'application/ld+json';
          ldEl.id = 'dynamicJsonLd';
          document.head.appendChild(ldEl);
        }
        ldEl.textContent = JSON.stringify(m.jsonLd);
      }
    } catch { /* ignore */ }
  }

  function updateSidebarActiveRoute(pathname) {
    document.querySelectorAll('.sidebar .nav-item[data-nav]').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === pathname);
    });
  }

  async function renderExplorePage(mainEl, topic = 'Music') {
    const iconMap = {
      Music: '🎵',
      Gaming: '🎮',
      Podcasts: '🎙️',
      Live: '📡',
      Coding: '💻',
      Education: '🎓'
    };
    const safeTopic = CATEGORIES.includes(topic) ? topic : 'Music';
    const [trendRes, latestRes] = await Promise.all([
      API.get(`/api/feed?category=${encodeURIComponent(safeTopic)}&sort=trending`),
      API.get(`/api/feed?category=${encodeURIComponent(safeTopic)}&sort=latest`)
    ]);
    const trending = trendRes.videos || [];
    const latest = latestRes.videos || [];
    const shorts = trendRes.shorts || [];

    mainEl.innerHTML = `
      <div class="page-container">
        <div class="explore-banner-header">
          <div class="explore-topic-icon">${iconMap[safeTopic] || '🧭'}</div>
          <div>
            <h1 style="margin:0 0 4px;">${esc(safeTopic)}</h1>
            <div class="muted">${esc(safeTopic)} videos &amp; creators on LarpTube</div>
          </div>
        </div>
        ${trending.length ? `
          <h3 style="margin-top:0;">Trending in ${esc(safeTopic)}</h3>
          <div class="video-grid" style="margin-bottom:28px;">${trending.slice(0, 8).map(renderVideoCardHTML).join('')}</div>
          <h3>Latest Uploads</h3>
          <div class="video-grid">${latest.map(renderVideoCardHTML).join('')}</div>
        ` : `
          <div class="empty-hero">
            <h2>No ${esc(safeTopic)} videos yet</h2>
            <p class="muted">Upload a video under category <strong>${esc(safeTopic)}</strong> in LarpTube Studio to populate this Explore hub.</p>
            <a class="pill-btn primary" href="${esc(state.ports.studioUrl)}" target="_blank">🎬 Open LarpTube Studio</a>
          </div>
        `}
      </div>
    `;
    bindVideoCardClicks(mainEl, [...trending, ...latest, ...shorts]);
  }

  async function routeCurrentPath() {
    await refreshActiveChannelUI();
    const url = new URL(window.location.href);
    const p = url.pathname;
    const mainEl = document.getElementById('mainContent');
    updateSidebarActiveRoute(p);
    document.querySelectorAll('[data-explore-cat]').forEach((b) => {
      b.classList.toggle('active', p === `/explore/${b.dataset.exploreCat}`);
    });
    syncSeoForRoute(url.pathname + url.search);

    if (p === '/shorts') {
      if (state.player?.currentVideo && !state.player.getActiveMedia().paused) {
        state.player.getActiveMedia().pause();
      }
      if (state.player?.mini) {
        state.player.mini = false;
        state.player.miniDock.classList.add('hidden');
        state.player.park();
      }
    } else if (p !== '/watch' && state.player?.currentVideo && !state.player.getActiveMedia().paused && !state.player.mini) {
      state.player.mini = true;
      state.player.miniDock.classList.remove('hidden');
      state.player.mountTo(state.player.miniStage);
    }

    if (p === '/' || p === '') {
      const cat = url.searchParams.get('category');
      if (cat && CATEGORIES.includes(cat)) state.activeCategory = cat;
      await renderHomePage(mainEl);
    } else if (p === '/settings') {
      await renderSettingsPage(mainEl, url.searchParams.get('section') || 'playback');
    } else if (p.startsWith('/explore/')) {
      const topic = decodeURIComponent(p.replace('/explore/', '').split('/')[0] || 'Music');
      await renderExplorePage(mainEl, topic);
    } else if (p === '/results') await renderSearchPage(mainEl, url.searchParams.get('search_query') || '', url.searchParams.get('filter') || 'all');
    else if (p === '/watch') await renderWatchPage(mainEl, url.searchParams.get('v'));
    else if (p === '/shorts') await window.YTApp.renderShortsPlayerPage(mainEl, url.searchParams.get('v') || '');
    else if (p.startsWith('/channel/')) {
      const parts = p.replace('/channel/', '').split('/').filter(Boolean);
      await renderChannelPage(mainEl, decodeURIComponent(parts[0] || ''), parts[1] || 'home');
    } else if (p.startsWith('/@')) {
      const parts = p.slice(1).split('/').filter(Boolean);
      await renderChannelPage(mainEl, decodeURIComponent(parts[0] || ''), parts[1] || 'home');
    } else if (p === '/feed/history') await renderLibraryPage(mainEl, 'history');
    else if (p === '/feed/watch-later') await renderLibraryPage(mainEl, 'watch-later');
    else if (p === '/feed/liked') await renderLibraryPage(mainEl, 'liked');
    else if (p === '/feed/playlists') await renderLibraryPage(mainEl, 'playlists');
    else if (p === '/feed/subscriptions') await renderLibraryPage(mainEl, 'subscriptions');
    else if (p === '/feed/community') await renderLibraryPage(mainEl, 'community');
    else if (p === '/feed/your-videos') await renderLibraryPage(mainEl, 'your-videos');
    else if (p === '/feed/downloads') await renderLibraryPage(mainEl, 'downloads');
    else if (p === '/feed/reports') await renderLibraryPage(mainEl, 'reports');
    else await renderHomePage(mainEl);
  }

  function setupMastheadAndShortcuts() {
    const shell = document.getElementById('appShell');
    document.getElementById('guideToggleBtn').addEventListener('click', () => {
      if (window.innerWidth <= 760) shell.classList.toggle('mobile-open');
      else shell.classList.toggle('sidebar-mini');
    });

    const goYouChannel = () => {
      if (state.settings.active_channel_id) {
        navigate(`/channel/${encodeURIComponent(state.settings.active_channel_id)}`);
      } else {
        navigate('/feed/history');
      }
    };
    document.getElementById('miniYouNavBtn')?.addEventListener('click', goYouChannel);
    document.getElementById('sidebarYouHeaderBtn')?.addEventListener('click', goYouChannel);
    document.getElementById('sidebarYourChannelBtn')?.addEventListener('click', goYouChannel);

    document.getElementById('sidebarSubsToggleBtn')?.addEventListener('click', () => {
      state.subsExpanded = !state.subsExpanded;
      refreshSidebarSubs();
    });

    document.getElementById('exploreShowMoreBtn')?.addEventListener('click', (e) => {
      const wrap = document.getElementById('exploreMoreWrap');
      if (!wrap) return;
      const nowHidden = wrap.classList.toggle('hidden');
      const lbl = e.currentTarget.querySelector('.nav-label');
      if (lbl) lbl.textContent = nowHidden ? 'Show more' : 'Show less';
    });

    document.querySelectorAll('[data-explore-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.exploreCat || 'Music';
        navigate(`/explore/${encodeURIComponent(cat)}`);
      });
    });

    document.querySelectorAll('[data-footer-info]').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const topic = a.textContent.trim();
        openModal(`LarpTube — ${topic}`, `
          <p style="margin-top:0;line-height:1.6;"><strong>LarpTube</strong> is a 100% ad-free standalone creator ecosystem comprising LarpTube (:3000), LarpTube Kids (:3001), LarpTube Music (:3002), and LarpTube Studio (:3003).</p>
          <p class="muted" style="line-height:1.5;">Zero pre-loaded third-party ads or paid Premium lockouts — creators own their channels, community posts, Content ID checks, and free VIP supporter tiers.</p>
        `);
      });
    });

    document.addEventListener('click', (e) => {
      const navLink = e.target.closest('[data-nav]');
      if (navLink) {
        e.preventDefault();
        document.querySelectorAll('.menu-popover').forEach((m) => m.classList.add('hidden'));
        navigate(navLink.getAttribute('data-nav'));
      }
    });

    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('clearSearchBtn');
    const sugBox = document.getElementById('suggestionsDropdown');
    const hideSuggestions = () => sugBox.classList.add('hidden');

    searchInput.addEventListener('input', () => {
      const q = searchInput.value.trim();
      clearBtn.classList.toggle('hidden', !searchInput.value);
      clearTimeout(state.suggestionsTimer);
      if (!q) return hideSuggestions();
      state.suggestionsTimer = setTimeout(async () => {
        try {
          const { suggestions } = await API.get(`/api/suggestions?q=${encodeURIComponent(q)}`);
          if (!suggestions?.length || document.activeElement !== searchInput) return hideSuggestions();
          state.suggestionIndex = -1;
          sugBox.innerHTML = suggestions.map((s) => `<div class="suggestion-item" role="option" data-sug="${esc(s)}"><span>🔍</span><span>${esc(s)}</span></div>`).join('');
          sugBox.classList.remove('hidden');
          sugBox.querySelectorAll('.suggestion-item').forEach((item) => {
            item.addEventListener('mousedown', () => {
              searchInput.value = item.dataset.sug;
              hideSuggestions();
              navigate(`/results?search_query=${encodeURIComponent(item.dataset.sug)}`);
            });
          });
        } catch {
          hideSuggestions();
        }
      }, 150);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (sugBox.classList.contains('hidden')) return;
      const items = [...sugBox.querySelectorAll('.suggestion-item')];
      if (!items.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.suggestionIndex = (state.suggestionIndex + 1) % items.length;
        items.forEach((el, idx) => el.classList.toggle('active', idx === state.suggestionIndex));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.suggestionIndex = state.suggestionIndex <= 0 ? items.length - 1 : state.suggestionIndex - 1;
        items.forEach((el, idx) => el.classList.toggle('active', idx === state.suggestionIndex));
      } else if (e.key === 'Escape') {
        hideSuggestions();
      } else if (e.key === 'Enter' && state.suggestionIndex >= 0 && items[state.suggestionIndex]) {
        e.preventDefault();
        const picked = items[state.suggestionIndex].dataset.sug || '';
        searchInput.value = picked;
        hideSuggestions();
        if (picked) navigate(`/results?search_query=${encodeURIComponent(picked)}`);
      }
    });

    searchInput.addEventListener('blur', () => setTimeout(hideSuggestions, 150));
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearBtn.classList.add('hidden');
      hideSuggestions();
      searchInput.focus();
    });

    document.getElementById('searchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = searchInput.value.trim();
      hideSuggestions();
      if (q) navigate(`/results?search_query=${encodeURIComponent(q)}`);
    });

    document.getElementById('voiceSearchBtn').addEventListener('click', () => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) return showToast('Voice search is not supported in this browser.', 'info');
      const rec = new SR();
      rec.lang = 'en-US';
      rec.onresult = (ev) => {
        const t = ev.results?.[0]?.[0]?.transcript;
        if (t) {
          searchInput.value = t;
          navigate(`/results?search_query=${encodeURIComponent(t)}`);
        }
      };
      rec.start();
    });

    const notifBtn = document.getElementById('notifBellBtn');
    const notifPop = document.getElementById('notifPopover');
    const qsBtn = document.getElementById('customizeAppBtn');
    const qsPop = document.getElementById('quickSettingsPopover');
    const createBtn = document.getElementById('createMenuBtn');
    const createPop = document.getElementById('createMenuPopover');
    const profBtn = document.getElementById('profileMenuBtn');
    const profPop = document.getElementById('profileMenuPopover');

    notifBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      qsPop?.classList.add('hidden');
      createPop.classList.add('hidden');
      profPop.classList.add('hidden');
      const willOpen = notifPop?.classList.contains('hidden');
      notifPop?.classList.toggle('hidden');
      if (willOpen) refreshNotifications();
    });
    qsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      notifPop?.classList.add('hidden');
      createPop.classList.add('hidden');
      profPop.classList.add('hidden');
      renderQuickSettingsMenu();
      qsPop.classList.toggle('hidden');
    });
    createBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      notifPop?.classList.add('hidden');
      qsPop?.classList.add('hidden');
      profPop.classList.add('hidden');
      createPop.classList.toggle('hidden');
    });
    profBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      notifPop?.classList.add('hidden');
      qsPop?.classList.add('hidden');
      createPop.classList.add('hidden');
      profPop.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#quickSettingsPopover')) qsPop?.classList.add('hidden');
      if (!e.target.closest('#notifAnchor')) notifPop?.classList.add('hidden');
      if (!e.target.closest('#watchDownloadMenu')) document.getElementById('watchDownloadMenu')?.classList.add('hidden');
      createPop.classList.add('hidden');
      profPop.classList.add('hidden');
    });

    document.getElementById('googleAuthActionBtn')?.addEventListener('click', () => {
      profPop.classList.add('hidden');
      handleGoogleAuthClick(state.authStatus || {});
    });

    createPop.querySelectorAll('[data-create="post"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        createPop.classList.add('hidden');
        openCreatePostModal(state.settings.active_channel_id, () => navigate('/feed/community'));
      });
    });
    createPop.querySelectorAll('[data-create="playlist"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        createPop.classList.add('hidden');
        const body = openModal('Create Playlist', `
          <div class="field-group"><label>Playlist title</label><input type="text" id="newTopPlTitle" class="input-dark" placeholder="e.g. Favorites" /></div>
          <div class="field-group"><label>Visibility</label>
            <select id="newTopPlVis" class="select-dark">
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="pill-btn" id="newTopPlCancel">Cancel</button>
            <button type="button" class="pill-btn primary" id="newTopPlSave">Create</button>
          </div>
        `);
        body.querySelector('#newTopPlCancel').addEventListener('click', closeModal);
        body.querySelector('#newTopPlSave').addEventListener('click', async () => {
          const name = body.querySelector('#newTopPlTitle').value.trim();
          if (!name) return showToast('Enter a playlist title', 'error');
          await API.post('/api/playlists', { name, visibility: body.querySelector('#newTopPlVis').value });
          closeModal();
          showToast(`Playlist "${name}" created!`, 'success');
          navigate('/feed/playlists');
        });
      });
    });

    document.getElementById('viewMyChannelBtn').addEventListener('click', () => {
      profPop.classList.add('hidden');
      if (state.settings.active_channel_id) {
        navigate(`/channel/${encodeURIComponent(state.settings.active_channel_id)}`);
      } else {
        openCreateChannelModal((ch) => navigate(`/channel/${encodeURIComponent(ch.id)}`));
      }
    });
    document.getElementById('switchChannelBtn').addEventListener('click', () => {
      profPop.classList.add('hidden');
      openSwitchOrCreateChannelModal((ch) => {
        if (ch?.id) navigate(`/channel/${encodeURIComponent(ch.id)}`);
      });
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;

      if (window.location.pathname === '/shorts') {
        if (e.key === 'ArrowDown') { e.preventDefault(); document.getElementById('shNextBtn')?.click(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); document.getElementById('shPrevBtn')?.click(); return; }
      }

      if (!state.player?.currentVideo) return;
      const key = e.key.toLowerCase();
      if (key === ' ' || key === 'k') { e.preventDefault(); state.player.togglePlay(); }
      else if (key === 'j') { e.preventDefault(); state.player.seekBy(-10); }
      else if (key === 'l') { e.preventDefault(); state.player.seekBy(10); }
      else if (key === 'arrowleft') { e.preventDefault(); state.player.seekBy(-5); }
      else if (key === 'arrowright') { e.preventDefault(); state.player.seekBy(5); }
      else if (key === 'f') { e.preventDefault(); state.player.toggleFullscreen(); }
      else if (key === 'm') { e.preventDefault(); state.player.toggleMute(); }
      else if (key === 't') { e.preventDefault(); state.player.toggleTheater(); }
      else if (key === 'i') { e.preventDefault(); state.player.toggleMiniPlayer(true); }
      else if (key === 'a') { e.preventDefault(); state.player.toggleAudioOnly(); }
      else if (/^[0-9]$/.test(key)) {
        const dur = state.player.getActiveMedia().duration || 0;
        if (dur) state.player.seekTo((Number(key) / 10) * dur);
      }
    });

    window.addEventListener('popstate', routeCurrentPath);
  }

  async function refreshAuthStatusUI() {
    try {
      const auth = await API.get('/api/auth/status');
      state.authStatus = auth;
      const btn = document.getElementById('googleAuthActionBtn');
      if (btn) {
        btn.textContent = auth.authenticated
          ? `✅ ${auth.user?.email || 'Google Account'} (Sign out)`
          : (auth.googleConfigured ? '🔐 Sign in with Google' : '🔐 Connect Google Auth (.env)');
      }
      return auth;
    } catch {
      return null;
    }
  }

  function handleGoogleAuthClick(auth) {
    if (auth?.authenticated) {
      API.post('/api/auth/logout', {}).then(async () => {
        showToast('Signed out of Google session', 'info');
        await refreshAuthStatusUI();
        await routeCurrentPath();
      });
      return;
    }
    if (auth?.googleConfigured) {
      window.location.href = '/api/auth/google?from=main';
      return;
    }
    const redir = auth?.redirectUri || `${window.location.origin}/api/auth/google/callback`;
    const body = openModal('Google OAuth 2.0 Sign-In Setup', `
      <p class="muted" style="margin-top:0;line-height:1.5;">To enable <strong>Sign in with Google</strong>, add your OAuth 2.0 Web Client credentials in <code>.env</code> and restart the server:</p>
      <pre style="background:#181818;border:1px solid #303030;border-radius:10px;padding:12px;overflow:auto;font-size:12px;color:#3ea6ff;">GOOGLE_AUTH_ENABLED=true\nGOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com\nGOOGLE_CLIENT_SECRET=your-client-secret\nGOOGLE_REDIRECT_URI=${esc(redir)}</pre>
      <p class="muted" style="font-size:12px;">Full step-by-step instructions are in <code>docs/API_SETUP.md</code>.</p>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button type="button" class="pill-btn" id="gSetupCopyBtn">Copy Redirect URI</button>
        <button type="button" class="pill-btn primary" id="gSetupOkBtn">Got it</button>
      </div>
    `);
    body.querySelector('#gSetupCopyBtn').addEventListener('click', () => {
      navigator.clipboard?.writeText(redir);
      showToast('Redirect URI copied!', 'success');
    });
    body.querySelector('#gSetupOkBtn').addEventListener('click', closeModal);
  }

  async function init() {
    state.player = new ProPlayer();
    setupMastheadAndShortcuts();
    try {
      const { settings } = await API.get('/api/settings');
      state.settings = settings;
      state.player.setSpeed(settings.default_speed || 1);
    } catch { /* defaults */ }
    applySettingsToUI();
    await Promise.all([refreshPortsUI(), refreshActiveChannelUI(), refreshSidebarSubs(), refreshAuthStatusUI(), refreshNotifications()]);
    const u = new URL(window.location.href);
    if (u.searchParams.get('auth') === 'google_ok') {
      showToast('Signed in with Google!', 'success');
      u.searchParams.delete('auth');
      history.replaceState({}, '', u.pathname + u.search);
    } else if (u.searchParams.get('auth_error')) {
      showToast(`Google Sign-In error: ${u.searchParams.get('auth_error')}`, 'error');
      u.searchParams.delete('auth_error');
      history.replaceState({}, '', u.pathname + u.search);
    }
    await routeCurrentPath();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
