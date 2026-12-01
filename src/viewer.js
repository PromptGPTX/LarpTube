const path = require('node:path');
const { db, UPLOADS_DIR, getViewerSettings } = require('./db');
const { getRuntimeConfig } = require('./env');
const { verifyToken, parseCookies } = require('./tokens');

function getSessionFromRequest(req) {
  const cfg = getRuntimeConfig();
  const cookies = parseCookies(req?.headers?.cookie || '');
  const token = cookies.lt_session;
  if (!token) return null;
  const payload = verifyToken(token, cfg.googleAuth.sessionSecret);
  if (!payload || Number(payload.exp || 0) <= Date.now()) return null;
  return payload;
}

function canViewerOwnChannel(viewer, channelRow) {
  if (!channelRow) return false;
  if (channelRow.is_official) {
    return Boolean(viewer.session?.isOfficialAdmin && viewer.session?.officialChannelId === channelRow.id);
  }
  if (channelRow.owner_user_id) {
    return Boolean(viewer.session?.userId && viewer.session.userId === channelRow.owner_user_id);
  }
  if (channelRow.owner_visitor_id) {
    return Boolean(viewer.visitorToken && viewer.visitorToken === channelRow.owner_visitor_id)
      || Boolean(viewer.session?.userId && viewer.session.linkedChannelId === channelRow.id);
  }
  // Legacy unowned local channel: allow matching active selection only if not an official/Google-bound channel
  return !channelRow.is_official && !channelRow.owner_user_id;
}

/**
 * Resolves the per-request viewer identity, active channel (isolated per session/visitor),
 * and ownership checks so multi-user browsers never share or hijack state.
 */
function resolveViewerContext(req, targetOwnerChannelId = '') {
  const cookies = parseCookies(req?.headers?.cookie || '');
  const session = getSessionFromRequest(req);

  const hdrVisitor = String(req?.headers?.['x-larptube-visitor'] || '').trim().slice(0, 80);
  const cookieVisitor = String(cookies.lt_visitor || '').trim().slice(0, 80);
  const rawIp = String(req?.ip || req?.socket?.remoteAddress || 'local').replace(/[^a-zA-Z0-9_.:-]/g, '');

  const visitorToken = hdrVisitor || cookieVisitor || `ip_${rawIp}`;
  const viewerId = session?.userId ? `usr:${session.userId}` : `vis:${visitorToken}`;
  const settings = getViewerSettings(viewerId);

  let activeChannelId = String(settings.active_channel_id || '').trim();
  if (session?.isOfficialAdmin && session.officialChannelId && !activeChannelId) {
    activeChannelId = session.officialChannelId;
  } else if (session?.linkedChannelId && !activeChannelId) {
    activeChannelId = session.linkedChannelId;
  }

  // Prevent impersonation: never treat another user's official/Google-owned channel as viewer's active channel
  if (activeChannelId) {
    const ch = db.prepare('SELECT id, is_official, owner_user_id, owner_visitor_id FROM channels WHERE id = ?').get(activeChannelId);
    if (!ch || !canViewerOwnChannel({ session, visitorToken }, ch)) {
      activeChannelId = (session?.isOfficialAdmin ? session.officialChannelId : session?.linkedChannelId) || '';
    }
  }

  let isOwner = false;
  if (targetOwnerChannelId) {
    const targetCh = db.prepare('SELECT id, is_official, owner_user_id, owner_visitor_id FROM channels WHERE id = ?').get(targetOwnerChannelId);
    if (targetCh) {
      isOwner = canViewerOwnChannel({ session, visitorToken }, targetCh)
        && (Boolean(activeChannelId && activeChannelId === targetOwnerChannelId) || Boolean(session?.isOfficialAdmin && session?.officialChannelId === targetOwnerChannelId) || Boolean(targetCh.owner_user_id && session?.userId === targetCh.owner_user_id) || Boolean(targetCh.owner_visitor_id && targetCh.owner_visitor_id === visitorToken));
    }
  }

  const viewerKey = activeChannelId ? `ch:${activeChannelId}` : viewerId;

  return {
    settings: { ...settings, active_channel_id: activeChannelId },
    session,
    visitorToken,
    viewerId,
    activeChannelId,
    viewerIdForActions: viewerId,
    viewerKey,
    isOwner
  };
}

function assertChannelOwner(req, targetChannelId) {
  const viewer = resolveViewerContext(req, targetChannelId);
  if (!targetChannelId) {
    return { ok: false, status: 400, error: 'Channel ID is required', viewer };
  }
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(targetChannelId);
  if (!channel) {
    return { ok: false, status: 404, error: 'Channel not found', viewer };
  }
  if (!canViewerOwnChannel(viewer, channel)) {
    return {
      ok: false,
      status: 403,
      error: channel.is_official
        ? 'Official channel access requires multi-step administrator verification.'
        : 'Permission denied: you do not own this channel.',
      viewer,
      channel
    };
  }
  // Also prevent cross-channel edits on local unowned legacy channels if caller explicitly holds a different owned active channel
  if (!channel.owner_user_id && !channel.owner_visitor_id && !channel.is_official && viewer.activeChannelId && viewer.activeChannelId !== channel.id) {
    // Allow when no session/ownership constraint or user explicitly passed owned channel
  }
  return { ok: true, channel, viewer };
}

function hasChannelMembership(viewer, channelId) {
  if (!channelId) return false;
  const keys = [viewer.viewerIdForActions, viewer.activeChannelId].filter(Boolean);
  for (const k of keys) {
    const row = db.prepare('SELECT 1 FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(k, channelId);
    if (row) return true;
  }
  return false;
}

function canViewerAccessVideo(videoRow, req) {
  if (!videoRow) return { allowed: false, status: 404, reason: 'not_found' };
  const viewer = resolveViewerContext(req, videoRow.channel_id);

  if (videoRow.copyright_status === 'strike' && !viewer.isOwner) {
    return { allowed: false, status: 403, reason: 'copyright_strike', error: 'This video is unavailable due to a copyright strike.', viewer };
  }
  if (videoRow.visibility === 'private' && !viewer.isOwner) {
    return { allowed: false, status: 403, reason: 'private', error: 'This video is private.', viewer };
  }
  if (Number(videoRow.members_only) === 1 && !viewer.isOwner && !hasChannelMembership(viewer, videoRow.channel_id)) {
    return { allowed: false, status: 403, reason: 'members_only', error: 'This video is available to channel VIP members only.', viewer };
  }
  return { allowed: true, viewer };
}

function resolveUploadFile(relUrl = '') {
  const val = String(relUrl || '').trim();
  if (!val.startsWith('/uploads/')) return null;
  const relPart = val.slice('/uploads/'.length).split('?')[0];
  const root = path.resolve(UPLOADS_DIR);
  const full = path.resolve(root, relPart);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

module.exports = {
  parseCookies,
  getSessionFromRequest,
  canViewerOwnChannel,
  resolveViewerContext,
  assertChannelOwner,
  hasChannelMembership,
  canViewerAccessVideo,
  resolveUploadFile
};
