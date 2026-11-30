const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { db, UPLOADS_DIR, getSettings, safeParseJson } = require('../db');
const { formatVideo } = require('../serializers');
const { imageFileFilter, inspectImageMagicBytes, validateImageUrl, VIDEO_REJECT_MESSAGE } = require('../uploadGuard');

const router = express.Router();
const POST_UPLOAD_DIR = path.join(UPLOADS_DIR, 'posts');
fs.mkdirSync(POST_UPLOAD_DIR, { recursive: true });

const postImageUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, POST_UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.png';
      cb(null, `post_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
  }),
  fileFilter: imageFileFilter,
  limits: { fileSize: 15 * 1024 * 1024 }
});

function publishDueScheduledPosts() {
  const now = Date.now();
  const scheduled = db.prepare("SELECT id, scheduled_at FROM community_posts WHERE status = 'scheduled' AND scheduled_at != ''").all();
  for (const row of scheduled) {
    const ts = Date.parse(row.scheduled_at);
    if (Number.isFinite(ts) && ts <= now) {
      db.prepare("UPDATE community_posts SET status = 'published' WHERE id = ?").run(row.id);
    }
  }
}

function formatPost(row) {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(row.channel_id);
  const vote = db.prepare('SELECT option_index FROM poll_votes WHERE post_id = ?').get(row.id);
  const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE target_type = 'post' AND target_id = ?").get(row.id);
  const attRow = row.attached_video_id ? db.prepare('SELECT * FROM videos WHERE id = ?').get(row.attached_video_id) : null;

  return {
    id: row.id,
    channelId: row.channel_id,
    channelName: ch?.name || 'Channel',
    channelAvatar: ch?.avatar || '',
    postType: row.post_type,
    content: row.content,
    images: safeParseJson(row.images_json, []),
    pollOptions: safeParseJson(row.poll_options_json, []),
    quizCorrectIndex: row.quiz_correct_index,
    quizExplanation: row.quiz_explanation,
    attachedVideo: attRow ? formatVideo(attRow, ch) : null,
    membersOnly: Boolean(row.members_only),
    status: row.status || 'published',
    scheduledAt: row.scheduled_at || '',
    likes: Number(row.likes || 0),
    userLiked: Boolean(row.user_liked),
    dislikes: Number(row.dislikes || 0),
    userDisliked: Boolean(row.user_disliked),
    userVote: vote ? vote.option_index : null,
    commentCountText: String(countRow?.cnt || 0),
    publishedText: new Date(row.created_at).toLocaleString(),
    createdAt: row.created_at
  };
}

router.get('/posts', (req, res) => {
  publishDueScheduledPosts();
  const channelId = req.query.channelId;
  const status = req.query.status ? String(req.query.status) : '';
  const where = [];
  const params = [];
  if (channelId) {
    where.push('channel_id = ?');
    params.push(String(channelId));
  }
  if (status && ['published', 'scheduled', 'archived'].includes(status)) {
    where.push("COALESCE(status, 'published') = ?");
    params.push(status);
  } else if (!channelId) {
    where.push("COALESCE(status, 'published') = 'published'");
  }
  const sql = `SELECT * FROM community_posts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 80`;
  const rows = db.prepare(sql).all(...params);
  res.json({ posts: rows.map(formatPost) });
});

router.post('/posts/upload-image', (req, res) => {
  postImageUpload.single('file')(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ error: err.message || VIDEO_REJECT_MESSAGE });
    if (!req.file) return res.status(400).json({ error: 'No image/GIF file uploaded' });
    const check = inspectImageMagicBytes(req.file.path);
    if (!check.ok) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: check.reason });
    }
    res.json({ url: `/uploads/posts/${req.file.filename}`, kind: check.kind });
  });
});

router.post('/posts', (req, res) => {
  const settings = getSettings();
  const channelId = String(req.body.channelId || settings.active_channel_id || '');
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
  if (!ch) return res.status(400).json({ error: 'Create or select a channel before creating a Community post.' });

  const postType = ['text', 'image', 'poll', 'quiz', 'video'].includes(req.body.postType) ? req.body.postType : 'text';
  const content = String(req.body.content || '').trim();

  const rawImages = Array.isArray(req.body.images) ? req.body.images : [];
  const validImages = [];
  for (const img of rawImages) {
    const check = validateImageUrl(img);
    if (!check.ok) return res.status(400).json({ error: check.reason });
    validImages.push(check.url);
  }

  let pollOptions = [];
  if (postType === 'poll' || postType === 'quiz') {
    const rawOpts = Array.isArray(req.body.pollOptions) ? req.body.pollOptions : [];
    for (let idx = 0; idx < rawOpts.length; idx++) {
      const opt = rawOpts[idx];
      const text = typeof opt === 'string' ? opt.trim() : String(opt?.text || '').trim();
      if (!text) continue;
      let optImage = '';
      if (opt && typeof opt === 'object' && opt.image) {
        const chk = validateImageUrl(opt.image);
        if (!chk.ok) return res.status(400).json({ error: chk.reason });
        optImage = chk.url;
      }
      pollOptions.push({ index: pollOptions.length, text, image: optImage, votes: 0 });
    }
    if (pollOptions.length < 2) {
      return res.status(400).json({ error: 'Polls and quizzes require at least 2 options.' });
    }
  }

  const status = ['published', 'scheduled', 'archived'].includes(req.body.status) ? req.body.status : 'published';
  const scheduledAt = status === 'scheduled' ? String(req.body.scheduledAt || '') : '';
  const id = `post_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(`
    INSERT INTO community_posts (
      id, channel_id, post_type, content, images_json,
      poll_options_json, quiz_correct_index, quiz_explanation, attached_video_id,
      members_only, status, scheduled_at, likes, user_liked, dislikes, user_disliked, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)
  `).run(
    id,
    channelId,
    postType,
    content,
    JSON.stringify(validImages),
    JSON.stringify(pollOptions),
    postType === 'quiz' ? Number(req.body.quizCorrectIndex ?? 0) : -1,
    String(req.body.quizExplanation || ''),
    String(req.body.attachedVideoId || ''),
    req.body.membersOnly ? 1 : 0,
    status,
    scheduledAt,
    Date.now()
  );

  const created = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(id);
  res.status(201).json({ post: formatPost(created) });
});

