const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const { db, UPLOADS_DIR, DEFAULT_STUDIO_SETTINGS, getSettings, updateSettings, safeParseJson } = require('../db');
const { formatChannel, formatVideo, formatCompactCount, mergeStudioSettings } = require('../serializers');
const { imageFileFilter, inspectImageMagicBytes, VIDEO_REJECT_MESSAGE } = require('../uploadGuard');
const {
  formatSecondsToDuration,
  inspectMediaTechnicalChecks,
  extractThumbnailFromVideo,
  extractMultipleThumbnails,
  srtToVtt,
  computeFileSha256
} = require('../mediaTools');

const router = express.Router();

const CHANNEL_UPLOAD_DIR = path.join(UPLOADS_DIR, 'channels');
const VIDEO_UPLOAD_DIR = path.join(UPLOADS_DIR, 'videos');
const SUBTITLE_UPLOAD_DIR = path.join(UPLOADS_DIR, 'subtitles');
fs.mkdirSync(CHANNEL_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(SUBTITLE_UPLOAD_DIR, { recursive: true });

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, CHANNEL_UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.png';
      cb(null, `ch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
  }),
  fileFilter: imageFileFilter,
  limits: { fileSize: 15 * 1024 * 1024 }
});

const studioVideoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, file, cb) => {
      if (file.fieldname === 'thumbnail') return cb(null, CHANNEL_UPLOAD_DIR);
      cb(null, VIDEO_UPLOAD_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
      cb(null, `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
  }),
  limits: { fileSize: 300 * 1024 * 1024 }
});

const subtitleUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, SUBTITLE_UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || '.vtt';
      cb(null, `sub_raw_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
  }),
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.vtt', '.srt', '.txt'].includes(ext) || (file.mimetype || '').startsWith('text/')) {
      return cb(null, true);
    }
    cb(new Error('Only .vtt or .srt subtitle files are supported'));
  },
  limits: { fileSize: 5 * 1024 * 1024 }
});

function defaultTiers(channelName) {
  return [
    {
      id: 'tier_member',
      name: `${channelName} Member`,
      badge: 'Member',
      color: '#2ba640',
      perks: [
        'Loyalty badge next to your name in comments',
        'Custom channel emojis unlocked',
        'Members-only community posts & polls'
      ]
    },
    {
      id: 'tier_vip',
      name: 'VIP Insider',
      badge: 'VIP',
      color: '#f5c518',
      perks: [
        'All Member perks with Gold VIP badge',
        'Early access & members-only videos/Shorts',
        'Priority badge highlights in comments'
      ]
    }
  ];
}

function defaultEmojis() {
  return [
    { code: ':fire:', label: 'Fire', symbol: '🔥' },
    { code: ':star:', label: 'Star', symbol: '⭐' },
    { code: ':crown:', label: 'Crown', symbol: '👑' },
    { code: ':gem:', label: 'Gem', symbol: '💎' },
    { code: ':rocket:', label: 'Rocket', symbol: '🚀' },
    { code: ':heart:', label: 'Heart', symbol: '❤️' }
  ];
}

function getViewerId() {
  return getSettings().active_channel_id || 'DEFAULT_VIEWER';
}

// List all LarpTube channels + active channel
router.get('/channels', (_req, res) => {
  const rows = db.prepare('SELECT * FROM channels ORDER BY created_at ASC').all();
  const settings = getSettings();
  res.json({
    activeChannelId: settings.active_channel_id,
    channels: rows.map(formatChannel)
  });
});

// Create a brand new LarpTube channel
router.post('/channels', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Channel name is required' });

  let handle = String(req.body.handle || `@${name.replace(/[^a-zA-Z0-9_]/g, '') || 'channel'}`).trim();
  if (!handle.startsWith('@')) handle = `@${handle}`;

  const existingHandle = db.prepare('SELECT id FROM channels WHERE LOWER(handle) = LOWER(?)').get(handle);
  if (existingHandle) {
    handle = `${handle}${Math.floor(10 + Math.random() * 89)}`;
  }

  const id = `LT_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  const now = Date.now();

  const initialStudioSettings = {
    ...DEFAULT_STUDIO_SETTINGS,
    channel: { ...DEFAULT_STUDIO_SETTINGS.channel, country: String(req.body.country || 'Global') },
    permissions: [{ role: 'Owner', handle, access: 'Full permissions' }]
  };

  db.prepare(`
    INSERT INTO channels (
      id, name, handle, bio, country, links_json, layout_json, membership_tiers_json, custom_emojis_json,
      studio_settings_json, subscribers_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    id,
    name,
    handle,
    String(req.body.bio || ''),
    String(req.body.country || 'Global'),
    JSON.stringify(req.body.links || []),
    JSON.stringify({
      show_uploads_shelf: true,
      show_shorts_shelf: true,
      show_music_shelf: true,
      show_posts_shelf: true,
      show_playlists_shelf: true,
      show_membership_tab: true
    }),
    JSON.stringify(defaultTiers(name)),
    JSON.stringify(defaultEmojis()),
    JSON.stringify(initialStudioSettings),
    now,
    now
  );

  updateSettings({ active_channel_id: id });
  const created = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  res.status(201).json({ channel: formatChannel(created) });
});

router.put('/channels/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Channel not found' });

  const name = req.body.name !== undefined ? (String(req.body.name).trim() || existing.name) : existing.name;
  let handle = req.body.handle !== undefined ? String(req.body.handle).trim() : existing.handle;
  if (handle && !handle.startsWith('@')) handle = `@${handle}`;

  const bio = req.body.bio !== undefined ? String(req.body.bio) : existing.bio;
  const country = req.body.country !== undefined ? String(req.body.country) : existing.country;
  const contactEmail = req.body.contactEmail !== undefined ? String(req.body.contactEmail).trim() : (existing.contact_email || '');
  const watermarkTiming = ['end', 'custom', 'entire'].includes(req.body.watermarkTiming) ? req.body.watermarkTiming : (existing.watermark_timing || 'entire');
  const featuredVideoId = req.body.featuredVideoId !== undefined ? String(req.body.featuredVideoId) : existing.featured_video_id;
  const returningVideoId = req.body.returningVideoId !== undefined ? String(req.body.returningVideoId) : (existing.returning_video_id || '');
  const linksJson = req.body.links !== undefined ? JSON.stringify(req.body.links) : existing.links_json;
  const layoutJson = req.body.layout !== undefined ? JSON.stringify(req.body.layout) : existing.layout_json;
  const tiersJson = req.body.membershipTiers !== undefined ? JSON.stringify(req.body.membershipTiers) : existing.membership_tiers_json;
  const emojisJson = req.body.customEmojis !== undefined ? JSON.stringify(req.body.customEmojis) : existing.custom_emojis_json;

  try {
    db.prepare(`
      UPDATE channels SET
        name = ?, handle = ?, bio = ?, country = ?, contact_email = ?, watermark_timing = ?, featured_video_id = ?, returning_video_id = ?,
        links_json = ?, layout_json = ?, membership_tiers_json = ?, custom_emojis_json = ?, updated_at = ?
      WHERE id = ?
    `).run(name, handle, bio, country, contactEmail, watermarkTiming, featuredVideoId, returningVideoId, linksJson, layoutJson, tiersJson, emojisJson, Date.now(), req.params.id);

    const updated = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    res.json({ channel: formatChannel(updated) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/channels/:id/media', (req, res) => {
  imageUpload.single('file')(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ error: err.message || VIDEO_REJECT_MESSAGE });
    if (!req.file) return res.status(400).json({ error: 'No image file uploaded' });
    const check = inspectImageMagicBytes(req.file.path);
    if (!check.ok) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: check.reason });
    }
    const existing = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Channel not found' });

    const field = req.body.field === 'banner' ? 'banner' : req.body.field === 'watermark' ? 'watermark' : 'avatar';
    const url = `/uploads/channels/${req.file.filename}`;
    db.prepare(`UPDATE channels SET ${field} = ?, updated_at = ? WHERE id = ?`).run(url, Date.now(), req.params.id);
    res.json({ url, field });
  });
});

router.delete('/channels/:id/media', (req, res) => {
  const existing = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Channel not found' });
  const field = req.query.field === 'banner' ? 'banner' : req.query.field === 'watermark' ? 'watermark' : 'avatar';
  db.prepare(`UPDATE channels SET ${field} = '', updated_at = ? WHERE id = ?`).run(Date.now(), req.params.id);
  res.json({ ok: true, field });
});

router.delete('/channels/:id', (req, res) => {
  db.prepare('DELETE FROM channels WHERE id = ?').run(req.params.id);
  const settings = getSettings();
  if (settings.active_channel_id === req.params.id) {
    const next = db.prepare('SELECT id FROM channels ORDER BY created_at ASC LIMIT 1').get();
    updateSettings({ active_channel_id: next?.id || '' });
  }
  res.json({ ok: true });
});

// Public Channel View
router.get('/channel/:idOrHandle', (req, res) => {
  const raw = decodeURIComponent(req.params.idOrHandle);
  const handleAttempt = raw.startsWith('@') ? raw : `@${raw}`;
  const chRow = db.prepare('SELECT * FROM channels WHERE id = ? OR LOWER(handle) = LOWER(?)').get(raw, handleAttempt);
  if (!chRow) return res.status(404).json({ error: 'Channel not found on LarpTube' });

  const ch = formatChannel(chRow);
  const viewerId = getViewerId();
  const isOwner = viewerId === ch.id;

  const allVideos = db.prepare(`
    SELECT * FROM videos
    WHERE channel_id = ? ${isOwner ? '' : "AND visibility = 'public'"}
    ORDER BY created_at DESC
  `).all(ch.id).map((v) => formatVideo(v, chRow));

  const videos = allVideos.filter((v) => v.contentKind === 'video' || v.contentKind === 'kids');
  const shorts = allVideos.filter((v) => v.contentKind === 'short');
  const live = allVideos.filter((v) => v.contentKind === 'live');
  const music = allVideos.filter((v) => v.isMusic);

  const scheduledDue = db.prepare("SELECT id, scheduled_at FROM community_posts WHERE channel_id = ? AND status = 'scheduled' AND scheduled_at != ''").all(ch.id);
  for (const sp of scheduledDue) {
    const ts = Date.parse(sp.scheduled_at);
    if (Number.isFinite(ts) && ts <= Date.now()) {
      db.prepare("UPDATE community_posts SET status = 'published' WHERE id = ?").run(sp.id);
    }
  }

  const posts = db.prepare(`
    SELECT * FROM community_posts
    WHERE channel_id = ? ${isOwner ? '' : "AND COALESCE(status, 'published') = 'published'"}
    ORDER BY created_at DESC
  `).all(ch.id).map((p) => {
    const voteRow = db.prepare('SELECT option_index FROM poll_votes WHERE post_id = ?').get(p.id);
    const cnt = db.prepare("SELECT COUNT(*) AS c FROM comments WHERE target_type = 'post' AND target_id = ?").get(p.id);
    const attRow = p.attached_video_id ? db.prepare('SELECT * FROM videos WHERE id = ?').get(p.attached_video_id) : null;
    return {
      id: p.id,
      channelId: p.channel_id,
      channelName: ch.name,
      channelAvatar: ch.avatar,
      postType: p.post_type,
      content: p.content,
      images: safeParseJson(p.images_json, []),
      pollOptions: safeParseJson(p.poll_options_json, []),
      quizCorrectIndex: p.quiz_correct_index,
      quizExplanation: p.quiz_explanation,
      attachedVideo: attRow ? formatVideo(attRow, chRow) : null,
      membersOnly: Boolean(p.members_only),
      status: p.status || 'published',
      scheduledAt: p.scheduled_at || '',
      likes: Number(p.likes || 0),
      userLiked: Boolean(p.user_liked),
      dislikes: Number(p.dislikes || 0),
      userDisliked: Boolean(p.user_disliked),
      userVote: voteRow ? voteRow.option_index : null,
      commentCountText: String(cnt?.c || 0),
      publishedText: new Date(p.created_at).toLocaleDateString()
    };
  });

  const channelPlaylists = db.prepare(`
    SELECT DISTINCT p.* FROM playlists p
    LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
    LEFT JOIN videos v ON v.id = pi.video_id
    WHERE (p.channel_id = ? OR v.channel_id = ?) ${isOwner ? '' : "AND p.visibility = 'public'"}
    ORDER BY p.created_at DESC
  `).all(ch.id, ch.id).map((pl) => {
    const plItems = db.prepare(`
      SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ? ORDER BY pi.position ASC, pi.added_at DESC
    `).all(pl.id).map((v) => formatVideo(v, chRow));
    return {
      id: pl.id,
      name: pl.name,
      description: pl.description || '',
      visibility: pl.visibility || 'public',
      itemCount: plItems.length,
      thumbnail: plItems[0]?.thumbnail || '',
      items: plItems
    };
  });

  const subRow = isOwner ? null : db.prepare('SELECT * FROM subscriptions WHERE subscriber_channel_id = ? AND channel_id = ?').get(viewerId, ch.id);
  const memRow = isOwner ? null : db.prepare('SELECT * FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewerId, ch.id);
  const totalViews = allVideos.reduce((sum, v) => sum + v.views, 0);
  const highlightedMembers = db.prepare(`
    SELECT m.*, c.name AS member_name, c.handle AS member_handle, c.avatar AS member_avatar
    FROM memberships m LEFT JOIN channels c ON c.id = m.member_channel_id
    WHERE m.channel_id = ? AND m.member_channel_id != m.channel_id
    ORDER BY m.joined_at DESC LIMIT 16
  `).all(ch.id);

  res.json({
    channel: {
      ...ch,
      videoCountText: `${allVideos.length} video${allVideos.length === 1 ? '' : 's'}`,
      viewCountText: `${totalViews.toLocaleString()} views`,
      joinedDateText: `Joined ${new Date(ch.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`,
      isOwner
    },
    videos,
    shorts,
    live,
    music,
    playlists: channelPlaylists,
    posts,
    membershipTiers: ch.membershipTiers,
    customEmojis: ch.customEmojis,
    highlightedMembers,
    isSubscribed: Boolean(subRow),
    bellMode: subRow?.bell_mode || 'personalized',
    activeMembership: memRow || null
  });
});

// LT Studio Endpoints
router.get('/studio/overview', (req, res) => {
  const settings = getSettings();
  const channelId = String(req.query.channelId || settings.active_channel_id || '');
  const chRow = channelId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) : null;
  if (!chRow) {
    return res.json({ channel: null, stats: null, videos: [], comments: [], members: [], subscribers: [] });
  }

  const ch = formatChannel(chRow);
  const videos = db.prepare('SELECT * FROM videos WHERE channel_id = ? ORDER BY created_at DESC').all(ch.id).map((v) => formatVideo(v, chRow));
  const totalViews = videos.reduce((acc, v) => acc + v.views, 0);
  const totalWatchSeconds = videos.reduce((acc, v) => acc + v.watchSeconds, 0);
  const totalLikes = db.prepare(`
    SELECT COUNT(*) AS c FROM video_reactions vr JOIN videos v ON v.id = vr.video_id
    WHERE v.channel_id = ? AND vr.reaction = 'like'
  `).get(ch.id).c;

  const members = db.prepare(`
    SELECT m.*, c.name AS member_name, c.handle AS member_handle, c.avatar AS member_avatar
    FROM memberships m LEFT JOIN channels c ON c.id = m.member_channel_id
    WHERE m.channel_id = ? AND m.member_channel_id != m.channel_id ORDER BY m.joined_at DESC
  `).all(ch.id);

  const subscribers = db.prepare(`
    SELECT s.*, c.name AS sub_name, c.handle AS sub_handle, c.avatar AS sub_avatar
    FROM subscriptions s LEFT JOIN channels c ON c.id = s.subscriber_channel_id
    WHERE s.channel_id = ? AND s.subscriber_channel_id != s.channel_id ORDER BY s.subscribed_at DESC
  `).all(ch.id);

  const comments = db.prepare(`
    SELECT cm.*, v.title AS target_title
    FROM comments cm
    LEFT JOIN videos v ON (cm.target_type != 'post' AND v.id = cm.target_id)
    WHERE v.channel_id = ? OR cm.target_id IN (SELECT id FROM community_posts WHERE channel_id = ?)
    ORDER BY cm.created_at DESC LIMIT 80
  `).all(ch.id, ch.id).map((r) => ({
    ...r,
    attachments: safeParseJson(r.attachments_json, []),
    hearted: Boolean(r.hearted),
    pinned: Boolean(r.pinned)
  }));

  res.json({
    channel: ch,
    stats: {
      subscribersCount: ch.subscribersCount,
      totalViews,
      watchTimeHours: (totalWatchSeconds / 3600).toFixed(2),
      totalLikes,
      activeMembersCount: members.length,
      videoCount: videos.length,
      commentCount: comments.length
    },
    videos,
    comments,
    members,
    subscribers
  });
});

function toBoolInt(val, fallback = 0) {
  if (val === undefined) return fallback;
  return val === true || val === 'true' || val === 1 || val === '1' ? 1 : 0;
}

function getChannelStudioDefaults(chRow) {
  const s = mergeStudioSettings(chRow?.studio_settings_json);
  const ud = s.uploadDefaults || {};
  const chCfg = s.channel || {};
  return {
    titlePrefix: String(ud.titlePrefix || '').trim(),
    description: String(ud.description || ''),
    category: String(ud.category || 'People & Blogs'),
    language: String(ud.language || 'English'),
    license: String(ud.license || 'Standard LarpTube License'),
    commentsMode: String(ud.commentsMode || 'on'),
    commentsModeration: String(ud.commentsModeration || 'basic'),
    defaultVisibility: ['public', 'unlisted', 'private'].includes(ud.visibility) ? ud.visibility : 'public',
    tags: String(ud.tags || '').split(',').map((t) => t.trim()).filter(Boolean),
    madeForKidsDefault: chCfg.madeForKidsDefault === 'yes' ? 1 : 0
  };
}

async function analyzeAndExtractMedia(mediaFile, videoId) {
  const checks = await inspectMediaTechnicalChecks(mediaFile.path);
  const fileHash = computeFileSha256(mediaFile.path);
  const durationSeconds = checks.durationSeconds || 0;
  const thumbnailCandidates = await extractMultipleThumbnails(mediaFile.path, CHANNEL_UPLOAD_DIR, videoId, durationSeconds);
  if (!thumbnailCandidates.length) {
    const fallbackName = `thumb_${videoId}.jpg`;
    const fallbackPath = path.join(CHANNEL_UPLOAD_DIR, fallbackName);
    if (await extractThumbnailFromVideo(mediaFile.path, fallbackPath)) {
      thumbnailCandidates.push(`/uploads/channels/${fallbackName}`);
    }
  }
  return {
    filename: mediaFile.originalname || path.basename(mediaFile.path),
    mediaUrl: `/uploads/videos/${mediaFile.filename}`,
    fileHash,
    checks,
    durationSeconds,
    thumbnailCandidates
  };
}

function recalcVideoCopyrightState(videoId) {
  const activeEvents = db.prepare(`
    SELECT * FROM copyright_events
    WHERE video_id = ? AND status IN ('active', 'appealed')
    ORDER BY CASE WHEN event_type = 'strike' THEN 0 ELSE 1 END, created_at DESC
  `).all(videoId);

  let nextStatus = 'none';
  let restrictionsText = 'None';
  if (activeEvents.some((e) => e.event_type === 'strike')) {
    nextStatus = 'strike';
    restrictionsText = 'Copyright strike (removed from public feeds)';
  } else if (activeEvents.length > 0) {
    nextStatus = 'claim';
    restrictionsText = 'Copyright claim';
  }
  db.prepare('UPDATE videos SET copyright_status = ?, restrictions_text = ? WHERE id = ?')
    .run(nextStatus, restrictionsText, videoId);
  return { copyrightStatus: nextStatus, restrictionsText, activeEvents };
}

function runContentDetectionScan(videoId) {
  const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  if (!video) return null;

  const existingActive = db.prepare("SELECT * FROM copyright_events WHERE video_id = ? AND status IN ('active', 'disputed', 'appealed')").all(videoId);
  const detectedIssues = [];
  const now = Date.now();

  if (video.file_hash) {
    const dupRow = db.prepare('SELECT v.*, c.name AS owner_name FROM videos v LEFT JOIN channels c ON c.id = v.channel_id WHERE v.id != ? AND v.file_hash = ? ORDER BY v.created_at ASC LIMIT 1').get(videoId, video.file_hash);
    if (dupRow) {
      const sameOwner = dupRow.channel_id === video.channel_id;
      const reasonText = sameOwner
        ? `Exact duplicate media hash detected against your earlier upload "${dupRow.title}"`
        : `Content ID SHA-256 visual/audio fingerprint match with "${dupRow.title}" (${dupRow.owner_name || 'Original Creator'})`;
      detectedIssues.push({
        matchKind: 'hash_exact',
        claimantChannelId: dupRow.channel_id,
        claimantName: dupRow.owner_name || 'Original Creator',
        matchedVideoId: dupRow.id,
        assetTitle: dupRow.title,
        reason: reasonText,
        impact: sameOwner ? 'Duplicate upload warning' : 'Claimed content found (visible; earnings eligibility restricted)'
      });
    }
  }

  const normTitle = String(video.title || '').trim().toLowerCase();
  if (normTitle.length >= 6) {
    const titleMatch = db.prepare('SELECT v.*, c.name AS owner_name FROM videos v LEFT JOIN channels c ON c.id = v.channel_id WHERE v.id != ? AND v.channel_id != ? AND LOWER(TRIM(v.title)) = ? LIMIT 1').get(videoId, video.channel_id, normTitle);
    if (titleMatch && !detectedIssues.some((d) => d.matchedVideoId === titleMatch.id)) {
      detectedIssues.push({
        matchKind: 'title_audio_fingerprint',
        claimantChannelId: titleMatch.channel_id,
        claimantName: titleMatch.owner_name || 'Rights Holder',
        matchedVideoId: titleMatch.id,
        assetTitle: titleMatch.title,
        reason: `Audio & metadata similarity detected against "${titleMatch.title}"`,
        impact: 'Claimed content found'
      });
    }
  }

  for (const issue of detectedIssues) {
    const alreadyRecorded = existingActive.some((e) => e.matched_video_id === issue.matchedVideoId && e.match_kind === issue.matchKind);
    if (!alreadyRecorded && issue.claimantChannelId !== video.channel_id) {
      const evId = `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      db.prepare(`
        INSERT INTO copyright_events (
          id, video_id, channel_id, claimant_channel_id, claimant_name, matched_video_id,
          event_type, match_kind, reason, asset_title, timestamp_range, impact, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'claim', ?, ?, ?, '0:00 - Full video', ?, 'active', ?, ?)
      `).run(
        evId,
        video.id,
        video.channel_id,
        issue.claimantChannelId,
        issue.claimantName,
        issue.matchedVideoId,
        issue.matchKind,
        issue.reason,
        issue.assetTitle,
        issue.impact,
        now,
        now
      );
    }
  }

  const stateInfo = recalcVideoCopyrightState(videoId);
  const prevChecks = safeParseJson(video.checks_json, { status: 'passed', issues: [] });
  const updatedChecks = {
    ...prevChecks,
    status: stateInfo.copyrightStatus === 'strike' ? 'strike' : (detectedIssues.length || stateInfo.activeEvents.length ? 'claim_found' : 'passed'),
    copyrightSummary: detectedIssues.length || stateInfo.activeEvents.length
      ? 'Claimed content found. Review Content detection details.'
      : 'No issues found.',
    issues: detectedIssues.map((d) => d.reason)
  };
  db.prepare('UPDATE videos SET checks_json = ? WHERE id = ?').run(JSON.stringify(updatedChecks), videoId);
  return { checks: updatedChecks, ...stateInfo, detectedIssues };
}

router.get('/studio/settings', (req, res) => {
  const settings = getSettings();
  const channelId = String(req.query.channelId || settings.active_channel_id || '');
  const chRow = channelId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) : null;
  if (!chRow) return res.status(404).json({ error: 'Channel not found' });
  res.json({ studioSettings: mergeStudioSettings(chRow.studio_settings_json) });
});

