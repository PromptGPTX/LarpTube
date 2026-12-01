const express = require('express');
const crypto = require('node:crypto');
const { db, safeParseJson } = require('../db');
const { formatChannel, timeAgo } = require('../serializers');
const { resolveViewerContext } = require('../viewer');

const router = express.Router();

function notifySubscribersOfUpload(channelId, videoRow) {
  if (!channelId || !videoRow || videoRow.visibility !== 'public' || !videoRow.notify_subscribers) return 0;
  if (videoRow.publish_notified) return 0;
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
  if (!ch) return 0;

  const subs = db.prepare('SELECT DISTINCT subscriber_channel_id FROM subscriptions WHERE channel_id = ?').all(channelId);
  const insert = db.prepare(`
    INSERT INTO notifications (id, recipient_viewer_id, actor_channel_id, actor_name, actor_avatar, type, title, body, link, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, 'upload', ?, ?, ?, 0, ?)
  `);
  const now = Date.now();
  let count = 0;
  for (const s of subs) {
    const recId = String(s.subscriber_channel_id || '').trim();
    if (!recId) continue;
    const targets = recId.startsWith('vis:') || recId.startsWith('usr:')
      ? [recId]
      : [recId, `ch:${recId}`];
    for (const rKey of targets) {
      insert.run(
        `ntf_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        rKey,
        ch.id,
        ch.name,
        ch.avatar || '',
        `${ch.name} uploaded a new video`,
        videoRow.title,
        videoRow.content_kind === 'short' ? `/shorts?v=${encodeURIComponent(videoRow.id)}` : `/watch?v=${encodeURIComponent(videoRow.id)}`,
        now
      );
    }
    count++;
  }
  db.prepare('UPDATE videos SET publish_notified = 1 WHERE id = ?').run(videoRow.id);
  return count;
}

router.get('/notifications', (req, res) => {
  const viewer = resolveViewerContext(req);
  const candidateKeys = [viewer.viewerId, viewer.activeChannelId, viewer.activeChannelId ? `ch:${viewer.activeChannelId}` : '', 'ALL'].filter(Boolean);
  const placeholders = candidateKeys.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT * FROM notifications
    WHERE recipient_viewer_id IN (${placeholders})
    ORDER BY created_at DESC LIMIT 60
  `).all(...candidateKeys);

  const unreadCount = rows.filter((r) => !r.is_read).length;
  res.json({
    unreadCount,
    notifications: rows.map((r) => ({
      id: r.id,
      actorChannelId: r.actor_channel_id,
      actorName: r.actor_name,
      actorAvatar: r.actor_avatar,
      type: r.type,
      title: r.title,
      body: r.body,
      link: r.link,
      isRead: Boolean(r.is_read),
      publishedText: timeAgo(r.created_at),
      createdAt: r.created_at
    }))
  });
});

router.post('/notifications/mark-read', (req, res) => {
  const viewer = resolveViewerContext(req);
  const id = String(req.body?.id || '').trim();
  const keys = [viewer.viewerId, viewer.activeChannelId, viewer.activeChannelId ? `ch:${viewer.activeChannelId}` : ''].filter(Boolean);
  if (id) {
    const placeholders = keys.map(() => '?').join(',');
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_viewer_id IN (${placeholders})`).run(id, ...keys);
  } else if (keys.length) {
    const placeholders = keys.map(() => '?').join(',');
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE recipient_viewer_id IN (${placeholders})`).run(...keys);
  }
  res.json({ ok: true });
});

router.get('/videos/:id/superchats', (req, res) => {
  const rows = db.prepare('SELECT * FROM super_chats WHERE video_id = ? ORDER BY created_at DESC LIMIT 50').all(req.params.id);
  res.json({
    superChats: rows.map((r) => ({
      id: r.id,
      senderName: r.sender_name,
      amountLabel: r.amount_label,
      color: r.color,
      message: r.message,
      publishedText: timeAgo(r.created_at),
      createdAt: r.created_at
    }))
  });
});

router.post('/videos/:id/superchats', (req, res) => {
  const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!video) return res.status(404).json({ error: 'Video not found' });
  const viewer = resolveViewerContext(req, video.channel_id);
  if (viewer.isOwner) {
    return res.status(400).json({ error: 'Creators cannot send Super Thanks / Super Chat to their own video.' });
  }
  const ch = db.prepare('SELECT studio_settings_json FROM channels WHERE id = ?').get(video.channel_id);
  const st = safeParseJson(ch?.studio_settings_json, {});
  if (st.supporterPerks && st.supporterPerks.superThanksEnabled === false && st.supporterPerks.superChatEnabled === false) {
    return res.status(403).json({ error: 'Creator has disabled Super Chat / Super Thanks on this channel.' });
  }

  const allowedTiers = {
    '$2': '#1e88e5',
    '$5': '#00bfa5',
    '$10': '#ffb300',
    '$20': '#e65100',
    '$50': '#d81b60'
  };
  const amountLabel = allowedTiers[req.body?.amountLabel] ? req.body.amountLabel : '$5';
  const color = allowedTiers[amountLabel];
  const message = String(req.body?.message || '').trim().slice(0, 300);
  const activeCh = viewer.activeChannelId ? db.prepare('SELECT name FROM channels WHERE id = ?').get(viewer.activeChannelId) : null;
  const senderName = String(req.body?.senderName || activeCh?.name || 'Supporter').slice(0, 60);
  const id = `sc_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();

  db.prepare(`
    INSERT INTO super_chats (id, video_id, channel_id, sender_viewer_id, sender_name, amount_label, color, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, video.id, video.channel_id, viewer.viewerIdForActions, senderName, amountLabel, color, message, now);

  res.status(201).json({
    superChat: { id, senderName, amountLabel, color, message, publishedText: 'Just now', createdAt: now }
  });
});

module.exports = router;
module.exports.notifySubscribersOfUpload = notifySubscribersOfUpload;
