const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { db, UPLOADS_DIR, safeParseJson } = require('../db');
const { formatVideo } = require('../serializers');
const { resolveViewerContext, assertChannelOwner, resolveUploadFile } = require('../viewer');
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

function formatPost(row, viewer) {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(row.channel_id);
  const viewerId = viewer.viewerIdForActions;
  const vote = db.prepare('SELECT option_index FROM poll_votes WHERE viewer_id = ? AND post_id = ?').get(viewerId, row.id);
  const rx = db.prepare('SELECT reaction FROM post_reactions WHERE viewer_id = ? AND post_id = ?').get(viewerId, row.id);
  const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE target_type = 'post' AND target_id = ? AND COALESCE(status, 'published') = 'published'").get(row.id);
  const attRow = row.attached_video_id ? db.prepare('SELECT * FROM videos WHERE id = ?').get(row.attached_video_id) : null;

  return {
    id: row.id,
    channelId: row.channel_id,
    channelName: ch?.name || 'Channel',
    channelAvatar: ch?.avatar || '',
    isOwner: Boolean(ch && viewer.activeChannelId === ch.id),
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
    userLiked: rx?.reaction === 'like',
    dislikes: Number(row.dislikes || 0),
    userDisliked: rx?.reaction === 'dislike',
    userVote: vote ? vote.option_index : null,
    commentCountText: String(countRow?.cnt || 0),
    publishedText: new Date(row.created_at).toLocaleString(),
    createdAt: row.created_at
  };
}

function unlinkPostImages(row) {
  for (const url of safeParseJson(row?.images_json, [])) {
    const fp = resolveUploadFile(url);
    if (fp && fs.existsSync(fp)) try { fs.unlinkSync(fp); } catch { /* ignore */ }
  }
  for (const opt of safeParseJson(row?.poll_options_json, [])) {
    const fp = resolveUploadFile(opt?.image || '');
    if (fp && fs.existsSync(fp)) try { fs.unlinkSync(fp); } catch { /* ignore */ }
  }
}

router.get('/posts', (req, res) => {
  publishDueScheduledPosts();
  const viewer = resolveViewerContext(req);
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
  res.json({ posts: rows.map((r) => formatPost(r, viewer)) });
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
  const viewer = resolveViewerContext(req);
  const channelId = String(req.body.channelId || viewer.activeChannelId || '');
  const ownerCheck = assertChannelOwner(req, channelId);
  if (!ownerCheck.ok) {
    return res.status(ownerCheck.status).json({ error: ownerCheck.error });
  }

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
    for (const opt of rawOpts) {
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

  let quizCorrectIndex = -1;
  if (postType === 'quiz') {
    const rawIdx = Number(req.body.quizCorrectIndex ?? 0);
    if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= pollOptions.length) {
      return res.status(400).json({ error: `quizCorrectIndex must be between 0 and ${pollOptions.length - 1}` });
    }
    quizCorrectIndex = rawIdx;
  }

  const attachedVideoId = String(req.body.attachedVideoId || '').trim();
  if (postType === 'image' && validImages.length === 0 && !content) {
    return res.status(400).json({ error: 'Attach an image/GIF or enter text for an image post.' });
  }
  if (postType === 'video' && !attachedVideoId) {
    return res.status(400).json({ error: 'Select a video for a video post.' });
  }
  if (postType === 'text' && !content && validImages.length === 0) {
    return res.status(400).json({ error: 'Post content cannot be empty.' });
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
    quizCorrectIndex,
    String(req.body.quizExplanation || ''),
    attachedVideoId,
    req.body.membersOnly ? 1 : 0,
    status,
    scheduledAt,
    Date.now()
  );

  const created = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(id);
  res.status(201).json({ post: formatPost(created, viewer) });
});