router.put('/studio/settings', (req, res) => {
  const settings = getSettings();
  const channelId = String(req.body.channelId || settings.active_channel_id || '');
  const chRow = channelId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) : null;
  if (!chRow) return res.status(404).json({ error: 'Channel not found' });

  const prev = mergeStudioSettings(chRow.studio_settings_json);
  const incoming = req.body.studioSettings || {};
  const merged = {
    general: { ...prev.general, ...(incoming.general || {}) },
    channel: { ...prev.channel, ...(incoming.channel || {}) },
    uploadDefaults: { ...prev.uploadDefaults, ...(incoming.uploadDefaults || {}) },
    permissions: Array.isArray(incoming.permissions) ? incoming.permissions : prev.permissions,
    communityModeration: { ...prev.communityModeration, ...(incoming.communityModeration || {}) },
    agreements: { ...prev.agreements, ...(incoming.agreements || {}) },
    membershipGrowth: { ...prev.membershipGrowth, ...(incoming.membershipGrowth || {}) }
  };

  const nextCountry = merged.channel.country || chRow.country;
  db.prepare('UPDATE channels SET studio_settings_json = ?, country = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(merged), nextCountry, Date.now(), chRow.id);

  const updated = db.prepare('SELECT * FROM channels WHERE id = ?').get(chRow.id);
  res.json({ studioSettings: merged, channel: formatChannel(updated) });
});

