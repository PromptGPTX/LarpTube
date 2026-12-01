window.YTApp = window.YTApp || {};

(function () {
  const { API, esc, showToast, openLightbox, avatarHtml } = window.YTApp;
  const BANNED_VIDEO_EXT_RE = /\.(mp4|webm|mov|avi|mkv|m4v|flv|wmv|3gp|3g2|ogv|ts|mts|mpg|mpeg|vob)(\?.*)?$/i;
  const DEFAULT_EMOJIS = ['🔥', '❤️', '👏', '😂', '🎉', '⭐', '👑', '💎', '🚀', '🎵'];

  function validateCommentFiles(fileList) {
    const valid = [];
    for (const file of fileList) {
      const name = (file.name || '').toLowerCase();
      const mime = (file.type || '').toLowerCase();
      if (mime.startsWith('video/') || BANNED_VIDEO_EXT_RE.test(name)) {
        showToast(`Blocked "${file.name}": Video files are NOT allowed in comments! Only images & GIFs (.gif, .png, .jpg, .webp, etc.) are permitted.`, 'error');
        continue;
      }
      if (!mime.startsWith('image/') && !/\.(gif|png|jpe?g|webp|bmp|avif|ico|tiff?|apng)$/i.test(name)) {
        showToast(`Unsupported file "${file.name}": Only safe raster images & GIFs (.gif, .png, .jpg, .webp, etc.) are allowed.`, 'error');
        continue;
      }
      if (/svg/i.test(mime) || /\.svgz?$/i.test(name)) {
        showToast(`Blocked "${file.name}": SVG images are disabled for security.`, 'error');
        continue;
      }
      valid.push(file);
    }
    return valid;
  }

  async function uploadCommentImages(files) {
    const valid = validateCommentFiles(files);
    if (valid.length === 0) return [];
    const form = new FormData();
    valid.forEach((f) => form.append('files', f));
    const res = await API.post('/api/upload/comment-image', form);
    return res.attachments || [];
  }

  async function renderCommentsWidget(container, { targetType, targetId, channelId = '', customEmojis = [], compact = false }) {
    if (!container) return;
    let sort = 'top';
    let pendingAttachments = [];
    let replyToId = '';

    const emojiList = [
      ...DEFAULT_EMOJIS,
      ...(customEmojis || []).map((e) => e.symbol || e.code).filter(Boolean)
    ];

    const activeCh = (window.YTApp.state?.channels || []).find((c) => c.id === window.YTApp.state?.settings?.active_channel_id);
    const composerAvatarHtml = avatarHtml(activeCh?.avatar || '', activeCh?.name || 'Y', 'channel-avatar-sm');

    container.innerHTML = `
      <div class="comments-section">
        <div class="comments-header">
          <h3 id="commentsCountHeading">Comments</h3>
          <select class="select-dark" id="commentsSortSelect" aria-label="Sort comments">
            <option value="top">Top comments</option>
            <option value="newest">Newest first</option>
          </select>
        </div>

        <div class="comment-composer">
          ${composerAvatarHtml}
          <div class="composer-body">
            <div class="composer-dropzone" id="commentDropzone">
              <textarea class="composer-input" id="commentInput" rows="${compact ? 2 : 1}" placeholder="Add a comment... (Attach or paste .gif, .png, .jpg images — videos blocked)"></textarea>
              <div class="attachment-previews hidden" id="commentPreviews"></div>
            </div>
            <div class="emoji-bar hidden" id="commentEmojiBar">
              ${emojiList.map((em) => `<button type="button" class="emoji-chip" data-emoji="${esc(em)}">${esc(em)}</button>`).join('')}
            </div>
            <div class="composer-toolbar">
              <div class="composer-tools-left">
                <label class="pill-btn" style="height:30px;padding:0 10px;font-size:12px;">
                  🖼️ Image / GIF
                  <input type="file" id="commentImageInput" accept="image/*" multiple hidden />
                </label>
                <button type="button" class="pill-btn" id="commentUrlBtn" style="height:30px;padding:0 10px;font-size:12px;">🔗 Image/GIF URL</button>
                <button type="button" class="pill-btn" id="commentEmojiToggleBtn" style="height:30px;padding:0 10px;font-size:12px;">😀 Emojis</button>
                <span class="media-rule-note">Images & GIFs allowed · Videos blocked</span>
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="pill-btn hidden" id="commentCancelBtn" style="height:32px;">Cancel</button>
                <button type="button" class="pill-btn primary" id="commentSubmitBtn" style="height:32px;">Comment</button>
              </div>
            </div>
          </div>
        </div>

        <div id="commentsList">
          <div class="muted">Loading comments...</div>
        </div>
      </div>
    `;

    const inputEl = container.querySelector('#commentInput');
    const fileInput = container.querySelector('#commentImageInput');
    const dropzone = container.querySelector('#commentDropzone');
    const previewsEl = container.querySelector('#commentPreviews');
    const emojiBar = container.querySelector('#commentEmojiBar');
    const cancelBtn = container.querySelector('#commentCancelBtn');
    const submitBtn = container.querySelector('#commentSubmitBtn');
    const listEl = container.querySelector('#commentsList');
    const headingEl = container.querySelector('#commentsCountHeading');
    const sortSelect = container.querySelector('#commentsSortSelect');

    function renderPreviews() {
      if (pendingAttachments.length === 0) {
        previewsEl.classList.add('hidden');
        previewsEl.innerHTML = '';
        return;
      }
      previewsEl.classList.remove('hidden');
      previewsEl.innerHTML = pendingAttachments.map((att, idx) => `
        <div class="preview-chip">
          <img src="${esc(att.url)}" alt="Attachment preview" />
          ${att.kind === 'gif' ? '<span class="gif-tag">GIF</span>' : ''}
          <button type="button" class="remove-att" data-idx="${idx}">&times;</button>
        </div>
      `).join('');
      previewsEl.querySelectorAll('.remove-att').forEach((btn) => {
        btn.addEventListener('click', () => {
          pendingAttachments.splice(Number(btn.dataset.idx), 1);
          renderPreviews();
        });
      });
    }

    async function handleFiles(fileList) {
      try {
        const uploaded = await uploadCommentImages(fileList);
        if (uploaded.length > 0) {
          pendingAttachments.push(...uploaded);
          renderPreviews();
          cancelBtn.classList.remove('hidden');
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    fileInput.addEventListener('change', async () => {
      if (fileInput.files?.length) {
        await handleFiles(fileInput.files);
        fileInput.value = '';
      }
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) {
        await handleFiles(e.dataTransfer.files);
      }
    });

    inputEl.addEventListener('paste', async (e) => {
      const items = [...(e.clipboardData?.items || [])];
      const files = items.filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
      if (files.length > 0) {
        e.preventDefault();
        await handleFiles(files);
      }
    });

    inputEl.addEventListener('focus', () => cancelBtn.classList.remove('hidden'));

    container.querySelector('#commentEmojiToggleBtn').addEventListener('click', () => {
      emojiBar.classList.toggle('hidden');
    });

    emojiBar.querySelectorAll('.emoji-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        inputEl.value += ` ${btn.dataset.emoji}`;
        inputEl.focus();
      });
    });

    container.querySelector('#commentUrlBtn').addEventListener('click', () => {
      const url = window.prompt('Paste an image or GIF URL (.gif, .png, .jpg, .webp):');
      if (!url) return;
      if (BANNED_VIDEO_EXT_RE.test(url.trim())) {
        showToast('Video URLs are not allowed in comments. Only images & GIFs are permitted.', 'error');
        return;
      }
      pendingAttachments.push({
        url: url.trim(),
        kind: url.toLowerCase().includes('.gif') ? 'gif' : 'image',
        name: 'linked-image'
      });
      renderPreviews();
      cancelBtn.classList.remove('hidden');
    });

    cancelBtn.addEventListener('click', () => {
      inputEl.value = '';
      pendingAttachments = [];
      replyToId = '';
      inputEl.placeholder = 'Add a comment... (Attach or paste .gif, .png, .jpg images — videos blocked)';
      renderPreviews();
      cancelBtn.classList.add('hidden');
    });

    submitBtn.addEventListener('click', async () => {
      const content = inputEl.value.trim();
      if (!content && pendingAttachments.length === 0) {
        showToast('Write a comment or attach an image/GIF first.', 'error');
        return;
      }
      submitBtn.disabled = true;
      try {
        const res = await API.post('/api/comments', {
          targetType,
          targetId,
          parentId: replyToId,
          content,
          attachments: pendingAttachments,
          channelId
        });
        inputEl.value = '';
        pendingAttachments = [];
        replyToId = '';
        inputEl.placeholder = 'Add a comment... (Attach or paste .gif, .png, .jpg images — videos blocked)';
        renderPreviews();
        cancelBtn.classList.add('hidden');
        showToast(res.heldForReview ? 'Comment submitted — held for creator review.' : 'Comment posted!', 'success');
        await loadComments();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });

    sortSelect.addEventListener('change', () => {
      sort = sortSelect.value;
      loadComments();
    });

    function renderCommentNode(c, isReply = false, canModerate = false) {
      const atts = (c.attachments || []).map((a) => `
        <img class="comment-att-img" src="${esc(a.url)}" alt="${esc(a.name || 'Comment image')}" loading="lazy" data-lightbox="${esc(a.url)}" />
      `).join('');

      return `
        <div class="comment-item" data-comment-id="${esc(c.id)}">
          ${avatarHtml(c.authorAvatar, c.authorName, 'channel-avatar-sm')}
          <div class="comment-content-col">
            ${c.pinned ? '<div class="pinned-tag">📌 Pinned by creator</div>' : ''}
            ${c.status === 'held' ? '<div class="pinned-tag" style="color:#f5c518;">⏳ Held for review</div>' : ''}
            <div class="comment-author-line">
              <span class="comment-author">${esc(c.authorName)}</span>
              ${c.authorBadge ? `<span class="comment-badge">${esc(c.authorBadge)}</span>` : ''}
              <span class="muted" style="font-size:12px;">${esc(c.publishedText || '')}</span>
              ${c.hearted ? '<span title="Hearted by creator">❤️</span>' : ''}
            </div>
            ${c.content ? `<div class="comment-text">${esc(c.content)}</div>` : ''}
            ${atts ? `<div class="comment-attachments">${atts}</div>` : ''}
            <div class="comment-actions">
              <button type="button" class="${c.userReaction === 'like' ? 'active' : ''}" data-action="like" data-id="${esc(c.id)}">👍 ${esc(c.likesText || c.likes || 0)}</button>
              <button type="button" class="${c.userReaction === 'dislike' ? 'active' : ''}" data-action="dislike" data-id="${esc(c.id)}">👎</button>
              ${!isReply ? `<button type="button" data-action="reply" data-id="${esc(c.id)}" data-author="${esc(c.authorName)}">Reply</button>` : ''}
              ${canModerate && c.status === 'held' ? `<button type="button" data-action="approve" data-id="${esc(c.id)}" style="color:#4ce369;">✓ Approve</button>` : ''}
              ${canModerate ? `
                <button type="button" data-action="heart" data-id="${esc(c.id)}">${c.hearted ? '💔 Unheart' : '❤️ Heart'}</button>
                ${!isReply ? `<button type="button" data-action="pin" data-id="${esc(c.id)}">${c.pinned ? 'Unpin' : '📌 Pin'}</button>` : ''}
              ` : ''}
              ${canModerate || (c.authorChannelId && c.authorChannelId === (window.YTApp.state?.settings?.active_channel_id || '')) ? `<button type="button" data-action="delete" data-id="${esc(c.id)}">🗑 Delete</button>` : ''}
            </div>
            ${c.replies?.length ? `
              <div class="comment-replies">
                ${c.replies.map((r) => renderCommentNode(r, true, canModerate)).join('')}
              </div>
            ` : ''}
          </div>
        </div>
      `;
    }

    async function loadComments() {
      try {
        const res = await API.get(`/api/comments/${encodeURIComponent(targetType)}/${encodeURIComponent(targetId)}?sort=${sort}&includeHeld=1`);
        const comments = res.comments || [];
        const count = Number(res.totalCount ?? comments.length);
        headingEl.textContent = `${count} Comment${count === 1 ? '' : 's'}`;
        if (comments.length === 0) {
          listEl.innerHTML = `<div class="muted" style="padding:12px 0;">No comments yet. Be the first to comment with text, images, or GIFs!</div>`;
          return;
        }
        listEl.innerHTML = comments.map((c) => renderCommentNode(c, false, Boolean(res.canModerate))).join('');

        listEl.querySelectorAll('[data-lightbox]').forEach((img) => {
          img.addEventListener('click', () => openLightbox(img.dataset.lightbox));
        });

        listEl.querySelectorAll('[data-action]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const action = btn.dataset.action;
            const id = btn.dataset.id;
            if (action === 'reply') {
              replyToId = id;
              inputEl.placeholder = `Replying to ${btn.dataset.author}... (Images & GIFs allowed)`;
              inputEl.focus();
              cancelBtn.classList.remove('hidden');
              return;
            }
            try {
              if (action === 'like' || action === 'dislike') {
                await API.post(`/api/comments/${encodeURIComponent(id)}/react`, { reaction: action });
              } else if (action === 'heart') {
                await API.post(`/api/comments/${encodeURIComponent(id)}/heart`, {});
              } else if (action === 'pin') {
                await API.post(`/api/comments/${encodeURIComponent(id)}/pin`, {});
              } else if (action === 'approve') {
                await API.post(`/api/comments/${encodeURIComponent(id)}/approve`, {});
                showToast('Comment approved!', 'success');
              } else if (action === 'delete') {
                await API.del(`/api/comments/${encodeURIComponent(id)}`);
              }
              await loadComments();
            } catch (err) {
              showToast(err.message, 'error');
            }
          });
        });
      } catch (err) {
        listEl.innerHTML = `<div class="muted">Failed to load comments: ${esc(err.message)}</div>`;
      }
    }

    await loadComments();
  }

  window.YTApp.renderCommentsWidget = renderCommentsWidget;
  window.YTApp.uploadCommentImages = uploadCommentImages;
  window.YTApp.validateCommentFiles = validateCommentFiles;
})();
