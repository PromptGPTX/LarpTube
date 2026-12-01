const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { db, safeParseJson } = require('../db');
const { UPLOADS_DIR } = require('../db');
const { timeAgo, mergeStudioSettings } = require('../serializers');
const { resolveViewerContext, canViewerOwnChannel, resolveUploadFile } = require('../viewer');
const { emitWebhook } = require('../notifier');
const {
  imageFileFilter,
  inspectImageMagicBytes,
  validateImageUrl,
  VIDEO_REJECT_MESSAGE
} = require('../uploadGuard');

const router = express.Router();
const COMMENT_UPLOAD_DIR = path.join(UPLOADS_DIR, 'comments');
fs.mkdirSync(COMMENT_UPLOAD_DIR, { recursive: true });

const commentImageUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, COMMENT_UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.png';
      cb(null, `cmt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
  }),
  fileFilter: imageFileFilter,
  limits: { fileSize: 15 * 1024 * 1024 }
});

function hasBlockedWord(text = '', blockedCsv = '') {
  const words = String(blockedCsv || '').split(',').map((w) => w.trim()).filter(Boolean);
  for (const w of words) {
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\w])${escaped}([^\\w]|$)`, 'i');
    if (re.test(text)) return w;
  }
  return '';
}

function handleList(csv = '') {
  return String(csv || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
}

function resolveTargetOwnerChannelId(targetType, targetId) {
  if (targetType === 'post') {
    return db.prepare('SELECT channel_id FROM community_posts WHERE id = ?').get(targetId)?.channel_id || '';
  }
  return db.prepare('SELECT channel_id FROM videos WHERE id = ?').get(targetId)?.channel_id || '';
}

function formatCommentRow(row, viewerReaction = '') {
  return {
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    parentId: row.parent_id || '',
    authorChannelId: row.author_channel_id || '',
    authorName: row.author_name,
    authorHandle: row.author_handle,
    authorAvatar: row.author_avatar,
    authorBadge: row.author_badge,
    content: row.content,
    attachments: safeParseJson(row.attachments_json, []),
    likes: Number(row.likes || 0),
    userReaction: viewerReaction || '',
    hearted: Boolean(row.hearted),
    pinned: Boolean(row.pinned),
    status: row.status || 'published',
    isLocal: true,
    publishedText: timeAgo(row.created_at),
    createdAt: row.created_at
  };
}

function unlinkCommentAttachments(row) {
  for (const att of safeParseJson(row?.attachments_json, [])) {
    const fp = resolveUploadFile(att?.url || '');
    if (fp && fs.existsSync(fp)) {
      try { fs.unlinkSync(fp); } catch { /* ignore */ }
    }
  }
}

router.post('/upload/comment-image', (req, res) => {
  commentImageUpload.array('files', 6)(req, res, (err) => {
    if (err) {
      return res.status(err.status || 400).json({ error: err.message || VIDEO_REJECT_MESSAGE });
    }
    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'Please select an image or GIF file (.gif, .png, .jpg, .webp, etc.).' });
    }

    const uploaded = [];
    for (const file of files) {
      const check = inspectImageMagicBytes(file.path);
      if (!check.ok) {
        for (const f of files) {
          if (fs.existsSync(f.path)) fs.unlinkSync(f.path);
        }
        return res.status(400).json({ error: check.reason });
      }
      uploaded.push({
        url: `/uploads/comments/${file.filename}`,
        name: file.originalname,
        kind: check.kind,
        mime: file.mimetype
      });
    }
    res.json({ attachments: uploaded });
  });
});

router.get('/comments/:targetType/:targetId', (req, res) => {
  const { targetType, targetId } = req.params;
  const sort = req.query.sort === 'newest' ? 'newest' : 'top';
  const includeHeld = req.query.includeHeld === '1';
  const viewer = resolveViewerContext(req);
  const ownerChId = resolveTargetOwnerChannelId(targetType, targetId);
  const ownerCh = ownerChId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(ownerChId) : null;
  const canModerate = Boolean(ownerCh && canViewerOwnChannel(viewer, ownerCh));

  const statusClause = includeHeld && canModerate ? '' : `AND COALESCE(status, 'published') = 'published'`;
  const rows = db.prepare(`
    SELECT * FROM comments
    WHERE target_type = ? AND target_id = ? ${statusClause}
    ORDER BY pinned DESC, ${sort === 'newest' ? 'created_at DESC' : 'likes DESC, created_at DESC'}
  `).all(targetType, targetId);

  const rxRows = db.prepare('SELECT comment_id, reaction FROM comment_reactions WHERE viewer_id = ?').all(viewer.viewerIdForActions);
  const rxMap = new Map(rxRows.map((r) => [r.comment_id, r.reaction]));

  const all = rows.map((r) => formatCommentRow(r, rxMap.get(r.id) || ''));
  const topLevel = all.filter((c) => !c.parentId);
  const byParent = new Map();
  for (const c of all) {
    if (c.parentId) {
      if (!byParent.has(c.parentId)) byParent.set(c.parentId, []);
      byParent.get(c.parentId).push(c);
    }
  }
  for (const c of topLevel) {
    c.replies = byParent.get(c.id) || [];
  }

  res.json({ comments: topLevel, totalCount: all.length, canModerate });
});