router.post('/studio/upload-init', (req, res) => {
  const isMultipart = (req.headers['content-type'] || '').includes('multipart/form-data');
  const runMiddleware = isMultipart ? studioVideoUpload.single('media') : (_rq, _rs, cb) => cb();

  runMiddleware(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });

    const settings = getSettings();
    const channelId = String(req.body.channelId || settings.active_channel_id || '');
    const chRow = channelId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) : null;
    if (!chRow) {
      return res.status(400).json({ error: 'Create or select a LarpTube channel first before uploading.' });
    }

    const mediaFile = req.file;
    const externalUrl = String(req.body.externalUrl || '').trim();
    if (!mediaFile && !externalUrl) {
      return res.status(400).json({ error: 'Please select a video/audio file or provide a media URL.' });
    }

    const id = `lt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const defaults = getChannelStudioDefaults(chRow);

    let filename = '';
    let mediaUrl = externalUrl;
    let durationSeconds = Number(req.body.durationSeconds || 0);
    let thumbnailCandidates = [];
    let checks = {
      status: 'passed',
      durationSeconds: 0,
      resolution: 'External',
      videoCodec: 'URL',
      audioCodec: 'Audio',
      hasAudio: true,
      hasVideo: true,
      issues: []
    };

    let fileHash = '';
    if (mediaFile) {
      const info = await analyzeAndExtractMedia(mediaFile, id);
      filename = info.filename;
      mediaUrl = info.mediaUrl;
      fileHash = info.fileHash || '';
      checks = info.checks;
      durationSeconds = info.durationSeconds || durationSeconds;
      thumbnailCandidates = info.thumbnailCandidates;
    } else {
      filename = String(req.body.filename || path.basename(externalUrl.split('?')[0]) || 'external-media');
    }

    const rawBaseTitle = filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Untitled video';
    const title = String(req.body.title || '').trim() || (defaults.titlePrefix ? `${defaults.titlePrefix} ${rawBaseTitle}` : rawBaseTitle);
    const contentKind = ['video', 'short', 'music', 'kids', 'live'].includes(req.body.contentKind) ? req.body.contentKind : 'video';
    const madeForKids = contentKind === 'kids' ? 1 : defaults.madeForKidsDefault;
    const category = contentKind === 'music' ? 'Music' : contentKind === 'kids' ? 'Education' : defaults.category;
    const duration = formatSecondsToDuration(durationSeconds);

    db.prepare(`
      INSERT INTO videos (
        id, channel_id, title, description, filename, media_url, audio_url, thumbnail_url,
        thumbnail_candidates_json, thumbnail_ab_json, duration, duration_seconds, category, content_kind, visibility,
        made_for_kids, language, license, comments_mode, comments_moderation, tags_json, checks_json,
        kids_age_group, kids_category, music_artist, file_hash, views, watch_seconds, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, '[]', ?, ?, ?, ?, 'private', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
    `).run(
      id,
      chRow.id,
      title,
      defaults.description,
      filename,
      mediaUrl,
      thumbnailCandidates[0] || '',
      JSON.stringify(thumbnailCandidates),
      duration,
      durationSeconds,
      category,
      contentKind,
      madeForKids,
      defaults.language,
      defaults.license,
      defaults.commentsMode,
      defaults.commentsModeration,
      JSON.stringify(defaults.tags),
      JSON.stringify(checks),
      madeForKids ? 'younger' : '',
      madeForKids ? 'Explore' : '',
      chRow.name,
      fileHash,
      Date.now()
    );

    const scanResult = runContentDetectionScan(id);
    const created = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
    res.status(201).json({
      video: formatVideo(created, chRow),
      thumbnailCandidates,
      checks: scanResult?.checks || checks
    });
  });
});

router.post('/studio/videos', (req, res) => {
  studioVideoUpload.fields([
    { name: 'media', maxCount: 1 },
    { name: 'audio', maxCount: 1 },
    { name: 'thumbnail', maxCount: 1 }
  ])(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });

    const settings = getSettings();
    const channelId = String(req.body.channelId || settings.active_channel_id || '');
    const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
    if (!chRow) {
      return res.status(400).json({ error: 'Create or select a LarpTube channel first before uploading.' });
    }

    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Title is required' });

    const mediaFile = req.files?.media?.[0];
    const audioFile = req.files?.audio?.[0];
    const thumbFile = req.files?.thumbnail?.[0];

    if (thumbFile) {
      const check = inspectImageMagicBytes(thumbFile.path);
      if (!check.ok) {
        fs.unlinkSync(thumbFile.path);
        return res.status(400).json({ error: check.reason });
      }
    }

    const externalUrl = String(req.body.externalUrl || '').trim();
    let mediaUrl = externalUrl;
    if (!mediaFile && !mediaUrl) return res.status(400).json({ error: 'Please upload a video/audio file or provide a media URL.' });

    const id = `lt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const defaults = getChannelStudioDefaults(chRow);
    const audioUrl = audioFile ? `/uploads/videos/${audioFile.filename}` : '';
    let thumbUrl = thumbFile ? `/uploads/channels/${thumbFile.filename}` : String(req.body.thumbnailUrl || '').trim();
    let thumbnailCandidates = [];
    let checks = { status: 'passed', issues: [] };
    let filename = String(req.body.filename || '');
    let durationSeconds = Number(req.body.durationSeconds || 0);

    let fileHash = '';
    if (mediaFile) {
      const info = await analyzeAndExtractMedia(mediaFile, id);
      mediaUrl = info.mediaUrl;
      filename = info.filename;
      fileHash = info.fileHash || '';
      checks = info.checks;
      if (!durationSeconds) durationSeconds = info.durationSeconds;
      thumbnailCandidates = info.thumbnailCandidates;
      if (!thumbUrl && thumbnailCandidates[0]) thumbUrl = thumbnailCandidates[0];
    }

    const duration = String(req.body.duration || '').trim() || formatSecondsToDuration(durationSeconds);
    const contentKind = ['video', 'short', 'music', 'kids', 'live'].includes(req.body.contentKind)
      ? req.body.contentKind
      : 'video';
    const visibility = ['public', 'unlisted', 'private'].includes(req.body.visibility)
      ? req.body.visibility
      : 'public';
    const madeForKids = req.body.madeForKids !== undefined
      ? toBoolInt(req.body.madeForKids)
      : (contentKind === 'kids' ? 1 : defaults.madeForKidsDefault);
    const tags = Array.isArray(req.body.tags)
      ? req.body.tags
      : String(req.body.tags || '').split(',').map((t) => t.trim()).filter(Boolean);

    db.prepare(`
      INSERT INTO videos (
        id, channel_id, title, description, filename, media_url, audio_url, thumbnail_url,
        thumbnail_candidates_json, duration, duration_seconds, category, content_kind, visibility,
        made_for_kids, checks_json, kids_age_group, kids_category, music_artist, music_album, music_genre, lyrics,
        tags_json, members_only, file_hash, views, watch_seconds, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
    `).run(
      id,
      channelId,
      title,
      String(req.body.description || defaults.description),
      filename,
      mediaUrl,
      audioUrl,
      thumbUrl,
      JSON.stringify(thumbnailCandidates),
      duration,
      durationSeconds,
      String(req.body.category || (contentKind === 'music' ? 'Music' : contentKind === 'kids' ? 'Education' : defaults.category)),
      contentKind,
      visibility,
      madeForKids,
      JSON.stringify(checks),
      String(req.body.kidsAgeGroup || (madeForKids || contentKind === 'kids' ? 'younger' : '')),
      String(req.body.kidsCategory || (madeForKids || contentKind === 'kids' ? 'Explore' : '')),
      String(req.body.musicArtist || chRow.name),
      String(req.body.musicAlbum || ''),
      String(req.body.musicGenre || ''),
      String(req.body.lyrics || ''),
      JSON.stringify(tags),
      toBoolInt(req.body.membersOnly),
      fileHash,
      Date.now()
    );

    runContentDetectionScan(id);
    const created = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
    res.status(201).json({ video: formatVideo(created, chRow) });
  });
});

