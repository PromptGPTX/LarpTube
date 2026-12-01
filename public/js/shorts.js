window.YTApp = window.YTApp || {};

(function () {
  const { API, esc, showToast, avatarHtml, renderCommentsWidget } = window.YTApp;

  async function renderShortsPlayerPage(mainEl, initialId = '') {
    mainEl.innerHTML = `<div class="page-container"><div class="muted">Loading LarpTube Shorts...</div></div>`;
    let shorts = [];
    try {
      const res = await API.get('/api/shorts');
      shorts = res.shorts || [];
    } catch (err) {
      mainEl.innerHTML = `<div class="page-container"><h3>Could not load Shorts</h3><p class="muted">${esc(err.message)}</p></div>`;
      return;
    }

    if (shorts.length === 0) {
      mainEl.innerHTML = `
        <div class="page-container">
          <div class="empty-hero">
            <h2>No Shorts on LarpTube Yet</h2>
            <p>Upload your first vertical 9:16 Short to start the Shorts feed.</p>
            <button type="button" class="pill-btn primary" id="emptyUploadShortBtn">+ Upload First Short</button>
          </div>
        </div>
      `;
      mainEl.querySelector('#emptyUploadShortBtn').addEventListener('click', () => {
        window.YTApp.openPublishVideoModal('short', () => renderShortsPlayerPage(mainEl));
      });
      return;
    }

    let currentIndex = initialId ? Math.max(0, shorts.findIndex((s) => s.videoId === initialId)) : 0;
    let commentsOpen = false;
    let muted = false;

    async function renderCurrentShort() {
      const s = shorts[currentIndex];
      let details = s;
      try {
        details = await API.get(`/api/video/${encodeURIComponent(s.videoId)}`);
      } catch {
        // fallback to summary
      }

      API.post('/api/history', { videoId: details.videoId }).catch(() => {});

      const channelName = details.channel?.name || s.channelName || 'Creator';
      const channelId = details.channel?.id || s.channelId || '';
      const channelAvatar = details.channel?.avatar || s.channelAvatar || '';

      mainEl.innerHTML = `
        <div class="shorts-viewer-page">
          <div class="short-stage-wrap">
            <div class="short-top-controls">
              <div style="display:flex;gap:8px;">
                <button type="button" class="short-overlay-btn" id="shPlayPauseBtn" title="Play/Pause">⏸</button>
                <button type="button" class="short-overlay-btn" id="shMuteBtn" title="Mute/Unmute">${muted ? '🔇' : '🔊'}</button>
              </div>
              <span class="adfree-badge" style="align-self:center;">AD-FREE SHORT</span>
            </div>

            <video id="shortVideoEl" src="/api/stream/${encodeURIComponent(s.videoId)}" autoplay loop playsinline ${muted ? 'muted' : ''}></video>

            <div class="short-bottom-meta">
              <div class="short-author-row">
                <span style="cursor:pointer;display:flex;align-items:center;gap:8px;" id="shChannelLink">
                  ${avatarHtml(channelAvatar, channelName, 'channel-avatar-sm')}
                  <strong>${esc(details.channel?.handle || channelName)}</strong>
                </span>
                ${details.isOwner
                  ? `<a href="${esc(window.YTApp.state?.ports?.studioUrl || 'http://localhost:3003')}/?tab=content" target="_blank" class="pill-btn" style="height:30px;font-size:12px;">Your Short</a>
                     <button type="button" class="pill-btn" id="shDelBtn" style="height:30px;font-size:12px;background:rgba(217,48,37,0.25);color:#ff8080;">🗑 Delete</button>`
                  : `<button type="button" class="pill-btn ${details.isSubscribed ? '' : 'primary'}" id="shSubBtn" style="height:30px;font-size:12px;">${details.isSubscribed ? 'Subscribed' : 'Subscribe'}</button>`}
              </div>
              <div style="font-size:14px;font-weight:500;">${esc(details.title || s.title)}</div>
            </div>
          </div>

          <div class="short-rail-actions">
            <div class="short-rail-item">
              <button type="button" class="short-rail-btn ${details.userReaction === 'like' ? 'active' : ''}" id="shLikeBtn">👍</button>
              <span>${esc(details.likeCountText || 'Like')}</span>
            </div>
            <div class="short-rail-item">
              <button type="button" class="short-rail-btn ${details.userReaction === 'dislike' ? 'active' : ''}" id="shDislikeBtn">👎</button>
              <span>Dislike</span>
            </div>
            <div class="short-rail-item">
              <button type="button" class="short-rail-btn ${commentsOpen ? 'active' : ''}" id="shCommentBtn">💬</button>
              <span>Comments</span>
            </div>
            <div class="short-rail-item">
              <button type="button" class="short-rail-btn" id="shWatchLaterBtn">${details.inWatchLater ? '✓' : '🕒'}</button>
              <span>Save</span>
            </div>
            <div class="short-rail-item">
              <a class="short-rail-btn" style="display:inline-flex;align-items:center;justify-content:center;" href="/api/download/${encodeURIComponent(s.videoId)}?format=mp4" title="Download MP4">⬇</a>
              <span>MP4</span>
            </div>
          </div>

          <div class="short-nav-arrows">
            <button type="button" class="short-nav-btn" id="shPrevBtn" title="Previous Short (ArrowUp)">▲</button>
            <button type="button" class="short-nav-btn" id="shNextBtn" title="Next Short (ArrowDown)">▼</button>
          </div>

          <div class="short-comments-drawer ${commentsOpen ? '' : 'hidden'}" id="shCommentsDrawer">
            <div class="short-comments-drawer-head">
              <strong>Comments (Images & GIFs allowed)</strong>
              <button type="button" class="icon-btn-sm" id="shCloseCommentsBtn">&times;</button>
            </div>
            <div class="short-comments-drawer-body" id="shCommentsBody"></div>
          </div>
        </div>
      `;

      const vid = mainEl.querySelector('#shortVideoEl');
      const playBtn = mainEl.querySelector('#shPlayPauseBtn');
      const muteBtn = mainEl.querySelector('#shMuteBtn');

      let shLastTick = 0;
      let shPendingDelta = 0;
      let shLastFlush = 0;
      const flushShortView = (force = false) => {
        const now = Date.now();
        if (!force && (now - shLastFlush < 1500 || shPendingDelta < 0.25)) return;
        if (shPendingDelta <= 0) return;
        const delta = shPendingDelta;
        shPendingDelta = 0;
        shLastFlush = now;
        API.post(`/api/video/${encodeURIComponent(details.videoId)}/view`, {
          deltaSeconds: delta,
          durationSeconds: Number(vid.duration || details.durationSeconds || 0)
        }).catch(() => {});
      };
      vid.addEventListener('play', () => { shLastTick = Date.now(); });
      vid.addEventListener('pause', () => { shLastTick = 0; flushShortView(true); });
      vid.addEventListener('timeupdate', () => {
        if (!vid.paused && !vid.ended && vid.readyState >= 2) {
          const now = Date.now();
          if (shLastTick > 0) shPendingDelta += Math.min(1.5, Math.max(0, (now - shLastTick) / 1000));
          shLastTick = now;
          flushShortView(false);
        }
      });

      const togglePlay = () => {
        if (vid.paused) {
          vid.play().catch(() => {});
          playBtn.textContent = '⏸';
        } else {
          vid.pause();
          playBtn.textContent = '▶';
        }
      };
      vid.addEventListener('click', togglePlay);
      playBtn.addEventListener('click', togglePlay);

      muteBtn.addEventListener('click', () => {
        muted = !muted;
        vid.muted = muted;
        muteBtn.textContent = muted ? '🔇' : '🔊';
      });

      mainEl.querySelector('#shChannelLink')?.addEventListener('click', () => {
        if (channelId) window.YTApp.navigate(`/channel/${encodeURIComponent(channelId)}`);
      });

      mainEl.querySelector('#shDelBtn')?.addEventListener('click', () => {
        window.YTApp.confirmDeleteVideoModal?.(details, () => renderShortsPlayerPage(mainEl));
      });

      const subBtnEl = mainEl.querySelector('#shSubBtn');
      const likeBtnEl = mainEl.querySelector('#shLikeBtn');
      const dislikeBtnEl = mainEl.querySelector('#shDislikeBtn');
      const wlBtnEl = mainEl.querySelector('#shWatchLaterBtn');

      subBtnEl?.addEventListener('click', async () => {
        if (!channelId) return;
        try {
          if (details.isSubscribed) {
            await API.del(`/api/subscriptions/${encodeURIComponent(channelId)}`);
            details.isSubscribed = false;
          } else {
            await API.post('/api/subscriptions', { channelId });
            details.isSubscribed = true;
          }
          subBtnEl.textContent = details.isSubscribed ? 'Subscribed' : 'Subscribe';
          subBtnEl.classList.toggle('primary', !details.isSubscribed);
          window.YTApp.refreshSidebarSubs?.();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      likeBtnEl?.addEventListener('click', async () => {
        try {
          const res = await API.post('/api/reactions', { videoId: s.videoId, reaction: 'like' });
          details.userReaction = res.reaction;
          likeBtnEl.classList.toggle('active', res.reaction === 'like');
          dislikeBtnEl?.classList.toggle('active', res.reaction === 'dislike');
          const lbl = likeBtnEl.nextElementSibling;
          if (lbl && res.reaction === 'like') {
            details.likeCount = Number(details.likeCount || 0) + 1;
            lbl.textContent = String(details.likeCount);
          } else if (lbl && res.reaction === null && Number(details.likeCount || 0) > 0) {
            details.likeCount = Math.max(0, Number(details.likeCount) - 1);
            lbl.textContent = details.likeCount ? String(details.likeCount) : 'Like';
          }
        } catch (err) { showToast(err.message, 'error'); }
      });
      dislikeBtnEl?.addEventListener('click', async () => {
        try {
          const res = await API.post('/api/reactions', { videoId: s.videoId, reaction: 'dislike' });
          details.userReaction = res.reaction;
          likeBtnEl?.classList.toggle('active', res.reaction === 'like');
          dislikeBtnEl.classList.toggle('active', res.reaction === 'dislike');
        } catch (err) { showToast(err.message, 'error'); }
      });
      wlBtnEl?.addEventListener('click', async () => {
        try {
          const res = await API.post('/api/watch-later', { videoId: details.videoId });
          showToast(res.saved ? 'Saved to Watch Later' : 'Removed from Watch Later', 'success');
          details.inWatchLater = res.saved;
          wlBtnEl.textContent = res.saved ? '✓' : '🕒';
        } catch (err) { showToast(err.message, 'error'); }
      });

      mainEl.querySelector('#shPrevBtn')?.addEventListener('click', () => {
        if (currentIndex > 0) {
          currentIndex -= 1;
          renderCurrentShort();
        }
      });
      mainEl.querySelector('#shNextBtn')?.addEventListener('click', () => {
        if (currentIndex < shorts.length - 1) {
          currentIndex += 1;
          renderCurrentShort();
        }
      });

      const drawer = mainEl.querySelector('#shCommentsDrawer');
      const loadDrawerComments = async () => {
        await renderCommentsWidget(mainEl.querySelector('#shCommentsBody'), {
          targetType: 'short',
          targetId: s.videoId,
          channelId,
          compact: true
        });
      };

      mainEl.querySelector('#shCommentBtn')?.addEventListener('click', async () => {
        commentsOpen = !commentsOpen;
        drawer.classList.toggle('hidden', !commentsOpen);
        if (commentsOpen) await loadDrawerComments();
      });
      mainEl.querySelector('#shCloseCommentsBtn')?.addEventListener('click', () => {
        commentsOpen = false;
        drawer.classList.add('hidden');
      });

      if (commentsOpen) await loadDrawerComments();
    }

    await renderCurrentShort();
  }

  window.YTApp.renderShortsPlayerPage = renderShortsPlayerPage;
})();