router.put('/posts/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Post not found' });
  const ownerCheck = assertChannelOwner(req, row.channel_id);
  if (!ownerCheck.ok) {
    return res.status(ownerCheck.status).json({ error: ownerCheck.error });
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
  res.json({ post: formatPost(updated, ownerCheck.viewer) });
});

function togglePostReaction(req, res, targetReaction) {
  const postId = req.params.id;
  const row = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(postId);
  if (!row) return res.status(404).json({ error: 'Post not found' });

  const viewer = resolveViewerContext(req);
  const prev = db.prepare('SELECT reaction FROM post_reactions WHERE viewer_id = ? AND post_id = ?')
    .get(viewer.viewerIdForActions, postId)?.reaction || '';

  let likes = Number(row.likes || 0);
  let dislikes = Number(row.dislikes || 0);
  let nextReaction = prev === targetReaction ? '' : targetReaction;

  if (prev === 'like') likes = Math.max(0, likes - 1);
  if (prev === 'dislike') dislikes = Math.max(0, dislikes - 1);
  if (nextReaction === 'like') likes += 1;
  if (nextReaction === 'dislike') dislikes += 1;

  if (nextReaction) {
    db.prepare(`
      INSERT INTO post_reactions (viewer_id, post_id, reaction, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(viewer_id, post_id) DO UPDATE SET reaction = excluded.reaction, updated_at = excluded.updated_at
    `).run(viewer.viewerIdForActions, postId, nextReaction, Date.now());
  } else {
    db.prepare('DELETE FROM post_reactions WHERE viewer_id = ? AND post_id = ?').run(viewer.viewerIdForActions, postId);
  }

  db.prepare('UPDATE community_posts SET likes = ?, dislikes = ? WHERE id = ?').run(likes, dislikes, postId);
  res.json({
    postId,
    likes,
    dislikes,
    userLiked: nextReaction === 'like',
    userDisliked: nextReaction === 'dislike'
  });
}

router.post('/posts/:id/like', (req, res) => togglePostReaction(req, res, 'like'));
router.post('/posts/:id/dislike', (req, res) => togglePostReaction(req, res, 'dislike'));

router.post('/posts/:id/vote', (req, res) => {
  const viewer = resolveViewerContext(req);
  const postId = req.params.id;
  const optionIndex = Number(req.body.optionIndex);
  const localPost = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(postId);
  if (!localPost) return res.status(404).json({ error: 'Post not found' });

  const opts = safeParseJson(localPost.poll_options_json, []);
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= opts.length) {
    return res.status(400).json({ error: 'Invalid option index' });
  }

  const prev = db.prepare('SELECT option_index FROM poll_votes WHERE viewer_id = ? AND post_id = ?').get(viewer.viewerIdForActions, postId);
  db.prepare(`
    INSERT INTO poll_votes (viewer_id, post_id, option_index, voted_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(viewer_id, post_id) DO UPDATE SET option_index = excluded.option_index, voted_at = excluded.voted_at
  `).run(viewer.viewerIdForActions, postId, optionIndex, Date.now());

  if (prev && opts[prev.option_index]) {
    opts[prev.option_index].votes = Math.max(0, (opts[prev.option_index].votes || 0) - 1);
  }
  if (opts[optionIndex]) {
    opts[optionIndex].votes = (opts[optionIndex].votes || 0) + 1;
  }
  db.prepare('UPDATE community_posts SET poll_options_json = ? WHERE id = ?').run(JSON.stringify(opts), postId);
  res.json({ postId, optionIndex, pollOptions: opts });
});

router.delete('/posts/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Post not found' });
  const ownerCheck = assertChannelOwner(req, row.channel_id);
  if (!ownerCheck.ok) {
    return res.status(ownerCheck.status).json({ error: ownerCheck.error });
  }
  unlinkPostImages(row);
  db.prepare('DELETE FROM community_posts WHERE id = ?').run(req.params.id);
  db.prepare("DELETE FROM comments WHERE target_type = 'post' AND target_id = ?").run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