router.post('/studio/videos/:id/thumbnail', (req, res) => {
  const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Video not found' });

  imageUpload.array('files', 6)(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ error: err.message || VIDEO_REJECT_MESSAGE });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'No thumbnail image uploaded' });

    const urls = [];
    for (const f of files) {
      const check = inspectImageMagicBytes(f.path);
      if (!check.ok) {
        files.forEach((rm) => { if (fs.existsSync(rm.path)) fs.unlinkSync(rm.path); });
        return res.status(400).json({ error: check.reason });
      }
      urls.push(`/uploads/channels/${f.filename}`);
    }

    const isAB = req.body.ab === 'true' || req.body.ab === true || urls.length > 1;
    if (isAB) {
      const nextThumb = existing.thumbnail_url || urls[0];
      db.prepare('UPDATE videos SET thumbnail_ab_json = ?, thumbnail_url = ? WHERE id = ?')
        .run(JSON.stringify(urls), nextThumb, req.params.id);
    } else {
      db.prepare('UPDATE videos SET thumbnail_url = ? WHERE id = ?').run(urls[0], req.params.id);
    }

    const updated = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
    const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(updated.channel_id);
    res.json({
      thumbnailUrl: updated.thumbnail_url,
      thumbnailAB: safeParseJson(updated.thumbnail_ab_json, []),
      video: formatVideo(updated, chRow)
    });
  });
});

