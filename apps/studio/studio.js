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
      if (o.body && !(o.body instanceof FormData) && typeof o.body === 'object') {
        o.headers = { 'Content-Type': 'application/json', ...o.headers };
        o.body = JSON.stringify(o.body);
      }
      const r = await fetch(url, o);
      const ct = r.headers.get('content-type') || '';
      const data = ct.includes('application/json') ? await r.json() : { error: await r.text() };
      if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
      return data;
    },
    get: (u) => API.request(u),
    post: (u, b) => API.request(u, { method: 'POST', body: b }),
    put: (u, b) => API.request(u, { method: 'PUT', body: b }),
    patch: (u, b) => API.request(u, { method: 'PATCH', body: b }),
    del: (u) => API.request(u, { method: 'DELETE' })
  };

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function showToast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    document.getElementById('toastStack').appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function openModal(title, html) {
    document.getElementById('modalTitle').textContent = title;
    const body = document.getElementById('modalBody');
    body.innerHTML = html;
    document.getElementById('modalBackdrop').classList.remove('hidden');
    return body;
  }
  function closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
  }

  const state = {
    channels: [],
    activeChannel: null,
    overview: null,
    copyright: null,
    activeTab: 'dashboard',
    contentSubTab: 'all',
    customSubTab: 'profile',
    copyrightSubTab: 'overview',
    analyticsRange: '28d',
    analyticsSort: 'views',
    selectedVideoIds: new Set(),
    theme: (() => { try { return localStorage.getItem('lt_studio_theme') || 'dark'; } catch { return 'dark'; } })(),
    searchQuery: '',
    ports: { mainUrl: 'http://localhost:3000', kidsUrl: 'http://localhost:3001', musicUrl: 'http://localhost:3002', studioUrl: 'http://localhost:3003' }
  };

  function applyTheme(t) {
    state.theme = t === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    const btn = document.getElementById('studioThemeBtn');
    if (btn) btn.textContent = state.theme === 'light' ? '☀️' : '🌙';
    try { localStorage.setItem('lt_studio_theme', state.theme); } catch {}
  }

  function openCreateChannelModal(onDone) {
    const body = openModal('Create LarpTube Channel', `
      <div class="field-group"><label>Channel Name</label><input id="ccName" class="input-dark" placeholder="e.g. Shadow Gaming" /></div>
      <div class="field-group"><label>Handle</label><input id="ccHandle" class="input-dark" placeholder="@ShadowGaming" /></div>
      <div class="field-group"><label>Description</label><textarea id="ccBio" class="textarea-dark" rows="3" placeholder="Tell viewers about your channel..."></textarea></div>
      <div style="display:flex;justify-content:flex-end;">
        <button type="button" class="pill-btn primary" id="ccSubmit">Create Channel</button>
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
    body.querySelector('#ccSubmit').addEventListener('click', async () => {
      const name = nEl.value.trim();
      if (!name) return showToast('Channel name is required', 'error');
      try {
        await API.post('/api/channels', { name, handle: hEl.value.trim(), bio: body.querySelector('#ccBio').value });
        closeModal();
        showToast(`Created channel "${name}"!`, 'success');
        await refreshAll();
        onDone?.();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  // Exact 4-Step YouTube Studio Upload Videos Wizard
  async function openUploadWizard(existingVideo = null, defaultKind = 'video') {
    if (!state.activeChannel) {
      return openCreateChannelModal(() => openUploadWizard(existingVideo, defaultKind));
    }
    const backdrop = document.getElementById('uploadWizardBackdrop');
    const card = document.getElementById('uploadWizardCard');
    backdrop.classList.remove('hidden');

    const { playlists } = await API.get('/api/playlists');
    let draft = existingVideo ? { ...existingVideo } : null;
    let step = existingVideo ? 1 : 0; // 0 = file drop, 1 = Details, 2 = Video elements, 3 = Checks, 4 = Visibility
    let uploadPct = existingVideo ? 100 : 0;
    let uploadStatusText = existingVideo ? 'Checks complete. Ready.' : '';
    let showMoreDetails = false;
    let thumbMode = 'auto';
    let uploadPromise = null;
    let userEditedKeys = new Set();

    function syncFormFieldsToDraft() {
      if (!draft) return;
      const mark = (k) => userEditedKeys.add(k);
      const tEl = card.querySelector('#dTitle');
      if (tEl) { if (tEl.value !== draft.title) mark('title'); draft.title = tEl.value.trim() || draft.title; }
      const dEl = card.querySelector('#dDesc');
      if (dEl) { if (dEl.value !== draft.description) mark('description'); draft.description = dEl.value; }
      const plSel = card.querySelector('#dPlaylists');
      if (plSel) { draft.playlistIds = [...plSel.selectedOptions].map((o) => Number(o.value)); mark('playlistIds'); }
      const kidsRadio = card.querySelector('input[name="dKids"]:checked');
      if (kidsRadio) { const v = kidsRadio.value === 'yes'; if (v !== Boolean(draft.madeForKids)) mark('madeForKids'); draft.madeForKids = v; }
      if (draft.madeForKids) {
        const ka = card.querySelector('#dKidsAge')?.value;
        const kc = card.querySelector('#dKidsCat')?.value;
        if (ka) { draft.kidsAgeGroup = ka; mark('kidsAgeGroup'); }
        if (kc) { draft.kidsCategory = kc; mark('kidsCategory'); }
      }
      const ar = card.querySelector('#dAgeRestricted');
      if (ar) { if (ar.checked !== Boolean(draft.ageRestricted)) mark('ageRestricted'); draft.ageRestricted = ar.checked; }
      const ck = card.querySelector('#dContentKind')?.value;
      if (ck && ck !== draft.contentKind) { draft.contentKind = ck; mark('contentKind'); }
      const cat = card.querySelector('#dCategory')?.value;
      if (cat && cat !== draft.category) { draft.category = cat; mark('category'); }
      if (draft.contentKind === 'music') {
        const ma = card.querySelector('#dMusicArtist')?.value; if (ma !== undefined) { draft.musicArtist = ma; mark('musicArtist'); }
        const mb = card.querySelector('#dMusicAlbum')?.value; if (mb !== undefined) { draft.musicAlbum = mb; mark('musicAlbum'); }
        const mg = card.querySelector('#dMusicGenre')?.value; if (mg !== undefined) { draft.musicGenre = mg; mark('musicGenre'); }
        const ml = card.querySelector('#dMusicLyrics')?.value; if (ml !== undefined) { draft.lyrics = ml; mark('lyrics'); }
      }
      const pp = card.querySelector('#dPaidPromo'); if (pp) { draft.paidPromotion = pp.checked; mark('paidPromotion'); }
      const ai = card.querySelector('input[name="dAi"]:checked'); if (ai) { draft.aiAltered = ai.value === 'yes'; mark('aiAltered'); }
      const ac = card.querySelector('#dAutoChapters'); if (ac) { draft.allowAutoChapters = ac.checked; mark('allowAutoChapters'); }
      const tagsEl = card.querySelector('#dTags');
      if (tagsEl) {
        const nextTags = tagsEl.value.split(',').map((t) => t.trim()).filter(Boolean);
        if (nextTags.join(',') !== (draft.tags || []).join(',')) mark('tags');
        draft.tags = nextTags;
      }
      const seoEl = card.querySelector('#dSeoKeywords');
      if (seoEl) { if (seoEl.value.trim() !== (draft.seoKeywords || '')) mark('seoKeywords'); draft.seoKeywords = seoEl.value.trim(); }
      const lang = card.querySelector('#dLang')?.value; if (lang) { draft.language = lang; mark('language'); }
      const lic = card.querySelector('#dLicense')?.value; if (lic) { draft.license = lic; mark('license'); }
      const rd = card.querySelector('#dRecDate')?.value; if (rd !== undefined) { draft.recordingDate = rd; mark('recordingDate'); }
      const rl = card.querySelector('#dRecLoc')?.value; if (rl !== undefined) { draft.recordingLocation = rl; mark('recordingLocation'); }
      const emb = card.querySelector('#dEmbed'); if (emb) { draft.allowEmbedding = emb.checked; mark('allowEmbedding'); }
      const not = card.querySelector('#dNotify'); if (not) { draft.notifySubscribers = not.checked; mark('notifySubscribers'); }
      const cm = card.querySelector('#dCommentsMode')?.value; if (cm) { draft.commentsMode = cm; mark('commentsMode'); }
      const cw = card.querySelector('#dCommentsWho')?.value; if (cw) { draft.commentsWho = cw; mark('commentsWho'); }
      const sl = card.querySelector('#dShowLikes'); if (sl) { draft.showLikes = sl.checked; mark('showLikes'); }
      const mo = card.querySelector('#dMembersOnly'); if (mo) { draft.membersOnly = mo.checked; mark('membersOnly'); }
      const vis = card.querySelector('input[name="vVis"]:checked')?.value;
      if (vis) { draft.visibility = vis; mark('visibility'); }
      const prem = card.querySelector('#vPremiere'); if (prem) { draft.premiere = prem.checked; mark('premiere'); }
      const sch = card.querySelector('#vSchedule')?.value; if (sch !== undefined) { draft.scheduledAt = sch; mark('scheduledAt'); }
    }

    function mergeDraftPreservingUserEdits(serverVideo) {
      syncFormFieldsToDraft();
      const preserved = {};
      for (const k of userEditedKeys) {
        if (draft && draft[k] !== undefined) preserved[k] = draft[k];
      }
      draft = { ...serverVideo, ...preserved };
    }

    function renderWizard() {
      if (step === 0) {
        card.innerHTML = `
          <div class="wizard-top">
            <div class="wizard-title">Upload videos</div>
            <div style="display:flex;gap:8px;align-items:center;">
              <button type="button" class="icon-btn" id="wzCloseBtn">&times;</button>
            </div>
          </div>
          <div class="wizard-body" style="display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;" id="wzDropZone">
            <div style="width:128px;height:128px;border-radius:50%;background:var(--bg-card);border:1px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:48px;margin-bottom:18px;">⬆</div>
            <h3 style="margin:0 0 6px;">Drag and drop video or audio files to upload</h3>
            <p class="muted" style="margin:0 0 20px;">Your videos will be private until you publish them.</p>
            <label class="pill-btn primary" style="height:40px;padding:0 22px;">
              Select files
              <input type="file" id="wzFileInput" accept="video/*,audio/*" hidden />
            </label>
            <div style="margin-top:20px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:center;">
              <input type="text" id="wzUrlInput" class="input-dark" placeholder="Or paste media / YouTube / video URL..." style="width:300px;" />
              <button type="button" class="pill-btn" id="wzUrlInitBtn">Use Direct URL</button>
              <button type="button" class="pill-btn blue" id="wzYtDlpBtn">⬇ Import URL (yt-dlp)</button>
            </div>
            <p class="muted" style="font-size:12px;margin-top:28px;">By submitting your videos to LarpTube, you confirm you own or have permission to publish this content.</p>
          </div>
        `;
        card.querySelector('#wzCloseBtn').addEventListener('click', () => backdrop.classList.add('hidden'));
        const fInput = card.querySelector('#wzFileInput');
        const dropZone = card.querySelector('#wzDropZone');
        fInput.addEventListener('change', () => {
          if (fInput.files?.[0]) startUploadInit(fInput.files[0]);
        });
        dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.style.background = 'rgba(62,166,255,0.06)'; });
        dropZone.addEventListener('dragleave', () => { dropZone.style.background = ''; });
        dropZone.addEventListener('drop', (e) => {
          e.preventDefault();
          dropZone.style.background = '';
          if (e.dataTransfer?.files?.[0]) startUploadInit(e.dataTransfer.files[0]);
        });
        card.querySelector('#wzUrlInitBtn').addEventListener('click', async () => {
          const url = card.querySelector('#wzUrlInput').value.trim();
          if (!url) return showToast('Enter a URL first', 'error');
          try {
            const res = await API.post('/api/studio/upload-init', { channelId: state.activeChannel.id, externalUrl: url, contentKind: defaultKind });
            draft = res.video;
            uploadPct = 100;
            uploadStatusText = 'Checks complete. No issues found.';
            step = 1;
            renderWizard();
            await refreshAll();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
        card.querySelector('#wzYtDlpBtn').addEventListener('click', async () => {
          const url = card.querySelector('#wzUrlInput').value.trim();
          if (!url) return showToast('Enter a video page URL first', 'error');
          const btn = card.querySelector('#wzYtDlpBtn');
          btn.disabled = true;
          btn.textContent = 'Downloading...';
          try {
            const res = await API.post('/api/studio/upload-url-import', { channelId: state.activeChannel.id, url, contentKind: defaultKind });
            draft = res.video;
            uploadPct = 100;
            uploadStatusText = 'Imported via yt-dlp cleanly.';
            step = 1;
            renderWizard();
            await refreshAll();
          } catch (err) {
            showToast(err.message, 'error');
          } finally {
            btn.disabled = false;
            btn.textContent = '⬇ Import URL (yt-dlp)';
          }
        });
        return;
      }

      const videoLink = `${state.ports.mainUrl}/watch?v=${encodeURIComponent(draft.videoId)}`;
      const stepsMeta = [
        { n: 1, label: 'Details' },
        { n: 2, label: 'Video elements' },
        { n: 3, label: 'Checks' },
        { n: 4, label: 'Visibility' }
      ];

      card.innerHTML = `
        <div class="wizard-top">
          <div class="wizard-title" style="max-width:560px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(draft.title || 'Upload draft')}</div>
          <div style="display:flex;gap:10px;align-items:center;">
            <span class="saved-pill">Saved as ${esc(draft.visibility)}</span>
            <button type="button" class="icon-btn" id="wzCloseBtn">&times;</button>
          </div>
        </div>

        <div class="wizard-stepper">
          ${stepsMeta.map((s) => `
            <div class="step-node ${step === s.n ? 'active' : step > s.n ? 'done' : ''}" data-go-step="${s.n}">
              <span>${s.label}</span>
              <span class="step-dot">${step > s.n ? '✓' : ''}</span>
            </div>
          `).join('')}
        </div>

        <div class="wizard-body">
          <div class="wizard-split">
            <div id="wzStepLeft"></div>
            <div class="preview-sticky">
              ${draft.mediaUrl ? `<video src="/api/stream/${encodeURIComponent(draft.videoId)}" controls preload="metadata"></video>` : ''}
              <div class="preview-meta-box">
                <div class="muted">Video link</div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:10px;">
                  <a href="${esc(videoLink)}" target="_blank" style="color:var(--blue);word-break:break-all;">${esc(videoLink)}</a>
                  <button type="button" class="icon-btn" id="wzCopyLinkBtn" title="Copy link" style="width:28px;height:28px;font-size:13px;">📋</button>
                </div>
                <div class="muted">Filename</div>
                <div>${esc(draft.filename || draft.videoId)}</div>
              </div>
            </div>
          </div>
        </div>

        <div class="wizard-footer">
          <div style="font-size:12px;color:var(--muted);">
            ⬆ 🎞 📝 ${uploadPct < 100 ? `Uploading ${uploadPct}%...` : esc(uploadStatusText || 'Checks complete. No issues found.')}
          </div>
          <div style="display:flex;gap:10px;">
            ${step > 1 ? `<button type="button" class="pill-btn" id="wzBackBtn">Back</button>` : ''}
            ${step < 4
              ? `<button type="button" class="pill-btn primary" id="wzNextBtn">Next</button>`
              : `<button type="button" class="pill-btn primary" id="wzSaveFinalBtn">Save</button>`}
          </div>
        </div>
      `;

      card.querySelector('#wzCloseBtn').addEventListener('click', () => backdrop.classList.add('hidden'));
      card.querySelector('#wzCopyLinkBtn').addEventListener('click', () => {
        navigator.clipboard?.writeText(videoLink).catch(() => {});
        showToast('Copied video link!', 'success');
      });
      card.querySelectorAll('[data-go-step]').forEach((el) => {
        el.addEventListener('click', async () => {
          await collectAndSaveCurrentStep();
          step = Number(el.dataset.goStep);
          renderWizard();
        });
      });

      const left = card.querySelector('#wzStepLeft');
      if (step === 1) renderStepDetails(left);
      else if (step === 2) renderStepElements(left);
      else if (step === 3) renderStepChecks(left);
      else renderStepVisibility(left);

      card.querySelector('#wzBackBtn')?.addEventListener('click', async () => {
        await collectAndSaveCurrentStep();
        step -= 1;
        renderWizard();
      });
      card.querySelector('#wzNextBtn')?.addEventListener('click', async () => {
        await collectAndSaveCurrentStep();
        step += 1;
        renderWizard();
      });
      card.querySelector('#wzSaveFinalBtn')?.addEventListener('click', async () => {
        await collectAndSaveCurrentStep();
        backdrop.classList.add('hidden');
        showToast(`Saved as ${draft.visibility}!`, 'success');
        await refreshAll();
      });
    }

    function startUploadInit(file) {
      step = 1;
      uploadPct = 5;
      uploadStatusText = 'Uploading...';
      draft = {
        videoId: 'pending',
        title: file.name.replace(/\.[^/.]+$/, ''),
        description: '',
        filename: file.name,
        visibility: 'private',
        thumbnailCandidates: [],
        tags: [],
        subtitles: [],
        endScreen: [],
        cards: [],
        checks: { status: 'checking', issues: [] }
      };
      renderWizard();

      const fd = new FormData();
      fd.append('channelId', state.activeChannel.id);
      fd.append('contentKind', defaultKind);
      fd.append('media', file);

      uploadPromise = new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/studio/upload-init');
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) {
            uploadPct = Math.min(98, Math.round((ev.loaded / ev.total) * 100));
            const footer = card.querySelector('.wizard-footer div');
            if (footer) footer.textContent = `⬆ 🎞 📝 Uploading ${uploadPct}%...`;
          }
        };
        xhr.onload = async () => {
          try {
            const res = JSON.parse(xhr.responseText);
            if (xhr.status >= 400) throw new Error(res.error || 'Upload failed');
            mergeDraftPreservingUserEdits(res.video);
            uploadPct = 100;
            const ckIssues = res.checks?.issues || draft.checks?.issues || [];
            uploadStatusText = ckIssues.length ? 'Checks complete. Claimed content found.' : 'Checks complete. No issues found.';
            if (userEditedKeys.size > 0 && draft.videoId !== 'pending') {
              const upd = await API.put(`/api/studio/videos/${encodeURIComponent(draft.videoId)}`, draft).catch(() => null);
              if (upd?.video) draft = upd.video;
            }
            uploadPromise = null;
            renderWizard();
            await refreshAll();
            resolve(draft);
          } catch (err) {
            uploadPromise = null;
            showToast(err.message, 'error');
            backdrop.classList.add('hidden');
            reject(err);
          }
        };
        xhr.onerror = () => {
          uploadPromise = null;
          showToast('Upload failed', 'error');
          backdrop.classList.add('hidden');
          reject(new Error('Upload failed'));
        };
        xhr.send(fd);
      });
    }

    function renderStepDetails(left) {
      const cands = draft.thumbnailCandidates || [];
      left.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h2 style="margin:0;">Details</h2>
          <button type="button" class="pill-btn" id="wzReuseBtn">Reuse details</button>
        </div>

        <div class="field-group">
          <label>Title (required)</label>
          <input type="text" id="dTitle" class="input-dark" value="${esc(draft.title)}" />
        </div>
        <div class="field-group">
          <label>Description</label>
          <textarea id="dDesc" class="textarea-dark" rows="4" placeholder="Tell viewers about your video">${esc(draft.description)}</textarea>
        </div>

        <div class="field-group">
          <label>Thumbnail — Set a thumbnail that stands out and draws viewers' attention.</label>
          <div class="thumb-options-grid">
            <label class="thumb-box">
              🖼️<br/><strong>Upload file</strong>
              <input type="file" id="dThumbUpload" accept="image/*" hidden />
            </label>
            <button type="button" class="thumb-box ${thumbMode === 'auto' ? 'selected' : ''}" id="dThumbAutoBtn">
              🎞️<br/><strong>Select from video</strong>
            </button>
            <label class="thumb-box">
              🧪<br/><strong>A/B Testing</strong>
              <input type="file" id="dThumbABUpload" accept="image/*" multiple hidden />
            </label>
          </div>
          ${cands.length ? `
            <div class="thumb-frame-picks">
              ${cands.map((u) => `<img src="${esc(u)}" class="${draft.thumbnail === u ? 'selected' : ''}" data-pick-thumb="${esc(u)}" alt="" />`).join('')}
            </div>
          ` : ''}
          ${(draft.thumbnailAB || []).length ? `<div class="muted" style="font-size:12px;">A/B thumbnails attached: ${draft.thumbnailAB.length}</div>` : ''}
        </div>

        <div class="field-group">
          <label>Playlists</label>
          <select id="dPlaylists" class="select-dark" multiple style="min-height:66px;">
            ${playlists.map((pl) => {
              const has = pl.items.some((it) => it.videoId === draft.videoId);
              return `<option value="${pl.id}" ${has ? 'selected' : ''}>${esc(pl.name)}</option>`;
            }).join('')}
          </select>
        </div>

        <div class="field-group">
          <label>Audience — Is this video made for kids? (required)</label>
          <label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin:4px 0;">
            <input type="radio" name="dKids" value="yes" ${draft.madeForKids ? 'checked' : ''} /> Yes, it's made for kids (publishes to LarpTube Kids)
          </label>
          <label style="display:flex;gap:8px;align-items:center;cursor:pointer;margin:4px 0;">
            <input type="radio" name="dKids" value="no" ${!draft.madeForKids ? 'checked' : ''} /> No, it's not made for kids
          </label>
        </div>

        <div id="dKidsExtra" class="${draft.madeForKids ? '' : 'hidden'}" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">
          <div class="field-group"><label>Kids Age Level</label>
            <select id="dKidsAge" class="select-dark">
              <option value="preschool" ${draft.kidsAgeGroup === 'preschool' ? 'selected' : ''}>Preschool (≤4)</option>
              <option value="younger" ${draft.kidsAgeGroup === 'younger' || !draft.kidsAgeGroup ? 'selected' : ''}>Younger (5–8)</option>
              <option value="older" ${draft.kidsAgeGroup === 'older' ? 'selected' : ''}>Older (9–12)</option>
            </select>
          </div>
          <div class="field-group"><label>Kids Category</label>
            <select id="dKidsCat" class="select-dark">
              ${['Shows', 'Music', 'Learning', 'Explore'].map((c) => `<option value="${c}" ${draft.kidsCategory === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
        </div>

        <button type="button" class="pill-btn" id="dShowMoreBtn" style="margin-bottom:14px;">${showMoreDetails ? 'Show less' : 'Show more'}</button>

        <div id="dAdvancedWrap" class="${showMoreDetails ? '' : 'hidden'}">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="field-group"><label>Content Destination</label>
              <select id="dContentKind" class="select-dark">
                <option value="video" ${draft.contentKind === 'video' ? 'selected' : ''}>Standard Video</option>
                <option value="short" ${draft.contentKind === 'short' ? 'selected' : ''}>Short (9:16)</option>
                <option value="music" ${draft.contentKind === 'music' ? 'selected' : ''}>LarpTube Music Track / MV</option>
                <option value="kids" ${draft.contentKind === 'kids' ? 'selected' : ''}>LarpTube Kids</option>
                <option value="live" ${draft.contentKind === 'live' ? 'selected' : ''}>Live Stream</option>
              </select>
            </div>
            <div class="field-group"><label>Category</label>
              <select id="dCategory" class="select-dark">
                ${['People & Blogs', 'Gaming', 'Coding', 'Music', 'Tech', 'Education', 'Entertainment', 'Sports'].map((c) => `<option value="${c}" ${draft.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
          </div>

          <div id="dMusicExtra" class="${draft.contentKind === 'music' ? '' : 'hidden'}" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:10px;">
            <div class="field-group"><label>Artist</label><input id="dMusicArtist" class="input-dark" value="${esc(draft.musicArtist)}" /></div>
            <div class="field-group"><label>Album</label><input id="dMusicAlbum" class="input-dark" value="${esc(draft.musicAlbum)}" /></div>
            <div class="field-group"><label>Genre</label><input id="dMusicGenre" class="input-dark" value="${esc(draft.musicGenre || 'Pop')}" /></div>
            <div class="field-group" style="grid-column:1 / -1;"><label>Lyrics</label><textarea id="dMusicLyrics" class="textarea-dark" rows="2">${esc(draft.lyrics)}</textarea></div>
          </div>

          <div class="field-group">
            <label>Paid promotion</label>
            <label><input type="checkbox" id="dPaidPromo" ${draft.paidPromotion ? 'checked' : ''} /> My video includes paid promotion</label>
          </div>
          <div class="field-group">
            <label>Altered or synthetic AI content</label>
            <label><input type="radio" name="dAi" value="yes" ${draft.aiAltered ? 'checked' : ''} /> Yes (adds AI disclosure label)</label>
            <label><input type="radio" name="dAi" value="no" ${!draft.aiAltered ? 'checked' : ''} /> No</label>
          </div>
          <div class="field-group">
            <label>Automatic chapters & features</label>
            <label><input type="checkbox" id="dAutoChapters" ${draft.allowAutoChapters !== false ? 'checked' : ''} /> Allow automatic chapters and key moments</label>
          </div>
          <div class="field-group">
            <label>Tags (comma-separated)</label>
            <input type="text" id="dTags" class="input-dark" value="${esc((draft.tags || []).join(', '))}" placeholder="Add tag, gaming, coding..." />
          </div>
          <div class="field-group">
            <label>Custom SEO Keywords (for Search & Related Algorithm)</label>
            <input type="text" id="dSeoKeywords" class="input-dark" value="${esc(draft.seoKeywords || '')}" placeholder="e.g. tutorial, walkthrough, 2026 guide" />
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="field-group"><label>Video language</label><input id="dLang" class="input-dark" value="${esc(draft.language || 'English')}" /></div>
            <div class="field-group"><label>License</label>
              <select id="dLicense" class="select-dark">
                <option value="Standard LarpTube License" ${draft.license === 'Standard LarpTube License' ? 'selected' : ''}>Standard LarpTube License</option>
                <option value="Creative Commons - Attribution" ${draft.license === 'Creative Commons - Attribution' ? 'selected' : ''}>Creative Commons - Attribution</option>
              </select>
            </div>
            <div class="field-group"><label>Recording date</label><input type="date" id="dRecDate" class="input-dark" value="${esc(draft.recordingDate)}" /></div>
            <div class="field-group"><label>Video location</label><input type="text" id="dRecLoc" class="input-dark" value="${esc(draft.recordingLocation)}" placeholder="City, Country" /></div>
          </div>
          <div class="field-group">
            <label>Distribution & Remixing</label>
            <label><input type="checkbox" id="dEmbed" ${draft.allowEmbedding !== false ? 'checked' : ''} /> Allow embedding</label>
            <label><input type="checkbox" id="dNotify" ${draft.notifySubscribers !== false ? 'checked' : ''} /> Publish to subscriptions feed and notify subscribers</label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="field-group"><label>Comments</label>
              <select id="dCommentsMode" class="select-dark">
                <option value="on" ${draft.commentsMode === 'on' ? 'selected' : ''}>On</option>
                <option value="pause" ${draft.commentsMode === 'pause' ? 'selected' : ''}>Pause</option>
                <option value="off" ${draft.commentsMode === 'off' ? 'selected' : ''}>Off</option>
              </select>
            </div>
            <div class="field-group"><label>Who can comment</label>
              <select id="dCommentsWho" class="select-dark">
                <option value="anyone" ${draft.commentsWho === 'anyone' ? 'selected' : ''}>Anyone</option>
                <option value="members" ${draft.commentsWho === 'members' ? 'selected' : ''}>VIP Members only</option>
              </select>
            </div>
          </div>
          <label><input type="checkbox" id="dShowLikes" ${draft.showLikes !== false ? 'checked' : ''} /> Show how many viewers like this video</label>
          <label style="display:block;margin-top:8px;"><input type="checkbox" id="dMembersOnly" ${draft.membersOnly ? 'checked' : ''} /> VIP Members-Only Video</label>
          <label style="display:block;margin-top:8px;"><input type="checkbox" id="dAgeRestricted" ${draft.ageRestricted ? 'checked' : ''} /> Age-restrict video (hidden when Restricted Mode is On)</label>
        </div>

        <div class="card" id="dSeoBox" style="margin-top:16px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong>SEO & Algorithm Readiness</strong>
            <span id="dSeoScorePill" class="pill-btn" style="height:26px;font-size:12px;">Score: ${draft.seo?.score ?? 0}% (${esc(draft.seo?.grade || 'C')})</span>
          </div>
          <div class="muted" id="dSeoSlugLine" style="font-size:12px;margin-bottom:8px;">Slug: /watch?v=${esc(draft.videoId)} · ${(draft.seo?.chapters || []).length} chapter(s) detected</div>
          <div id="dSeoChecklist" style="display:grid;gap:4px;font-size:12px;"></div>
        </div>
      `;

      const syncTextDraft = syncFormFieldsToDraft;

      async function updateLiveSeo() {
        syncTextDraft();
        const tagsArr = String(left.querySelector('#dTags')?.value || (draft.tags || []).join(', ')).split(',').map((t) => t.trim()).filter(Boolean);
        const seoKeywords = left.querySelector('#dSeoKeywords')?.value ?? draft.seoKeywords ?? '';
        try {
          const { seo } = await API.post('/api/seo/analyze', {
            title: draft.title,
            description: draft.description,
            tags: tagsArr,
            seoKeywords,
            thumbnail: draft.thumbnail,
            subtitles: draft.subtitles || []
          });
          draft.seo = seo;
          const pill = left.querySelector('#dSeoScorePill');
          const list = left.querySelector('#dSeoChecklist');
          const slugEl = left.querySelector('#dSeoSlugLine');
          if (pill) pill.textContent = `SEO Score: ${seo.score}% (${seo.grade})`;
          if (slugEl) slugEl.textContent = `SEO Slug: ${seo.slug} · ${seo.chapters.length} chapter(s) detected`;
          if (list) {
            list.innerHTML = seo.checks.map((c) => `
              <div style="color:${c.passed ? '#4ce369' : (c.partial ? '#f5c518' : '#aaaaaa')};">
                ${c.passed ? '✓' : (c.partial ? '◐' : '○')} ${esc(c.label)} (${c.points}/${c.maxPoints})
              </div>
            `).join('');
          }
        } catch { /* ignore */ }
      }
      updateLiveSeo();
      left.querySelector('#dTitle')?.addEventListener('input', (e) => { draft.title = e.target.value; updateLiveSeo(); });
      left.querySelector('#dDesc')?.addEventListener('input', (e) => { draft.description = e.target.value; updateLiveSeo(); });
      left.querySelector('#dTags')?.addEventListener('input', () => updateLiveSeo());
      left.querySelector('#dSeoKeywords')?.addEventListener('input', (e) => { draft.seoKeywords = e.target.value; updateLiveSeo(); });

      left.querySelector('#dShowMoreBtn').addEventListener('click', () => {
        syncFormFieldsToDraft();
        showMoreDetails = !showMoreDetails;
        renderStepDetails(left);
      });
      left.querySelector('#dContentKind')?.addEventListener('change', (e) => {
        draft.contentKind = e.target.value;
        userEditedKeys.add('contentKind');
        left.querySelector('#dMusicExtra')?.classList.toggle('hidden', e.target.value !== 'music');
      });
      left.querySelectorAll('input[name="dKids"]').forEach((r) => {
        r.addEventListener('change', () => {
          draft.madeForKids = r.value === 'yes';
          userEditedKeys.add('madeForKids');
          left.querySelector('#dKidsExtra').classList.toggle('hidden', !draft.madeForKids);
        });
      });
      left.querySelector('#dThumbAutoBtn')?.addEventListener('click', () => {
        syncFormFieldsToDraft();
        thumbMode = 'auto';
        const cands = draft.thumbnailCandidates || [];
        if (!cands.length) return showToast('Auto-generated frames will appear after video processing', 'info');
        const curIdx = cands.indexOf(draft.thumbnail);
        draft.thumbnail = cands[(curIdx + 1) % cands.length];
        userEditedKeys.add('thumbnail');
        renderStepDetails(left);
      });
      left.querySelectorAll('[data-pick-thumb]').forEach((img) => {
        img.addEventListener('click', () => {
          syncFormFieldsToDraft();
          draft.thumbnail = img.dataset.pickThumb;
          userEditedKeys.add('thumbnail');
          renderStepDetails(left);
        });
      });
      left.querySelector('#dThumbUpload').addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (draft.videoId === 'pending' && uploadPromise) {
          showToast('Waiting for upload to finish...', 'info');
          await uploadPromise.catch(() => {});
        }
        if (draft.videoId === 'pending') return;
        try {
          syncFormFieldsToDraft();
          const fd = new FormData();
          fd.append('files', file);
          const res = await API.post(`/api/studio/videos/${encodeURIComponent(draft.videoId)}/thumbnail`, fd);
          draft.thumbnail = res.thumbnailUrl;
          userEditedKeys.add('thumbnail');
          showToast('Thumbnail uploaded!', 'success');
          renderStepDetails(left);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      left.querySelector('#dThumbABUpload').addEventListener('change', async (e) => {
        const files = [...(e.target.files || [])];
        if (!files.length) return;
        if (draft.videoId === 'pending' && uploadPromise) {
          showToast('Waiting for upload to finish...', 'info');
          await uploadPromise.catch(() => {});
        }
        if (draft.videoId === 'pending') return;
        try {
          syncFormFieldsToDraft();
          const fd = new FormData();
          fd.append('ab', 'true');
          files.forEach((f) => fd.append('files', f));
          const res = await API.post(`/api/studio/videos/${encodeURIComponent(draft.videoId)}/thumbnail`, fd);
          draft.thumbnailAB = res.thumbnailAB || [];
          showToast(`Uploaded ${draft.thumbnailAB.length} A/B test thumbnails!`, 'success');
          renderStepDetails(left);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      left.querySelector('#wzReuseBtn').addEventListener('click', () => {
        syncFormFieldsToDraft();
        const prev = (state.overview?.videos || []).find((v) => v.videoId !== draft.videoId);
        if (!prev) return showToast('No previous video to reuse details from', 'info');
        draft.description = prev.description;
        draft.category = prev.category;
        draft.tags = prev.tags;
        draft.seoKeywords = prev.seoKeywords || '';
        draft.language = prev.language || 'English';
        draft.license = prev.license || 'Standard LarpTube License';
        draft.commentsMode = prev.commentsMode || 'on';
        ['description', 'category', 'tags', 'seoKeywords', 'language', 'license', 'commentsMode'].forEach((k) => userEditedKeys.add(k));
        showToast(`Reused details from "${prev.title}"`, 'success');
        renderStepDetails(left);
      });
    }

    function renderStepElements(left) {
      left.innerHTML = `
        <h2 style="margin:0 0 6px;">Video elements</h2>
        <p class="muted" style="margin:0 0 18px;">Use subtitles, cards, and an end screen to show viewers related content.</p>

        <div class="card" style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div>
              <strong>Subtitles</strong>
              <div class="muted" style="font-size:12px;">Reach a broader audience by adding .vtt or .srt subtitles (${(draft.subtitles || []).length} added)</div>
            </div>
            <label class="pill-btn" style="height:32px;">Add file<input type="file" id="veSubFile" accept=".vtt,.srt,text/vtt" hidden /></label>
          </div>
          <div style="margin-top:10px;display:flex;gap:8px;">
            <input type="text" id="veSubInline" class="input-dark" placeholder="Or quick WebVTT line e.g. 00:00:01.000 --> 00:00:04.000 Welcome!" style="flex:1;" />
            <button type="button" class="pill-btn" id="veSubAddTextBtn">Add</button>
          </div>
        </div>

        <div class="card" style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div>
              <strong>End screen</strong>
              <div class="muted" style="font-size:12px;">Promote a related video at the end of your video</div>
            </div>
            <select id="veEndScreenSel" class="select-dark">
              <option value="">None</option>
              ${(state.overview?.videos || []).filter((v) => v.videoId !== draft.videoId).map((v) => `
                <option value="${esc(v.videoId)}" ${draft.endScreen?.[0]?.videoId === v.videoId ? 'selected' : ''}>${esc(v.title)}</option>
              `).join('')}
            </select>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <div>
              <strong>Cards</strong>
              <div class="muted" style="font-size:12px;">Promote related content during playback</div>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:110px 1fr auto;gap:8px;">
            <input type="number" id="veCardSec" class="input-dark" value="5" min="0" placeholder="Sec" />
            <input type="text" id="veCardTitle" class="input-dark" placeholder="Card label (e.g. Watch Part 2)" />
            <button type="button" class="pill-btn" id="veAddCardBtn">Add</button>
          </div>
          <div id="veCardsList" style="margin-top:10px;">
            ${(draft.cards || []).map((c, i) => `<div class="muted" style="font-size:12px;">⏱ ${c.timeSeconds}s — ${esc(c.title)}</div>`).join('')}
          </div>
        </div>
      `;

      left.querySelector('#veSubFile').addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f || draft.videoId === 'pending') return;
        const fd = new FormData();
        fd.append('file', f);
        const res = await API.post(`/api/studio/videos/${encodeURIComponent(draft.videoId)}/subtitles`, fd);
        draft.subtitles = res.subtitles;
        showToast('Subtitles uploaded!', 'success');
        renderStepElements(left);
      });
      left.querySelector('#veSubAddTextBtn').addEventListener('click', async () => {
        const txt = left.querySelector('#veSubInline').value.trim();
        if (!txt || draft.videoId === 'pending') return;
        const res = await API.post(`/api/studio/videos/${encodeURIComponent(draft.videoId)}/subtitles`, { vttText: txt });
        draft.subtitles = res.subtitles;
        showToast('Subtitle cue saved!', 'success');
        renderStepElements(left);
      });
      left.querySelector('#veEndScreenSel').addEventListener('change', (e) => {
        draft.endScreen = e.target.value ? [{ type: 'video', videoId: e.target.value }] : [];
      });
      left.querySelector('#veAddCardBtn').addEventListener('click', () => {
        const title = left.querySelector('#veCardTitle').value.trim();
        const timeSeconds = Number(left.querySelector('#veCardSec').value || 0);
        if (!title) return;
        draft.cards = [...(draft.cards || []), { timeSeconds, title }];
        renderStepElements(left);
      });
    }

    function renderStepChecks(left) {
      const ck = draft.checks || {};
      const issues = Array.isArray(ck.issues) ? ck.issues : [];
      const hasClaim = issues.length > 0 || draft.copyrightStatus === 'claim' || draft.copyrightStatus === 'strike';
      left.innerHTML = `
        <h2 style="margin:0 0 6px;">Checks</h2>
        <p class="muted" style="margin:0 0 18px;">We'll check your video for issues that may restrict its visibility and then you will have the opportunity to fix issues before publishing your video.</p>

        <div class="card" style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <strong>Copyright &amp; Content detection</strong>
              <p class="muted" style="margin:6px 0 0;font-size:13px;">
                ${hasClaim
                  ? 'Claimed content was found in this video. This may affect eligibility or trigger claims.'
                  : 'No issues found. Content ID & SHA-256 duplicate scan passed cleanly.'}
              </p>
            </div>
            <div style="display:flex;align-items:center;gap:10px;">
              ${hasClaim
                ? `<span class="status-pill warn">⚠ Claimed content found</span><button type="button" class="pill-btn" id="ckViewDetailsBtn">View details</button>`
                : `<span class="status-pill ok">✓ No issues found</span>`}
            </div>
          </div>
        </div>

        <div class="card">
          <strong style="display:block;margin-bottom:10px;">Technical Media Checks</strong>
          <div style="display:grid;gap:6px;font-size:13px;" class="muted">
            <div>🎞 Video stream: <strong style="color:#fff;">${esc(ck.videoCodec || 'Ready')} (${esc(ck.resolution || 'Original')})</strong></div>
            <div>🔊 Audio stream: <strong style="color:#fff;">${ck.hasAudio ? esc(ck.audioCodec || 'Present') : 'Video-only / None'}</strong></div>
            <div>⏱ Duration: <strong style="color:#fff;">${esc(draft.duration || '0:00')}</strong></div>
            <div>🔒 SHA-256 Hash: <strong style="color:#fff;font-family:monospace;font-size:11px;">${esc((draft.fileHash || 'Pending').slice(0, 24))}${draft.fileHash ? '...' : ''}</strong></div>
            <div>🧒 Audience: <strong style="color:#fff;">${draft.madeForKids ? 'Made for kids (routes to LarpTube Kids)' : 'Not made for kids'}</strong></div>
          </div>
        </div>
      `;

      left.querySelector('#ckViewDetailsBtn')?.addEventListener('click', () => {
        openModal('Copyright check details', `
          <p class="muted" style="margin-top:0;">Automated LarpTube Content Detection found the following match(es):</p>
          <ul style="padding-left:18px;line-height:1.7;">
            ${issues.map((i) => `<li>${esc(i)}</li>`).join('') || '<li>Manual or external claim active on this video.</li>'}
          </ul>
          <p class="muted" style="font-size:12px;">You can dispute or manage claims in <b>Studio -> Content detection</b>.</p>
        `);
      });
    }

    function renderStepVisibility(left) {
      left.innerHTML = `
        <h2 style="margin:0 0 6px;">Visibility</h2>
        <p class="muted" style="margin:0 0 18px;">Choose when to publish and who can see your video</p>

        <div class="card" style="margin-bottom:14px;">
          <strong>Save or publish</strong>
          <div style="display:grid;gap:12px;margin-top:12px;">
            <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;">
              <input type="radio" name="vVis" value="private" ${draft.visibility === 'private' ? 'checked' : ''} />
              <div><strong>Private</strong><div class="muted" style="font-size:12px;">Only you can watch your video in Studio</div></div>
            </label>
            <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;">
              <input type="radio" name="vVis" value="unlisted" ${draft.visibility === 'unlisted' ? 'checked' : ''} />
              <div><strong>Unlisted</strong><div class="muted" style="font-size:12px;">Anyone with the video link can watch your video</div></div>
            </label>
            <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;">
              <input type="radio" name="vVis" value="public" ${draft.visibility === 'public' ? 'checked' : ''} />
              <div>
                <strong>Public</strong>
                <div class="muted" style="font-size:12px;">Everyone on LarpTube can watch your video</div>
                <label style="display:flex;gap:6px;margin-top:6px;font-size:12px;">
                  <input type="checkbox" id="vPremiere" ${draft.premiere ? 'checked' : ''} /> Set as instant Premiere
                </label>
              </div>
            </label>
          </div>
        </div>

        <div class="card">
          <strong>Schedule (optional)</strong>
          <p class="muted" style="font-size:12px;margin:4px 0 10px;">Select a date to make your video public</p>
          <input type="datetime-local" id="vSchedule" class="input-dark" value="${esc(draft.scheduledAt)}" />
        </div>
      `;

      left.querySelectorAll('input[name="vVis"]').forEach((r) => {
        r.addEventListener('change', () => { draft.visibility = r.value; });
      });
    }

    async function collectAndSaveCurrentStep() {
      syncFormFieldsToDraft();
      if (draft?.videoId === 'pending' && uploadPromise) {
        showToast('Waiting for media upload to finish...', 'info');
        await uploadPromise;
      }
      if (!draft || draft.videoId === 'pending') return;
      try {
        const res = await API.put(`/api/studio/videos/${encodeURIComponent(draft.videoId)}`, draft);
        draft = res.video;
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    renderWizard();
  }

  // 5-Step YouTube Studio Channel Memberships Setup Wizard
  function openMembershipSetupWizard(ch) {
    let step = 1; // 1: Choose perks, 2: Levels count, 3: Customize levels, 4: Growth toggles, 5: Review terms
    const popularPerks = [
      'Loyalty badges',
      'Emoji',
      'Members-only live streams',
      'Member shout-outs',
      'Early access to new videos',
      'Members-only live chats'
    ];
    const morePerks = [
      'Members-only videos',
      'Members-only Shorts',
      'Members-only polls',
      'Members-only chat rooms',
      'Photos and status updates',
      'Priority reply to comments',
      'Gameplay with you',
      'Connecting on social media'
    ];
    let selectedPerks = new Set([
      'Loyalty badges',
      'Emoji',
      'Members-only live streams',
      'Member shout-outs',
      'Early access to new videos',
      'Members-only live chats',
      'Members-only videos'
    ]);
    let levelsCount = Math.min(4, Math.max(2, (ch.membershipTiers || []).length || 2));
    let growth = {
      highlightMembers: ch.studioSettings?.membershipGrowth?.highlightMembers !== false,
      thankMembers: ch.studioSettings?.membershipGrowth?.thankMembers !== false,
      specialChats: ch.studioSettings?.membershipGrowth?.specialChats !== false
    };
    let customEmojisText = (ch.customEmojis || []).map((e) => `${e.code} | ${e.symbol}`).join('\n');
    let tiersDraft = [];
    const buildTiersFromSelection = () => {
      const perksArr = [...selectedPerks].filter((p) => p !== 'Loyalty badges' && p !== 'Emoji');
      const colors = ['#2ba640', '#3ea6ff', '#f5c518', '#ff4081'];
      const badges = ['Member', 'VIP', 'Super VIP', 'Legend'];
      const old = ch.membershipTiers || [];
      tiersDraft = Array.from({ length: levelsCount }, (_, idx) => {
        const share = Math.max(1, Math.ceil((perksArr.length * (idx + 1)) / levelsCount));
        const lvlPerks = [
          'Loyalty badges & custom channel emojis',
          ...(idx > 0 ? ['Includes perks from previous levels'] : []),
          ...perksArr.slice(0, share)
        ];
        return {
          id: `tier_lvl_${idx + 1}`,
          name: old[idx]?.name || `Level ${idx + 1}`,
          badge: old[idx]?.badge || badges[idx] || `L${idx + 1}`,
          color: old[idx]?.color || colors[idx] || '#f5c518',
          perks: [...new Set(lvlPerks)]
        };
      });
    };
    buildTiersFromSelection();

    const body = openModal(`Channel Memberships — Setup (${ch.name})`, `<div id="memWizRoot"></div>`);
    const root = body.querySelector('#memWizRoot');

    function renderStep() {
      if (step === 1) {
        root.innerHTML = `
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Step 1 of 5</div>
          <h2 style="margin:0 0 6px;">Start by choosing perks</h2>
          <p class="muted" style="margin:0 0 14px;">Pick what you want to offer to excite your fans on ${esc(ch.name)}.</p>
          <div style="font-weight:700;margin-bottom:8px;">Used by creators like you</div>
          <div style="display:grid;gap:8px;margin-bottom:16px;">
            ${popularPerks.map((p) => `
              <label style="display:flex;align-items:center;gap:10px;cursor:pointer;">
                <input type="checkbox" data-perk-chk="${esc(p)}" ${selectedPerks.has(p) ? 'checked' : ''} ${p === 'Loyalty badges' || p === 'Emoji' ? 'disabled checked' : ''} />
                <span>${esc(p)}</span>
              </label>
            `).join('')}
          </div>
          <div style="font-weight:700;margin-bottom:8px;">More perks</div>
          <div style="display:grid;gap:8px;margin-bottom:12px;" id="mwMorePerks">
            ${morePerks.map((p) => `
              <label style="display:flex;align-items:center;gap:10px;cursor:pointer;">
                <input type="checkbox" data-perk-chk="${esc(p)}" ${selectedPerks.has(p) ? 'checked' : ''} />
                <span>${esc(p)}</span>
              </label>
            `).join('')}
          </div>
          <button type="button" class="pill-btn" id="mwAddPerkBtn" style="margin-bottom:16px;">+ Add a perk</button>
          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="pill-btn primary" id="mwNextBtn">Next</button>
          </div>
        `;
        root.querySelectorAll('[data-perk-chk]').forEach((chk) => {
          chk.addEventListener('change', () => {
            if (chk.checked) selectedPerks.add(chk.dataset.perkChk);
            else selectedPerks.delete(chk.dataset.perkChk);
          });
        });
        root.querySelector('#mwAddPerkBtn').addEventListener('click', () => {
          const custom = window.prompt('Custom VIP perk name:');
          if (!custom) return;
          morePerks.push(custom.trim());
          selectedPerks.add(custom.trim());
          renderStep();
        });
        root.querySelector('#mwNextBtn').addEventListener('click', () => { buildTiersFromSelection(); step = 2; renderStep(); });
      } else if (step === 2) {
        root.innerHTML = `
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Step 2 of 5</div>
          <h2 style="margin:0 0 6px;">Next, check your levels</h2>
          <p class="muted" style="margin:0 0 12px;">Organize perks into free VIP membership tiers so viewers can choose how to join.</p>
          <div style="display:flex;gap:8px;margin-bottom:14px;">
            ${[2, 3, 4].map((n) => `<button type="button" class="pill-btn ${levelsCount === n ? 'primary' : ''}" data-lvl-n="${n}">${n} levels</button>`).join('')}
          </div>
          <div class="muted" style="font-size:12px;margin-bottom:12px;">🪄 Recommended based on your selected perks (100% Free VIP Perks — no paywalls)</div>
          <div style="display:grid;gap:12px;max-height:280px;overflow-y:auto;margin-bottom:16px;">
            ${tiersDraft.map((t, i) => `
              <div class="card">
                <div style="display:flex;justify-content:space-between;"><strong>${esc(t.name)} · Free VIP</strong><span style="color:${esc(t.color)};">★ ${esc(t.badge)}</span></div>
                <ul class="muted" style="margin:8px 0 0;padding-left:18px;font-size:12px;">
                  ${t.perks.map((p) => `<li>${esc(p)}</li>`).join('')}
                </ul>
              </div>
            `).join('')}
          </div>
          <div style="display:flex;justify-content:space-between;">
            <button type="button" class="pill-btn" id="mwBackBtn">Back</button>
            <button type="button" class="pill-btn primary" id="mwNextBtn">Next</button>
          </div>
        `;
        root.querySelectorAll('[data-lvl-n]').forEach((b) => {
          b.addEventListener('click', () => { levelsCount = Number(b.dataset.lvlN); buildTiersFromSelection(); renderStep(); });
        });
        root.querySelector('#mwBackBtn').addEventListener('click', () => { step = 1; renderStep(); });
        root.querySelector('#mwNextBtn').addEventListener('click', () => { step = 3; renderStep(); });
      } else if (step === 3) {
        root.innerHTML = `
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Step 3 of 5</div>
          <h2 style="margin:0 0 6px;">Make it even more you</h2>
          <p class="muted" style="margin:0 0 12px;">Customize tier names, loyalty badges, perks, and custom channel emojis.</p>
          <div style="display:grid;gap:12px;max-height:260px;overflow-y:auto;margin-bottom:14px;">
            ${tiersDraft.map((t, i) => `
              <div class="card">
                <div style="display:grid;grid-template-columns:1fr 120px 100px;gap:8px;margin-bottom:8px;">
                  <input class="input-dark" data-tier-name="${i}" value="${esc(t.name)}" placeholder="Level name" />
                  <input class="input-dark" data-tier-badge="${i}" value="${esc(t.badge)}" placeholder="Badge" />
                  <input type="color" class="input-dark" data-tier-color="${i}" value="${esc(t.color)}" style="padding:3px;height:38px;" />
                </div>
                <textarea class="textarea-dark" rows="2" data-tier-perks="${i}" style="font-size:12px;">${esc(t.perks.join('\n'))}</textarea>
              </div>
            `).join('')}
          </div>
          <div class="field-group">
            <label>Custom Channel Emojis (code | symbol per line)</label>
            <textarea id="mwEmojisTxt" class="textarea-dark" rows="2">${esc(customEmojisText)}</textarea>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <button type="button" class="pill-btn" id="mwBackBtn">Back</button>
            <button type="button" class="pill-btn primary" id="mwNextBtn">Next</button>
          </div>
        `;
        const saveStep3Fields = () => {
          root.querySelectorAll('[data-tier-name]').forEach((el) => { tiersDraft[Number(el.dataset.tierName)].name = el.value.trim() || tiersDraft[Number(el.dataset.tierName)].name; });
          root.querySelectorAll('[data-tier-badge]').forEach((el) => { tiersDraft[Number(el.dataset.tierBadge)].badge = el.value.trim() || 'VIP'; });
          root.querySelectorAll('[data-tier-color]').forEach((el) => { tiersDraft[Number(el.dataset.tierColor)].color = el.value; });
          root.querySelectorAll('[data-tier-perks]').forEach((el) => { tiersDraft[Number(el.dataset.tierPerks)].perks = el.value.split('\n').map((s) => s.trim()).filter(Boolean); });
          customEmojisText = root.querySelector('#mwEmojisTxt')?.value || customEmojisText;
        };
        root.querySelector('#mwBackBtn').addEventListener('click', () => { saveStep3Fields(); step = 2; renderStep(); });
        root.querySelector('#mwNextBtn').addEventListener('click', () => { saveStep3Fields(); step = 4; renderStep(); });
      } else if (step === 4) {
        root.innerHTML = `
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Step 4 of 5</div>
          <h2 style="margin:0 0 6px;">Let us help you grow</h2>
          <p class="muted" style="margin:0 0 14px;">Promote VIP memberships cleanly across your channel and videos.</p>
          <div style="display:grid;gap:14px;margin-bottom:20px;">
            <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
              <div><strong>Highlight members</strong><div class="muted" style="font-size:12px;">Show member profile badges on your channel page</div></div>
              <input type="checkbox" id="mwHighlight" ${growth.highlightMembers ? 'checked' : ''} />
            </label>
            <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
              <div><strong>Thank members</strong><div class="muted" style="font-size:12px;">Show members in the VIP appreciation section</div></div>
              <input type="checkbox" id="mwThank" ${growth.thankMembers ? 'checked' : ''} />
            </label>
            <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
              <div><strong>Give members special chats</strong><div class="muted" style="font-size:12px;">Highlight member comments & loyalty badges</div></div>
              <input type="checkbox" id="mwSpecial" ${growth.specialChats ? 'checked' : ''} />
            </label>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <button type="button" class="pill-btn" id="mwBackBtn">Back</button>
            <button type="button" class="pill-btn primary" id="mwNextBtn">Next</button>
          </div>
        `;
        const saveStep4 = () => {
          growth.highlightMembers = root.querySelector('#mwHighlight').checked;
          growth.thankMembers = root.querySelector('#mwThank').checked;
          growth.specialChats = root.querySelector('#mwSpecial').checked;
        };
        root.querySelector('#mwBackBtn').addEventListener('click', () => { saveStep4(); step = 3; renderStep(); });
        root.querySelector('#mwNextBtn').addEventListener('click', () => { saveStep4(); step = 5; renderStep(); });
      } else {
        root.innerHTML = `
          <div class="muted" style="font-size:12px;margin-bottom:4px;">Step 5 of 5</div>
          <h2 style="margin:0 0 6px;">Review our terms</h2>
          <p class="muted" style="margin:0 0 14px;">Accept these terms to publish your channel memberships on LarpTube.</p>
          <div style="display:grid;gap:12px;margin-bottom:20px;">
            <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;">
              <input type="checkbox" id="mwTerm1" checked />
              <span>My membership offer complies with LarpTube Channel Memberships Policy & Community Guidelines (always free VIP access, no paywalls).</span>
            </label>
            <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer;">
              <input type="checkbox" id="mwTerm2" checked />
              <span>I understand channel owners cannot subscribe to or join their own VIP membership tiers.</span>
            </label>
          </div>
          <div style="display:flex;justify-content:space-between;">
            <button type="button" class="pill-btn" id="mwCancelBtn">Back</button>
            <button type="button" class="pill-btn primary" id="mwConfirmBtn">Confirm</button>
          </div>
        `;
        root.querySelector('#mwCancelBtn').addEventListener('click', () => { step = 4; renderStep(); });
        root.querySelector('#mwConfirmBtn').addEventListener('click', async () => {
          if (!root.querySelector('#mwTerm1').checked || !root.querySelector('#mwTerm2').checked) {
            return showToast('Accept both membership checkboxes to confirm', 'error');
          }
          const customEmojis = customEmojisText.split('\n').map((l) => {
            const [code, symbol] = l.split('|').map((s) => s.trim());
            return code && symbol ? { code, label: code, symbol } : null;
          }).filter(Boolean);
          await API.put(`/api/channels/${encodeURIComponent(ch.id)}`, { membershipTiers: tiersDraft, customEmojis });
          await API.put('/api/studio/settings', {
            channelId: ch.id,
            studioSettings: { membershipGrowth: { ...growth, setupCompleted: true } }
          });
          closeModal();
          showToast('Channel Memberships offer published!', 'success');
          await refreshAll();
        });
      }
    }

    renderStep();
  }

  // Exact 6-Tab Studio Settings Modal (Screenshot 11)
  async function openStudioSettingsModal(initialSection = 'general') {
    if (!state.activeChannel) return openCreateChannelModal(() => openStudioSettingsModal(initialSection));
    const backdrop = document.getElementById('settingsModalBackdrop');
    const card = document.getElementById('settingsModalCard');
    backdrop.classList.remove('hidden');

    const { studioSettings } = await API.get(`/api/studio/settings?channelId=${encodeURIComponent(state.activeChannel.id)}`);
    let cfg = JSON.parse(JSON.stringify(studioSettings));
    let activeSec = typeof initialSection === 'string' && initialSection ? initialSection : 'general';
    let dirty = false;
    let newlyCreatedKey = null;

    async function render() {
      const secs = [
        { id: 'general', label: 'General' },
        { id: 'channel', label: 'Channel' },
        { id: 'uploadDefaults', label: 'Upload defaults' },
        { id: 'permissions', label: 'Permissions' },
        { id: 'communityModeration', label: 'Community moderation' },
        { id: 'apiIntegrations', label: 'API & Integrations' },
        { id: 'agreements', label: 'Agreements' }
      ];

      card.innerHTML = `
        <div class="modal-header">
          <h3>Settings</h3>
          <button type="button" class="icon-btn" id="stSetCloseX">&times;</button>
        </div>
        <div class="settings-body-split">
          <div class="settings-nav-col">
            ${secs.map((s) => `<button type="button" class="settings-tab-btn ${activeSec === s.id ? 'active' : ''}" data-set-tab="${s.id}">${s.label}</button>`).join('')}
          </div>
          <div class="settings-pane-col" id="stSetPane"></div>
        </div>
        <div class="wizard-footer">
          <span></span>
          <div style="display:flex;gap:10px;">
            <button type="button" class="pill-btn" id="stSetCloseBtn">Close</button>
            <button type="button" class="pill-btn ${dirty ? 'primary' : ''}" id="stSetSaveBtn" ${dirty ? '' : 'disabled'}>Save</button>
          </div>
        </div>
      `;

      const closeFn = () => backdrop.classList.add('hidden');
      card.querySelector('#stSetCloseX').addEventListener('click', closeFn);
      card.querySelector('#stSetCloseBtn').addEventListener('click', closeFn);

      card.querySelectorAll('[data-set-tab]').forEach((b) => {
        b.addEventListener('click', () => {
          activeSec = b.dataset.setTab;
          render();
        });
      });

      const pane = card.querySelector('#stSetPane');
      const markDirty = () => {
        dirty = true;
        const sb = card.querySelector('#stSetSaveBtn');
        if (sb) { sb.disabled = false; sb.classList.add('primary'); }
      };

      if (activeSec === 'general') {
        pane.innerHTML = `
          <div class="field-group">
            <label>Default units — Currency</label>
            <select id="sgCurrency" class="select-dark">
              ${['USD — US Dollar', 'AED — UAE Dirham', 'EUR — Euro', 'GBP — British Pound', 'INR — Indian Rupee'].map((c) => `
                <option value="${esc(c)}" ${cfg.general.currency === c ? 'selected' : ''}>${esc(c)}</option>
              `).join('')}
            </select>
          </div>
          <div class="field-group">
            <label>Default playback speed</label>
            <select id="sgSpeed" class="select-dark">
              ${[0.5, 1, 1.25, 1.5, 2, 3, 4].map((r) => `<option value="${r}" ${Number(cfg.general.defaultSpeed || 1) === r ? 'selected' : ''}>${r}x</option>`).join('')}
            </select>
          </div>
        `;
        pane.querySelector('#sgCurrency').addEventListener('change', (e) => { cfg.general.currency = e.target.value; markDirty(); });
        pane.querySelector('#sgSpeed').addEventListener('change', (e) => { cfg.general.defaultSpeed = Number(e.target.value); markDirty(); });
      } else if (activeSec === 'channel') {
        pane.innerHTML = `
          <div class="field-group"><label>Country of residence</label><input id="scCountry" class="input-dark" value="${esc(cfg.channel.country)}" /></div>
          <div class="field-group"><label>Keywords</label><input id="scKeywords" class="input-dark" value="${esc(cfg.channel.keywords)}" placeholder="Enter comma-separated channel keywords" /></div>
          <div class="field-group">
            <label>Audience — Default Made for Kids setting</label>
            <select id="scKidsDef" class="select-dark">
              <option value="review" ${cfg.channel.madeForKidsDefault === 'review' ? 'selected' : ''}>I want to review this setting for every video</option>
              <option value="yes" ${cfg.channel.madeForKidsDefault === 'yes' ? 'selected' : ''}>Yes, set this channel as made for kids</option>
              <option value="no" ${cfg.channel.madeForKidsDefault === 'no' ? 'selected' : ''}>No, set this channel as not made for kids</option>
            </select>
          </div>
          <label><input type="checkbox" id="scShowSubs" ${cfg.channel.showSubscriberCount !== false ? 'checked' : ''} /> Display the number of people subscribed to my channel</label>
        `;
        pane.querySelector('#scCountry').addEventListener('input', (e) => { cfg.channel.country = e.target.value; markDirty(); });
        pane.querySelector('#scKeywords').addEventListener('input', (e) => { cfg.channel.keywords = e.target.value; markDirty(); });
        pane.querySelector('#scKidsDef').addEventListener('change', (e) => { cfg.channel.madeForKidsDefault = e.target.value; markDirty(); });
        pane.querySelector('#scShowSubs').addEventListener('change', (e) => { cfg.channel.showSubscriberCount = e.target.checked; markDirty(); });
      } else if (activeSec === 'uploadDefaults') {
        pane.innerHTML = `
          <div class="field-group"><label>Default title prefix</label><input id="suTitle" class="input-dark" value="${esc(cfg.uploadDefaults.titlePrefix)}" /></div>
          <div class="field-group"><label>Default description</label><textarea id="suDesc" class="textarea-dark" rows="3">${esc(cfg.uploadDefaults.description)}</textarea></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            <div class="field-group"><label>Default visibility</label>
              <select id="suVis" class="select-dark">
                <option value="public" ${cfg.uploadDefaults.visibility === 'public' ? 'selected' : ''}>Public</option>
                <option value="unlisted" ${cfg.uploadDefaults.visibility === 'unlisted' ? 'selected' : ''}>Unlisted</option>
                <option value="private" ${cfg.uploadDefaults.visibility === 'private' ? 'selected' : ''}>Private</option>
              </select>
            </div>
            <div class="field-group"><label>Default category</label>
              <select id="suCat" class="select-dark">
                ${['People & Blogs', 'Gaming', 'Coding', 'Music', 'Tech', 'Education', 'Entertainment'].map((c) => `<option value="${c}" ${cfg.uploadDefaults.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="field-group"><label>Default tags</label><input id="suTags" class="input-dark" value="${esc(cfg.uploadDefaults.tags)}" /></div>
          <div class="field-group"><label>Default comments setting</label>
            <select id="suCom" class="select-dark">
              <option value="on" ${cfg.uploadDefaults.commentsMode === 'on' ? 'selected' : ''}>On</option>
              <option value="pause" ${cfg.uploadDefaults.commentsMode === 'pause' ? 'selected' : ''}>Pause</option>
              <option value="off" ${cfg.uploadDefaults.commentsMode === 'off' ? 'selected' : ''}>Off</option>
            </select>
          </div>
        `;
        pane.querySelector('#suTitle').addEventListener('input', (e) => { cfg.uploadDefaults.titlePrefix = e.target.value; markDirty(); });
        pane.querySelector('#suDesc').addEventListener('input', (e) => { cfg.uploadDefaults.description = e.target.value; markDirty(); });
        pane.querySelector('#suVis').addEventListener('change', (e) => { cfg.uploadDefaults.visibility = e.target.value; markDirty(); });
        pane.querySelector('#suCat').addEventListener('change', (e) => { cfg.uploadDefaults.category = e.target.value; markDirty(); });
        pane.querySelector('#suTags').addEventListener('input', (e) => { cfg.uploadDefaults.tags = e.target.value; markDirty(); });
        pane.querySelector('#suCom').addEventListener('change', (e) => { cfg.uploadDefaults.commentsMode = e.target.value; markDirty(); });
      } else if (activeSec === 'permissions') {
        pane.innerHTML = `
          <h4 style="margin-top:0;">Permissions for ${esc(state.activeChannel.name)}</h4>
          <p class="muted" style="font-size:12px;">Manage who can view analytics, upload videos, and moderate comments.</p>
          <div id="permList" style="display:grid;gap:8px;margin-bottom:12px;">
            ${(cfg.permissions || []).map((p, idx) => `
              <div style="display:flex;justify-content:space-between;padding:8px 12px;background:#1f1f1f;border-radius:8px;">
                <span><strong>${esc(p.handle)}</strong> · ${esc(p.role)}</span>
                ${idx > 0 ? `<button type="button" class="pill-btn" data-rm-perm="${idx}" style="height:26px;font-size:11px;">Remove</button>` : '<span class="muted">Owner</span>'}
              </div>
            `).join('')}
          </div>
          <div style="display:flex;gap:8px;">
            <input id="permHandle" class="input-dark" placeholder="@collaborator" style="flex:1;" />
            <select id="permRole" class="select-dark"><option>Manager</option><option>Editor</option><option>Viewer</option></select>
            <button type="button" class="pill-btn" id="permAddBtn">Invite</button>
          </div>
        `;
        pane.querySelector('#permAddBtn').addEventListener('click', () => {
          const h = pane.querySelector('#permHandle').value.trim();
          if (!h) return;
          cfg.permissions.push({ handle: h, role: pane.querySelector('#permRole').value, access: 'Studio access' });
          markDirty();
          render();
        });
        pane.querySelectorAll('[data-rm-perm]').forEach((b) => {
          b.addEventListener('click', () => {
            cfg.permissions.splice(Number(b.dataset.rmPerm), 1);
            markDirty();
            render();
          });
        });
      } else if (activeSec === 'communityModeration') {
        const cm = cfg.communityModeration;
        pane.innerHTML = `
          <div class="field-group"><label>Managing moderators (comma-separated handles)</label><input id="smMods" class="input-dark" value="${esc(cm.moderators)}" /></div>
          <div class="field-group"><label>Approved users</label><input id="smApp" class="input-dark" value="${esc(cm.approvedUsers)}" /></div>
          <div class="field-group"><label>Hidden users</label><input id="smHid" class="input-dark" value="${esc(cm.hiddenUsers)}" /></div>
          <div class="field-group"><label>Blocked words (comma-separated — blocked automatically from comments)</label><textarea id="smBlocked" class="textarea-dark" rows="3" placeholder="spam, badword, link...">${esc(cm.blockedWords)}</textarea></div>
        `;
        pane.querySelector('#smMods').addEventListener('input', (e) => { cm.moderators = e.target.value; markDirty(); });
        pane.querySelector('#smApp').addEventListener('input', (e) => { cm.approvedUsers = e.target.value; markDirty(); });
        pane.querySelector('#smHid').addEventListener('input', (e) => { cm.hiddenUsers = e.target.value; markDirty(); });
        pane.querySelector('#smBlocked').addEventListener('input', (e) => { cm.blockedWords = e.target.value; markDirty(); });
      } else if (activeSec === 'apiIntegrations') {
        pane.innerHTML = `<div class="muted" style="padding:12px;">Loading API status &amp; keys...</div>`;
        const [intg, keysRes] = await Promise.all([
          API.get('/api/studio/integrations').catch(() => ({})),
          API.get(`/api/studio/api-keys?channelId=${encodeURIComponent(state.activeChannel.id)}`).catch(() => ({ apiKeys: [] }))
        ]);
        const dev = intg.developerApi || {};
        const gAuth = intg.googleAuth || {};
        const ytApi = intg.youtubeApi || {};
        const keys = keysRes.apiKeys || [];
        const baseOrigin = window.location.origin;

        pane.innerHTML = `
          <h4 style="margin-top:0;">Developer API (<code>/api/v1</code>) &amp; External Auth</h4>
          <p class="muted" style="font-size:12px;margin-top:0;">Create bearer API keys for apps, bots, and dashboards, or inspect your <code>.env</code> Google OAuth &amp; YouTube API settings.</p>

          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:14px;">
            <div style="background:#1c1c1c;border:1px solid #303030;border-radius:10px;padding:10px 12px;">
              <div style="font-weight:700;font-size:13px;">Public REST API <code>/api/v1</code></div>
              <div class="muted" style="font-size:12px;margin-top:4px;">${dev.enabled !== false ? '✅ Enabled' : '⛔ Disabled'} · ${dev.requireKey ? 'Key Required' : 'Open Reads / Key Writes'} · ${dev.rateLimitPerMin || 120} req/min</div>
            </div>
            <div style="background:#1c1c1c;border:1px solid #303030;border-radius:10px;padding:10px 12px;">
              <div style="font-weight:700;font-size:13px;">Google OAuth 2.0 Sign-In</div>
              <div class="muted" style="font-size:12px;margin-top:4px;">${gAuth.configured ? '✅ Configured in .env' : '⚙️ Set GOOGLE_CLIENT_ID in .env'}</div>
            </div>
            <div style="background:#1c1c1c;border:1px solid #303030;border-radius:10px;padding:10px 12px;">
              <div style="font-weight:700;font-size:13px;">YouTube Data API v3</div>
              <div class="muted" style="font-size:12px;margin-top:4px;">${ytApi.configured ? '✅ YOUTUBE_API_KEY loaded' : '⚙️ Optional — set YOUTUBE_API_KEY'}</div>
            </div>
            <div style="background:#1c1c1c;border:1px solid #303030;border-radius:10px;padding:10px 12px;">
              <div style="font-weight:700;font-size:13px;">OpenAPI Spec &amp; Media</div>
              <div class="muted" style="font-size:12px;margin-top:4px;"><a href="/api/v1/openapi.json" target="_blank" style="color:#3ea6ff;">openapi.json</a> · FFmpeg ${intg.mediaTools?.ffmpegAvailable ? '✅' : '⚠️'}</div>
            </div>
          </div>

          ${newlyCreatedKey ? `
            <div style="background:#132a17;border:1px solid #2ba640;border-radius:10px;padding:12px;margin-bottom:14px;">
              <div style="font-weight:700;color:#6fe386;margin-bottom:6px;">🔑 New API Key Created (copy now — shown once!)</div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input id="createdApiKeyVal" class="input-dark" readonly value="${esc(newlyCreatedKey.rawKey)}" style="flex:1;font-family:monospace;font-size:12px;" />
                <button type="button" class="pill-btn primary" id="copyCreatedKeyBtn">Copy Key</button>
              </div>
            </div>
          ` : ''}

          <div style="background:#1b1b1b;border:1px solid #2e2e2e;border-radius:10px;padding:12px;margin-bottom:14px;">
            <div style="font-weight:700;margin-bottom:8px;">Generate New API Key</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <input id="newApiKeyName" class="input-dark" placeholder="e.g. Portfolio App / CLI Script" style="flex:1;min-width:180px;" />
              <label style="display:inline-flex;gap:5px;align-items:center;font-size:13px;"><input type="checkbox" id="newApiRead" checked disabled /> read</label>
              <label style="display:inline-flex;gap:5px;align-items:center;font-size:13px;"><input type="checkbox" id="newApiWrite" checked /> write</label>
              <button type="button" class="pill-btn primary" id="genApiKeyBtn">+ Generate Key</button>
            </div>
          </div>

          <div style="display:grid;gap:8px;margin-bottom:14px;">
            ${keys.length ? keys.map((k) => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 12px;background:#1b1b1b;border:1px solid #2d2d2d;border-radius:8px;">
                <div>
                  <strong>${esc(k.name)}</strong>
                  <div class="muted" style="font-size:12px;font-family:monospace;">${esc(k.keyPrefix)} · [${esc((k.scopes || []).join(', '))}] · ${Number(k.requestsCount || 0)} calls</div>
                </div>
                ${k.revoked ? `<span class="muted" style="font-size:12px;">Revoked</span>` : `<button type="button" class="pill-btn" data-revoke-key="${esc(k.id)}" style="height:28px;font-size:12px;">Revoke</button>`}
              </div>
            `).join('') : '<div class="muted" style="font-size:12px;">No database API keys yet. Generate one above or add keys to <code>LARPTUBE_API_KEYS</code> in <code>.env</code>.</div>'}
          </div>

          <div style="font-size:12px;" class="muted">Example request:</div>
          <pre style="background:#141414;border:1px solid #2d2d2d;border-radius:8px;padding:10px;overflow:auto;font-size:11px;color:#d0e6ff;margin:4px 0 0;">curl -H "x-api-key: YOUR_API_KEY" ${esc(baseOrigin)}/api/v1/videos</pre>
        `;

        pane.querySelector('#copyCreatedKeyBtn')?.addEventListener('click', () => {
          navigator.clipboard?.writeText(newlyCreatedKey.rawKey);
          showToast('API key copied to clipboard!', 'success');
        });
        pane.querySelector('#genApiKeyBtn')?.addEventListener('click', async () => {
          const name = pane.querySelector('#newApiKeyName').value.trim();
          if (!name) return showToast('Enter a name for the API key', 'error');
          const scopes = pane.querySelector('#newApiWrite').checked ? ['read', 'write'] : ['read'];
          const created = await API.post('/api/studio/api-keys', {
            name,
            channelId: state.activeChannel.id,
            scopes
          });
          newlyCreatedKey = created.apiKey;
          showToast(`API key "${name}" created!`, 'success');
          render();
        });
        pane.querySelectorAll('[data-revoke-key]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await API.del(`/api/studio/api-keys/${encodeURIComponent(btn.dataset.revokeKey)}`);
            showToast('API key revoked', 'info');
            render();
          });
        });
      } else if (activeSec === 'agreements') {
        pane.innerHTML = `
          <h4 style="margin-top:0;">LarpTube Creator & VIP Agreements</h4>
          <p class="muted">Your channel has accepted the LarpTube Creator Terms and Free Channel Membership VIP Perks agreement.</p>
          <div class="card">✓ Standard LarpTube Terms — Accepted</div>
        `;
      }

      if (card.querySelector('#stSetSaveBtn')) {
        card.querySelector('#stSetSaveBtn').addEventListener('click', async () => {
          try {
            await API.put('/api/studio/settings', { channelId: state.activeChannel.id, studioSettings: cfg });
            showToast('Studio Settings saved!', 'success');
            closeFn();
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      }
    }

    render();
  }

  async function refreshAll() {
    try {
      state.ports = await API.get('/api/ports');
      document.getElementById('backToLarpTubeLink').href = state.ports.mainUrl;
    } catch { /* ignore */ }

    const mine = await API.get('/api/channels');
    state.channels = mine.channels || [];
    state.activeChannel = state.channels.find((c) => c.id === mine.activeChannelId) || state.channels[0] || null;
    if (state.activeChannel) {
      const [ov, cp] = await Promise.all([
        API.get(`/api/studio/overview?channelId=${encodeURIComponent(state.activeChannel.id)}&range=${encodeURIComponent(state.analyticsRange)}`),
        API.get(`/api/studio/copyright?channelId=${encodeURIComponent(state.activeChannel.id)}`).catch(() => null)
      ]);
      state.overview = ov;
      state.copyright = cp;
    } else {
      state.overview = null;
      state.copyright = null;
    }
    renderSidebarChannel();
    renderMain();
  }

  function renderSidebarChannel() {
    const cardEl = document.getElementById('sidebarChannelCard');
    const hdrAv = document.getElementById('studioAvatarBtn');
    const ch = state.activeChannel;
    if (!ch) {
      cardEl.innerHTML = `<div class="ch-avatar-xl">L</div><div class="ch-meta"><strong>No Channel</strong><div class="muted" style="font-size:12px;">Create one to begin</div></div>`;
      hdrAv.classList.remove('has-img');
      hdrAv.textContent = 'L';
      return;
    }
    const letter = (ch.name || 'L').charAt(0).toUpperCase();
    const hasAv = Boolean(ch.avatar);
    cardEl.innerHTML = `
      <div class="ch-avatar-xl">${hasAv ? `<img src="${esc(ch.avatar)}" alt="" />` : esc(letter)}</div>
      <div class="ch-meta">
        <div class="muted" style="font-size:12px;">Your channel</div>
        <strong>${esc(ch.name)}</strong>
        <div class="muted" style="font-size:12px;">${esc(ch.handle)}</div>
      </div>
    `;
    hdrAv.classList.toggle('has-img', hasAv);
    hdrAv.innerHTML = hasAv ? `<img src="${esc(ch.avatar)}" alt="" />` : esc(letter);
  }

  function openStudioImageCropperModal(file, field, channelId) {
    const titleMap = {
      avatar: 'Customize picture',
      banner: 'Customize banner image',
      watermark: 'Customize video watermark'
    };
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const body = openModal(titleMap[field] || 'Customize image', `
          <div class="cropper-stage-wrap">
            <canvas id="cropCanvas" width="600" height="338" class="cropper-canvas"></canvas>
            <div class="cropper-toolbar">
              <span class="muted" style="font-size:14px;" title="Zoom out">🖼️</span>
              <input type="range" id="cropZoom" min="1" max="3.5" step="0.02" value="1" class="cropper-slider" aria-label="Zoom image" />
              <span style="font-size:22px;" title="Zoom in">🖼️</span>
              <button type="button" class="icon-btn" id="cropRotateBtn" title="Rotate 90°" style="margin-left:12px;">↻</button>
            </div>
            <div class="muted" style="font-size:12px;">Drag image to reposition · Use slider to zoom</div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
            <button type="button" class="pill-btn" id="cropCancelBtn">Cancel</button>
            <button type="button" class="pill-btn primary" id="cropDoneBtn">Done</button>
          </div>
        `);

        const canvas = body.querySelector('#cropCanvas');
        const ctx = canvas.getContext('2d');
        const zoomInp = body.querySelector('#cropZoom');
        let zoom = 1;
        let rot = 0; // degrees (0, 90, 180, 270)
        let panX = 0;
        let panY = 0;
        let dragging = false;
        let lastX = 0;
        let lastY = 0;

        // Compute geometry for active mask
        const W = canvas.width;
        const H = canvas.height;
        const mask = field === 'banner'
          ? { type: 'banner', x: 50, y: 27, w: 500, h: 282 }
          : field === 'watermark'
            ? { type: 'square', x: W / 2 - 120, y: H / 2 - 120, w: 240, h: 240 }
            : { type: 'circle', cx: W / 2, cy: H / 2, r: 128 };

        function drawStage() {
          ctx.clearRect(0, 0, W, H);
          ctx.fillStyle = '#0d0d0d';
          ctx.fillRect(0, 0, W, H);

          const rotRad = (rot * Math.PI) / 180;
          const rotated = rot % 180 !== 0;
          const imgW = rotated ? img.height : img.width;
          const imgH = rotated ? img.width : img.height;

          const fitW = mask.type === 'circle' ? mask.r * 2 : mask.w;
          const fitH = mask.type === 'circle' ? mask.r * 2 : mask.h;
          const baseScale = Math.max(fitW / imgW, fitH / imgH);
          const scale = baseScale * zoom;

          ctx.save();
          ctx.translate(W / 2 + panX, H / 2 + panY);
          ctx.rotate(rotRad);
          ctx.scale(scale, scale);
          ctx.drawImage(img, -img.width / 2, -img.height / 2);
          ctx.restore();

          // Dim exterior outside crop region (Even-Odd rule!)
          ctx.save();
          ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
          ctx.beginPath();
          ctx.rect(0, 0, W, H);
          if (mask.type === 'circle') {
            ctx.arc(mask.cx, mask.cy, mask.r, 0, Math.PI * 2, true);
          } else {
            ctx.rect(mask.x + mask.w, mask.y, -mask.w, mask.h);
          }
          ctx.fill('evenodd');

          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 3;
          ctx.beginPath();
          if (mask.type === 'circle') {
            ctx.arc(mask.cx, mask.cy, mask.r, 0, Math.PI * 2);
          } else {
            ctx.rect(mask.x, mask.y, mask.w, mask.h);
          }
          ctx.stroke();

          if (mask.type === 'banner') {
            ctx.strokeStyle = 'rgba(62, 166, 255, 0.8)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 4]);
            const safeW = mask.w * 0.62;
            const safeH = mask.h * 0.36;
            ctx.strokeRect(W / 2 - safeW / 2, H / 2 - safeH / 2, safeW, safeH);
            ctx.setLineDash([]);
            ctx.fillStyle = 'rgba(255,255,255,0.85)';
            ctx.font = '11px Roboto, sans-serif';
            ctx.fillText('Viewable on all devices', W / 2 - 58, H / 2 + safeH / 2 + 14);
          }
          ctx.restore();
        }

        drawStage();

        canvas.addEventListener('pointerdown', (e) => {
          dragging = true;
          lastX = e.clientX;
          lastY = e.clientY;
          canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener('pointermove', (e) => {
          if (!dragging) return;
          panX += e.clientX - lastX;
          panY += e.clientY - lastY;
          lastX = e.clientX;
          lastY = e.clientY;
          drawStage();
        });
        canvas.addEventListener('pointerup', () => { dragging = false; });
        zoomInp.addEventListener('input', () => { zoom = Number(zoomInp.value); drawStage(); });
        body.querySelector('#cropRotateBtn').addEventListener('click', () => { rot = (rot + 90) % 360; drawStage(); });
        body.querySelector('#cropCancelBtn').addEventListener('click', closeModal);

        body.querySelector('#cropDoneBtn').addEventListener('click', () => {
          const outW = field === 'banner' ? 1280 : field === 'watermark' ? 300 : 512;
          const outH = field === 'banner' ? 720 : outW;
          const outCanvas = document.createElement('canvas');
          outCanvas.width = outW;
          outCanvas.height = outH;
          const octx = outCanvas.getContext('2d');

          const rotRad = (rot * Math.PI) / 180;
          const rotated = rot % 180 !== 0;
          const imgW = rotated ? img.height : img.width;
          const imgH = rotated ? img.width : img.height;
          const fitW = mask.type === 'circle' ? mask.r * 2 : mask.w;
          const fitH = mask.type === 'circle' ? mask.r * 2 : mask.h;
          const stageScale = Math.max(fitW / imgW, fitH / imgH) * zoom;
          const ratioX = outW / fitW;
          const ratioY = outH / fitH;

          octx.fillStyle = '#000000';
          octx.fillRect(0, 0, outW, outH);
          octx.save();
          octx.translate(outW / 2 + panX * ratioX, outH / 2 + panY * ratioY);
          octx.rotate(rotRad);
          octx.scale(stageScale * ratioX, stageScale * ratioY);
          octx.drawImage(img, -img.width / 2, -img.height / 2);
          octx.restore();

          outCanvas.toBlob(async (blob) => {
            if (!blob) return showToast('Could not process image', 'error');
            const fd = new FormData();
            fd.append('field', field);
            fd.append('file', blob, `${field}_cropped.png`);
            await API.post(`/api/channels/${encodeURIComponent(channelId)}/media`, fd);
            closeModal();
            showToast(`Updated channel ${field}!`, 'success');
            await refreshAll();
          }, 'image/png');
        });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function renderMain() {
    const main = document.getElementById('studioMain');
    if (!state.activeChannel) {
      main.innerHTML = `
        <div class="card" style="max-width:600px;margin:40px auto;text-align:center;padding:36px;">
          <h2>Welcome to LarpTube Studio</h2>
          <p class="muted">Create your channel to upload videos with the 4-step workflow, customize branding, inspect analytics, and configure Studio Settings.</p>
          <button type="button" class="pill-btn primary" id="emptyCreateChBtn">+ Create Your Channel</button>
        </div>
      `;
      main.querySelector('#emptyCreateChBtn').addEventListener('click', () => openCreateChannelModal());
      return;
    }

    const ch = state.activeChannel;
    const ov = state.overview || {};
    const stats = ov.stats || {};
    const allVideos = (ov.videos || []).filter((v) => !state.searchQuery || v.title.toLowerCase().includes(state.searchQuery));
    const comments = ov.comments || [];
    const members = ov.members || [];
    const subscribers = ov.subscribers || [];

    if (state.activeTab === 'dashboard') {
      const latest = allVideos[0];
      const rangeLabels = { '7d': 'Last 7 days', '28d': 'Last 28 days', '90d': 'Last 90 days', '365d': 'Last 365 days', all: 'Lifetime' };
      main.innerHTML = `
        <div class="dash-header">
          <h1>Channel dashboard</h1>
          <div class="dash-quick-icons" style="align-items:center;">
            <select id="dashRangeSel" class="select-dark" style="width:auto;height:34px;font-size:12px;">
              ${Object.entries(rangeLabels).map(([k, lbl]) => `<option value="${k}" ${state.analyticsRange === k ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
            <button type="button" class="icon-btn" id="dashUploadBtn" title="Upload videos">⬆</button>
            <button type="button" class="icon-btn" id="dashLiveBtn" title="Go live">📡</button>
            <button type="button" class="icon-btn" id="dashPostBtn" title="Create post">📝</button>
          </div>
        </div>
        <div class="dash-grid">
          <div class="card">
            ${latest ? `
              <h3>Latest video performance</h3>
              <img src="${esc(latest.thumbnail)}" alt="" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:#111;margin-bottom:10px;" />
              <div style="font-weight:700;margin-bottom:8px;">${esc(latest.title)}</div>
              <div class="muted" style="font-size:13px;margin-bottom:12px;">Views: ${latest.views} · Watch time: ${(latest.watchSeconds / 60).toFixed(1)} min · Visibility: ${esc(latest.visibility)}</div>
              <button type="button" class="pill-btn" id="dashEditLatestBtn">Edit in Upload Wizard</button>
            ` : `
              <div class="upload-dashed-box">
                <div style="font-size:44px;">🧑‍💻</div>
                <p class="muted" style="margin:0;">Want to see metrics on your recent video? Upload and publish a video to get started.</p>
                <button type="button" class="pill-btn primary" id="dashStartUploadBtn">Upload videos</button>
              </div>
            `}
          </div>

          <div style="display:grid;gap:18px;">
            <div class="card">
              <h3>Channel analytics</h3>
              <div class="muted" style="font-size:12px;">Current subscribers</div>
              <div style="font-size:30px;font-weight:700;margin:4px 0 14px;">${stats.subscribersCount || 0}</div>
              <div style="border-top:1px solid var(--border);padding-top:12px;">
                <strong>Summary</strong> <span class="muted" style="font-size:12px;">${esc({ '7d': 'Last 7 days', '28d': 'Last 28 days', '90d': 'Last 90 days', '365d': 'Last 365 days', all: 'Lifetime' }[state.analyticsRange] || 'Last 28 days')}</span>
                <div style="display:flex;justify-content:space-between;margin-top:8px;"><span>Views</span><strong>${stats.totalViews || 0}</strong></div>
                <div style="display:flex;justify-content:space-between;margin-top:6px;"><span>Watch time (hours)</span><strong>${esc(stats.watchTimeHours || '0.00')}</strong></div>
              </div>
              <button type="button" class="pill-btn" data-go-tab="analytics" style="margin-top:14px;">Go to channel analytics</button>
            </div>

            <div class="card">
              <h3>Recent subscribers & VIP members</h3>
              ${subscribers.length || members.length ? `
                ${members.slice(0, 3).map((m) => `<div style="display:flex;justify-content:space-between;padding:6px 0;"><span>${esc(m.member_name || m.member_channel_id)}</span><span style="color:var(--gold);">★ ${esc(m.badge_label)}</span></div>`).join('')}
                ${subscribers.slice(0, 3).map((s) => `<div style="padding:6px 0;" class="muted">${esc(s.sub_name || s.subscriber_channel_id)} (${esc(s.sub_handle || '')})</div>`).join('')}
              ` : `<p class="muted">No subscribers or VIP members yet.</p>`}
            </div>
          </div>

          <div class="card">
            <h3>Recent comments & Studio quick links</h3>
            ${comments.length ? comments.slice(0, 4).map((c) => `
              <div style="padding:8px 0;border-bottom:1px solid var(--border);">
                <strong>${esc(c.author_name)}</strong> <span class="muted" style="font-size:11px;">on ${esc(c.target_title || 'Post')}</span>
                <div>${esc(c.content || '[Image/GIF]')}</div>
              </div>
            `).join('') : `<p class="muted">No comments yet.</p>`}
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:16px;">
              <a class="pill-btn" href="${esc(state.ports.mainUrl)}/channel/${encodeURIComponent(ch.id)}" target="_blank">📺 View Channel on LarpTube</a>
              <a class="pill-btn" href="${esc(state.ports.musicUrl)}" target="_blank">🎵 Open LarpTube Music</a>
              <a class="pill-btn" href="${esc(state.ports.kidsUrl)}" target="_blank">🧸 Open LarpTube Kids</a>
            </div>
          </div>
        </div>
      `;
      main.querySelector('#dashRangeSel')?.addEventListener('change', async (e) => {
        state.analyticsRange = e.target.value;
        await refreshAll();
      });
      main.querySelector('#dashUploadBtn').addEventListener('click', () => openUploadWizard(null, 'video'));
      main.querySelector('#dashLiveBtn').addEventListener('click', () => openUploadWizard(null, 'live'));
      main.querySelector('#dashPostBtn').addEventListener('click', () => openQuickPostModal());
      main.querySelector('#dashStartUploadBtn')?.addEventListener('click', () => openUploadWizard(null, 'video'));
      main.querySelector('#dashEditLatestBtn')?.addEventListener('click', () => openUploadWizard(latest));
      main.querySelectorAll('[data-go-tab]').forEach((b) => b.addEventListener('click', () => { state.activeTab = b.dataset.goTab; renderMain(); }));
    } else if (state.activeTab === 'content') {
      const subTabs = [
        { id: 'all', label: 'All' },
        { id: 'video', label: 'Videos' },
        { id: 'short', label: 'Shorts' },
        { id: 'live', label: 'Live' },
        { id: 'music', label: 'LT Music' },
        { id: 'kids', label: 'LT Kids' }
      ];
      const filtered = allVideos.filter((v) => state.contentSubTab === 'all' || (state.contentSubTab === 'kids' ? v.isKids : v.contentKind === state.contentSubTab));
      const allSelected = filtered.length > 0 && filtered.every((v) => state.selectedVideoIds.has(v.videoId));
      const selectedList = [...state.selectedVideoIds].filter((id) => filtered.some((v) => v.videoId === id));
      main.innerHTML = `
        <div class="dash-header">
          <h1>Channel content</h1>
          <button type="button" class="pill-btn primary" id="cntUploadBtn">+ Upload videos</button>
        </div>
        <div class="subtabs">
          ${subTabs.map((t) => `<button type="button" class="subtab ${state.contentSubTab === t.id ? 'active' : ''}" data-csub="${t.id}">${t.label}</button>`).join('')}
        </div>
        ${selectedList.length ? `
          <div class="bulk-toolbar">
            <strong>${selectedList.length} selected</strong>
            <select id="bulkVisSel" class="select-dark" style="width:auto;height:30px;font-size:12px;">
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </select>
            <button type="button" class="pill-btn" id="bulkVisApplyBtn" style="height:30px;font-size:12px;">Set Visibility</button>
            <button type="button" class="pill-btn" id="bulkDelApplyBtn" style="height:30px;font-size:12px;color:#ff6b6b;">🗑 Delete Selected</button>
            <button type="button" class="pill-btn" id="bulkClearSelBtn" style="height:30px;font-size:12px;">Clear</button>
          </div>
        ` : ''}
        <div class="card" style="overflow-x:auto;">
          ${filtered.length ? `
            <table class="studio-table">
              <thead><tr><th style="width:28px;"><input type="checkbox" id="bulkSelectAllChk" ${allSelected ? 'checked' : ''} aria-label="Select all" /></th><th>Video</th><th>Visibility</th><th>Restrictions</th><th>Date</th><th>Views</th><th>Actions</th></tr></thead>
              <tbody>
                ${filtered.map((v) => `
                  <tr>
                    <td><input type="checkbox" data-bulk-vid="${esc(v.videoId)}" ${state.selectedVideoIds.has(v.videoId) ? 'checked' : ''} aria-label="Select video" /></td>
                    <td>
                      <div style="display:flex;gap:12px;align-items:center;">
                        <img src="${esc(v.thumbnail)}" alt="" style="width:96px;height:54px;object-fit:cover;border-radius:6px;background:#111;" />
                        <div>
                          <strong>${esc(v.title)}</strong>
                          ${v.promoted ? `<span class="status-pill blue" style="margin-left:6px;">📣 Promoted</span>` : ''}
                          <div class="muted" style="font-size:12px;">${esc(v.contentKind.toUpperCase())} · ${esc(v.duration)} · SEO ${v.seo?.score ?? 0}% (${esc(v.seo?.grade || 'C')})</div>
                        </div>
                      </div>
                    </td>
                    <td>${esc(v.visibility)}</td>
                    <td>
                      ${v.copyrightStatus === 'strike'
                        ? `<span class="status-pill danger">⛔ Copyright strike</span>`
                        : v.copyrightStatus === 'claim'
                          ? `<span class="status-pill warn">⚠ Copyright claim</span>`
                          : v.madeForKids
                            ? `<span class="status-pill">Made for kids</span>`
                            : `<span class="muted">None</span>`}
                    </td>
                    <td><span class="muted" style="font-size:12px;">${esc(v.publishedText || '')}</span></td>
                    <td>${v.views}</td>
                    <td style="white-space:nowrap;">
                      <button type="button" class="pill-btn" data-wz-edit="${esc(v.videoId)}" style="height:28px;font-size:12px;">Edit</button>
                      <button type="button" class="pill-btn ${v.promoted ? 'blue' : ''}" data-cnt-promote="${esc(v.videoId)}" style="height:28px;font-size:12px;">📣 ${v.promoted ? 'Promoted' : 'Promote'}</button>
                      <button type="button" class="pill-btn" data-cnt-del="${esc(v.videoId)}" style="height:28px;font-size:12px;">🗑</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          ` : `<p class="muted">No content in this category yet. Click <b>+ Upload videos</b> to open the 4-step Upload Wizard.</p>`}
        </div>
      `;
      main.querySelector('#bulkSelectAllChk')?.addEventListener('change', (e) => {
        if (e.target.checked) filtered.forEach((v) => state.selectedVideoIds.add(v.videoId));
        else filtered.forEach((v) => state.selectedVideoIds.delete(v.videoId));
        renderMain();
      });
      main.querySelectorAll('[data-bulk-vid]').forEach((chk) => {
        chk.addEventListener('change', () => {
          if (chk.checked) state.selectedVideoIds.add(chk.dataset.bulkVid);
          else state.selectedVideoIds.delete(chk.dataset.bulkVid);
          renderMain();
        });
      });
      main.querySelector('#bulkClearSelBtn')?.addEventListener('click', () => {
        state.selectedVideoIds.clear();
        renderMain();
      });
      main.querySelector('#bulkVisApplyBtn')?.addEventListener('click', async () => {
        try {
          const visibility = main.querySelector('#bulkVisSel').value;
          const res = await API.post('/api/studio/videos/bulk', {
            channelId: ch.id, videoIds: selectedList, action: 'visibility', visibility
          });
          showToast(`Updated ${res.affected || selectedList.length} video(s) to ${visibility}`, 'success');
          state.selectedVideoIds.clear();
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      });
      main.querySelector('#bulkDelApplyBtn')?.addEventListener('click', () => {
        const body = openModal('Delete Selected Videos?', `
          <p style="margin-top:0;">Permanently delete <strong>${selectedList.length}</strong> selected video(s)? This removes their video files, subtitles, and comments.</p>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="pill-btn" id="blkDelCancel">Cancel</button>
            <button type="button" class="pill-btn" id="blkDelOk" style="background:#d93025;color:#fff;">🗑 Delete ${selectedList.length}</button>
          </div>
        `);
        body.querySelector('#blkDelCancel').addEventListener('click', closeModal);
        body.querySelector('#blkDelOk').addEventListener('click', async () => {
          try {
            const res = await API.post('/api/studio/videos/bulk', {
              channelId: ch.id, videoIds: selectedList, action: 'delete'
            });
            closeModal();
            showToast(`Deleted ${res.affected || selectedList.length} video(s)`, 'success');
            state.selectedVideoIds.clear();
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      main.querySelector('#cntUploadBtn').addEventListener('click', () => openUploadWizard(null, state.contentSubTab === 'all' ? 'video' : state.contentSubTab));
      main.querySelectorAll('[data-csub]').forEach((b) => b.addEventListener('click', () => { state.contentSubTab = b.dataset.csub; renderMain(); }));
      main.querySelectorAll('[data-wz-edit]').forEach((b) => b.addEventListener('click', () => {
        const v = allVideos.find((x) => x.videoId === b.dataset.wzEdit);
        if (v) openUploadWizard(v);
      }));
      main.querySelectorAll('[data-cnt-promote]').forEach((b) => b.addEventListener('click', async () => {
        const vidId = b.dataset.cntPromote;
        const vidObj = allVideos.find((x) => x.videoId === vidId);
        if (!vidObj) return;
        const body = openModal(`Promote Video — ${vidObj.title}`, `
          <p class="muted" style="margin-top:0;">Boost this video across LarpTube's Home feed and Up Next recommendations cleanly without ads.</p>
          <div class="field-group">
            <label>Promo Headline (optional)</label>
            <input type="text" id="stPromHead" class="input-dark" value="${esc(vidObj.promoteHeadline || '')}" placeholder="e.g. Must watch!" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            ${vidObj.promoted ? `<button type="button" class="pill-btn" id="stPromOffBtn">Pause Promotion</button>` : ''}
            <button type="button" class="pill-btn primary" id="stPromOnBtn">📣 ${vidObj.promoted ? 'Update' : 'Promote Video'}</button>
          </div>
        `);
        body.querySelector('#stPromOnBtn').addEventListener('click', async () => {
          try {
            await API.post(`/api/videos/${encodeURIComponent(vidId)}/promote`, { promoted: true, headline: body.querySelector('#stPromHead').value });
            closeModal();
            showToast('Video promoted across LarpTube!', 'success');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
        body.querySelector('#stPromOffBtn')?.addEventListener('click', async () => {
          try {
            await API.post(`/api/videos/${encodeURIComponent(vidId)}/promote`, { promoted: false });
            closeModal();
            showToast('Promotion paused', 'info');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      }));
      main.querySelectorAll('[data-cnt-del]').forEach((b) => b.addEventListener('click', () => {
        const vidId = b.dataset.cntDel;
        const vidObj = allVideos.find((x) => x.videoId === vidId) || { videoId: vidId, title: 'this video' };
        const body = openModal('Delete Video Permanently?', `
          <p style="margin-top:0;line-height:1.5;">Are you sure you want to permanently delete <strong>"${esc(vidObj.title)}"</strong>?</p>
          <p class="muted" style="font-size:13px;margin-bottom:20px;">This will permanently remove the video file, analytics, subtitles, and comments. This cannot be undone.</p>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="pill-btn" id="stDelCancelBtn">Cancel</button>
            <button type="button" class="pill-btn" id="stDelConfirmBtn" style="background:#d93025;color:#fff;font-weight:700;">🗑 Delete permanently</button>
          </div>
        `);
        body.querySelector('#stDelCancelBtn').addEventListener('click', closeModal);
        body.querySelector('#stDelConfirmBtn').addEventListener('click', async () => {
          try {
            await API.del(`/api/studio/videos/${encodeURIComponent(vidId)}`);
            closeModal();
            showToast(`Deleted "${vidObj.title}"`, 'success');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      }));
    } else if (state.activeTab === 'analytics') {
      const series = Array.isArray(ov.series) ? ov.series : (Array.isArray(stats.series) ? stats.series : []);
      const maxViews = Math.max(1, ...series.map((d) => Number(d.views || 0)));
      const sortedTop = [...allVideos].sort((a, b) =>
        state.analyticsSort === 'watch'
          ? (b.watchSeconds || 0) - (a.watchSeconds || 0)
          : (b.views || 0) - (a.views || 0)
      );
      const barW = 36;
      const chartW = Math.max(520, series.length * 46 + 40);
      const chartH = 160;
      const svgBars = series.map((pt, idx) => {
        const v = Number(pt.views || 0);
        const h = Math.max(v > 0 ? 8 : 3, Math.round((v / maxViews) * (chartH - 36)));
        const x = 20 + idx * 46;
        const y = chartH - 22 - h;
        return `
          <g>
            <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="5" fill="var(--blue)" opacity="${v > 0 ? '0.9' : '0.28'}"></rect>
            ${v > 0 ? `<text x="${x + barW / 2}" y="${y - 4}" text-anchor="middle" font-size="10" fill="currentColor">${v}</text>` : ''}
            <text x="${x + barW / 2}" y="${chartH - 6}" text-anchor="middle" font-size="10" fill="var(--muted)">${esc(pt.label || '')}</text>
          </g>
        `;
      }).join('');

      main.innerHTML = `
        <div class="dash-header">
          <h1>Channel analytics</h1>
          <div style="display:flex;gap:8px;align-items:center;">
            <select id="anRangeSel" class="select-dark" style="width:auto;height:34px;font-size:12px;">
              <option value="7d" ${state.analyticsRange === '7d' ? 'selected' : ''}>Last 7 days</option>
              <option value="28d" ${state.analyticsRange === '28d' ? 'selected' : ''}>Last 28 days</option>
              <option value="90d" ${state.analyticsRange === '90d' ? 'selected' : ''}>Last 90 days</option>
              <option value="365d" ${state.analyticsRange === '365d' ? 'selected' : ''}>Last 365 days</option>
              <option value="all" ${state.analyticsRange === 'all' ? 'selected' : ''}>Lifetime</option>
            </select>
            <select id="anSortSel" class="select-dark" style="width:auto;height:34px;font-size:12px;">
              <option value="views" ${state.analyticsSort === 'views' ? 'selected' : ''}>Sort Top Content: Views</option>
              <option value="watch" ${state.analyticsSort === 'watch' ? 'selected' : ''}>Sort Top Content: Watch Time</option>
            </select>
          </div>
        </div>
        <div class="dash-grid" style="margin-bottom:20px;">
          <div class="card"><div class="muted">Views</div><div style="font-size:28px;font-weight:700;">${stats.totalViews || 0}</div></div>
          <div class="card"><div class="muted">Watch time (hours)</div><div style="font-size:28px;font-weight:700;">${esc(stats.watchTimeHours || '0.00')}</div></div>
          <div class="card"><div class="muted">Subscribers</div><div style="font-size:28px;font-weight:700;">${stats.subscribersCount || 0}</div></div>
          <div class="card"><div class="muted">Likes</div><div style="font-size:28px;font-weight:700;">${stats.totalLikes || 0}</div></div>
        </div>
        <div class="card" style="margin-bottom:20px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <h3 style="margin:0;">14-Day Views Trend</h3>
            <span class="muted" style="font-size:12px;">Qualified views (&ge; 3% watch threshold)</span>
          </div>
          <div class="analytics-chart-wrap">
            ${series.length
              ? `<svg viewBox="0 0 ${chartW} ${chartH}" width="${chartW}" height="${chartH}" role="img" aria-label="14-day views chart">${svgBars}</svg>`
              : `<p class="muted">No analytics points recorded yet.</p>`}
          </div>
        </div>
        <div class="card">
          <h3>Top Content</h3>
          <table class="studio-table">
            <thead><tr><th>Title</th><th>Type</th><th>Views</th><th>Watch Time</th></tr></thead>
            <tbody>
              ${sortedTop.map((v) => `<tr><td>${esc(v.title)}</td><td>${esc(v.contentKind)}</td><td>${v.views}</td><td>${(v.watchSeconds / 60).toFixed(1)} min</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No videos in selected window.</td></tr>'}
            </tbody>
          </table>
        </div>
      `;
      main.querySelector('#anRangeSel')?.addEventListener('change', async (e) => {
        state.analyticsRange = e.target.value;
        await refreshAll();
      });
      main.querySelector('#anSortSel')?.addEventListener('change', (e) => {
        state.analyticsSort = e.target.value;
        renderMain();
      });
    } else if (state.activeTab === 'community') {
      const posts = ov.posts || [];
      main.innerHTML = `
        <div class="dash-header"><h1>Community &amp; Comments</h1><button type="button" class="pill-btn primary" id="cmNewPostBtn">+ Create Post</button></div>
        <div class="dash-grid">
          <div class="card">
            <h3>Community Posts (${posts.length})</h3>
            ${posts.length ? posts.map((p) => `
              <div style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:12px;align-items:flex-start;">
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;">
                    <span class="status-pill">${esc((p.postType || 'text').toUpperCase())}</span>
                    <span class="status-pill">${esc(p.status || 'published')}</span>
                    ${p.membersOnly ? `<span class="status-pill warn">VIP</span>` : ''}
                    <span class="muted" style="font-size:11px;">👍 ${p.likes || 0}</span>
                  </div>
                  <div style="word-break:break-word;">${esc(p.content || '(Attachment post)')}</div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                  <button type="button" class="pill-btn" data-st-edit-post="${esc(p.id)}" style="height:28px;font-size:12px;">Edit</button>
                  <button type="button" class="pill-btn" data-st-del-post="${esc(p.id)}" style="height:28px;font-size:12px;color:#ff6b6b;">🗑</button>
                </div>
              </div>
            `).join('') : `<p class="muted">No community posts yet.</p>`}
          </div>

          <div class="card">
            <h3>Viewer Comments (${comments.length})</h3>
            ${comments.length ? comments.map((c) => `
              <div style="padding:12px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:12px;">
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                    <strong>${esc(c.author_name)}</strong>
                    <span class="muted" style="font-size:12px;">on ${esc(c.target_title || 'Post')}</span>
                    ${c.status === 'held' ? `<span class="status-pill warn">Held for review</span>` : ''}
                  </div>
                  <div>${esc(c.content || '[Image/GIF]')}</div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;">
                  ${c.status === 'held' ? `<button type="button" class="pill-btn primary" data-c-approve="${esc(c.id)}" style="height:28px;font-size:12px;">Approve</button>` : ''}
                  <button type="button" class="pill-btn" data-c-heart="${esc(c.id)}" style="height:28px;">${c.hearted ? '❤️' : '🤍'}</button>
                  <button type="button" class="pill-btn" data-c-del="${esc(c.id)}" style="height:28px;">🗑</button>
                </div>
              </div>
            `).join('') : `<p class="muted">No comments yet.</p>`}
          </div>
        </div>
      `;
      main.querySelector('#cmNewPostBtn').addEventListener('click', openQuickPostModal);
      main.querySelectorAll('[data-st-edit-post]').forEach((b) => b.addEventListener('click', () => {
        const p = posts.find((x) => x.id === b.dataset.stEditPost);
        if (!p) return;
        const body = openModal('Edit Community Post', `
          <div class="field-group"><label>Content</label><textarea id="epContent" class="textarea-dark" rows="4">${esc(p.content || '')}</textarea></div>
          <div class="field-group"><label>Status</label>
            <select id="epStatus" class="select-dark">
              <option value="published" ${p.status === 'published' ? 'selected' : ''}>Published</option>
              <option value="archived" ${p.status === 'archived' ? 'selected' : ''}>Archived</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="pill-btn" id="epCancelBtn">Cancel</button>
            <button type="button" class="pill-btn primary" id="epSaveBtn">Save</button>
          </div>
        `);
        body.querySelector('#epCancelBtn').addEventListener('click', closeModal);
        body.querySelector('#epSaveBtn').addEventListener('click', async () => {
          try {
            await API.put(`/api/posts/${encodeURIComponent(p.id)}`, {
              content: body.querySelector('#epContent').value,
              status: body.querySelector('#epStatus').value
            });
            closeModal();
            showToast('Post updated!', 'success');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      }));
      main.querySelectorAll('[data-st-del-post]').forEach((b) => b.addEventListener('click', async () => {
        if (!window.confirm('Delete this community post permanently?')) return;
        try {
          await API.del(`/api/posts/${encodeURIComponent(b.dataset.stDelPost)}`);
          showToast('Post deleted', 'success');
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      }));
      main.querySelectorAll('[data-c-approve]').forEach((b) => b.addEventListener('click', async () => {
        try {
          await API.post(`/api/comments/${encodeURIComponent(b.dataset.cApprove)}/approve`, {});
          showToast('Comment approved!', 'success');
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      }));
      main.querySelectorAll('[data-c-heart]').forEach((b) => b.addEventListener('click', async () => {
        try {
          await API.post(`/api/comments/${encodeURIComponent(b.dataset.cHeart)}/heart`, {});
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      }));
      main.querySelectorAll('[data-c-del]').forEach((b) => b.addEventListener('click', async () => {
        if (!window.confirm('Delete this comment permanently?')) return;
        try {
          await API.del(`/api/comments/${encodeURIComponent(b.dataset.cDel)}`);
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      }));
    } else if (state.activeTab === 'subtitles') {
      main.innerHTML = `
        <h1>Channel subtitles</h1>
        <div class="card">
          ${allVideos.length ? `
            <table class="studio-table">
              <thead><tr><th>Video</th><th>Subtitles</th><th>Action</th></tr></thead>
              <tbody>
                ${allVideos.map((v) => `
                  <tr>
                    <td>${esc(v.title)}</td>
                    <td>${(v.subtitles || []).length} track(s)</td>
                    <td><button type="button" class="pill-btn" data-sub-vid="${esc(v.videoId)}" style="height:28px;">Manage in Wizard</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          ` : `<p class="muted">Upload a video first to add subtitles.</p>`}
        </div>
      `;
      main.querySelectorAll('[data-sub-vid]').forEach((b) => b.addEventListener('click', () => {
        const v = allVideos.find((x) => x.videoId === b.dataset.subVid);
        if (v) openUploadWizard(v);
      }));
    } else if (state.activeTab === 'copyright') {
      const cp = state.copyright || { activeStrikesCount: 0, strikes: [], claims: [], issuedByChannel: [], otherVideos: [] };
      const subs = [
        { id: 'overview', label: `Claims & Strikes (${(cp.claims?.length || 0) + (cp.strikes?.length || 0)})` },
        { id: 'scanner', label: 'Content Detection Scanner' },
        { id: 'removal', label: 'Issue Claim / Takedown' }
      ];
      main.innerHTML = `
        <div class="dash-header">
          <h1>Content detection &amp; Copyright</h1>
          <button type="button" class="pill-btn primary" id="cpRunScanBtn">🔍 Run Content ID &amp; Hash Scan</button>
        </div>
        <div class="card" style="margin-bottom:18px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:14px;">
          <div>
            <div style="font-size:16px;font-weight:700;margin-bottom:4px;">Channel Copyright Strikes: ${cp.activeStrikesCount || 0} of 3</div>
            <div class="muted" style="font-size:13px;">Active copyright strikes remove infringing videos from public discovery feeds until resolved or retracted.</div>
          </div>
          <div class="strike-dots">
            ${[0, 1, 2].map((i) => `<span class="strike-dot ${i < (cp.activeStrikesCount || 0) ? 'active' : ''}" title="Strike slot ${i + 1}"></span>`).join('')}
          </div>
        </div>
        <div class="subtabs">
          ${subs.map((t) => `<button type="button" class="subtab ${state.copyrightSubTab === t.id ? 'active' : ''}" data-cpsub="${t.id}">${esc(t.label)}</button>`).join('')}
        </div>
        <div id="cpTabBody"></div>
      `;

      main.querySelector('#cpRunScanBtn').addEventListener('click', async () => {
        const res = await API.post('/api/studio/copyright/scan', { channelId: ch.id });
        showToast(`Scanned ${res.scannedCount} video(s) for SHA-256 & audio/title duplicates`, 'success');
        await refreshAll();
      });
      main.querySelectorAll('[data-cpsub]').forEach((b) => b.addEventListener('click', () => { state.copyrightSubTab = b.dataset.cpsub; renderMain(); }));

      const cpBody = main.querySelector('#cpTabBody');
      if (state.copyrightSubTab === 'overview') {
        const rows = [...(cp.strikes || []), ...(cp.claims || [])];
        cpBody.innerHTML = `
          <div class="card">
            <h3 style="margin-top:0;">Claims &amp; Strikes Against Your Videos</h3>
            ${rows.length ? `
              <table class="studio-table">
                <thead><tr><th>Type</th><th>Video</th><th>Claimant / Reason</th><th>Impact</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  ${rows.map((e) => `
                    <tr>
                      <td><span class="status-pill ${e.event_type === 'strike' ? 'danger' : 'warn'}">${esc(e.event_type.toUpperCase())}</span></td>
                      <td><strong>${esc(e.video_title || e.asset_title)}</strong></td>
                      <td><div>${esc(e.claimant_name)}</div><div class="muted" style="font-size:12px;">${esc(e.reason)}</div></td>
                      <td>${esc(e.impact)}</td>
                      <td><span class="status-pill">${esc(e.status)}</span></td>
                      <td style="white-space:nowrap;">
                        ${e.status === 'active' ? `<button type="button" class="pill-btn" data-cp-act="dispute" data-cp-id="${esc(e.id)}" style="height:28px;font-size:12px;">Dispute</button>` : ''}
                        ${e.event_type === 'strike' && (e.status === 'active' || e.status === 'disputed') ? `<button type="button" class="pill-btn" data-cp-act="appeal" data-cp-id="${esc(e.id)}" style="height:28px;font-size:12px;">Appeal</button>` : ''}
                        ${e.status !== 'resolved' && e.status !== 'retracted' ? `<button type="button" class="pill-btn" data-cp-act="resolve" data-cp-id="${esc(e.id)}" style="height:28px;font-size:12px;">Resolve</button>` : ''}
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            ` : `<p class="muted" style="margin:0;">Good news — no active copyright claims or strikes on your videos.</p>`}
          </div>
        `;
      } else if (state.copyrightSubTab === 'scanner') {
        cpBody.innerHTML = `
          <div class="card">
            <h3 style="margin-top:0;">Uploaded Media SHA-256 &amp; Content ID Status (${allVideos.length})</h3>
            ${allVideos.length ? `
              <table class="studio-table">
                <thead><tr><th>Video</th><th>SHA-256 Fingerprint</th><th>Detection Result</th></tr></thead>
                <tbody>
                  ${allVideos.map((v) => `
                    <tr>
                      <td><strong>${esc(v.title)}</strong></td>
                      <td><code style="font-size:11px;color:#aaa;">${esc(v.fileHash ? v.fileHash.slice(0, 32) + '...' : 'External / Legacy')}</code></td>
                      <td>${v.copyrightStatus === 'none' ? `<span class="status-pill ok">✓ Clean (No match)</span>` : `<span class="status-pill warn">${esc(v.restrictionsText)}</span>`}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            ` : `<p class="muted">Upload a video first to inspect its Content ID hash.</p>`}
          </div>
        `;
      } else {
        const others = cp.otherVideos || [];
        const issued = cp.issuedByChannel || [];
        cpBody.innerHTML = `
          <div class="dash-grid">
            <div class="card">
              <h3 style="margin-top:0;">Submit Copyright Claim or Strike</h3>
              <p class="muted" style="font-size:12px;">Detect and take action on unauthorized reuploads across LarpTube.</p>
              <div class="field-group">
                <label>Target Video</label>
                <select id="cpTargetVid" class="select-dark">
                  ${others.length ? others.map((o) => `<option value="${esc(o.id)}">${esc(o.title)} — ${esc(o.channel_name || 'Creator')}</option>`).join('') : `<option value="">No external creator videos found</option>`}
                </select>
              </div>
              <div class="field-group">
                <label>Action Type</label>
                <select id="cpEvType" class="select-dark">
                  <option value="claim">Copyright Claim (Notice + Restrictions)</option>
                  <option value="strike">Copyright Strike (Removal / Takedown from Public Feed)</option>
                </select>
              </div>
              <div class="field-group">
                <label>Reason / Original Work Reference</label>
                <input type="text" id="cpReasonInput" class="input-dark" placeholder="e.g. Full unauthorized reupload of my original video" />
              </div>
              <button type="button" class="pill-btn primary" id="cpSubmitIssueBtn" ${others.length ? '' : 'disabled'}>Submit Copyright Action</button>
            </div>
            <div class="card">
              <h3 style="margin-top:0;">Claims &amp; Strikes You Issued (${issued.length})</h3>
              ${issued.length ? issued.map((e) => `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);gap:10px;">
                  <div>
                    <strong>${esc(e.video_title || e.asset_title)}</strong> (${esc(e.target_channel_name || '')})
                    <div class="muted" style="font-size:12px;">${esc(e.event_type.toUpperCase())} · Status: ${esc(e.status)}</div>
                  </div>
                  ${e.status !== 'retracted' ? `<button type="button" class="pill-btn" data-cp-act="retract" data-cp-id="${esc(e.id)}" style="height:28px;font-size:12px;">Retract</button>` : ''}
                </div>
              `).join('') : `<p class="muted">No claims or strikes submitted by your channel.</p>`}
            </div>
          </div>
        `;
        cpBody.querySelector('#cpSubmitIssueBtn')?.addEventListener('click', async () => {
          const videoId = cpBody.querySelector('#cpTargetVid').value;
          const eventType = cpBody.querySelector('#cpEvType').value;
          const reason = cpBody.querySelector('#cpReasonInput').value.trim();
          if (!videoId) return;
          await API.post('/api/studio/copyright', { claimantChannelId: ch.id, videoId, eventType, reason });
          showToast(`Submitted ${eventType} cleanly`, 'success');
          await refreshAll();
        });
      }

      main.querySelectorAll('[data-cp-act]').forEach((b) => {
        b.addEventListener('click', async () => {
          const action = b.dataset.cpAct;
          const id = b.dataset.cpId;
          let note = '';
          if (action === 'dispute' || action === 'appeal') {
            const inp = window.prompt(`Enter ${action} explanation:`);
            if (inp === null) return;
            note = inp.trim() || `Creator submitted ${action}`;
          }
          try {
            await API.put(`/api/studio/copyright/${encodeURIComponent(id)}`, { action, note });
            showToast(`Updated record (${action})`, 'success');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
    } else if (state.activeTab === 'earn') {
      const growth = ch.studioSettings?.membershipGrowth || {};
      const perks = ch.studioSettings?.supporterPerks || {};
      const strikesCount = state.copyright?.activeStrikesCount || 0;
      const watchHours = Number(stats.watchTimeHours || 0);
      const subsCount = Number(stats.subscribersCount || 0);
      main.innerHTML = `
        <div class="dash-header">
          <div>
            <h1 style="margin:0;">Earn on LarpTube</h1>
            <div class="muted" style="font-size:13px;">Creator memberships, supporter tips &amp; milestones — 100% ad-free platform</div>
          </div>
          <button type="button" class="pill-btn primary" id="earnWizardBtn">✨ Explore Membership Setup (5 Steps)</button>
        </div>

        <div class="dash-grid" style="margin-bottom:18px;">
          <div class="card">
            <h3 style="margin-top:0;">LarpTube Creator Partner Progress</h3>
            <div style="margin-bottom:14px;">
              <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:5px;">
                <span>Subscribers</span><strong>${subsCount} / 1,000</strong>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Math.round((subsCount / 1000) * 100))}%"></div></div>
            </div>
            <div style="margin-bottom:14px;">
              <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:5px;">
                <span>Public watch hours</span><strong>${watchHours.toFixed(1)} / 4,000 hrs</strong>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Math.round((watchHours / 4000) * 100))}%"></div></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;">
              <span>Community &amp; Copyright safety</span>
              ${strikesCount === 0
                ? `<span class="status-pill ok">✓ 0 active strikes (Eligible)</span>`
                : `<span class="status-pill danger">⚠ ${strikesCount} active strike(s)</span>`}
            </div>
          </div>

          <div class="card">
            <h3 style="margin-top:0;">Ways to Earn &amp; Engage Fans (Zero Ads)</h3>
            <div style="display:grid;gap:12px;">
              <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
                <div><strong>Memberships</strong><div class="muted" style="font-size:12px;">Fan tiers, loyalty badges &amp; custom emojis (${members.length} members)</div></div>
                <input type="checkbox" id="perkMemToggle" ${perks.membershipsEnabled !== false ? 'checked' : ''} />
              </label>
              <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
                <div><strong>Super Chat &amp; Stickers</strong><div class="muted" style="font-size:12px;">Highlighted supporter messages on live &amp; premiere streams</div></div>
                <input type="checkbox" id="perkSuperChatToggle" ${perks.superChatEnabled !== false ? 'checked' : ''} />
              </label>
              <label style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
                <div><strong>Super Thanks</strong><div class="muted" style="font-size:12px;">Highlighted fan gratitude comments on uploads</div></div>
                <input type="checkbox" id="perkSuperThanksToggle" ${perks.superThanksEnabled !== false ? 'checked' : ''} />
              </label>
              <div style="display:flex;gap:8px;align-items:center;">
                <span class="status-pill">Highlight members: ${growth.highlightMembers !== false ? 'ON' : 'OFF'}</span>
                <span class="status-pill">Thank members: ${growth.thankMembers !== false ? 'ON' : 'OFF'}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="dash-grid">
          <div class="card">
            <h3>Customize VIP Tiers &amp; Custom Emojis</h3>
            <div class="field-group"><label>Membership Tiers JSON</label><textarea id="earnTiers" class="textarea-dark" rows="10" style="font-family:monospace;font-size:12px;">${esc(JSON.stringify(ch.membershipTiers, null, 2))}</textarea></div>
            <div class="field-group"><label>Custom Emojis (code | symbol per line)</label><textarea id="earnEmojis" class="textarea-dark" rows="4">${esc((ch.customEmojis || []).map((e) => `${e.code} | ${e.symbol}`).join('\n'))}</textarea></div>
            <button type="button" class="pill-btn primary" id="earnSaveBtn">Save Membership Perks</button>
          </div>
          <div class="card">
            <h3>Active VIP Members (${members.length})</h3>
            ${members.length ? members.map((m) => `<div style="display:flex;justify-content:space-between;padding:8px 0;"><span>${esc(m.member_name || m.member_channel_id)}</span><span style="color:var(--gold);">★ ${esc(m.badge_label)} (${esc(m.tier_name)})</span></div>`).join('') : `<p class="muted">No external VIP members yet.</p>`}
          </div>
        </div>
      `;
      main.querySelector('#earnWizardBtn').addEventListener('click', () => openMembershipSetupWizard(ch));
      ['#perkMemToggle', '#perkSuperChatToggle', '#perkSuperThanksToggle'].forEach((sel) => {
        main.querySelector(sel)?.addEventListener('change', async () => {
          try {
            const nextPerks = {
              membershipsEnabled: main.querySelector('#perkMemToggle').checked,
              superChatEnabled: main.querySelector('#perkSuperChatToggle').checked,
              superThanksEnabled: main.querySelector('#perkSuperThanksToggle').checked
            };
            await API.put('/api/studio/settings', {
              channelId: ch.id,
              studioSettings: { supporterPerks: nextPerks }
            });
            if (state.activeChannel?.studioSettings) {
              state.activeChannel.studioSettings.supporterPerks = nextPerks;
            }
            showToast('Saved supporter perk setting', 'success');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      main.querySelector('#earnSaveBtn').addEventListener('click', async () => {
        try {
          const membershipTiers = JSON.parse(main.querySelector('#earnTiers').value);
          const customEmojis = main.querySelector('#earnEmojis').value.split('\n').map((l) => {
            const [code, symbol] = l.split('|').map((s) => s.trim());
            return code && symbol ? { code, label: code, symbol } : null;
          }).filter(Boolean);
          await API.put(`/api/channels/${encodeURIComponent(ch.id)}`, { membershipTiers, customEmojis });
          showToast('Saved VIP Membership tiers!', 'success');
          await refreshAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } else if (state.activeTab === 'customization') {
      const layout = ch.layout || {};
      const chPublicUrl = `${state.ports.mainUrl}/${ch.handle || `channel/${ch.id}`}`;
      main.innerHTML = `
        <div class="dash-header">
          <h1>Channel customization</h1>
          <div style="display:flex;gap:10px;">
            <a href="${esc(chPublicUrl)}" target="_blank" class="pill-btn">View channel ↗</a>
            <button type="button" class="pill-btn primary" id="custPublishBtn">Publish</button>
          </div>
        </div>
        <div class="subtabs">
          <button type="button" class="subtab ${state.customSubTab === 'profile' ? 'active' : ''}" data-custsub="profile">Profile</button>
          <button type="button" class="subtab ${state.customSubTab === 'hometab' ? 'active' : ''}" data-custsub="hometab">Home tab</button>
        </div>
        <div id="custSubBody"></div>
      `;

      main.querySelectorAll('[data-custsub]').forEach((b) => {
        b.addEventListener('click', () => { state.customSubTab = b.dataset.custsub; renderMain(); });
      });

      const subBody = main.querySelector('#custSubBody');
      if (state.customSubTab === 'profile') {
        subBody.innerHTML = `
          <div class="dash-grid">
            <div class="card">
              <div class="yt-brand-item">
                <strong>Banner image</strong>
                <div class="muted" style="font-size:12px;margin-top:4px;">This image will appear across the top of your channel. Use at least 2048 × 1152 pixels.</div>
                <div class="yt-brand-row">
                  <div class="yt-brand-preview-box">
                    ${ch.banner
                      ? `<img src="${esc(ch.banner)}" style="width:100%;height:100%;object-fit:cover;" alt="" />`
                      : `<span class="muted" style="font-size:12px;">No banner uploaded</span>`}
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <label class="pill-btn">${ch.banner ? 'Change' : 'Upload'}<input type="file" id="custBan" accept="image/*" hidden /></label>
                    ${ch.banner ? `<button type="button" class="pill-btn" data-rm-media="banner">Remove</button>` : ''}
                  </div>
                </div>
              </div>

              <div class="yt-brand-item">
                <strong>Picture</strong>
                <div class="muted" style="font-size:12px;margin-top:4px;">Your profile picture appears next to your videos and comments on LarpTube.</div>
                <div class="yt-brand-row">
                  <div class="yt-brand-preview-box" style="width:140px;height:110px;">
                    ${ch.avatar
                      ? `<img src="${esc(ch.avatar)}" style="width:92px;height:92px;border-radius:50%;object-fit:cover;" alt="" />`
                      : `<div class="ch-avatar-xl" style="width:82px;height:82px;">${esc((ch.name || 'C').charAt(0))}</div>`}
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <label class="pill-btn">${ch.avatar ? 'Change' : 'Upload'}<input type="file" id="custAv" accept="image/*" hidden /></label>
                    ${ch.avatar ? `<button type="button" class="pill-btn" data-rm-media="avatar">Remove</button>` : ''}
                  </div>
                </div>
              </div>

              <div class="yt-brand-item">
                <strong>Video watermark</strong>
                <div class="muted" style="font-size:12px;margin-top:4px;">The watermark appears on your videos in the right-hand corner of the video player.</div>
                <div class="yt-brand-row">
                  <div class="yt-brand-preview-box" style="width:140px;height:110px;">
                    ${ch.watermark
                      ? `<img src="${esc(ch.watermark)}" style="width:76px;height:76px;object-fit:contain;border-radius:6px;" alt="" />`
                      : `<span class="muted" style="font-size:12px;">150 × 150px PNG/GIF</span>`}
                  </div>
                  <div style="display:grid;gap:8px;">
                    <div style="display:flex;gap:8px;">
                      <label class="pill-btn">${ch.watermark ? 'Change' : 'Upload'}<input type="file" id="custWat" accept="image/*" hidden /></label>
                      ${ch.watermark ? `<button type="button" class="pill-btn" data-rm-media="watermark">Remove</button>` : ''}
                    </div>
                    <div style="display:grid;gap:4px;font-size:12px;">
                      <label style="cursor:pointer;"><input type="radio" name="wmTiming" value="end" ${ch.watermarkTiming === 'end' ? 'checked' : ''} /> End of video</label>
                      <label style="cursor:pointer;"><input type="radio" name="wmTiming" value="custom" ${ch.watermarkTiming === 'custom' ? 'checked' : ''} /> Custom start time</label>
                      <div style="display:flex;align-items:center;gap:6px;padding-left:18px;">
                        <span class="muted">Start (sec):</span>
                        <input type="number" id="custWmStart" class="input-dark" min="0" value="${Number(ch.watermarkStartSeconds ?? 5)}" style="width:76px;padding:4px 8px;font-size:12px;" />
                      </div>
                      <label style="cursor:pointer;"><input type="radio" name="wmTiming" value="entire" ${(ch.watermarkTiming || 'entire') === 'entire' ? 'checked' : ''} /> Entire video</label>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div class="card">
              <h3 style="margin-top:0;">Profile details</h3>
              <div class="field-group"><label>Name</label><input id="custName" class="input-dark" value="${esc(ch.name)}" /></div>
              <div class="field-group"><label>Handle</label><input id="custHandle" class="input-dark" value="${esc(ch.handle)}" /></div>
              <div class="field-group"><label>Description</label><textarea id="custBio" class="textarea-dark" rows="3">${esc(ch.bio)}</textarea></div>
              <div class="field-group">
                <label>Channel URL</label>
                <div style="display:flex;gap:8px;">
                  <input class="input-dark" readonly value="${esc(chPublicUrl)}" />
                  <button type="button" class="pill-btn" id="custCopyUrlBtn">Copy</button>
                </div>
              </div>
              <div class="field-group"><label>Links (Title | https://url per line)</label><textarea id="custLinks" class="textarea-dark" rows="3">${esc((ch.links || []).map((l) => `${l.title} | ${l.url}`).join('\n'))}</textarea></div>
              <div class="field-group"><label>Contact info (Email for business inquiries)</label><input id="custEmail" class="input-dark" value="${esc(ch.contactEmail || '')}" placeholder="email@example.com" /></div>
              <div style="display:flex;justify-content:flex-end;margin-top:10px;">
                <button type="button" class="pill-btn" id="custDelBtn" style="color:#ff6b6b;">🗑 Delete Channel</button>
              </div>
            </div>
          </div>
        `;
      } else {
        subBody.innerHTML = `
          <div class="dash-grid">
            <div class="card">
              <h3 style="margin-top:0;">Video spotlight</h3>
              <p class="muted" style="font-size:12px;">Add a video to the top of your channel Home tab</p>
              <div class="field-group">
                <label>Channel trailer for people who haven't subscribed</label>
                <select id="custTrailerVid" class="select-dark">
                  <option value="">None</option>
                  ${allVideos.map((v) => `<option value="${esc(v.videoId)}" ${ch.featuredVideoId === v.videoId ? 'selected' : ''}>${esc(v.title)}</option>`).join('')}
                </select>
              </div>
              <div class="field-group">
                <label>Featured video for returning subscribers</label>
                <select id="custReturnVid" class="select-dark">
                  <option value="">None</option>
                  ${allVideos.map((v) => `<option value="${esc(v.videoId)}" ${ch.returningVideoId === v.videoId ? 'selected' : ''}>${esc(v.title)}</option>`).join('')}
                </select>
              </div>
            </div>

            <div class="card">
              <h3 style="margin-top:0;">Recommendations &amp; Layout sections</h3>
              <label style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;cursor:pointer;">
                <div><strong>For You section</strong><div class="muted" style="font-size:12px;">Show personalized top videos on your channel Home tab</div></div>
                <input type="checkbox" id="custForYou" ${layout.show_for_you_shelf !== false ? 'checked' : ''} />
              </label>
              <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="custUp" ${layout.show_uploads_shelf !== false ? 'checked' : ''} /> Videos shelf</label>
              <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="custSh" ${layout.show_shorts_shelf !== false ? 'checked' : ''} /> Shorts shelf</label>
              <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="custPl" ${layout.show_playlists_shelf !== false ? 'checked' : ''} /> Playlists shelf</label>
              <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="custMu" ${layout.show_music_shelf !== false ? 'checked' : ''} /> LT Music shelf</label>
              <label style="display:flex;gap:8px;margin-bottom:8px;"><input type="checkbox" id="custPo" ${layout.show_posts_shelf !== false ? 'checked' : ''} /> Community posts shelf</label>
            </div>
          </div>
        `;
      }

      function pickAndCropMedia(id, field) {
        const inp = subBody.querySelector(id);
        const f = inp?.files?.[0];
        if (!f) return;
        inp.value = '';
        openStudioImageCropperModal(f, field, ch.id);
      }
      subBody.querySelector('#custAv')?.addEventListener('change', () => pickAndCropMedia('#custAv', 'avatar'));
      subBody.querySelector('#custBan')?.addEventListener('change', () => pickAndCropMedia('#custBan', 'banner'));
      subBody.querySelector('#custWat')?.addEventListener('change', () => pickAndCropMedia('#custWat', 'watermark'));
      subBody.querySelectorAll('[data-rm-media]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const fld = btn.dataset.rmMedia;
            await API.del(`/api/channels/${encodeURIComponent(ch.id)}/media?field=${encodeURIComponent(fld)}`);
            showToast(`Removed channel ${fld}`, 'info');
            await refreshAll();
          } catch (err) { showToast(err.message, 'error'); }
        });
      });
      subBody.querySelector('#custCopyUrlBtn')?.addEventListener('click', () => {
        navigator.clipboard?.writeText(chPublicUrl).catch(() => {});
        showToast('Copied channel URL!', 'success');
      });
      subBody.querySelector('#custDelBtn')?.addEventListener('click', async () => {
        if (!window.confirm(`Delete channel "${ch.name}"?`)) return;
        try {
          await API.del(`/api/channels/${encodeURIComponent(ch.id)}`);
          showToast('Channel deleted');
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      });

      main.querySelector('#custPublishBtn').addEventListener('click', async () => {
        try {
          const payload = {};
          if (state.customSubTab === 'profile') {
            const links = (subBody.querySelector('#custLinks')?.value || '').split('\n').map((l) => {
              const [title, url] = l.split('|').map((s) => s.trim());
              return url ? { title: title || url, url } : null;
            }).filter(Boolean);
            payload.name = subBody.querySelector('#custName').value.trim();
            payload.handle = subBody.querySelector('#custHandle').value.trim();
            payload.bio = subBody.querySelector('#custBio').value;
            payload.contactEmail = subBody.querySelector('#custEmail').value.trim();
            payload.watermarkTiming = subBody.querySelector('input[name="wmTiming"]:checked')?.value || 'entire';
            payload.watermarkStartSeconds = Math.max(0, Number(subBody.querySelector('#custWmStart')?.value || 0));
            payload.links = links;
          } else {
            payload.featuredVideoId = subBody.querySelector('#custTrailerVid')?.value || '';
            payload.returningVideoId = subBody.querySelector('#custReturnVid')?.value || '';
            payload.layout = {
              show_for_you_shelf: subBody.querySelector('#custForYou')?.checked !== false,
              show_uploads_shelf: subBody.querySelector('#custUp')?.checked !== false,
              show_shorts_shelf: subBody.querySelector('#custSh')?.checked !== false,
              show_playlists_shelf: subBody.querySelector('#custPl')?.checked !== false,
              show_music_shelf: subBody.querySelector('#custMu')?.checked !== false,
              show_posts_shelf: subBody.querySelector('#custPo')?.checked !== false
            };
          }
          await API.put(`/api/channels/${encodeURIComponent(ch.id)}`, payload);
          showToast('Channel customization published!', 'success');
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      });
    } else if (state.activeTab === 'audio') {
      const musicTracks = allVideos.filter((v) => v.isMusic);
      main.innerHTML = `
        <div class="dash-header"><h1>Audio library &amp; LT Music tracks</h1><button type="button" class="pill-btn primary" id="audUpBtn">+ Upload Music Track</button></div>
        <div class="card">
          ${musicTracks.length ? musicTracks.map((t) => `
            <div style="padding:12px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
              <div>
                <strong>🎵 ${esc(t.title)}</strong> · <span class="muted">${esc(t.musicArtist || ch.name)} (${esc(t.duration)})</span>
              </div>
              <audio controls preload="none" src="/api/stream/${encodeURIComponent(t.videoId)}?kind=audio" style="height:34px;max-width:320px;"></audio>
            </div>
          `).join('') : `<p class="muted">No music tracks uploaded yet. Upload audio or music tracks in Studio and tag them as <b>LT Music</b>.</p>`}
        </div>
      `;
      main.querySelector('#audUpBtn').addEventListener('click', () => openUploadWizard(null, 'music'));
    }
  }

  function openQuickPostModal() {
    if (!state.activeChannel) return openCreateChannelModal(openQuickPostModal);
    let qpImages = [];
    const body = openModal('Create Community Post', `
      <div class="field-group"><label>Post Type</label><select id="qpType" class="select-dark"><option value="text">Text / Image</option><option value="poll">Poll</option><option value="quiz">Quiz</option></select></div>
      <div class="field-group"><label>Message</label><textarea id="qpText" class="textarea-dark" rows="3" placeholder="Share an update with your subscribers..."></textarea></div>
      <div class="field-group"><label>Attach Image / GIF (optional)</label><input type="file" id="qpImgFile" accept="image/*" multiple class="input-dark" /><div id="qpImgStatus" class="muted" style="font-size:12px;margin-top:4px;"></div></div>
      <div class="field-group hidden" id="qpOptsWrap"><label>Options (one per line, min 2)</label><textarea id="qpOpts" class="textarea-dark" rows="3" placeholder="Option A&#10;Option B"></textarea></div>
      <div class="field-group hidden" id="qpQuizWrap">
        <label>Correct Option Index (0 = first line)</label>
        <input type="number" id="qpCorrectIdx" class="input-dark" value="0" min="0" />
        <label style="margin-top:8px;">Quiz Explanation (optional)</label>
        <input type="text" id="qpExpl" class="input-dark" placeholder="Explain the correct answer" />
      </div>
      <button type="button" class="pill-btn primary" id="qpSaveBtn">Post</button>
    `);
    body.querySelector('#qpType').addEventListener('change', (e) => {
      const t = e.target.value;
      body.querySelector('#qpOptsWrap').classList.toggle('hidden', t === 'text');
      body.querySelector('#qpQuizWrap').classList.toggle('hidden', t !== 'quiz');
    });
    body.querySelector('#qpImgFile').addEventListener('change', async (e) => {
      const files = [...(e.target.files || [])];
      if (!files.length) return;
      for (const f of files) {
        if (/svg/i.test(f.type) || /\.svgz?$/i.test(f.name)) {
          showToast('SVG uploads are blocked for security', 'error');
          continue;
        }
        const fd = new FormData();
        fd.append('file', f);
        try {
          const res = await API.post('/api/posts/upload-image', fd);
          qpImages.push(res.url);
        } catch (err) { showToast(err.message, 'error'); }
      }
      body.querySelector('#qpImgStatus').textContent = qpImages.length ? `${qpImages.length} image(s) attached` : '';
    });
    const saveBtn = body.querySelector('#qpSaveBtn');
    saveBtn.addEventListener('click', async () => {
      const postType = body.querySelector('#qpType').value;
      const content = body.querySelector('#qpText').value.trim();
      const pollOptions = body.querySelector('#qpOpts').value.split('\n').map((s) => s.trim()).filter(Boolean);
      if (postType === 'text' && !content && !qpImages.length) return showToast('Enter text or upload an image', 'error');
      if ((postType === 'poll' || postType === 'quiz') && pollOptions.length < 2) {
        return showToast('Enter at least 2 options for Poll/Quiz', 'error');
      }
      saveBtn.disabled = true;
      try {
        await API.post('/api/posts', {
          channelId: state.activeChannel.id,
          postType: (postType === 'text' && qpImages.length) ? 'image' : postType,
          content,
          images: qpImages,
          pollOptions,
          quizCorrectIndex: Math.min(Math.max(0, Number(body.querySelector('#qpCorrectIdx').value || 0)), Math.max(0, pollOptions.length - 1)),
          quizExplanation: body.querySelector('#qpExpl').value.trim()
        });
        closeModal();
        showToast('Post published!', 'success');
        await refreshAll();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  function openSwitchChannelModal() {
    const body = openModal('Switch or Create Channel', `
      <div style="display:grid;gap:8px;margin-bottom:14px;">
        ${state.channels.map((c) => `
          <button type="button" class="pill-btn ${c.id === state.activeChannel?.id ? 'primary' : ''}" data-pick-ch="${esc(c.id)}" style="justify-content:space-between;">
            <span>${esc(c.name)} (${esc(c.handle)})</span>
            <span>${c.id === state.activeChannel?.id ? 'Active' : 'Switch'}</span>
          </button>
        `).join('')}
      </div>
      <button type="button" class="pill-btn blue" id="swNewBtn">+ Create New Channel</button>
    `);
    body.querySelectorAll('[data-pick-ch]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await API.post(`/api/channels/${encodeURIComponent(b.dataset.pickCh)}/select`, {});
          closeModal();
          await refreshAll();
        } catch (err) { showToast(err.message, 'error'); }
      });
    });
    body.querySelector('#swNewBtn').addEventListener('click', () => {
      closeModal();
      openCreateChannelModal();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(state.theme);
    document.getElementById('studioThemeBtn')?.addEventListener('click', () => {
      const next = state.theme === 'light' ? 'dark' : 'light';
      applyTheme(next);
    });
    document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
    document.getElementById('collapseMenuBtn').addEventListener('click', () => {
      document.getElementById('studioShell').classList.toggle('collapsed');
    });

    document.getElementById('studioHelpBtn').addEventListener('click', () => {
      openModal('LarpTube Studio Guide', `
        <p class="muted">Manage your LarpTube channel, upload videos with the 4-step workflow, configure Studio Settings, and publish directly to LarpTube, LT Music, and LT Kids.</p>
        <ul style="line-height:1.8;padding-left:18px;">
          <li><strong>Create / Upload</strong>: Upload Videos, Shorts, Music tracks, Live streams, or Kids videos in 4 steps (Details, Video elements, Checks, Visibility).</li>
          <li><strong>Settings</strong>: Configure currency, channel keywords, upload defaults, permissions, and blocked comment words.</li>
          <li><strong>Earn / VIP</strong>: Customize free ($0) Channel Membership tiers and custom comment emojis.</li>
        </ul>
      `);
    });

    const createBtn = document.getElementById('studioCreateBtn');
    const createMenu = document.getElementById('studioCreateMenu');
    createBtn.addEventListener('click', (e) => { e.stopPropagation(); createMenu.classList.toggle('hidden'); });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.dropdown-anchor')) createMenu.classList.add('hidden');
    });
    createMenu.querySelectorAll('[data-act]').forEach((b) => {
      b.addEventListener('click', () => {
        createMenu.classList.add('hidden');
        const act = b.dataset.act;
        if (act === 'upload') openUploadWizard(null, 'video');
        else if (act === 'short') openUploadWizard(null, 'short');
        else if (act === 'live') openUploadWizard(null, 'live');
        else if (act === 'post') openQuickPostModal();
        else if (act === 'playlist') {
          const body = openModal('Create New Playlist', `
            <div class="field-group"><label>Title</label><input type="text" id="stPlTitle" class="input-dark" placeholder="e.g. Best Videos" /></div>
            <div class="field-group"><label>Visibility</label><select id="stPlVis" class="select-dark"><option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option></select></div>
            <div style="display:flex;justify-content:flex-end;gap:10px;"><button type="button" class="pill-btn primary" id="stPlSave">Create</button></div>
          `);
          body.querySelector('#stPlSave').addEventListener('click', async () => {
            const name = body.querySelector('#stPlTitle').value.trim();
            if (!name) return showToast('Enter playlist title', 'error');
            await API.post('/api/playlists', { name, visibility: body.querySelector('#stPlVis').value, channelId: state.activeChannel?.id });
            closeModal();
            showToast(`Playlist "${name}" created!`, 'success');
          });
        }
      });
    });

    document.querySelectorAll('.s-nav-item[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.s-nav-item[data-tab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.activeTab = btn.dataset.tab;
        renderMain();
      });
    });

    const params = new URLSearchParams(window.location.search);
    const urlTab = params.get('tab');
    if (urlTab) {
      const safeTab = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(urlTab)
        : urlTab.replace(/[^a-zA-Z0-9_-]/g, '');
      const targetBtn = safeTab ? document.querySelector(`.s-nav-item[data-tab="${safeTab}"]`) : null;
      if (targetBtn) {
        document.querySelectorAll('.s-nav-item[data-tab]').forEach((b) => b.classList.remove('active'));
        targetBtn.classList.add('active');
        state.activeTab = urlTab;
      }
    }

    document.getElementById('openStudioSettingsBtn').addEventListener('click', () => openStudioSettingsModal('general'));
    document.getElementById('switchChannelSideBtn').addEventListener('click', openSwitchChannelModal);
    document.getElementById('studioAvatarBtn').addEventListener('click', openSwitchChannelModal);
    document.getElementById('studioSearchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value.trim().toLowerCase();
      renderMain();
    });

    refreshAll().then(() => {
      if (params.get('action') === 'upload' && state.activeChannel) {
        const k = params.get('kind') || 'video';
        openUploadWizard(null, k);
      } else if (params.get('open') === 'api') {
        openStudioSettingsModal('apiIntegrations');
      }
    });
  });
})();