router.post('/comments', (req, res) => {
  const { targetType = 'video', targetId, parentId = '', content = '', attachments = [], channelId = '' } = req.body || {};
  if (!targetId) return res.status(400).json({ error: 'targetId is required' });

  const cleanContent = String(content || '').trim();
  const rawAttachments = Array.isArray(attachments) ? attachments : [];
  const cleanAttachments = [];

  for (const item of rawAttachments) {
    const rawUrl = typeof item === 'string' ? item : item?.url;
    const check = validateImageUrl(rawUrl);
    if (!check.ok) return res.status(400).json({ error: check.reason });
    const kind = (typeof item === 'object' && item?.kind) || (check.url.toLowerCase().includes('.gif') ? 'gif' : 'image');
    cleanAttachments.push({ url: check.url, kind, name: (typeof item === 'object' && item?.name) || 'image' });
  }

  if (!cleanContent && cleanAttachments.length === 0) {
    return res.status(400).json({ error: 'Comment text or an image/GIF attachment is required.' });
  }

  const viewer = resolveViewerContext(req);
  const activeChannel = viewer.activeChannelId
    ? db.prepare('SELECT * FROM channels WHERE id = ?').get(viewer.activeChannelId)
    : null;
  const viewerActorId = activeChannel?.id || viewer.viewerIdForActions;

  let ownerChannelId = channelId;
  let videoRow = null;
  if (targetType !== 'post') {
    videoRow = db.prepare('SELECT * FROM videos WHERE id = ?').get(targetId);
    if (videoRow) {
      ownerChannelId = videoRow.channel_id;
      if (videoRow.made_for_kids) {
        return res.status(403).json({ error: 'Comments are turned off for Made for Kids videos.' });
      }
      if (videoRow.comments_mode === 'off' || videoRow.comments_mode === 'pause') {
        return res.status(403).json({ error: 'Comments are disabled on this video by the creator.' });
      }
      if (videoRow.comments_who === 'members' && viewerActorId !== videoRow.channel_id) {
        const mem = db.prepare('SELECT 1 FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewer.viewerIdForActions, vRowOrId(videoRow.channel_id));
        if (!mem) return res.status(403).json({ error: 'Only VIP channel members can comment on this video.' });
      }
    }
  } else {
    ownerChannelId = resolveTargetOwnerChannelId('post', targetId) || channelId;
  }

  let initialStatus = 'published';
  let isMod = false;
  if (ownerChannelId) {
    const ownerCh = db.prepare('SELECT studio_settings_json FROM channels WHERE id = ?').get(ownerChannelId);
    if (ownerCh) {
      const studioCfg = mergeStudioSettings(ownerCh.studio_settings_json);
      const cm = studioCfg.communityModeration || {};
      const handleLower = String(activeChannel?.handle || '').toLowerCase();
      const hidden = handleList(cm.hiddenUsers);
      const approved = handleList(cm.approvedUsers);
      const mods = handleList(cm.moderators);
      if (handleLower && hidden.includes(handleLower)) {
        return res.status(403).json({ error: 'This account is hidden by the channel owner from commenting.' });
      }
      isMod = Boolean(handleLower && mods.includes(handleLower));
      const isApproved = Boolean(handleLower && approved.includes(handleLower)) || viewerActorId === ownerChannelId || isMod;

      const tripped = hasBlockedWord(cleanContent, cm.blockedWords);
      if (tripped && !isApproved) {
        return res.status(400).json({ error: 'Your comment contains a word blocked by the creator\'s Studio moderation settings.' });
      }

      const modMode = videoRow?.comments_moderation || studioCfg.uploadDefaults?.commentsModeration || 'basic';
      if (!isApproved && modMode === 'hold_all') {
        initialStatus = 'held';
      } else if (!isApproved && modMode === 'hold_links' && /https?:\/\/|www\./i.test(cleanContent)) {
        initialStatus = 'held';
      }
    }
  }

  const membership = ownerChannelId
    ? db.prepare('SELECT * FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewer.viewerIdForActions, ownerChannelId)
    : null;
  const authorBadge = isMod
    ? 'Moderator'
    : (membership ? `${membership.badge_label} (${membership.tier_name})` : '');

  const id = `cmt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  db.prepare(`
    INSERT INTO comments (
      id, target_type, target_id, parent_id, author_channel_id, author_name, author_handle,
      author_avatar, author_badge, content, attachments_json, likes, user_reaction, hearted, pinned, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 0, ?, ?)
  `).run(
    id,
    String(targetType),
    String(targetId),
    String(parentId || ''),
    activeChannel?.id || viewer.viewerIdForActions,
    activeChannel?.name || 'LarpTube Viewer',
    activeChannel?.handle || '@viewer',
    activeChannel?.avatar || '',
    authorBadge,
    cleanContent,
    JSON.stringify(cleanAttachments),
    initialStatus,
    Date.now()
  );

  const created = db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
  const formatted = formatCommentRow(created, '');
  formatted.replies = [];
  emitWebhook('comment.created', { commentId: id, targetType, targetId, status: initialStatus }).catch(() => {});
  res.status(201).json({ comment: formatted, heldForReview: initialStatus === 'held' });
});

function vRowOrId(id) { return id; }

router.post('/comments/:id/react', (req, res) => {
  const { reaction } = req.body || {};
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const viewer = resolveViewerContext(req);
  const existing = db.prepare('SELECT reaction FROM comment_reactions WHERE viewer_id = ? AND comment_id = ?')
    .get(viewer.viewerIdForActions, req.params.id);

  let likes = Number(row.likes || 0);
  let nextReaction = '';
  if (reaction === 'like') {
    if (existing?.reaction === 'like') {
      likes = Math.max(0, likes - 1);
      nextReaction = '';
    } else {
      likes += 1;
      nextReaction = 'like';
    }
  } else if (reaction === 'dislike') {
    if (existing?.reaction === 'like') likes = Math.max(0, likes - 1);
    nextReaction = existing?.reaction === 'dislike' ? '' : 'dislike';
  }

  if (nextReaction) {
    db.prepare(`
      INSERT INTO comment_reactions (viewer_id, comment_id, reaction, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(viewer_id, comment_id) DO UPDATE SET reaction = excluded.reaction, updated_at = excluded.updated_at
    `).run(viewer.viewerIdForActions, req.params.id, nextReaction, Date.now());
  } else {
    db.prepare('DELETE FROM comment_reactions WHERE viewer_id = ? AND comment_id = ?').run(viewer.viewerIdForActions, req.params.id);
  }
  db.prepare('UPDATE comments SET likes = ? WHERE id = ?').run(likes, req.params.id);
  res.json({ id: req.params.id, likes, userReaction: nextReaction });
});

function canModerateTargetComment(req, row) {
  const viewer = resolveViewerContext(req);
  const ownerChId = resolveTargetOwnerChannelId(row.target_type, row.target_id);
  if (!ownerChId) return { ok: false, status: 403, error: 'Owner verification required.' };
  const ownerCh = db.prepare('SELECT * FROM channels WHERE id = ?').get(ownerChId);
  if (ownerCh && canViewerOwnChannel(viewer, ownerCh)) return { ok: true, viewer };
  if (ownerCh && viewer.activeChannelId) {
    const curCh = db.prepare('SELECT handle FROM channels WHERE id = ?').get(viewer.activeChannelId);
    const mods = handleList(mergeStudioSettings(ownerCh.studio_settings_json).communityModeration?.moderators);
    if (curCh && mods.includes(curCh.handle.toLowerCase())) return { ok: true, viewer };
  }
  return { ok: false, status: 403, error: 'Only the channel owner or moderator can perform this action.' };
}

router.post('/comments/:id/heart', (req, res) => {
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const perm = canModerateTargetComment(req, row);
  if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
  const next = row.hearted ? 0 : 1;
  db.prepare('UPDATE comments SET hearted = ? WHERE id = ?').run(next, req.params.id);
  res.json({ id: req.params.id, hearted: Boolean(next) });
});

router.post('/comments/:id/pin', (req, res) => {
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const perm = canModerateTargetComment(req, row);
  if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
  const next = row.pinned ? 0 : 1;
  if (next) {
    db.prepare('UPDATE comments SET pinned = 0 WHERE target_type = ? AND target_id = ?').run(row.target_type, row.target_id);
  }
  db.prepare('UPDATE comments SET pinned = ? WHERE id = ?').run(next, req.params.id);
  res.json({ id: req.params.id, pinned: Boolean(next) });
});

router.post('/comments/:id/approve', (req, res) => {
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const perm = canModerateTargetComment(req, row);
  if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
  db.prepare("UPDATE comments SET status = 'published' WHERE id = ?").run(req.params.id);
  res.json({ id: req.params.id, status: 'published' });
});

router.delete('/comments/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const viewer = resolveViewerContext(req);
  const isAuthor = Boolean(
    (row.author_channel_id && (row.author_channel_id === viewer.activeChannelId || row.author_channel_id === viewer.viewerIdForActions))
  );
  const perm = canModerateTargetComment(req, row);
  if (!isAuthor && !perm.ok) {
    return res.status(403).json({ error: 'Only the comment author, channel owner, or moderator can delete this comment.' });
  }

  const children = db.prepare('SELECT * FROM comments WHERE id = ? OR parent_id = ?').all(req.params.id, req.params.id);
  for (const child of children) unlinkCommentAttachments(child);

  db.prepare('DELETE FROM comments WHERE id = ? OR parent_id = ?').run(req.params.id, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
module.exports.hasBlockedWord = hasBlockedWord;
module.exports.handleList = handleList;
