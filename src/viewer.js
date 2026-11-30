const { getSettings } = require('./db');

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

/**
 * Resolves the active channel ID plus a stable unique viewer key so views are
 * deduplicated (1 unique viewer = max 1 view across refreshes) and never counted
 * when the video owner watches their own video.
 */
function resolveViewerContext(req, targetOwnerChannelId = '') {
  const settings = getSettings();
  const activeChannelId = String(settings.active_channel_id || '').trim();
  const isOwner = Boolean(activeChannelId && targetOwnerChannelId && activeChannelId === targetOwnerChannelId);

  const hdrVisitor = String(req?.headers?.['x-larptube-visitor'] || '').trim().slice(0, 80);
  const cookies = parseCookies(req?.headers?.cookie || '');
  const cookieVisitor = String(cookies.lt_visitor || '').trim().slice(0, 80);
  const rawIp = String(req?.ip || req?.socket?.remoteAddress || 'local').replace(/[^a-zA-Z0-9_.:-]/g, '');

  const visitorToken = hdrVisitor || cookieVisitor || `ip_${rawIp}`;
  const viewerKey = activeChannelId ? `ch:${activeChannelId}` : `vis:${visitorToken}`;

  return {
    settings,
    activeChannelId,
    viewerIdForActions: activeChannelId || 'DEFAULT_VIEWER',
    viewerKey,
    isOwner
  };
}

module.exports = {
  resolveViewerContext
};