router.post('/studio/videos/:id/subtitles', (req, res) => {
  const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Video not found' });

  const isMultipart = (req.headers['content-type'] || '').includes('multipart/form-data');
  const runMiddleware = isMultipart ? subtitleUpload.single('file') : (_rq, _rs, cb) => cb();

  runMiddleware(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });

    let vttContent = '';
    if (req.file) {
      const rawText = fs.readFileSync(req.file.path, 'utf8');
      vttContent = srtToVtt(rawText);
      fs.unlinkSync(req.file.path);
    } else if (req.body.vttText) {
      vttContent = srtToVtt(req.body.vttText);
    } else {
      return res.status(400).json({ error: 'Provide a .vtt/.srt subtitle file or subtitle text.' });
    }

    const outName = `sub_${req.params.id}_${Date.now()}.vtt`;
    const outPath = path.join(SUBTITLE_UPLOAD_DIR, outName);
    fs.writeFileSync(outPath, vttContent, 'utf8');

    const prevSubs = safeParseJson(existing.subtitles_json, []);
    const nextSubs = [
      ...prevSubs,
      {
        label: String(req.body.label || 'English'),
        lang: String(req.body.lang || 'en'),
        url: `/uploads/subtitles/${outName}`
      }
    ];

    db.prepare('UPDATE videos SET subtitles_json = ? WHERE id = ?').run(JSON.stringify(nextSubs), req.params.id);
    const updated = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
    const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(updated.channel_id);
    res.json({ subtitles: nextSubs, video: formatVideo(updated, chRow) });
  });
});

router.put('/studio/videos/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Video not found' });

  const b = req.body || {};
  const tagsArr = b.tags !== undefined
    ? (Array.isArray(b.tags) ? b.tags : String(b.tags).split(',').map((t) => t.trim()).filter(Boolean))
    : null;

  db.prepare(`
    UPDATE videos SET
      title = ?, description = ?, thumbnail_url = ?, category = ?, content_kind = ?, visibility = ?,
      made_for_kids = ?, age_restricted = ?, paid_promotion = ?, ai_altered = ?,
      allow_auto_chapters = ?, allow_embedding = ?, notify_subscribers = ?, shorts_remixing = ?,
      language = ?, caption_cert = ?, recording_date = ?, recording_location = ?, license = ?,
      comments_mode = ?, comments_moderation = ?, comments_who = ?, comments_sort = ?,
      show_likes = ?, premiere = ?, scheduled_at = ?, end_screen_json = ?, cards_json = ?,
      kids_age_group = ?, kids_category = ?, music_artist = ?, music_album = ?,
      music_genre = ?, lyrics = ?, tags_json = ?, seo_keywords = ?, members_only = ?
    WHERE id = ?
  `).run(
    b.title !== undefined ? String(b.title).trim() || existing.title : existing.title,
    b.description !== undefined ? String(b.description) : existing.description,
    b.thumbnail !== undefined ? String(b.thumbnail) : existing.thumbnail_url,
    b.category !== undefined ? String(b.category) : existing.category,
    b.contentKind !== undefined ? String(b.contentKind) : existing.content_kind,
    b.visibility !== undefined ? String(b.visibility) : existing.visibility,
    toBoolInt(b.madeForKids, existing.made_for_kids),
    toBoolInt(b.ageRestricted, existing.age_restricted),
    toBoolInt(b.paidPromotion, existing.paid_promotion),
    toBoolInt(b.aiAltered, existing.ai_altered),
    toBoolInt(b.allowAutoChapters, existing.allow_auto_chapters),
    toBoolInt(b.allowEmbedding, existing.allow_embedding),
    toBoolInt(b.notifySubscribers, existing.notify_subscribers),
    b.shortsRemixing !== undefined ? String(b.shortsRemixing) : existing.shorts_remixing,
    b.language !== undefined ? String(b.language) : existing.language,
    b.captionCert !== undefined ? String(b.captionCert) : existing.caption_cert,
    b.recordingDate !== undefined ? String(b.recordingDate) : existing.recording_date,
    b.recordingLocation !== undefined ? String(b.recordingLocation) : existing.recording_location,
    b.license !== undefined ? String(b.license) : existing.license,
    b.commentsMode !== undefined ? String(b.commentsMode) : existing.comments_mode,
    b.commentsModeration !== undefined ? String(b.commentsModeration) : existing.comments_moderation,
    b.commentsWho !== undefined ? String(b.commentsWho) : existing.comments_who,
    b.commentsSort !== undefined ? String(b.commentsSort) : existing.comments_sort,
    toBoolInt(b.showLikes, existing.show_likes),
    toBoolInt(b.premiere, existing.premiere),
    b.scheduledAt !== undefined ? String(b.scheduledAt) : existing.scheduled_at,
    b.endScreen !== undefined ? JSON.stringify(b.endScreen) : existing.end_screen_json,
    b.cards !== undefined ? JSON.stringify(b.cards) : existing.cards_json,
    b.kidsAgeGroup !== undefined ? String(b.kidsAgeGroup) : existing.kids_age_group,
    b.kidsCategory !== undefined ? String(b.kidsCategory) : existing.kids_category,
    b.musicArtist !== undefined ? String(b.musicArtist) : existing.music_artist,
    b.musicAlbum !== undefined ? String(b.musicAlbum) : existing.music_album,
    b.musicGenre !== undefined ? String(b.musicGenre) : existing.music_genre,
    b.lyrics !== undefined ? String(b.lyrics) : existing.lyrics,
    tagsArr !== null ? JSON.stringify(tagsArr) : existing.tags_json,
    b.seoKeywords !== undefined ? String(b.seoKeywords) : (existing.seo_keywords || ''),
    toBoolInt(b.membersOnly, existing.members_only),
    req.params.id
  );

  if (Array.isArray(b.playlistIds)) {
    db.prepare('DELETE FROM playlist_items WHERE video_id = ?').run(req.params.id);
    const insPl = db.prepare('INSERT OR IGNORE INTO playlist_items (playlist_id, video_id, position, added_at) VALUES (?, ?, 0, ?)');
    const now = Date.now();
    for (const pid of b.playlistIds) {
      if (Number.isInteger(Number(pid)) && Number(pid) > 0) {
        insPl.run(Number(pid), req.params.id, now);
      }
    }
  }

  const updated = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(updated.channel_id);
  res.json({ video: formatVideo(updated, chRow) });
});

