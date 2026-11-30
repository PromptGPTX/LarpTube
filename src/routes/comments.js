const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { db, UPLOADS_DIR, getSettings, safeParseJson } = require('../db');
const { timeAgo, mergeStudioSettings } = require('../serializers');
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

function formatCommentRow(row) {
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
    userReaction: row.user_reaction || '',
    hearted: Boolean(row.hearted),
    pinned: Boolean(row.pinned),
    publishedText: timeAgo(row.created_at),
    createdAt: row.created_at
  };
}

// Strict image/GIF upload endpoint for comments — REJECTS ALL video files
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

  const rows = db.prepare(`
    SELECT * FROM comments
    WHERE target_type = ? AND target_id = ?
    ORDER BY pinned DESC, ${sort === 'newest' ? 'created_at DESC' : 'likes DESC, created_at DESC'}
  `).all(targetType, targetId);

  const all = rows.map(formatCommentRow);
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

  res.json({ comments: topLevel, totalCount: all.length });
});

router.post('/comments', (req, res) => {
  const { targetType = 'video', targetId, parentId = '', content = '', attachments = [], channelId = '' } = req.body;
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

  const settings = getSettings();
  const activeChannel = settings.active_channel_id
    ? db.prepare('SELECT * FROM channels WHERE id = ?').get(settings.active_channel_id)
    : null;
  const viewerId = activeChannel?.id || 'DEFAULT_VIEWER';

  // Enforce video-level comment settings & Studio community blocked words
  let ownerChannelId = channelId;
  if (targetType !== 'post') {
    const vRow = db.prepare('SELECT * FROM videos WHERE id = ?').get(targetId);
    if (vRow) {
      ownerChannelId = vRow.channel_id;
      if (vRow.made_for_kids) {
        return res.status(403).json({ error: 'Comments are turned off for Made for Kids videos.' });
      }
      if (vRow.comments_mode === 'off' || vRow.comments_mode === 'pause') {
        return res.status(403).json({ error: 'Comments are disabled on this video by the creator.' });
      }
      if (vRow.comments_who === 'members' && viewerId !== vRow.channel_id) {
        const mem = db.prepare('SELECT 1 FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewerId, vRow.channel_id);
        if (!mem) return res.status(403).json({ error: 'Only VIP channel members can comment on this video.' });
      }
    }
  }

  if (ownerChannelId) {
    const ownerCh = db.prepare('SELECT studio_settings_json FROM channels WHERE id = ?').get(ownerChannelId);
    if (ownerCh) {
      const studioCfg = mergeStudioSettings(ownerCh.studio_settings_json);
      const blocked = String(studioCfg.communityModeration?.blockedWords || '')
        .split(',')
        .map((w) => w.trim().toLowerCase())
        .filter(Boolean);
      const lowerText = cleanContent.toLowerCase();
      if (blocked.some((w) => lowerText.includes(w))) {
        return res.status(400).json({ error: 'Your comment contains a word blocked by the creator\'s Studio moderation settings.' });
      }
    }
  }

  const membership = ownerChannelId
    ? db.prepare('SELECT * FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewerId, ownerChannelId)
    : null;
  const authorBadge = membership ? `${membership.badge_label} (${membership.tier_name})` : '';

  const id = `cmt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  db.prepare(`
    INSERT INTO comments (
      id, target_type, target_id, parent_id, author_channel_id, author_name, author_handle,
      author_avatar, author_badge, content, attachments_json, likes, user_reaction, hearted, pinned, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 0, ?)
  `).run(
    id,
    String(targetType),
    String(targetId),
    String(parentId || ''),
    activeChannel?.id || '',
    activeChannel?.name || 'LarpTube Viewer',
    activeChannel?.handle || '@viewer',
    activeChannel?.avatar || '',
    authorBadge,
    cleanContent,
    JSON.stringify(cleanAttachments),
    Date.now()
  );

  const created = db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
  const formatted = formatCommentRow(created);
  formatted.replies = [];
  res.status(201).json({ comment: formatted });
});

router.post('/comments/:id/react', (req, res) => {
  const { reaction } = req.body;
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });

  let likes = Number(row.likes || 0);
  let nextReaction = '';
  if (reaction === 'like') {
    if (row.user_reaction === 'like') {
      likes = Math.max(0, likes - 1);
      nextReaction = '';
    } else {
      likes += 1;
      nextReaction = 'like';
    }
  } else if (reaction === 'dislike') {
    if (row.user_reaction === 'like') likes = Math.max(0, likes - 1);
    nextReaction = row.user_reaction === 'dislike' ? '' : 'dislike';
  }
  db.prepare('UPDATE comments SET likes = ?, user_reaction = ? WHERE id = ?').run(likes, nextReaction, req.params.id);
  res.json({ id: req.params.id, likes, userReaction: nextReaction });
});

router.post('/comments/:id/heart', (req, res) => {
  const row = db.prepare('SELECT hearted FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const next = row.hearted ? 0 : 1;
  db.prepare('UPDATE comments SET hearted = ? WHERE id = ?').run(next, req.params.id);
  res.json({ id: req.params.id, hearted: Boolean(next) });
});

router.post('/comments/:id/pin', (req, res) => {
  const row = db.prepare('SELECT pinned, target_type, target_id FROM comments WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Comment not found' });
  const next = row.pinned ? 0 : 1;
  if (next) {
    db.prepare('UPDATE comments SET pinned = 0 WHERE target_type = ? AND target_id = ?').run(row.target_type, row.target_id);
  }
  db.prepare('UPDATE comments SET pinned = ? WHERE id = ?').run(next, req.params.id);
  res.json({ id: req.params.id, pinned: Boolean(next) });
});

router.delete('/comments/:id', (req, res) => {
  db.prepare('DELETE FROM comments WHERE id = ? OR parent_id = ?').run(req.params.id, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