router.put('/posts/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Post not found' });
  const activeId = getSettings().active_channel_id;
  if (row.channel_id && activeId && row.channel_id !== activeId) {
    return res.status(403).json({ error: 'Only the channel owner can edit this post.' });
  }
  const b = req.body || {};
  const nextStatus = b.status && ['published', 'scheduled', 'archived'].includes(b.status) ? b.status : (row.status || 'published');
  db.prepare(`
    UPDATE community_posts SET
      content = ?, members_only = ?, status = ?, scheduled_at = ?
    WHERE id = ?
  `).run(
    b.content !== undefined ? String(b.content) : row.content,
    b.membersOnly !== undefined ? (b.membersOnly ? 1 : 0) : row.members_only,
    nextStatus,
    b.scheduledAt !== undefined ? String(b.scheduledAt) : (row.scheduled_at || ''),
    req.params.id
  );
  const updated = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(req.params.id);
  res.json({ post: formatPost(updated) });
});

router.post('/posts/:id/dislike', (req, res) => {
  const postId = req.params.id;
  const row = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(postId);
  if (!row) return res.status(404).json({ error: 'Post not found' });
  const nextDisliked = row.user_disliked ? 0 : 1;
  const nextDislikes = Math.max(0, (row.dislikes || 0) + (nextDisliked ? 1 : -1));
  db.prepare('UPDATE community_posts SET user_disliked = ?, dislikes = ? WHERE id = ?').run(nextDisliked, nextDislikes, postId);
  res.json({ postId, userDisliked: Boolean(nextDisliked), dislikes: nextDislikes });
});

router.post('/posts/:id/vote', (req, res) => {
  const postId = req.params.id;
  const optionIndex = Number(req.body.optionIndex);
  if (!Number.isInteger(optionIndex) || optionIndex < 0) {
    return res.status(400).json({ error: 'Invalid option index' });
  }

  const localPost = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(postId);
  if (!localPost) return res.status(404).json({ error: 'Post not found' });

  const prev = db.prepare('SELECT option_index FROM poll_votes WHERE post_id = ?').get(postId);
  db.prepare(`
    INSERT INTO poll_votes (post_id, option_index, voted_at)
    VALUES (?, ?, ?)
    ON CONFLICT(post_id) DO UPDATE SET option_index = excluded.option_index, voted_at = excluded.voted_at
  `).run(postId, optionIndex, Date.now());

  const opts = safeParseJson(localPost.poll_options_json, []);
  if (prev && opts[prev.option_index]) {
    opts[prev.option_index].votes = Math.max(0, (opts[prev.option_index].votes || 0) - 1);
  }
  if (opts[optionIndex]) {
    opts[optionIndex].votes = (opts[optionIndex].votes || 0) + 1;
  }
  db.prepare('UPDATE community_posts SET poll_options_json = ? WHERE id = ?').run(JSON.stringify(opts), postId);
  res.json({ postId, optionIndex, pollOptions: opts });
});

router.post('/posts/:id/like', (req, res) => {
  const postId = req.params.id;
  const row = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(postId);
  if (!row) return res.status(404).json({ error: 'Post not found' });
  const nextLiked = row.user_liked ? 0 : 1;
  const nextLikes = Math.max(0, (row.likes || 0) + (nextLiked ? 1 : -1));
  db.prepare('UPDATE community_posts SET user_liked = ?, likes = ? WHERE id = ?').run(nextLiked, nextLikes, postId);
  res.json({ postId, userLiked: Boolean(nextLiked), likes: nextLikes });
});

router.delete('/posts/:id', (req, res) => {
  db.prepare('DELETE FROM community_posts WHERE id = ?').run(req.params.id);
  db.prepare("DELETE FROM comments WHERE target_type = 'post' AND target_id = ?").run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