function deleteVideoAndAssets(videoRow) {
  db.prepare('DELETE FROM videos WHERE id = ?').run(videoRow.id);
  db.prepare("DELETE FROM comments WHERE target_id = ? AND target_type != 'post'").run(videoRow.id);

  const candidateUrls = [
    videoRow.media_url,
    videoRow.audio_url,
    videoRow.thumbnail_url,
    ...safeParseJson(videoRow.thumbnail_candidates_json, []),
    ...safeParseJson(videoRow.thumbnail_ab_json, []),
    ...safeParseJson(videoRow.subtitles_json, []).map((s) => s?.url)
  ].filter((u) => typeof u === 'string' && u.startsWith('/uploads/'));

  const uploadsRoot = UPLOADS_DIR;
  for (const relUrl of [...new Set(candidateUrls)]) {
    const stillUsed = db.prepare('SELECT 1 FROM videos WHERE media_url = ? OR audio_url = ? OR thumbnail_url = ? LIMIT 1')
      .get(relUrl, relUrl, relUrl);
    if (stillUsed) continue;
    const fp = path.join(uploadsRoot, relUrl.replace(/^\/uploads\//, ''));
    if (fs.existsSync(fp)) {
      try { fs.unlinkSync(fp); } catch { /* ignore */ }
    }
  }
}

router.delete('/videos/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Video not found' });
  const viewerId = getSettings().active_channel_id;
  if (!viewerId || existing.channel_id !== viewerId) {
    return res.status(403).json({ error: 'Only the channel owner can delete this video.' });
  }
  deleteVideoAndAssets(existing);
  res.json({ ok: true, videoId: existing.id });
});

router.delete('/studio/videos/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!existing) return res.json({ ok: true });
  deleteVideoAndAssets(existing);
  res.json({ ok: true, videoId: existing.id });
});

// Owner-only Promote Video
router.post('/videos/:id/promote', (req, res) => {
  const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Video not found' });
  const viewerId = getSettings().active_channel_id;
  if (!viewerId || existing.channel_id !== viewerId) {
    return res.status(403).json({ error: 'Only the channel owner can promote this video.' });
  }
  const active = req.body?.promoted !== undefined ? toBoolInt(req.body.promoted) : (existing.promoted ? 0 : 1);
  const headline = String(req.body?.headline ?? existing.promote_headline ?? '').trim().slice(0, 100);
  db.prepare('UPDATE videos SET promoted = ?, promote_headline = ?, promoted_at = ? WHERE id = ?')
    .run(active, headline, active ? Date.now() : 0, existing.id);
  const updated = db.prepare('SELECT * FROM videos WHERE id = ?').get(existing.id);
  const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(updated.channel_id);
  res.json({ promoted: Boolean(active), video: formatVideo(updated, chRow) });
});

// Content Detection & Copyright (Claims & Strikes)
router.get('/studio/copyright', (req, res) => {
  const settings = getSettings();
  const channelId = String(req.query.channelId || settings.active_channel_id || '');
  if (!channelId) return res.json({ activeStrikesCount: 0, strikes: [], claims: [], issuedByChannel: [], otherVideos: [] });

  const chEvents = db.prepare(`
    SELECT ce.*, v.title AS video_title, v.thumbnail_url AS video_thumbnail
    FROM copyright_events ce
    LEFT JOIN videos v ON v.id = ce.video_id
    WHERE ce.channel_id = ?
    ORDER BY ce.created_at DESC
  `).all(channelId);

  const issuedByChannel = db.prepare(`
    SELECT ce.*, v.title AS video_title, c.name AS target_channel_name
    FROM copyright_events ce
    LEFT JOIN videos v ON v.id = ce.video_id
    LEFT JOIN channels c ON c.id = ce.channel_id
    WHERE ce.claimant_channel_id = ?
    ORDER BY ce.created_at DESC
  `).all(channelId);

  const strikes = chEvents.filter((e) => e.event_type === 'strike');
  const claims = chEvents.filter((e) => e.event_type === 'claim');
  const activeStrikesCount = strikes.filter((s) => s.status === 'active' || s.status === 'appealed').length;

  const otherVideos = db.prepare(`
    SELECT v.id, v.title, v.channel_id, c.name AS channel_name, v.copyright_status
    FROM videos v LEFT JOIN channels c ON c.id = v.channel_id
    WHERE v.channel_id != ?
    ORDER BY v.created_at DESC LIMIT 40
  `).all(channelId);

  res.json({ activeStrikesCount, strikes, claims, issuedByChannel, otherVideos });
});

router.post('/studio/copyright/scan', (req, res) => {
  const settings = getSettings();
  const channelId = String(req.body?.channelId || settings.active_channel_id || '');
  const singleVideoId = req.body?.videoId ? String(req.body.videoId) : '';

  const targets = singleVideoId
    ? db.prepare('SELECT id FROM videos WHERE id = ?').all(singleVideoId)
    : db.prepare('SELECT id FROM videos WHERE channel_id = ?').all(channelId);

  const results = [];
  for (const t of targets) {
    const resScan = runContentDetectionScan(t.id);
    if (resScan) results.push({ videoId: t.id, ...resScan });
  }
  res.json({ scannedCount: results.length, results });
});

router.post('/studio/copyright', (req, res) => {
  const settings = getSettings();
  const claimantChannelId = String(req.body?.claimantChannelId || settings.active_channel_id || '');
  const claimantCh = claimantChannelId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(claimantChannelId) : null;
  const videoId = String(req.body?.videoId || '').trim();
  const eventType = req.body?.eventType === 'strike' ? 'strike' : 'claim';
  const reason = String(req.body?.reason || '').trim() || (eventType === 'strike' ? 'Unauthorized reupload removal request' : 'Audio / visual content match detected');
  const target = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  if (!target) return res.status(404).json({ error: 'Target video not found' });

  const id = `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now();
  const impact = eventType === 'strike' ? 'Blocked worldwide · 1 Copyright Strike issued' : 'Claimed · Visible with copyright notice';
  db.prepare(`
    INSERT INTO copyright_events (
      id, video_id, channel_id, claimant_channel_id, claimant_name, matched_video_id,
      event_type, match_kind, reason, asset_title, timestamp_range, impact, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).run(
    id,
    target.id,
    target.channel_id,
    claimantChannelId,
    String(req.body?.claimantName || claimantCh?.name || 'LarpTube Content ID'),
    String(req.body?.matchedVideoId || ''),
    eventType,
    String(req.body?.matchKind || 'manual_claim'),
    reason,
    String(req.body?.assetTitle || target.title),
    String(req.body?.timestampRange || '0:00 - Full video'),
    impact,
    now,
    now
  );

  const stateInfo = recalcVideoCopyrightState(target.id);
  const created = db.prepare('SELECT * FROM copyright_events WHERE id = ?').get(id);
  res.status(201).json({ event: created, ...stateInfo });
});

