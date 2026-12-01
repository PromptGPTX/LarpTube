window.YTApp = window.YTApp || {};

(function () {
  const { API, esc, safeHttpUrl, showToast, openModal, closeModal, openLightbox, avatarHtml, renderCommentsWidget, validateCommentFiles } = window.YTApp;

  function renderThumbHTML(thumbUrl, title, membersOnly, duration, isLive) {
    return `
      <div class="thumb-wrap">
        ${thumbUrl
          ? `<img src="${esc(thumbUrl)}" alt="${esc(title)}" loading="lazy" />`
          : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#252525,#141414);color:#888;font-weight:700;padding:12px;text-align:center;">${esc(title)}</div>`}
        ${membersOnly ? '<span class="members-badge-overlay">★ VIP Only</span>' : ''}
        ${duration ? `<span class="duration-badge ${isLive ? 'live' : ''}">${esc(duration)}</span>` : ''}
      </div>
    `;
  }

  function renderVideoCardHTML(v) {
    return `
      <div class="video-card" data-video-id="${esc(v.videoId)}" data-is-short="${v.isShort ? '1' : '0'}">
        ${renderThumbHTML(v.thumbnail, v.title, v.membersOnly, v.duration, v.isLive)}
        <div class="card-body">
          <div class="card-avatar-trigger" data-channel-id="${esc(v.channelId || '')}">
            ${avatarHtml(v.channelAvatar, v.channelName || 'L', 'channel-avatar-sm')}
          </div>
          <div class="card-meta">
            <h4 class="card-title">${esc(v.title)}</h4>
            ${v.channelName ? `<div class="card-channel-name" data-channel-id="${esc(v.channelId || '')}">${esc(v.channelName)}${v.promoted ? ' · <span style="color:#3ea6ff;font-size:11px;font-weight:600;">Promoted</span>' : ''}</div>` : ''}
            <div class="card-stats">${esc([v.viewsText, v.publishedText].filter(Boolean).join(' · '))}</div>
          </div>
          <button type="button" class="card-menu-btn" data-card-menu="${esc(v.videoId)}" title="More actions">⋮</button>
        </div>
      </div>
    `;
  }

  function renderShortCardHTML(s) {
    return `
      <div class="short-card" data-short-id="${esc(s.videoId)}">
        <div class="short-thumb">
          ${s.thumbnail
            ? `<img src="${esc(s.thumbnail)}" alt="${esc(s.title)}" loading="lazy" />`
            : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#2a1820,#121212);color:#ddd;padding:12px;text-align:center;font-weight:700;">${esc(s.title)}</div>`}
          ${s.membersOnly ? '<span class="members-badge-overlay">★ VIP</span>' : ''}
        </div>
        <div class="short-card-title">${esc(s.title)}</div>
        <div class="short-card-views">${esc(s.viewsText || 'Short')}</div>
      </div>
    `;
  }

  function renderPostCardHTML(post, hasMembership, isOwner) {
    const locked = post.membersOnly && !hasMembership && !isOwner;
    let attachmentHtml = '';
    if (!locked) {
      if (post.images?.length) {
        attachmentHtml += `
          <div class="post-images-grid">
            ${post.images.map((img) => `<img src="${esc(img)}" alt="Community post image" data-lightbox="${esc(img)}" loading="lazy" />`).join('')}
          </div>
        `;
      }
      if ((post.postType === 'poll' || post.postType === 'quiz') && post.pollOptions?.length) {
        const totalVotes = post.pollOptions.reduce((sum, o) => sum + (Number(o.votes) || 0), 0) || 1;
        const voted = post.userVote !== null && post.userVote !== undefined;
        const hasImages = post.postType === 'poll' && post.pollOptions.some((o) => Boolean(o.image));

        if (hasImages) {
          attachmentHtml += `<div class="img-poll-grid" data-post-poll="${esc(post.id)}">`;
          post.pollOptions.forEach((opt, idx) => {
            const votes = Number(opt.votes || 0);
            const pct = voted ? Math.round((votes / totalVotes) * 100) : 0;
            attachmentHtml += `
              <button type="button" class="img-poll-option ${voted && post.userVote === idx ? 'selected' : ''}" data-vote-post="${esc(post.id)}" data-opt-idx="${idx}">
                ${opt.image ? `<img src="${esc(opt.image)}" alt="${esc(opt.text)}" />` : `<div style="height:120px;background:#202020;"></div>`}
                <div class="img-poll-caption">
                  <span>${esc(opt.text)}</span>
                  <span>${voted ? `${pct}%` : ''}</span>
                </div>
              </button>
            `;
          });
          attachmentHtml += `</div>`;
        } else {
          attachmentHtml += `<div class="poll-options" data-post-poll="${esc(post.id)}">`;
          post.pollOptions.forEach((opt, idx) => {
            const votes = Number(opt.votes || 0);
            const pct = voted ? Math.round((votes / totalVotes) * 100) : 0;
            let cls = '';
            if (voted) {
              if (post.userVote === idx) cls += ' selected';
              if (post.postType === 'quiz') {
                if (idx === post.quizCorrectIndex) cls += ' correct';
                else if (post.userVote === idx) cls += ' wrong';
              }
            }
            attachmentHtml += `
              <button type="button" class="poll-option-btn ${cls}" data-vote-post="${esc(post.id)}" data-opt-idx="${idx}">
                <span class="poll-bar-fill" style="width:${voted ? pct : 0}%"></span>
                <span class="poll-option-label">${esc(opt.text)} ${voted && post.postType === 'quiz' && idx === post.quizCorrectIndex ? '✅' : ''}</span>
                <span class="poll-option-pct">${voted ? `${pct}%` : ''}</span>
              </button>
            `;
          });
          attachmentHtml += `</div>`;
        }

        if (voted && post.postType === 'quiz' && post.quizExplanation) {
          attachmentHtml += `<div class="quiz-explanation"><strong>Explanation:</strong> ${esc(post.quizExplanation)}</div>`;
        }
      }
      if (post.attachedVideo?.videoId) {
        const av = post.attachedVideo;
        attachmentHtml += `
          <div class="related-card" style="background:#141414;padding:10px;border-radius:8px;border:1px solid var(--border-subtle);" data-video-id="${esc(av.videoId)}">
            <div class="related-thumb">${av.thumbnail ? `<img src="${esc(av.thumbnail)}" alt="" />` : ''}</div>
            <div class="related-meta">
              <div class="related-title">${esc(av.title)}</div>
              <div class="related-sub">${esc(av.channelName || post.channelName)}</div>
            </div>
          </div>
        `;
      }
    } else {
      attachmentHtml = `
        <div class="quiz-explanation" style="border-color:rgba(255,215,0,0.4);background:rgba(255,215,0,0.08);">
          <strong>🔒 Members-Only Post</strong> — Click <b>Join</b> on this channel to unlock VIP perks, loyalty badges & custom emojis!
        </div>
      `;
    }

    const statusBadge = post.status === 'scheduled'
      ? `<span class="chip" style="padding:2px 8px;font-size:11px;">🕒 Scheduled${post.scheduledAt ? ` (${esc(post.scheduledAt)})` : ''}</span>`
      : post.status === 'archived'
        ? `<span class="chip" style="padding:2px 8px;font-size:11px;">📦 Archived</span>`
        : '';

    return `
      <article class="post-card" data-post-id="${esc(post.id)}" style="max-width:620px;background:#0f0f0f;border:1px solid #303030;">
        <div class="post-header">
          ${avatarHtml(post.channelAvatar, post.channelName, 'channel-avatar-sm')}
          <div style="flex:1;min-width:0;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong>${esc(post.channelName)}</strong>
              <span class="muted" style="font-size:12px;">${esc(post.publishedText || '')}</span>
              ${post.membersOnly ? '<span class="gold-tag">VIP Only</span>' : ''}
              ${statusBadge}
            </div>
          </div>
          ${isOwner ? `<button type="button" class="icon-btn-sm" data-post-menu="${esc(post.id)}" title="Post actions" style="background:transparent;">⋮</button>` : ''}
        </div>
        ${!locked && post.content ? `<div class="post-content">${esc(post.content)}</div>` : ''}
        ${attachmentHtml}
        <div class="post-actions">
          <button type="button" class="pill-btn ${post.userLiked ? 'active' : ''}" data-like-post="${esc(post.id)}" style="height:32px;font-size:13px;background:transparent;">
            👍 <span id="postLikes-${esc(post.id)}">${esc(post.likes || 0)}</span>
          </button>
          <button type="button" class="pill-btn ${post.userDisliked ? 'active' : ''}" data-dislike-post="${esc(post.id)}" style="height:32px;font-size:13px;background:transparent;" title="Dislike">
            👎
          </button>
          <button type="button" class="pill-btn" data-share-post="${esc(post.id)}" style="height:32px;font-size:13px;background:transparent;" title="Share post">
            ↗
          </button>
          <button type="button" class="pill-btn" data-toggle-post-comments="${esc(post.id)}" style="height:32px;font-size:13px;background:transparent;">
            💬 <span style="font-size:12px;">${esc(post.commentCountText || 0)}</span>
          </button>
        </div>
        <div class="hidden" id="postCommentsSlot-${esc(post.id)}" style="margin-top:14px;"></div>
      </article>
    `;
  }

  function openAboutChannelModal(ch) {
    openModal(`About ${ch.name}`, `
      <div style="display:grid;gap:16px;">
        <div>
          <h4 style="margin:0 0 6px;">Description</h4>
          <p style="margin:0;white-space:pre-wrap;line-height:1.6;">${esc(ch.bio || 'No channel description added yet.')}</p>
        </div>
        ${(ch.links || []).length ? `
          <div>
            <h4 style="margin:0 0 8px;">Links</h4>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${ch.links.map((l) => `
                <a href="${esc(safeHttpUrl(l.url) || '#')}" target="_blank" rel="noopener noreferrer" style="color:#3ea6ff;display:flex;align-items:center;gap:6px;">
                  🔗 <span>${esc(l.title || l.url)}</span> <span class="muted" style="font-size:12px;">(${esc(l.url)})</span>
                </a>
              `).join('')}
            </div>
          </div>
        ` : ''}
        <div>
          <h4 style="margin:0 0 8px;">More info</h4>
          <div style="display:grid;gap:6px;font-size:13px;color:var(--text-secondary);">
            <div>🌐 Channel URL: <code style="color:var(--text-primary);">${esc(window.location.origin)}/${esc(ch.handle || `channel/${ch.id}`)}</code></div>
            ${ch.contactEmail ? `<div>✉️ Contact email: <strong style="color:var(--text-primary);">${esc(ch.contactEmail)}</strong></div>` : ''}
            <div>🌍 Country: ${esc(ch.country || 'Global')}</div>
            <div>ℹ️ ${esc(ch.joinedDateText || '')}</div>
            <div>👥 ${esc(ch.subscribersText || '0 subscribers')} · ${esc(ch.videoCountText || '0 videos')}</div>
            <div>📈 ${esc(ch.viewCountText || '0 views')}</div>
          </div>
        </div>
      </div>
    `);
  }

  function openMembershipModal(channel, tiers, activeMembership, onUpdated) {
    const body = openModal(`Channel Membership — ${channel.name}`, `
      <p class="muted" style="margin-top:0;">Join a channel membership tier to unlock loyalty badges, custom channel emojis, and VIP members-only posts & videos.</p>
      <div class="tiers-grid">
        ${(tiers || []).map((t) => {
          const isCurrent = activeMembership?.tier_name === t.name;
          return `
            <div class="tier-card ${isCurrent ? 'active' : ''}">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>${esc(t.name)}</strong>
                <span class="comment-badge" style="border-color:${esc(t.color || '#2ba640')};color:${esc(t.color || '#4ce369')};">${esc(t.badge)}</span>
              </div>
              <div style="font-size:16px;font-weight:700;color:var(--accent-gold);">Free VIP Perks</div>
              <ul style="margin:0;padding-left:18px;font-size:13px;color:var(--text-secondary);">
                ${(t.perks || []).map((p) => `<li>${esc(p)}</li>`).join('')}
              </ul>
              <button type="button" class="pill-btn ${isCurrent ? 'primary' : 'gold'}" data-join-tier="${esc(t.name)}" data-badge="${esc(t.badge)}" data-color="${esc(t.color || '#f5c518')}" style="margin-top:auto;justify-content:center;">
                ${isCurrent ? '✓ Active Member' : '★ Join'}
              </button>
            </div>
          `;
        }).join('')}
      </div>
      ${activeMembership ? `
        <div style="margin-top:16px;text-align:right;">
          <button type="button" class="pill-btn" id="leaveMembershipBtn">Leave Membership</button>
        </div>
      ` : ''}
    `);

    body.querySelectorAll('[data-join-tier]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await API.post('/api/memberships', {
            channelId: channel.id,
            tierName: btn.dataset.joinTier,
            badgeLabel: btn.dataset.badge,
            badgeColor: btn.dataset.color
          });
          showToast(`Joined ${channel.name} (${btn.dataset.joinTier})!`, 'success');
          closeModal();
          onUpdated?.(res.membership);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    body.querySelector('#leaveMembershipBtn')?.addEventListener('click', async () => {
      await API.del(`/api/memberships/${encodeURIComponent(channel.id)}`);
      showToast('Left channel membership', 'info');
      closeModal();
      onUpdated?.(null);
    });
  }

  function openCreatePostModal(channelId, onCreated) {
    if (!channelId) {
      window.YTApp.openCreateChannelModal?.(() => openCreatePostModal(window.YTApp.state.settings.active_channel_id, onCreated));
      return;
    }
    const uploadedImages = [];
    const body = openModal('Create Community Post', `
      <div class="field-group">
        <label>Post Type</label>
        <select id="cpTypeSelect" class="select-dark">
          <option value="text">Text Update</option>
          <option value="image">Image / GIF Post (.gif, .png, .jpg, .webp)</option>
          <option value="poll">Interactive Poll</option>
          <option value="quiz">Interactive Quiz</option>
        </select>
      </div>
      <div class="field-group">
        <label>Post Message</label>
        <textarea id="cpContent" class="textarea-dark" rows="3" placeholder="Post an update to your fans..."></textarea>
      </div>
      <div class="field-group" id="cpImagesGroup">
        <label>Attach Images / GIFs (No videos allowed)</label>
        <input type="file" id="cpFileInput" accept="image/*" multiple class="input-dark" />
        <div class="attachment-previews hidden" id="cpImagePreviews"></div>
      </div>
      <div class="field-group hidden" id="cpPollGroup">
        <label>Poll / Quiz Options (one per line)</label>
        <textarea id="cpOptionsInput" class="textarea-dark" rows="4" placeholder="Option A&#10;Option B&#10;Option C"></textarea>
      </div>
      <div class="field-group hidden" id="cpQuizGroup">
        <label>Correct Option Index (0 = first line, 1 = second line...)</label>
        <input type="number" id="cpCorrectIdx" class="input-dark" value="0" min="0" />
        <label style="margin-top:8px;">Quiz Explanation</label>
        <input type="text" id="cpExplanation" class="input-dark" placeholder="Explain the right answer!" />
      </div>
      <label style="display:flex;align-items:center;gap:8px;margin-bottom:14px;cursor:pointer;">
        <input type="checkbox" id="cpMembersOnly" />
        <span>Members-Only Post (VIP tier unlocked)</span>
      </label>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" class="pill-btn primary" id="cpPublishBtn">Post</button>
      </div>
    `);

    const typeSel = body.querySelector('#cpTypeSelect');
    const pollGroup = body.querySelector('#cpPollGroup');
    const quizGroup = body.querySelector('#cpQuizGroup');
    const fileInput = body.querySelector('#cpFileInput');
    const previews = body.querySelector('#cpImagePreviews');

    typeSel.addEventListener('change', () => {
      const t = typeSel.value;
      pollGroup.classList.toggle('hidden', t !== 'poll' && t !== 'quiz');
      quizGroup.classList.toggle('hidden', t !== 'quiz');
    });

    fileInput.addEventListener('change', async () => {
      const valid = validateCommentFiles(fileInput.files || []);
      for (const f of valid) {
        const fd = new FormData();
        fd.append('file', f);
        try {
          const res = await API.post('/api/posts/upload-image', fd);
          uploadedImages.push(res.url);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
      if (uploadedImages.length) {
        previews.classList.remove('hidden');
        previews.innerHTML = uploadedImages.map((u) => `<div class="preview-chip"><img src="${esc(u)}" alt="" /></div>`).join('');
      }
    });

    body.querySelector('#cpPublishBtn').addEventListener('click', async () => {
      const postType = typeSel.value;
      const content = body.querySelector('#cpContent').value.trim();
      const opts = body.querySelector('#cpOptionsInput').value.split('\n').map((s) => s.trim()).filter(Boolean);
      try {
        const res = await API.post('/api/posts', {
          channelId,
          postType,
          content,
          images: uploadedImages,
          pollOptions: opts,
          quizCorrectIndex: Number(body.querySelector('#cpCorrectIdx').value || 0),
          quizExplanation: body.querySelector('#cpExplanation').value.trim(),
          membersOnly: body.querySelector('#cpMembersOnly').checked,
          status: 'published'
        });
        showToast('Community Post published!', 'success');
        closeModal();
        onCreated?.(res.post);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function renderChannelPage(mainEl, idOrHandle, initialTab = 'home') {
    mainEl.innerHTML = `<div class="page-container"><div class="muted">Loading channel...</div></div>`;
    let data;
    try {
      data = await API.get(`/api/channel/${encodeURIComponent(idOrHandle)}`);
    } catch (err) {
      mainEl.innerHTML = `<div class="page-container"><div class="empty-hero"><h2>Channel Not Found</h2><p>${esc(err.message)}</p></div></div>`;
      return;
    }

    const ch = data.channel;
    const validTabs = ['home', 'videos', 'shorts', 'live', 'playlists', 'posts', 'music', 'membership'];
    let activeTab = validTabs.includes(initialTab) ? initialTab : 'home';
    let postSubTab = 'published';
    let showInlineSearch = false;
    let channelSearchQuery = '';
    let isSubscribed = data.isSubscribed;
    let bellMode = data.bellMode || 'personalized';
    let activeMembership = data.activeMembership;

    // Inline YouTube-exact Posts Composer state
    let compMode = 'text'; // 'text' | 'image' | 'image_poll' | 'poll' | 'quiz' | 'video'
    let compImages = [];
    let compVisibility = 'public'; // 'public' | 'members'
    let compText = '';
    let compScheduleOpen = false;
    let compScheduledAt = '';
    let compImgPollOpts = [{ text: '', image: '' }, { text: '', image: '' }];
    let compTextOpts = ['', ''];
    let compQuizCorrect = 0;
    let compQuizExpl = '';
    let compVideoId = '';

    function getAllChannelMedia() {
      return [...(data.videos || []), ...(data.shorts || []), ...(data.live || []), ...(data.music || [])];
    }

    function render() {
      const stUrl = window.YTApp.state?.ports?.studioUrl || 'http://localhost:3003';
      const firstLink = (ch.links || [])[0];
      const tabs = [
        { id: 'home', label: 'Home' },
        { id: 'videos', label: 'Videos' },
        { id: 'shorts', label: 'Shorts' },
        { id: 'live', label: 'Live' },
        { id: 'playlists', label: 'Playlists' },
        { id: 'posts', label: 'Posts' },
        { id: 'music', label: 'Music' },
        { id: 'membership', label: 'Membership' }
      ];

      mainEl.innerHTML = `
        <div class="channel-banner-wrap">
          <div class="channel-banner">
            ${ch.banner
              ? `<img src="${esc(ch.banner)}" alt="${esc(ch.name)} banner" />`
              : `<div style="text-align:center;color:var(--text-secondary);"><strong style="font-size:24px;color:var(--text-primary);">${esc(ch.name)}</strong><div>${esc(ch.handle)}</div></div>`}
          </div>
        </div>

        <div class="channel-header-row">
          ${avatarHtml(ch.avatar, ch.name, 'channel-avatar-lg')}
          <div class="channel-header-meta">
            <h1>${esc(ch.name)}</h1>
            <div class="channel-subline">${esc([ch.handle, ch.subscribersText, ch.videoCountText].filter(Boolean).join(' · '))}</div>
            <div class="channel-bio-snippet">
              ${esc((ch.bio || '').slice(0, 110))}${(ch.bio || '').length > 110 ? '...' : ''}
              <button type="button" class="desc-toggle-btn" id="chAboutModalBtn" style="padding:0;font-size:13px;font-weight:600;">...more</button>
            </div>
            ${firstLink ? `
              <div style="margin-bottom:12px;font-size:13px;">
                <a href="${esc(safeHttpUrl(firstLink.url) || '#')}" target="_blank" rel="noopener noreferrer" style="color:#3ea6ff;font-weight:500;">
                  🔗 ${esc(firstLink.title || firstLink.url)}
                </a>
                ${(ch.links.length > 1) ? `<button type="button" class="desc-toggle-btn" id="chMoreLinksBtn" style="padding:0 0 0 6px;font-size:13px;">and ${ch.links.length - 1} more link${ch.links.length > 2 ? 's' : ''}</button>` : ''}
              </div>
            ` : ''}
            <div class="channel-cta-row">
              ${ch.isOwner ? `
                <a href="${esc(stUrl)}?tab=customization" target="_blank" class="pill-btn" style="background:#272727;">Customize channel</a>
                <a href="${esc(stUrl)}?tab=content" target="_blank" class="pill-btn" style="background:#272727;">Manage videos</a>
                <button type="button" class="pill-btn" id="chCommunityBtn" style="background:#272727;">👥 Community</button>
              ` : `
                <button type="button" class="pill-btn ${isSubscribed ? '' : 'primary'}" id="chSubscribeBtn">
                  ${isSubscribed ? `🔔 Subscribed (${esc(bellMode)})` : 'Subscribe'}
                </button>
                <button type="button" class="pill-btn ${activeMembership ? 'gold' : ''}" id="chJoinBtn">
                  ${activeMembership ? `★ ${esc(activeMembership.badge_label)}` : '★ Join'}
                </button>
              `}
            </div>
          </div>
        </div>

        <div class="channel-tabs-bar">
          <div class="channel-tabs-inner" style="align-items:center;">
            ${tabs.map((t) => `<button type="button" class="channel-tab ${activeTab === t.id && !channelSearchQuery ? 'active' : ''}" data-tab="${t.id}">${esc(t.label)}</button>`).join('')}
            <button type="button" class="icon-btn" id="chSearchToggleBtn" title="Search channel" style="width:36px;height:36px;color:var(--text-secondary);">
              <svg viewBox="0 0 24 24" width="20" height="20"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" fill="currentColor"/></svg>
            </button>
            ${showInlineSearch ? `
              <div class="ch-search-inline">
                <input type="text" id="chSearchInput" value="${esc(channelSearchQuery)}" placeholder="Search" />
                ${channelSearchQuery ? `<button type="button" id="chSearchClearBtn" style="background:none;border:none;color:#aaa;cursor:pointer;">&times;</button>` : ''}
              </div>
            ` : ''}
          </div>
        </div>

        <div class="channel-body" id="channelTabBody"></div>
      `;

      mainEl.querySelector('#chAboutModalBtn')?.addEventListener('click', () => openAboutChannelModal(ch));
      mainEl.querySelector('#chMoreLinksBtn')?.addEventListener('click', () => openAboutChannelModal(ch));

      mainEl.querySelector('#chCommunityBtn')?.addEventListener('click', () => {
        activeTab = 'posts';
        channelSearchQuery = '';
        render();
      });

      mainEl.querySelector('#chSearchToggleBtn')?.addEventListener('click', () => {
        showInlineSearch = !showInlineSearch;
        if (!showInlineSearch) channelSearchQuery = '';
        render();
        if (showInlineSearch) mainEl.querySelector('#chSearchInput')?.focus();
      });

      const chSearchInp = mainEl.querySelector('#chSearchInput');
      if (chSearchInp) {
        chSearchInp.addEventListener('input', () => {
          channelSearchQuery = chSearchInp.value;
          renderTabBody(mainEl.querySelector('#channelTabBody'));
        });
      }
      mainEl.querySelector('#chSearchClearBtn')?.addEventListener('click', () => {
        channelSearchQuery = '';
        render();
      });

      mainEl.querySelector('#chSubscribeBtn')?.addEventListener('click', async () => {
        try {
          if (isSubscribed) {
            const res = await API.del(`/api/subscriptions/${encodeURIComponent(ch.id)}`);
            isSubscribed = false;
            if (res.subscribersText) ch.subscribersText = res.subscribersText;
            showToast(`Unsubscribed from ${ch.name}`);
          } else {
            const res = await API.post('/api/subscriptions', { channelId: ch.id, bellMode: 'all' });
            isSubscribed = true;
            bellMode = 'all';
            if (res.subscribersText) ch.subscribersText = res.subscribersText;
            showToast(`Subscribed to ${ch.name}!`, 'success');
          }
          window.YTApp.refreshSidebarSubs?.();
          render();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      mainEl.querySelector('#chJoinBtn')?.addEventListener('click', () => {
        openMembershipModal(ch, data.membershipTiers, activeMembership, (m) => {
          activeMembership = m;
          render();
        });
      });

      mainEl.querySelectorAll('.channel-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          channelSearchQuery = '';
          activeTab = btn.dataset.tab;
          render();
        });
      });

      renderTabBody(mainEl.querySelector('#channelTabBody'));
    }

    function renderEmbeddedPostsComposer() {
      let extraPanel = '';
      if (compMode === 'image') {
        extraPanel = `
          <div style="margin-bottom:10px;padding:10px;border:1px dashed #3ea6ff;border-radius:8px;">
            <input type="file" id="embImgInput" accept="image/*" multiple style="font-size:13px;" />
            <div class="muted" style="font-size:11px;margin-top:4px;">Allows .gif, .png, .jpg, .webp (videos blocked)</div>
            ${compImages.length ? `<div class="attachment-previews" style="margin-top:8px;">${compImages.map((u) => `<div class="preview-chip"><img src="${esc(u)}" alt="" /></div>`).join('')}</div>` : ''}
          </div>
        `;
      } else if (compMode === 'image_poll') {
        extraPanel = `
          <div style="margin-bottom:10px;display:grid;gap:8px;">
            ${compImgPollOpts.map((o, idx) => `
              <div style="display:flex;gap:8px;align-items:center;background:#161616;padding:8px;border-radius:8px;">
                <input type="file" accept="image/*" data-ip-file="${idx}" style="width:150px;font-size:11px;" />
                ${o.image ? `<img src="${esc(o.image)}" style="width:44px;height:44px;object-fit:cover;border-radius:6px;" alt="" />` : ''}
                <input type="text" class="input-dark" data-ip-text="${idx}" value="${esc(o.text)}" placeholder="Option ${idx + 1}" style="flex:1;" />
              </div>
            `).join('')}
            ${compImgPollOpts.length < 4 ? `<button type="button" class="pill-btn" id="embAddIpOptBtn" style="width:fit-content;">+ Add option</button>` : ''}
          </div>
        `;
      } else if (compMode === 'poll' || compMode === 'quiz') {
        extraPanel = `
          <div style="margin-bottom:10px;display:grid;gap:8px;">
            ${compTextOpts.map((txt, idx) => `
              <div style="display:flex;gap:8px;align-items:center;">
                ${compMode === 'quiz' ? `<input type="radio" name="embQuizAns" value="${idx}" ${compQuizCorrect === idx ? 'checked' : ''} title="Mark correct answer" />` : ''}
                <input type="text" class="input-dark" data-tp-opt="${idx}" value="${esc(txt)}" placeholder="${compMode === 'quiz' ? 'Answer' : 'Option'} ${idx + 1}" style="flex:1;" />
              </div>
            `).join('')}
            <div style="display:flex;gap:8px;align-items:center;">
              ${compTextOpts.length < 5 ? `<button type="button" class="pill-btn" id="embAddTpOptBtn">+ Add option</button>` : ''}
            </div>
            ${compMode === 'quiz' ? `<input type="text" class="input-dark" id="embQuizExpl" value="${esc(compQuizExpl)}" placeholder="Explain why the answer is right (optional)" />` : ''}
          </div>
        `;
      } else if (compMode === 'video') {
        const allM = getAllChannelMedia();
        extraPanel = `
          <div style="margin-bottom:10px;">
            <select class="select-dark" id="embVideoSel">
              <option value="">-- Select one of your videos --</option>
              ${allM.map((v) => `<option value="${esc(v.videoId)}" ${compVideoId === v.videoId ? 'selected' : ''}>${esc(v.title)}</option>`).join('')}
            </select>
          </div>
        `;
      }

      const canPost = Boolean(
        compText.trim() ||
        compImages.length ||
        compVideoId ||
        ((compMode === 'poll' || compMode === 'quiz') && compTextOpts.filter((s) => s.trim()).length >= 2) ||
        (compMode === 'image_poll' && compImgPollOpts.filter((o) => o.text.trim() || o.image).length >= 2)
      );

      return `
        <div class="yt-post-composer">
          <div class="yt-post-composer-head">
            <div style="display:flex;align-items:center;gap:10px;">
              ${avatarHtml(ch.avatar, ch.name, 'sub-avatar-xs')}
              <strong>${esc(ch.name)}</strong>
            </div>
            <div style="display:flex;align-items:center;gap:6px;font-size:13px;">
              <span class="muted">Visibility:</span>
              <select id="embVisSel" class="select-dark" style="width:auto;padding:4px 8px;font-size:13px;">
                <option value="public" ${compVisibility === 'public' ? 'selected' : ''}>Public</option>
                <option value="members" ${compVisibility === 'members' ? 'selected' : ''}>Members-only</option>
              </select>
            </div>
          </div>

          <textarea class="yt-post-composer-input" id="embPostText" placeholder="Post an update to your fans">${esc(compText)}</textarea>
          ${extraPanel}

          ${compScheduleOpen ? `
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;background:#161616;padding:8px 10px;border-radius:8px;">
              <label style="font-size:12px;">Schedule publish time:</label>
              <input type="datetime-local" id="embSchedInput" class="input-dark" value="${esc(compScheduledAt)}" style="width:auto;" />
              <button type="button" class="pill-btn primary" id="embConfirmSchedBtn">Schedule post</button>
            </div>
          ` : ''}

          <div class="yt-post-tools-row">
            <div class="yt-post-attach-btns">
              <button type="button" class="yt-post-attach-btn ${compMode === 'image' ? 'active' : ''}" data-comp-mode="image">🖼 Image</button>
              <button type="button" class="yt-post-attach-btn ${compMode === 'image_poll' ? 'active' : ''}" data-comp-mode="image_poll">☷ Image poll</button>
              <button type="button" class="yt-post-attach-btn ${compMode === 'poll' ? 'active' : ''}" data-comp-mode="poll">≡ Text poll</button>
              <button type="button" class="yt-post-attach-btn ${compMode === 'quiz' ? 'active' : ''}" data-comp-mode="quiz">☑ Quiz</button>
              <button type="button" class="yt-post-attach-btn ${compMode === 'video' ? 'active' : ''}" data-comp-mode="video">🎬 Video</button>
            </div>
            <div class="yt-split-post-btn ${canPost ? 'ready' : ''}">
              <button type="button" id="embSubmitPostBtn">Post</button>
              <button type="button" class="split-caret" id="embToggleSchedBtn" title="Schedule post">▾</button>
            </div>
          </div>
        </div>
      `;
    }

    function bindEmbeddedComposer(container) {
      const textEl = container.querySelector('#embPostText');
      if (!textEl) return;

      const updateReady = () => {
        const wrap = container.querySelector('.yt-split-post-btn');
        const hasPoll = (compMode === 'poll' || compMode === 'quiz') && compTextOpts.filter((s) => s.trim()).length >= 2;
        const hasImgPoll = compMode === 'image_poll' && compImgPollOpts.filter((o) => o.text.trim() || o.image).length >= 2;
        if (wrap) wrap.classList.toggle('ready', Boolean(compText.trim() || compImages.length || compVideoId || hasPoll || hasImgPoll));
      };

      textEl.addEventListener('input', () => {
        compText = textEl.value;
        updateReady();
      });
      container.querySelector('#embVisSel')?.addEventListener('change', (e) => {
        compVisibility = e.target.value;
      });
      container.querySelectorAll('[data-comp-mode]').forEach((b) => {
        b.addEventListener('click', () => {
          compMode = compMode === b.dataset.compMode ? 'text' : b.dataset.compMode;
          renderTabBody(container);
        });
      });

      container.querySelector('#embImgInput')?.addEventListener('change', async (e) => {
        const valid = validateCommentFiles(e.target.files || []);
        for (const f of valid) {
          const fd = new FormData();
          fd.append('file', f);
          try {
            const res = await API.post('/api/posts/upload-image', fd);
            compImages.push(res.url);
          } catch (err) {
            showToast(err.message, 'error');
          }
        }
        renderTabBody(container);
      });

      container.querySelectorAll('[data-ip-text]').forEach((inp) => {
        inp.addEventListener('input', () => { compImgPollOpts[Number(inp.dataset.ipText)].text = inp.value; updateReady(); });
      });
      container.querySelectorAll('[data-ip-file]').forEach((inp) => {
        inp.addEventListener('change', async () => {
          const valid = validateCommentFiles(inp.files || []);
          if (!valid[0]) return;
          const fd = new FormData();
          fd.append('file', valid[0]);
          try {
            const res = await API.post('/api/posts/upload-image', fd);
            compImgPollOpts[Number(inp.dataset.ipFile)].image = res.url;
            renderTabBody(container);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
      container.querySelector('#embAddIpOptBtn')?.addEventListener('click', () => {
        compImgPollOpts.push({ text: '', image: '' });
        renderTabBody(container);
      });

      container.querySelectorAll('[data-tp-opt]').forEach((inp) => {
        inp.addEventListener('input', () => { compTextOpts[Number(inp.dataset.tpOpt)] = inp.value; updateReady(); });
      });
      container.querySelectorAll('input[name="embQuizAns"]').forEach((r) => {
        r.addEventListener('change', () => { compQuizCorrect = Number(r.value); });
      });
      container.querySelector('#embQuizExpl')?.addEventListener('input', (e) => { compQuizExpl = e.target.value; });
      container.querySelector('#embAddTpOptBtn')?.addEventListener('click', () => {
        compTextOpts.push('');
        renderTabBody(container);
      });

      container.querySelector('#embVideoSel')?.addEventListener('change', (e) => {
        compVideoId = e.target.value;
        updateReady();
      });
      container.querySelector('#embToggleSchedBtn')?.addEventListener('click', () => {
        compScheduleOpen = !compScheduleOpen;
        renderTabBody(container);
      });
      container.querySelector('#embSchedInput')?.addEventListener('input', (e) => {
        compScheduledAt = e.target.value;
      });

      let composerSubmitting = false;
      async function submitComposer(status) {
        if (composerSubmitting) return;
        const postTypeMap = { text: 'text', image: 'image', image_poll: 'poll', poll: 'poll', quiz: 'quiz', video: 'video' };
        const postType = postTypeMap[compMode] || 'text';
        const pollOptions = compMode === 'image_poll'
          ? compImgPollOpts.filter((o) => o.text.trim() || o.image).map((o) => ({ text: o.text.trim() || 'Option', image: o.image || '' }))
          : (compMode === 'poll' || compMode === 'quiz')
            ? compTextOpts.map((s) => s.trim()).filter(Boolean)
            : [];
        if (postType === 'text' && !compText.trim()) return showToast('Write a message to post.', 'error');
        if ((postType === 'poll' || postType === 'quiz') && pollOptions.length < 2) {
          return showToast('Add at least 2 poll/quiz options.', 'error');
        }
        if (compMode === 'image' && !compImages.length) {
          return showToast('Upload at least one image first.', 'error');
        }
        if (compMode === 'video' && !compVideoId) {
          return showToast('Choose a video to attach.', 'error');
        }
        composerSubmitting = true;
        const pubBtn = container.querySelector('#embSubmitPostBtn');
        if (pubBtn) pubBtn.disabled = true;
        try {
          const res = await API.post('/api/posts', {
            channelId: ch.id,
            postType,
            content: compText.trim(),
            images: compImages,
            pollOptions,
            quizCorrectIndex: Math.min(Math.max(0, Number(compQuizCorrect || 0)), Math.max(0, pollOptions.length - 1)),
            quizExplanation: compQuizExpl.trim(),
            attachedVideoId: compVideoId,
            membersOnly: compVisibility === 'members',
            status,
            scheduledAt: status === 'scheduled' ? (compScheduledAt || new Date(Date.now() + 3600000).toISOString().slice(0, 16)) : ''
          });
          data.posts.unshift(res.post);
          compText = '';
          compImages = [];
          compMode = 'text';
          compScheduleOpen = false;
          postSubTab = status === 'scheduled' ? 'scheduled' : 'published';
          showToast(status === 'scheduled' ? 'Post scheduled!' : 'Post published!', 'success');
          renderTabBody(container);
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          composerSubmitting = false;
          if (pubBtn) pubBtn.disabled = false;
        }
      }

      container.querySelector('#embSubmitPostBtn')?.addEventListener('click', () => submitComposer('published'));
      container.querySelector('#embConfirmSchedBtn')?.addEventListener('click', () => submitComposer('scheduled'));
    }

    function renderTabBody(container) {
      const layout = ch.layout || {};
      const q = channelSearchQuery.trim().toLowerCase();

      if (q) {
        const matchedVids = getAllChannelMedia().filter((v) =>
          (v.title || '').toLowerCase().includes(q) || (v.description || '').toLowerCase().includes(q)
        );
        const matchedPosts = (data.posts || []).filter((p) => (p.content || '').toLowerCase().includes(q));
        container.innerHTML = `
          <h3 style="margin-top:0;">Results on ${esc(ch.name)} for "${esc(channelSearchQuery)}"</h3>
          ${matchedVids.length ? `<div class="video-grid" style="margin-bottom:24px;">${matchedVids.map(renderVideoCardHTML).join('')}</div>` : ''}
          ${matchedPosts.length ? `<div class="posts-feed">${matchedPosts.map((p) => renderPostCardHTML(p, Boolean(activeMembership), ch.isOwner)).join('')}</div>` : ''}
          ${!matchedVids.length && !matchedPosts.length ? `<p class="muted">No results matched "${esc(channelSearchQuery)}".</p>` : ''}
        `;
        bindPostAndCardInteractions(container, data, ch, () => renderTabBody(container));
        return;
      }

      if (activeTab === 'home') {
        let html = '';
        const spotlightId = (isSubscribed && ch.returningVideoId) ? ch.returningVideoId : ch.featuredVideoId;
        if (spotlightId) {
          const feat = getAllChannelMedia().find((v) => v.videoId === spotlightId);
          if (feat) {
            html += `<h3 style="margin-top:0;">${isSubscribed && ch.returningVideoId ? 'Welcome Back Spotlight' : 'Channel Spotlight'}</h3><div style="max-width:740px;margin-bottom:28px;">${renderVideoCardHTML(feat)}</div>`;
          }
        }
        const forYouPool = [...(data.videos || []), ...(data.music || [])]
          .sort((a, b) => (b.promoted ? 1 : 0) - (a.promoted ? 1 : 0) || (b.views || 0) - (a.views || 0));
        if (layout.show_for_you_shelf !== false && forYouPool.length) {
          html += `
            <h3 style="margin-top:0;font-size:20px;">For You</h3>
            <div class="for-you-shelf">${forYouPool.slice(0, 6).map(renderVideoCardHTML).join('')}</div>
          `;
        }
        if (layout.show_uploads_shelf !== false && data.videos.length) {
          html += `<h3>Videos</h3><div class="video-grid" style="margin-bottom:32px;">${data.videos.slice(0, 8).map(renderVideoCardHTML).join('')}</div>`;
        }
        if (layout.show_shorts_shelf !== false && data.shorts.length) {
          html += `<h3>Shorts</h3><div class="shorts-grid" style="margin-bottom:32px;">${data.shorts.slice(0, 10).map(renderShortCardHTML).join('')}</div>`;
        }
        if (layout.show_music_shelf !== false && data.music?.length) {
          html += `<h3>Music &amp; Audio</h3><div class="video-grid" style="margin-bottom:32px;">${data.music.slice(0, 8).map(renderVideoCardHTML).join('')}</div>`;
        }
        if (layout.show_posts_shelf !== false && data.posts?.length) {
          const pubPosts = (data.posts || []).filter((p) => (p.status || 'published') === 'published').slice(0, 2);
          if (pubPosts.length) {
            html += `<h3>Latest Community Posts</h3><div class="posts-feed" style="margin-bottom:32px;">${pubPosts.map((p) => renderPostCardHTML(p, Boolean(activeMembership), ch.isOwner)).join('')}</div>`;
          }
        }
        if (layout.show_playlists_shelf !== false && data.playlists?.length) {
          html += `
            <h3>Playlists</h3>
            <div class="video-grid" style="margin-bottom:32px;">
              ${data.playlists.map((pl) => `
                <div class="video-card" data-open-playlists-tab="1">
                  ${renderThumbHTML(pl.thumbnail, pl.name, false, `${pl.itemCount} videos`, false)}
                  <div class="card-body">
                    <div class="card-meta">
                      <h4 class="card-title">${esc(pl.name)}</h4>
                      <div class="card-stats">View full playlist</div>
                    </div>
                  </div>
                </div>
              `).join('')}
            </div>
          `;
        }
        container.innerHTML = html || `<div class="empty-hero"><h2>This channel has no content yet</h2><p>Upload videos, Shorts, or Community Posts from LT Studio.</p></div>`;
        container.querySelectorAll('[data-open-playlists-tab]').forEach((c) => {
          c.addEventListener('click', () => { activeTab = 'playlists'; render(); });
        });
      } else if (activeTab === 'videos') {
        const list = [...(data.videos || []), ...(data.music || [])];
        container.innerHTML = list.length
          ? `<div class="video-grid">${list.map(renderVideoCardHTML).join('')}</div>`
          : `<p class="muted">This channel has not uploaded any videos yet.</p>`;
      } else if (activeTab === 'shorts') {
        container.innerHTML = data.shorts.length
          ? `<div class="shorts-grid">${data.shorts.map(renderShortCardHTML).join('')}</div>`
          : `<p class="muted">No Shorts uploaded yet.</p>`;
      } else if (activeTab === 'live') {
        const lives = data.live || [];
        container.innerHTML = lives.length
          ? `<div class="video-grid">${lives.map(renderVideoCardHTML).join('')}</div>`
          : `<p class="muted">This channel has no live streams yet.</p>`;
      } else if (activeTab === 'music') {
        const tracks = data.music || [];
        container.innerHTML = tracks.length
          ? `<div class="video-grid">${tracks.map(renderVideoCardHTML).join('')}</div>`
          : `<p class="muted">This channel has not released Music tracks yet.</p>`;
      } else if (activeTab === 'playlists') {
        const pls = data.playlists || [];
        container.innerHTML = pls.length ? `
          <div style="display:grid;gap:24px;">
            ${pls.map((pl) => `
              <div>
                <h3 style="margin:0 0 12px;">${esc(pl.name)} <span class="muted" style="font-size:13px;">(${pl.itemCount} videos)</span></h3>
                ${pl.items?.length ? `<div class="video-grid">${pl.items.map(renderVideoCardHTML).join('')}</div>` : `<p class="muted">No videos in this playlist yet.</p>`}
              </div>
            `).join('')}
          </div>
        ` : `<p class="muted">This channel doesn't have any public playlists yet.</p>`;
      } else if (activeTab === 'membership') {
        const vipVideos = getAllChannelMedia().filter((v) => v.membersOnly);
        container.innerHTML = `
          <div style="max-width:780px;margin-bottom:24px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
              <div>
                <h3 style="margin:0 0 4px;">Channel Membership Tiers</h3>
                <div class="muted" style="font-size:13px;">Unlock VIP videos, exclusive Community posts, loyalty badges &amp; custom channel emojis.</div>
              </div>
              ${!ch.isOwner ? `<button type="button" class="pill-btn ${activeMembership ? 'gold' : 'primary'}" id="tabMemJoinBtn">${activeMembership ? `★ Active: ${esc(activeMembership.tier_name)}` : '★ Join Channel'}</button>` : ''}
            </div>
            <div class="tiers-grid">
              ${(data.membershipTiers || []).map((t) => `
                <div class="tier-card ${activeMembership?.tier_name === t.name ? 'active' : ''}">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong>★ ${esc(t.name)}</strong>
                    <span class="gold-tag">$${Number(t.price || 0).toFixed(2)}/mo</span>
                  </div>
                  <div class="muted" style="font-size:12px;margin-top:6px;">${esc((t.perks || []).join(' · ') || 'Channel VIP badge & members-only perks')}</div>
                </div>
              `).join('')}
            </div>
          </div>
          ${vipVideos.length ? `<h3>Members-Only Videos</h3><div class="video-grid">${vipVideos.map(renderVideoCardHTML).join('')}</div>` : ''}
        `;
        container.querySelector('#tabMemJoinBtn')?.addEventListener('click', () => {
          openMembershipModal(ch, data.membershipTiers, activeMembership, (m) => {
            activeMembership = m;
            render();
          });
        });
      } else if (activeTab === 'posts') {
        const filteredPosts = ch.isOwner
          ? (data.posts || []).filter((p) => (p.status || 'published') === postSubTab)
          : (data.posts || []).filter((p) => (p.status || 'published') === 'published');

        container.innerHTML = `
          ${ch.isOwner ? renderEmbeddedPostsComposer() : ''}
          ${ch.isOwner ? `
            <div class="post-subtabs-row">
              <button type="button" class="post-subtab ${postSubTab === 'published' ? 'active' : ''}" data-post-sub="published">PUBLISHED</button>
              <button type="button" class="post-subtab ${postSubTab === 'scheduled' ? 'active' : ''}" data-post-sub="scheduled">SCHEDULED</button>
              <button type="button" class="post-subtab ${postSubTab === 'archived' ? 'active' : ''}" data-post-sub="archived">ARCHIVED</button>
            </div>
          ` : ''}
          <div class="posts-feed">
            ${filteredPosts.length
              ? filteredPosts.map((p) => renderPostCardHTML(p, Boolean(activeMembership), ch.isOwner)).join('')
              : `<p class="muted">No ${esc(ch.isOwner ? postSubTab : 'published')} posts yet.</p>`}
          </div>
        `;
        if (ch.isOwner) bindEmbeddedComposer(container);
        container.querySelectorAll('[data-post-sub]').forEach((b) => {
          b.addEventListener('click', () => {
            postSubTab = b.dataset.postSub;
            renderTabBody(container);
          });
        });
      }

      bindPostAndCardInteractions(container, data, ch, () => renderTabBody(container));
    }

    render();
  }

  function bindPostAndCardInteractions(container, data, ch, onPostMutated) {
    window.YTApp.bindVideoCardClicks?.(container, [...(data.videos || []), ...(data.shorts || []), ...(data.music || []), ...(data.playlists || []).flatMap((p) => p.items || [])]);

    container.querySelectorAll('[data-lightbox]').forEach((img) => {
      img.addEventListener('click', () => openLightbox(img.dataset.lightbox));
    });

    container.querySelectorAll('[data-vote-post]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const postId = btn.dataset.votePost;
          const optIdx = Number(btn.dataset.optIdx);
          const res = await API.post(`/api/posts/${encodeURIComponent(postId)}/vote`, { optionIndex: optIdx });
          const post = data.posts.find((p) => p.id === postId);
          if (post) {
            post.userVote = optIdx;
            if (res.pollOptions) post.pollOptions = res.pollOptions;
          }
          const card = container.querySelector(`[data-post-id="${postId}"]`);
          if (card && post) {
            const temp = document.createElement('div');
            const isPostOwner = Boolean(post.isOwner || (ch?.isOwner && (!post.channelId || post.channelId === ch.id)));
            temp.innerHTML = renderPostCardHTML(post, Boolean(data.activeMembership || isPostOwner), isPostOwner);
            const freshCard = temp.firstElementChild;
            if (freshCard) {
              card.replaceWith(freshCard);
              bindPostAndCardInteractions(freshCard, data, ch, onPostMutated);
            }
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-like-post]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const postId = btn.dataset.likePost;
          const res = await API.post(`/api/posts/${encodeURIComponent(postId)}/like`, {});
          btn.classList.toggle('active', res.userLiked);
          const card = btn.closest('[data-post-id]') || container;
          card.querySelector('[data-dislike-post]')?.classList.remove('active');
          const post = data.posts?.find((p) => p.id === postId);
          if (post) { post.userLiked = res.userLiked; post.userDisliked = false; post.likes = res.likes; }
          const span = container.querySelector(`#postLikes-${postId}`);
          if (span && res.likes !== undefined) span.textContent = res.likes;
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-dislike-post]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const postId = btn.dataset.dislikePost;
          const res = await API.post(`/api/posts/${encodeURIComponent(postId)}/dislike`, {});
          btn.classList.toggle('active', res.userDisliked);
          const card = btn.closest('[data-post-id]') || container;
          card.querySelector('[data-like-post]')?.classList.remove('active');
          const post = data.posts?.find((p) => p.id === postId);
          if (post) {
            post.userDisliked = res.userDisliked;
            post.userLiked = false;
            if (res.likes !== undefined) post.likes = res.likes;
          }
          const span = container.querySelector(`#postLikes-${postId}`);
          if (span && res.likes !== undefined) span.textContent = res.likes;
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-share-post]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const post = data.posts?.find((p) => p.id === btn.dataset.sharePost);
        const targetCh = post?.channelId || ch?.id || '';
        const shareUrl = `${window.location.origin}/channel/${encodeURIComponent(targetCh)}/posts`;
        try { await navigator.clipboard.writeText(shareUrl); } catch {}
        showToast('Post link copied!', 'success');
      });
    });

    container.querySelectorAll('[data-post-menu]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.getElementById('cardActionPopover')?.remove();
        const postId = btn.dataset.postMenu;
        const post = data.posts?.find((p) => p.id === postId);
        if (!post) return;

        const pop = document.createElement('div');
        pop.id = 'cardActionPopover';
        pop.className = 'card-menu-popover';
        pop.innerHTML = `
          <button type="button" class="menu-item" id="pmEdit">✏️ <span>Edit post</span></button>
          ${post.status !== 'published' ? `<button type="button" class="menu-item" id="pmPublish">🚀 <span>Publish now</span></button>` : ''}
          ${post.status !== 'archived' ? `<button type="button" class="menu-item" id="pmArchive">📦 <span>Archive post</span></button>` : ''}
          <button type="button" class="menu-item danger" id="pmDelete">🗑 <span>Delete</span></button>
        `;
        document.body.appendChild(pop);
        const rect = btn.getBoundingClientRect();
        const popRect = pop.getBoundingClientRect();
        pop.style.left = `${Math.min(window.innerWidth - popRect.width - 12, Math.max(12, rect.right - popRect.width))}px`;
        pop.style.top = `${rect.bottom + 6}px`;

        pop.querySelector('#pmEdit').addEventListener('click', () => {
          pop.remove();
          const b = openModal('Edit Post', `
            <div class="field-group"><label>Message</label><textarea id="epContent" class="textarea-dark" rows="4">${esc(post.content || '')}</textarea></div>
            <label style="display:flex;align-items:center;gap:8px;margin-bottom:14px;"><input type="checkbox" id="epMem" ${post.membersOnly ? 'checked' : ''} /> Members-Only Post</label>
            <div style="display:flex;justify-content:flex-end;gap:10px;"><button type="button" class="pill-btn primary" id="epSave">Save</button></div>
          `);
          b.querySelector('#epSave').addEventListener('click', async () => {
            const res = await API.put(`/api/posts/${encodeURIComponent(postId)}`, {
              content: b.querySelector('#epContent').value,
              membersOnly: b.querySelector('#epMem').checked
            });
            Object.assign(post, res.post);
            closeModal();
            showToast('Post updated!', 'success');
            if (typeof onPostMutated === 'function') onPostMutated();
          });
        });

        pop.querySelector('#pmPublish')?.addEventListener('click', async () => {
          pop.remove();
          const res = await API.put(`/api/posts/${encodeURIComponent(postId)}`, { status: 'published' });
          Object.assign(post, res.post);
          showToast('Post published!', 'success');
          if (typeof onPostMutated === 'function') onPostMutated();
        });

        pop.querySelector('#pmArchive')?.addEventListener('click', async () => {
          pop.remove();
          const res = await API.put(`/api/posts/${encodeURIComponent(postId)}`, { status: 'archived' });
          Object.assign(post, res.post);
          showToast('Post archived', 'info');
          if (typeof onPostMutated === 'function') onPostMutated();
        });

        pop.querySelector('#pmDelete').addEventListener('click', () => {
          pop.remove();
          const b = openModal('Delete Post?', `
            <p style="margin-top:0;">Are you sure you want to permanently delete this post?</p>
            <div style="display:flex;justify-content:flex-end;gap:10px;">
              <button type="button" class="pill-btn" id="dpCancel">Cancel</button>
              <button type="button" class="pill-btn" id="dpConfirm" style="background:#d93025;color:#fff;">🗑 Delete</button>
            </div>
          `);
          b.querySelector('#dpCancel').addEventListener('click', closeModal);
          b.querySelector('#dpConfirm').addEventListener('click', async () => {
            await API.del(`/api/posts/${encodeURIComponent(postId)}`);
            if (Array.isArray(data.posts)) data.posts = data.posts.filter((p) => p.id !== postId);
            closeModal();
            showToast('Post deleted');
            if (typeof onPostMutated === 'function') onPostMutated();
          });
        });
      });
    });

    container.querySelectorAll('[data-toggle-post-comments]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const postId = btn.dataset.togglePostComments;
        const slot = container.querySelector(`#postCommentsSlot-${postId}`);
        if (!slot) return;
        const wasHidden = slot.classList.contains('hidden');
        slot.classList.toggle('hidden');
        if (wasHidden && !slot.dataset.loaded) {
          slot.dataset.loaded = '1';
          await renderCommentsWidget(slot, {
            targetType: 'post',
            targetId: postId,
            channelId: ch?.id || '',
            customEmojis: data.customEmojis || [],
            compact: true
          });
        }
      });
    });
  }

  window.YTApp.renderVideoCardHTML = renderVideoCardHTML;
  window.YTApp.renderShortCardHTML = renderShortCardHTML;
  window.YTApp.renderPostCardHTML = renderPostCardHTML;
  window.YTApp.renderChannelPage = renderChannelPage;
  window.YTApp.openMembershipModal = openMembershipModal;
  window.YTApp.openCreatePostModal = openCreatePostModal;
  window.YTApp.bindPostAndCardInteractions = bindPostAndCardInteractions;
})();
