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
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      return data;
    },
    get: (u) => API.request(u),
    post: (u, b) => API.request(u, { method: 'POST', body: b }),
    patch: (u, b) => API.request(u, { method: 'PATCH', body: b })
  };

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }
  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.getElementById('toastStack').appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  const state = {
    tab: 'home',
    genre: 'All',
    searchQ: '',
    activePlaylistId: null,
    activeArtistName: '',
    tracks: [],
    artists: [],
    playlists: [],
    likedSongs: [],
    reactionsMap: {},
    queue: [],
    qIndex: -1,
    qTab: 'upnext',
    mode: 'song', // song | video
    overlayOpen: false,
    loop: false,
    shuffle: false,
    theme: (() => { try { return localStorage.getItem('lt_music_theme') || 'dark'; } catch { return 'dark'; } })(),
    audio: new Audio()
  };

  let MOODS = ['All', 'Energize', 'Feel good', 'Relax', 'Workout', 'Party', 'Commute', 'Romance', 'Sad', 'Focus', 'Sleep', 'Lo-Fi', 'Pop', 'Hip-Hop', 'Electronic', 'Rock', 'Chill'];
  const DEFAULT_COVER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='320' viewBox='0 0 320 320'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%2328182a'/%3E%3Cstop offset='100%25' stop-color='%23101016'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='320' height='320' fill='url(%23g)'/%3E%3Ccircle cx='160' cy='160' r='54' fill='%23ff0033' fill-opacity='0.18'/%3E%3Cpath d='M182 114v76a22 22 0 1 1-14-20.5V130h-32v66a22 22 0 1 1-14-20.5V114h60z' fill='%23ffffff' fill-opacity='0.86'/%3E%3C/svg%3E";
  const coverSrc = (item) => (item && item.thumbnail) || DEFAULT_COVER;

  function applyTheme(t) {
    state.theme = t === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    const btn = document.getElementById('ymThemeBtn');
    if (btn) btn.textContent = state.theme === 'light' ? '☀️' : '🌙';
    try { localStorage.setItem('lt_music_theme', state.theme); } catch {}
  }

  function setOverlayOpen(open) {
    state.overlayOpen = Boolean(open);
    document.getElementById('ymPlayerOverlay')?.classList.toggle('hidden', !state.overlayOpen);
    const exp = document.getElementById('ymExpandBtn');
    if (exp) exp.textContent = state.overlayOpen ? '▼' : '▲';
  }

  function syncModeButtons(mode) {
    state.mode = mode === 'video' ? 'video' : 'song';
    document.getElementById('svSongBtn')?.classList.toggle('active', state.mode !== 'video');
    document.getElementById('svVideoBtn')?.classList.toggle('active', state.mode === 'video');
    document.getElementById('ymMediaBox')?.classList.toggle('video-mode', state.mode === 'video');
  }

  function syncReactionButtons(track) {
    const react = track ? (state.reactionsMap[track.videoId] || track.userReaction || '') : '';
    document.getElementById('ymLikeBtn')?.classList.toggle('ym-bar-btn-active', react === 'like');
    document.getElementById('ymDislikeBtn')?.classList.toggle('ym-bar-btn-active', react === 'dislike');
  }

  function seekWhenReady(el, curTime) {
    if (!(curTime > 0)) return;
    const apply = () => {
      try { el.currentTime = el.duration ? Math.min(el.duration, curTime) : curTime; } catch {}
    };
    if (el.readyState >= 1) apply();
    else el.addEventListener('loadedmetadata', apply, { once: true });
  }

  function activeMediaEl() {
    const vid = document.getElementById('npVideoEl');
    return state.mode === 'video' ? vid : state.audio;
  }

  function playTrack(idx) {
    const track = state.queue[idx];
    if (!track) return;
    state.qIndex = idx;

    const bar = document.getElementById('ymBottomBar');
    bar.classList.remove('hidden');
    document.getElementById('ymBarThumb').src = coverSrc(track);
    document.getElementById('ymBarTitle').textContent = track.title;
    document.getElementById('ymBarArtist').textContent = track.musicArtist || track.channelName;

    document.getElementById('npCoverArt').src = coverSrc(track);
    document.getElementById('npTitle').textContent = track.title;
    document.getElementById('npArtist').textContent = `${track.musicArtist || track.channelName}${track.musicAlbum ? ` · ${track.musicAlbum}` : ''}`;

    syncModeButtons(state.mode);
    syncReactionButtons(track);
    const vid = document.getElementById('npVideoEl');
    state.audio.pause();
    vid.pause();

    if (state.mode === 'video') {
      document.getElementById('npCoverArt').classList.add('hidden');
      vid.classList.remove('hidden');
      vid.src = `/api/stream/${encodeURIComponent(track.videoId)}`;
      vid.loop = state.loop;
      vid.play().catch(() => {});
    } else {
      vid.classList.add('hidden');
      document.getElementById('npCoverArt').classList.remove('hidden');
      state.audio.src = `/api/stream/${encodeURIComponent(track.videoId)}${track.audioUrl ? '?kind=audio' : ''}`;
      state.audio.loop = state.loop;
      state.audio.play().catch(() => {});
    }

    API.post('/api/history', { videoId: track.videoId }).catch(() => {});
    renderQueuePanel();
  }

  function switchSongVideoMode(nextMode) {
    if (state.mode === nextMode) return;
    const prevEl = activeMediaEl();
    const curTime = prevEl.currentTime || 0;
    const wasPaused = prevEl.paused;
    prevEl.pause();
    syncModeButtons(nextMode);

    const track = state.queue[state.qIndex];
    if (!track) return;
    const vid = document.getElementById('npVideoEl');
    const cover = document.getElementById('npCoverArt');

    if (nextMode === 'video') {
      cover.classList.add('hidden');
      vid.classList.remove('hidden');
      vid.src = `/api/stream/${encodeURIComponent(track.videoId)}`;
      vid.loop = state.loop;
      seekWhenReady(vid, curTime);
      if (!wasPaused) vid.play().catch(() => {});
    } else {
      vid.classList.add('hidden');
      cover.classList.remove('hidden');
      state.audio.src = `/api/stream/${encodeURIComponent(track.videoId)}${track.audioUrl ? '?kind=audio' : ''}`;
      state.audio.loop = state.loop;
      seekWhenReady(state.audio, curTime);
      if (!wasPaused) state.audio.play().catch(() => {});
    }
  }

  function renderQueuePanel() {
    const body = document.getElementById('ymQueueBody');
    const track = state.queue[state.qIndex];
    if (!body) return;
    if (state.qTab === 'lyrics') {
      body.innerHTML = `<pre style="white-space:pre-wrap;font-family:inherit;line-height:1.8;font-size:15px;">${esc(track?.lyrics || 'No lyrics provided for this track.')}</pre>`;
    } else if (state.qTab === 'related') {
      body.innerHTML = state.tracks.map((t) => `
        <div class="qp-row" data-rel-id="${esc(t.videoId)}">
          <img src="${esc(coverSrc(t))}" alt="" />
          <div style="flex:1;min-width:0;"><div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.title)}</div><div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}</div></div>
          <span class="muted">${esc(t.duration)}</span>
        </div>
      `).join('') || `<p class="muted">No related tracks.</p>`;
      body.querySelectorAll('[data-rel-id]').forEach((r) => r.addEventListener('click', () => {
        let idx = state.queue.findIndex((x) => x.videoId === r.dataset.relId);
        if (idx < 0) {
          const item = state.tracks.find((x) => x.videoId === r.dataset.relId);
          if (item) {
            state.queue.push(item);
            idx = state.queue.length - 1;
          }
        }
        if (idx >= 0) playTrack(idx);
      }));
    } else {
      body.innerHTML = state.queue.map((t, i) => `
        <div class="qp-row ${i === state.qIndex ? 'active-q' : ''}" data-q-idx="${i}">
          <img src="${esc(coverSrc(t))}" alt="" />
          <div style="flex:1;min-width:0;">
            <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.title)}</div>
            <div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}</div>
          </div>
          <div style="display:flex;gap:4px;align-items:center;" data-q-ctrl>
            ${i > 0 ? `<button type="button" class="icon-btn" data-q-up="${i}" title="Move up" style="width:26px;height:26px;font-size:12px;">↑</button>` : ''}
            ${i < state.queue.length - 1 ? `<button type="button" class="icon-btn" data-q-down="${i}" title="Move down" style="width:26px;height:26px;font-size:12px;">↓</button>` : ''}
            <span class="muted" style="font-size:12px;">${esc(t.duration)}</span>
          </div>
        </div>
      `).join('');
      body.querySelectorAll('[data-q-idx]').forEach((r) => r.addEventListener('click', (e) => {
        if (e.target.closest('[data-q-up], [data-q-down]')) return;
        playTrack(Number(r.dataset.qIdx));
      }));
      body.querySelectorAll('[data-q-up]').forEach((b) => b.addEventListener('click', (e) => {
        e.stopPropagation();
        const i = Number(b.dataset.qUp);
        if (i <= 0) return;
        const [item] = state.queue.splice(i, 1);
        state.queue.splice(i - 1, 0, item);
        if (state.qIndex === i) state.qIndex = i - 1;
        else if (state.qIndex === i - 1) state.qIndex = i;
        renderQueuePanel();
      }));
      body.querySelectorAll('[data-q-down]').forEach((b) => b.addEventListener('click', (e) => {
        e.stopPropagation();
        const i = Number(b.dataset.qDown);
        if (i >= state.queue.length - 1) return;
        const [item] = state.queue.splice(i, 1);
        state.queue.splice(i + 1, 0, item);
        if (state.qIndex === i) state.qIndex = i + 1;
        else if (state.qIndex === i + 1) state.qIndex = i;
        renderQueuePanel();
      }));
    }
  }

  async function refresh() {
    try {
      const ports = await API.get('/api/ports');
      document.getElementById('ymUploadLink').href = ports.studioUrl;
      document.getElementById('ymMainLink').href = ports.mainUrl;
    } catch { /* ignore */ }

    const [home, lib] = await Promise.all([
      API.get(`/api/music/home?genre=${encodeURIComponent(state.genre)}`),
      API.get('/api/music/library')
    ]);
    if (Array.isArray(home.genres) && home.genres.length) MOODS = home.genres;
    state.tracks = (home.tracks || []).filter((t) => !state.searchQ || t.title.toLowerCase().includes(state.searchQ) || (t.musicArtist || '').toLowerCase().includes(state.searchQ));
    state.artists = home.artists || [];
    state.playlists = lib.playlists || [];
    state.likedSongs = lib.likedSongs || [];
    state.likedSongs.forEach((s) => { state.reactionsMap[s.videoId] = 'like'; });

    const sidePl = document.getElementById('ymSidebarPlaylists');
    sidePl.innerHTML = state.playlists.map((pl) => `
      <div class="ym-pl-item" data-pl-id="${pl.id}">🎵 ${esc(pl.name)} (${pl.itemCount})</div>
    `).join('');
    sidePl.querySelectorAll('[data-pl-id]').forEach((row) => {
      row.addEventListener('click', () => {
        state.activePlaylistId = Number(row.dataset.plId);
        state.tab = 'playlist';
        document.querySelectorAll('[data-ym-tab]').forEach((x) => x.classList.remove('active'));
        setOverlayOpen(false);
        renderMain();
      });
    });

    renderMain();
  }

  function renderMain() {
    const main = document.getElementById('ymMain');
    if (state.tab === 'home') {
      main.innerHTML = `
        <div class="chips-row">
          ${MOODS.map((m) => `<button type="button" class="chip ${m === state.genre ? 'active' : ''}" data-mood="${esc(m)}">${esc(m)}</button>`).join('')}
        </div>
        ${state.tracks.length ? `
          <div class="shelf-head">
            <div>
              <div class="shelf-eyebrow">START RADIO FROM A SONG</div>
              <h2>Quick picks</h2>
            </div>
            <button type="button" class="pill-btn" id="ymPlayAllBtn">Play all</button>
          </div>
          <div class="quick-picks-grid">
            ${state.tracks.slice(0, 12).map((t, i) => `
              <div class="qp-row" data-track-idx="${i}">
                <img src="${esc(coverSrc(t))}" alt="" />
                <div style="flex:1;min-width:0;">
                  <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.title)}</div>
                  <div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}${t.viewsText ? ` · ${esc(t.viewsText)}` : ''}</div>
                </div>
                <span class="muted">${esc(t.duration)}</span>
              </div>
            `).join('')}
          </div>

          <div class="shelf-head">
            <div>
              <div class="shelf-eyebrow">LISTEN AGAIN &amp; DISCOVER</div>
              <h2>New releases</h2>
            </div>
          </div>
          <div class="album-grid">
            ${state.tracks.map((t, i) => `
              <div class="album-card" data-track-idx="${i}">
                <div class="album-art">
                  <img src="${esc(coverSrc(t))}" alt="" />
                  <span class="album-play-hover">▶</span>
                </div>
                <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.title)}</div>
                <div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}</div>
              </div>
            `).join('')}
          </div>

          ${state.artists.length ? `
            <div class="shelf-head">
              <div>
                <div class="shelf-eyebrow">CREATORS &amp; ARTISTS</div>
                <h2>Artists</h2>
              </div>
            </div>
            <div class="chips-row" style="margin-bottom:0;">
              ${state.artists.map((a) => {
                const cnt = state.tracks.filter((t) => t.channelId === a.id || (t.musicArtist || t.channelName) === a.name).length;
                return `<button type="button" class="pill-btn" data-pick-artist="${esc(a.name)}">🎤 ${esc(a.name)} (${cnt})</button>`;
              }).join('')}
            </div>
          ` : ''}
        ` : `
          <div class="empty-card">
            <h2>Welcome to LarpTube Music</h2>
            <p class="muted">No music tracks uploaded yet. Upload songs or music videos in LarpTube Studio and tag them as LarpTube Music.</p>
            <a class="pill-btn primary" href="${document.getElementById('ymUploadLink').href}" target="_blank">+ Upload Music in Studio</a>
          </div>
        `}
      `;
      main.querySelectorAll('[data-mood]').forEach((b) => b.addEventListener('click', () => { state.genre = b.dataset.mood; refresh(); }));
      main.querySelector('#ymPlayAllBtn')?.addEventListener('click', () => { state.queue = [...state.tracks]; playTrack(0); });
      main.querySelectorAll('[data-track-idx]').forEach((el) => el.addEventListener('click', () => {
        state.queue = [...state.tracks];
        playTrack(Number(el.dataset.trackIdx));
      }));
      main.querySelectorAll('[data-pick-artist]').forEach((el) => el.addEventListener('click', () => {
        state.activeArtistName = el.dataset.pickArtist;
        state.tab = 'artist';
        document.querySelectorAll('[data-ym-tab]').forEach((x) => x.classList.remove('active'));
        renderMain();
      }));
    } else if (state.tab === 'samples') {
      main.innerHTML = state.tracks.length ? `
        <h2>Samples</h2>
        <div class="album-grid">
          ${state.tracks.map((t, i) => `
            <div class="album-card" data-smp-idx="${i}">
              <div class="album-art" style="aspect-ratio:9/16;"><img src="${esc(coverSrc(t))}" alt="" /></div>
              <strong>${esc(t.title)}</strong>
              <div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}</div>
            </div>
          `).join('')}
        </div>
      ` : `<div class="empty-card"><h2>No Samples Yet</h2><p class="muted">Upload music videos to browse Samples.</p></div>`;
      main.querySelectorAll('[data-smp-idx]').forEach((el) => el.addEventListener('click', () => {
        state.queue = [...state.tracks];
        syncModeButtons('video');
        setOverlayOpen(true);
        playTrack(Number(el.dataset.smpIdx));
      }));
    } else if (state.tab === 'explore') {
      main.innerHTML = `
        <h2>Moods & genres</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;">
          ${MOODS.filter((m) => m !== 'All').map((m) => `
            <button type="button" class="pill-btn" data-exp-m="${esc(m)}" style="height:48px;border-left:4px solid #ff0033;border-radius:8px;">${esc(m)}</button>
          `).join('')}
        </div>
      `;
      main.querySelectorAll('[data-exp-m]').forEach((b) => b.addEventListener('click', () => {
        state.tab = 'home';
        state.genre = b.dataset.expM;
        document.querySelectorAll('[data-ym-tab]').forEach((x) => x.classList.toggle('active', x.dataset.ymTab === 'home'));
        setOverlayOpen(false);
        refresh();
      }));
    } else if (state.tab === 'playlist') {
      const pl = state.playlists.find((p) => Number(p.id) === Number(state.activePlaylistId));
      const items = pl?.items || [];
      main.innerHTML = pl ? `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:10px;">
          <div>
            <h2 style="margin:0;">🎵 ${esc(pl.name)}</h2>
            <div class="muted">${items.length} songs</div>
          </div>
          ${items.length ? `<button type="button" class="pill-btn primary" id="ymPlayPlBtn">▶ Play playlist</button>` : ''}
        </div>
        <div class="quick-picks-grid">
          ${items.map((t, i) => `
            <div class="qp-row" data-pl-tr="${i}">
              <img src="${esc(coverSrc(t))}" alt="" />
              <div style="flex:1;"><div style="font-weight:600;">${esc(t.title)}</div><div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}</div></div>
              <span class="muted">${esc(t.duration)}</span>
            </div>
          `).join('') || `<p class="muted">This playlist has no songs yet.</p>`}
        </div>
      ` : `<p class="muted">Playlist not found.</p>`;
      main.querySelector('#ymPlayPlBtn')?.addEventListener('click', () => { state.queue = [...items]; playTrack(0); });
      main.querySelectorAll('[data-pl-tr]').forEach((r) => r.addEventListener('click', () => {
        state.queue = [...items];
        playTrack(Number(r.dataset.plTr));
      }));
    } else if (state.tab === 'artist') {
      const art = state.artists.find((a) => a.name === state.activeArtistName);
      const items = state.tracks.filter((t) => (art && t.channelId === art.id) || (t.musicArtist || t.channelName) === state.activeArtistName);
      main.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
          <div>
            <h2 style="margin:0;">🎤 ${esc(state.activeArtistName || 'Artist')}</h2>
            <div class="muted">${items.length} releases</div>
          </div>
          ${items.length ? `<button type="button" class="pill-btn primary" id="ymPlayArtBtn">▶ Play Artist</button>` : ''}
        </div>
        <div class="quick-picks-grid">
          ${items.map((t, i) => `
            <div class="qp-row" data-art-tr="${i}">
              <img src="${esc(coverSrc(t))}" alt="" />
              <div style="flex:1;"><div style="font-weight:600;">${esc(t.title)}</div><div class="muted" style="font-size:12px;">${esc(t.musicAlbum || t.channelName)}</div></div>
              <span class="muted">${esc(t.duration)}</span>
            </div>
          `).join('') || `<p class="muted">No tracks found.</p>`}
        </div>
      `;
      main.querySelector('#ymPlayArtBtn')?.addEventListener('click', () => { state.queue = [...items]; playTrack(0); });
      main.querySelectorAll('[data-art-tr]').forEach((r) => r.addEventListener('click', () => {
        state.queue = [...items];
        playTrack(Number(r.dataset.artTr));
      }));
    } else if (state.tab === 'library') {
      main.innerHTML = `
        <h2>Liked songs (${state.likedSongs.length})</h2>
        <div class="quick-picks-grid" style="margin-bottom:28px;">
          ${state.likedSongs.map((t, i) => `
            <div class="qp-row" data-lib-i="${i}">
              <img src="${esc(coverSrc(t))}" alt="" />
              <div style="flex:1;"><div style="font-weight:600;">${esc(t.title)}</div><div class="muted" style="font-size:12px;">${esc(t.musicArtist || t.channelName)}</div></div>
            </div>
          `).join('') || `<p class="muted">No liked songs yet.</p>`}
        </div>
        <h2>Playlists (${state.playlists.length})</h2>
        <div class="album-grid">
          ${state.playlists.map((pl) => `<div class="album-card" data-lib-pl="${pl.id}"><div class="album-art"><img src="${esc(coverSrc(pl))}" alt="" /></div><strong>${esc(pl.name)}</strong><div class="muted">${pl.itemCount} songs</div></div>`).join('')}
        </div>
      `;
      main.querySelectorAll('[data-lib-i]').forEach((el) => el.addEventListener('click', () => {
        state.queue = [...state.likedSongs];
        playTrack(Number(el.dataset.libI));
      }));
      main.querySelectorAll('[data-lib-pl]').forEach((el) => el.addEventListener('click', () => {
        state.activePlaylistId = Number(el.dataset.libPl);
        state.tab = 'playlist';
        document.querySelectorAll('[data-ym-tab]').forEach((x) => x.classList.remove('active'));
        renderMain();
      }));
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(state.theme);
    document.getElementById('ymThemeBtn')?.addEventListener('click', () => {
      const next = state.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
    });
    document.getElementById('ymGuideBtn').addEventListener('click', () => document.getElementById('ymShell').classList.toggle('mini'));
    document.querySelectorAll('[data-ym-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-ym-tab]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.tab = b.dataset.ymTab;
        setOverlayOpen(false);
        renderMain();
      });
    });

    document.getElementById('ymSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      state.searchQ = document.getElementById('ymSearchInput').value.trim().toLowerCase();
      refresh();
    });
    document.getElementById('ymSearchInput').addEventListener('input', (e) => {
      state.searchQ = e.target.value.trim().toLowerCase();
      renderMain();
    });

    document.getElementById('ymNewPlaylistBtn').addEventListener('click', async () => {
      const name = window.prompt('Music playlist name:');
      if (!name) return;
      await API.post('/api/playlists', { name, isMusicPlaylist: true });
      toast(`Created playlist "${name}"`);
      refresh();
    });

    // Bottom Bar Controls
    const playBtn = document.getElementById('ymPlayBtn');
    playBtn.addEventListener('click', () => {
      const m = activeMediaEl();
      if (m.paused) m.play().catch(() => {});
      else m.pause();
    });
    document.getElementById('ymPrevBtn').addEventListener('click', () => { if (state.qIndex > 0) playTrack(state.qIndex - 1); });
    document.getElementById('ymNextBtn').addEventListener('click', () => {
      if (state.shuffle && state.queue.length > 1) playTrack(Math.floor(Math.random() * state.queue.length));
      else if (state.qIndex < state.queue.length - 1) playTrack(state.qIndex + 1);
    });
    document.getElementById('ymLoopBtn').addEventListener('click', () => {
      state.loop = !state.loop;
      activeMediaEl().loop = state.loop;
      document.getElementById('ymLoopBtn').style.color = state.loop ? '#ff0033' : '';
    });
    document.getElementById('ymShuffleBtn').addEventListener('click', () => {
      state.shuffle = !state.shuffle;
      document.getElementById('ymShuffleBtn').style.color = state.shuffle ? '#ff0033' : '';
      toast(state.shuffle ? 'Shuffle ON' : 'Shuffle OFF');
    });
    document.getElementById('ymVolumeRange').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      state.audio.volume = v;
      document.getElementById('npVideoEl').volume = v;
    });
    document.getElementById('ymSeekRange').addEventListener('input', (e) => {
      const m = activeMediaEl();
      if (m.duration) m.currentTime = (Number(e.target.value) / 100) * m.duration;
    });

    const toggleExpand = () => {
      state.overlayOpen = !state.overlayOpen;
      document.getElementById('ymPlayerOverlay').classList.toggle('hidden', !state.overlayOpen);
      document.getElementById('ymExpandBtn').textContent = state.overlayOpen ? '▼' : '▲';
    };
    document.getElementById('ymExpandBtn').addEventListener('click', toggleExpand);
    document.getElementById('ymExpandTrigger').addEventListener('click', (e) => {
      if (!e.target.closest('button')) toggleExpand();
    });

    document.getElementById('svSongBtn').addEventListener('click', () => switchSongVideoMode('song'));
    document.getElementById('svVideoBtn').addEventListener('click', () => switchSongVideoMode('video'));
    document.querySelectorAll('[data-qtab]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-qtab]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.qTab = b.dataset.qtab;
        renderQueuePanel();
      });
    });

    document.getElementById('ymLikeBtn').addEventListener('click', async () => {
      const t = state.queue[state.qIndex];
      if (!t) return;
      try {
        const res = await API.post('/api/reactions', { videoId: t.videoId, reaction: 'like' });
        state.reactionsMap[t.videoId] = res.reaction || '';
        t.userReaction = res.reaction || '';
        syncReactionButtons(t);
        toast(res.reaction === 'like' ? 'Saved to Liked Songs!' : 'Removed from Liked Songs');
        refresh();
      } catch (err) { toast(err.message); }
    });
    document.getElementById('ymDislikeBtn').addEventListener('click', async () => {
      const t = state.queue[state.qIndex];
      if (!t) return;
      try {
        const res = await API.post('/api/reactions', { videoId: t.videoId, reaction: 'dislike' });
        state.reactionsMap[t.videoId] = res.reaction || '';
        t.userReaction = res.reaction || '';
        syncReactionButtons(t);
        toast(res.reaction === 'dislike' ? 'Disliked track' : 'Cleared dislike');
      } catch (err) { toast(err.message); }
    });

    let ymLastTick = 0;
    let ymPendingDelta = 0;
    let ymLastFlush = 0;
    const flushMusicView = (m, force = false) => {
      const track = state.queue[state.qIndex];
      if (!track) return;
      const now = Date.now();
      if (!force && (now - ymLastFlush < 1500 || ymPendingDelta < 0.25)) return;
      if (ymPendingDelta <= 0) return;
      const delta = ymPendingDelta;
      ymPendingDelta = 0;
      ymLastFlush = now;
      API.post(`/api/video/${encodeURIComponent(track.videoId)}/view`, {
        deltaSeconds: delta,
        durationSeconds: Number(m?.duration || track.durationSeconds || 0)
      }).catch(() => {});
    };

    [state.audio, document.getElementById('npVideoEl')].forEach((m) => {
      m.addEventListener('play', () => { playBtn.textContent = '⏸'; ymLastTick = Date.now(); });
      m.addEventListener('pause', () => { playBtn.textContent = '▶'; ymLastTick = 0; flushMusicView(m, true); });
      m.addEventListener('timeupdate', () => {
        if (m !== activeMediaEl()) return;
        if (!m.paused && !m.ended && m.readyState >= 2) {
          const now = Date.now();
          if (ymLastTick > 0) ymPendingDelta += Math.min(1.5, Math.max(0, (now - ymLastTick) / 1000));
          ymLastTick = now;
          flushMusicView(m, false);
        }
        document.getElementById('ymTimeLabel').textContent = `${fmt(m.currentTime)} / ${fmt(m.duration)}`;
        if (m.duration) document.getElementById('ymSeekRange').value = String((m.currentTime / m.duration) * 100);
      });
      m.addEventListener('ended', () => {
        ymLastTick = 0;
        flushMusicView(m, true);
        if (m !== activeMediaEl()) return;
        if (state.shuffle && state.queue.length > 1) {
          let nxt = Math.floor(Math.random() * state.queue.length);
          if (nxt === state.qIndex) nxt = (nxt + 1) % state.queue.length;
          playTrack(nxt);
        } else if (state.qIndex < state.queue.length - 1) {
          playTrack(state.qIndex + 1);
        }
      });
    });

    refresh();
  });
})();