router.put('/studio/copyright/:id', (req, res) => {
  const ev = db.prepare('SELECT * FROM copyright_events WHERE id = ?').get(req.params.id);
  if (!ev) return res.status(404).json({ error: 'Copyright record not found' });
  const action = String(req.body?.action || '').trim();
  const statusMap = {
    dispute: 'disputed',
    appeal: 'appealed',
    resolve: 'resolved',
    retract: 'retracted'
  };
  const nextStatus = statusMap[action] || (['active', 'disputed', 'resolved', 'appealed', 'retracted'].includes(req.body?.status) ? req.body.status : null);
  if (!nextStatus) return res.status(400).json({ error: 'Invalid copyright action' });

  const note = String(req.body?.note || ev.dispute_note || '');
  db.prepare('UPDATE copyright_events SET status = ?, dispute_note = ?, updated_at = ? WHERE id = ?')
    .run(nextStatus, note, Date.now(), ev.id);

  const stateInfo = recalcVideoCopyrightState(ev.video_id);
  const updated = db.prepare('SELECT * FROM copyright_events WHERE id = ?').get(ev.id);
  res.json({ event: updated, ...stateInfo });
});

// Subscriptions
router.get('/subscriptions', (_req, res) => {
  const viewerId = getViewerId();
  const recentCutoff = Date.now() - 14 * 24 * 3600 * 1000;
  const rows = db.prepare(`
    SELECT s.channel_id, s.bell_mode, s.subscribed_at, c.name, c.handle, c.avatar, c.subscribers_count,
      EXISTS(
        SELECT 1 FROM videos v
        WHERE v.channel_id = s.channel_id AND v.visibility = 'public'
          AND COALESCE(v.copyright_status, 'none') != 'strike'
          AND v.created_at >= ?
      ) AS has_new_videos
    FROM subscriptions s JOIN channels c ON c.id = s.channel_id
    WHERE s.subscriber_channel_id = ?
    ORDER BY s.subscribed_at DESC
  `).all(recentCutoff, viewerId).map((r) => ({ ...r, hasNewVideos: Boolean(r.has_new_videos) }));
  res.json({ subscriptions: rows });
});

router.get('/subscriptions/feed', (_req, res) => {
  const viewerId = getViewerId();
  const subs = db.prepare(`
    SELECT s.channel_id, s.bell_mode, c.name, c.handle, c.avatar
    FROM subscriptions s JOIN channels c ON c.id = s.channel_id
    WHERE s.subscriber_channel_id = ?
    ORDER BY s.subscribed_at DESC
  `).all(viewerId);
  if (subs.length === 0) return res.json({ videos: [], subscriptions: [] });

  const chMap = new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
  const ids = subs.map((s) => s.channel_id);
  const placeholders = ids.map(() => '?').join(',');
  const videos = db.prepare(`
    SELECT * FROM videos
    WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' AND channel_id IN (${placeholders})
    ORDER BY created_at DESC LIMIT 80
  `).all(...ids).map((v) => formatVideo(v, chMap.get(v.channel_id)));

  res.json({ videos, subscriptions: subs });
});

router.post('/subscriptions', (req, res) => {
  const { channelId, bellMode = 'personalized' } = req.body;
  if (!channelId) return res.status(400).json({ error: 'channelId is required' });
  const targetChannel = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
  if (!targetChannel) return res.status(404).json({ error: 'Channel not found' });

  const viewerId = getViewerId();
  if (viewerId === channelId) {
    return res.status(400).json({ error: 'You cannot subscribe to your own channel.' });
  }

  const existing = db.prepare('SELECT 1 FROM subscriptions WHERE subscriber_channel_id = ? AND channel_id = ?').get(viewerId, channelId);

  db.prepare(`
    INSERT INTO subscriptions (subscriber_channel_id, channel_id, bell_mode, subscribed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(subscriber_channel_id, channel_id) DO UPDATE SET bell_mode = excluded.bell_mode
  `).run(viewerId, channelId, bellMode, Date.now());

  if (!existing) {
    db.prepare('UPDATE channels SET subscribers_count = subscribers_count + 1 WHERE id = ?').run(channelId);
  }
  const freshCh = db.prepare('SELECT subscribers_count FROM channels WHERE id = ?').get(channelId);
  const count = Number(freshCh?.subscribers_count || 0);
  res.json({
    subscribed: true,
    channelId,
    bellMode,
    subscribersCount: count,
    subscribersText: `${formatCompactCount(count)} subscriber${count === 1 ? '' : 's'}`
  });
});

router.delete('/subscriptions/:channelId', (req, res) => {
  const channelId = decodeURIComponent(req.params.channelId);
  const viewerId = getViewerId();
  const existing = db.prepare('SELECT 1 FROM subscriptions WHERE subscriber_channel_id = ? AND channel_id = ?').get(viewerId, channelId);
  db.prepare('DELETE FROM subscriptions WHERE subscriber_channel_id = ? AND channel_id = ?').run(viewerId, channelId);
  if (existing) {
    db.prepare('UPDATE channels SET subscribers_count = MAX(COALESCE(base_subscribers_count, 0), subscribers_count - 1) WHERE id = ?').run(channelId);
  }
  const freshCh = db.prepare('SELECT subscribers_count FROM channels WHERE id = ?').get(channelId);
  const count = Number(freshCh?.subscribers_count || 0);
  res.json({
    subscribed: false,
    channelId,
    subscribersCount: count,
    subscribersText: `${formatCompactCount(count)} subscriber${count === 1 ? '' : 's'}`
  });
});

// Free Channel Memberships (Join VIP / Loyalty Badges)
router.get('/memberships', (_req, res) => {
  const viewerId = getViewerId();
  const rows = db.prepare('SELECT * FROM memberships WHERE member_channel_id = ? AND member_channel_id != channel_id ORDER BY joined_at DESC').all(viewerId);
  res.json({ memberships: rows });
});

router.post('/memberships', (req, res) => {
  const { channelId, tierName = 'VIP Insider', badgeLabel = 'VIP', badgeColor = '#f5c518' } = req.body;
  if (!channelId) return res.status(400).json({ error: 'channelId is required' });
  const targetChannel = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
  if (!targetChannel) return res.status(404).json({ error: 'Channel not found' });

  const viewerId = getViewerId();
  if (viewerId === channelId) {
    return res.status(400).json({ error: 'You cannot join or buy VIP membership on your own channel.' });
  }

  db.prepare(`
    INSERT INTO memberships (member_channel_id, channel_id, tier_name, badge_label, badge_color, joined_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_channel_id, channel_id) DO UPDATE SET
      tier_name = excluded.tier_name,
      badge_label = excluded.badge_label,
      badge_color = excluded.badge_color
  `).run(viewerId, channelId, tierName, badgeLabel, badgeColor, Date.now());

  const row = db.prepare('SELECT * FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewerId, channelId);
  res.json({ membership: row });
});

router.delete('/memberships/:channelId', (req, res) => {
  const viewerId = getViewerId();
  db.prepare('DELETE FROM memberships WHERE member_channel_id = ? AND channel_id = ?').run(viewerId, decodeURIComponent(req.params.channelId));
  res.json({ ok: true });
});

module.exports = router;
