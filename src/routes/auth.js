const express = require('express');
const crypto = require('node:crypto');
const { db, DEFAULT_STUDIO_SETTINGS, getViewerSettings, updateViewerSettings } = require('../db');
const { getRuntimeConfig } = require('../env');
const { signToken, verifyToken, parseCookies } = require('../tokens');
const { resolveViewerContext } = require('../viewer');

const router = express.Router();

function resolveReturnBase(req, fromApp = 'main') {
  const cfg = getRuntimeConfig();
  const host = (req.headers.host || `localhost:${cfg.ports.main}`).split(':')[0];
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const map = {
    main: cfg.publicUrls.main || `${proto}://${host}:${cfg.ports.main}`,
    kids: cfg.publicUrls.kids || `${proto}://${host}:${cfg.ports.kids}`,
    music: cfg.publicUrls.music || `${proto}://${host}:${cfg.ports.music}`,
    studio: cfg.publicUrls.studio || `${proto}://${host}:${cfg.ports.studio}`
  };
  return map[fromApp] || map.main;
}

function buildSessionCookieAttr(name, value, maxAgeSec, req) {
  const cookieDomain = (process.env.COOKIE_DOMAIN || '').trim();
  const isHttps = req?.secure || String(req?.headers?.['x-forwarded-proto'] || '').includes('https');
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (cookieDomain) parts.push(`Domain=${cookieDomain}`);
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function ensureChannelForGoogleUser(profile) {
  const sub = String(profile.id || profile.sub || '');
  const now = Date.now();
  const existingUser = db.prepare("SELECT * FROM users_auth WHERE provider = 'google' AND provider_sub = ?").get(sub);
  const userId = existingUser?.id || `usr_g_${crypto.createHash('sha1').update(sub).digest('hex').slice(0, 12)}`;

  let channelId = existingUser?.linked_channel_id || '';
  if (channelId && !db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId)) {
    channelId = '';
  }

  if (!channelId) {
    const cleanName = String(profile.name || profile.email?.split('@')[0] || 'Google Creator').trim().slice(0, 60);
    const baseSlug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'creator';
    let handle = `@${baseSlug}`;
    let suffix = 1;
    while (db.prepare('SELECT 1 FROM channels WHERE LOWER(handle) = LOWER(?)').get(handle)) {
      handle = `@${baseSlug}${suffix++}`;
    }
    channelId = `LT_G_${crypto.createHash('sha1').update(sub).digest('hex').slice(0, 10).toUpperCase()}`;
    const existingById = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
    if (!existingById) {
      db.prepare(`
        INSERT INTO channels (
          id, name, handle, avatar, bio, country, links_json, layout_json,
          membership_tiers_json, custom_emojis_json, studio_settings_json,
          subscribers_count, base_subscribers_count, owner_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'Global', '[]', ?, ?, ?, ?, 0, 0, ?, ?, ?)
      `).run(
        channelId,
        cleanName,
        handle,
        String(profile.picture || ''),
        `Creator channel linked with ${profile.email || 'Google Account'}`,
        JSON.stringify({
          show_uploads_shelf: true,
          show_shorts_shelf: true,
          show_music_shelf: true,
          show_posts_shelf: true,
          show_playlists_shelf: true,
          show_membership_tab: true
        }),
        JSON.stringify([
          {
            id: 'tier_member',
            name: `${cleanName} Member`,
            badge: 'Member',
            color: '#2ba640',
            perks: ['Loyalty badge next to your name in comments', 'Custom channel emojis unlocked', 'Members-only community posts & polls']
          }
        ]),
        JSON.stringify([
          { code: ':fire:', label: 'Fire', symbol: '🔥' },
          { code: ':star:', label: 'Star', symbol: '⭐' }
        ]),
        JSON.stringify(DEFAULT_STUDIO_SETTINGS),
        userId,
        now,
        now
      );
    } else {
      db.prepare("UPDATE channels SET owner_user_id = COALESCE(NULLIF(owner_user_id, ''), ?) WHERE id = ?").run(userId, channelId);
    }
  }

  db.prepare(`
    INSERT INTO users_auth (id, provider, provider_sub, email, name, avatar, linked_channel_id, created_at, last_login_at)
    VALUES (?, 'google', ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_sub) DO UPDATE SET
      email = excluded.email,
      name = excluded.name,
      avatar = excluded.avatar,
      linked_channel_id = CASE WHEN users_auth.linked_channel_id != '' THEN users_auth.linked_channel_id ELSE excluded.linked_channel_id END,
      last_login_at = excluded.last_login_at
  `).run(
    userId,
    sub,
    String(profile.email || ''),
    String(profile.name || ''),
    String(profile.picture || ''),
    channelId,
    now,
    now
  );

  // Store active_channel_id strictly per authenticated user (never overwrites global default settings)
  updateViewerSettings(`usr:${userId}`, { active_channel_id: channelId });
  return {
    user: db.prepare('SELECT id, provider, email, name, avatar, linked_channel_id, created_at, last_login_at FROM users_auth WHERE id = ?').get(userId),
    channelId
  };
}

router.get('/auth/status', (req, res) => {
  const cfg = getRuntimeConfig();
  const viewer = resolveViewerContext(req);

  let user = null;
  if (viewer.session?.userId) {
    user = db.prepare('SELECT id, provider, email, name, avatar, linked_channel_id, last_login_at FROM users_auth WHERE id = ?').get(viewer.session.userId) || null;
  }

  res.json({
    siteName: cfg.site.name,
    siteShortName: cfg.site.shortName,
    googleConfigured: Boolean(cfg.googleAuth.clientId && cfg.googleAuth.clientSecret),
    googleAuthEnabled: cfg.googleAuth.enabled,
    redirectUri: cfg.googleAuth.redirectUri,
    scopes: cfg.googleAuth.scopes,
    youtubeApiConfigured: cfg.youtubeApi.enabled,
    developerApiEnabled: cfg.developerApi.enabled,
    developerApiRequireKey: cfg.developerApi.requireKey,
    authenticated: Boolean(user || viewer.session?.isOfficialAdmin),
    isOfficialAdmin: Boolean(viewer.session?.isOfficialAdmin),
    user,
    activeChannelId: viewer.activeChannelId || ''
  });
});

router.get('/auth/google', (req, res) => {
  const cfg = getRuntimeConfig();
  if (!cfg.googleAuth.enabled || !cfg.googleAuth.clientId || !cfg.googleAuth.clientSecret) {
    const wantsJson = String(req.headers.accept || '').includes('application/json');
    if (wantsJson) {
      return res.status(503).json({
        error: 'Google OAuth 2.0 is not configured in .env',
        requiredEnvVars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'],
        redirectUri: cfg.googleAuth.redirectUri
      });
    }
    return res.status(503).type('text/html').send(`
      <!doctype html><html><head><title>Configure Google OAuth - LarpTube</title>
      <style>body{font-family:system-ui,sans-serif;background:#0f0f0f;color:#f1f1f1;max-width:680px;margin:60px auto;padding:24px;line-height:1.6}
      code,pre{background:#1d1d1d;padding:3px 7px;border-radius:6px;color:#3ea6ff} pre{padding:14px;overflow:auto}
      a{color:#3ea6ff}</style></head><body>
      <h2>Google Sign-In is not configured yet</h2>
      <p>To enable <b>Sign in with Google</b> on your self-hosted LarpTube instance, set these variables in your <code>.env</code> file and restart:</p>
      <pre>GOOGLE_AUTH_ENABLED=true\nGOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com\nGOOGLE_CLIENT_SECRET=your-client-secret\nGOOGLE_REDIRECT_URI=${cfg.googleAuth.redirectUri}</pre>
      <p>See <code>docs/API_SETUP.md</code> for step-by-step Google Cloud Console instructions.</p>
      <p><a href="/">← Back to LarpTube</a></p></body></html>
    `);
  }

  const fromApp = ['main', 'studio', 'music', 'kids'].includes(req.query.from) ? String(req.query.from) : 'main';
  const nonce = crypto.randomBytes(16).toString('hex');
  const stateToken = signToken({ nonce, fromApp, ts: Date.now() }, cfg.googleAuth.sessionSecret);

  res.setHeader('Set-Cookie', buildSessionCookieAttr('lt_oauth_state', encodeURIComponent(nonce), 600, req));

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', cfg.googleAuth.clientId);
  authUrl.searchParams.set('redirect_uri', cfg.googleAuth.redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', cfg.googleAuth.scopes);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'select_account');
  authUrl.searchParams.set('state', stateToken);

  return res.redirect(authUrl.toString());
});

router.get('/auth/google/callback', async (req, res) => {
  const cfg = getRuntimeConfig();
  const returnBaseDefault = resolveReturnBase(req, 'main');

  if (req.query.error) {
    return res.redirect(`${returnBaseDefault}/?auth_error=${encodeURIComponent(String(req.query.error))}`);
  }

  const code = String(req.query.code || '');
  const stateToken = String(req.query.state || '');
  const statePayload = verifyToken(stateToken, cfg.googleAuth.sessionSecret);
  const cookies = parseCookies(req.headers.cookie || '');

  if (!code || !statePayload || statePayload.nonce !== cookies.lt_oauth_state || Date.now() - Number(statePayload.ts || 0) > 10 * 60 * 1000) {
    return res.status(400).send('Invalid or expired OAuth state. Please try signing in again.');
  }

  const targetBase = resolveReturnBase(req, statePayload.fromApp || 'main');

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.googleAuth.clientId,
        client_secret: cfg.googleAuth.clientSecret,
        redirect_uri: cfg.googleAuth.redirectUri,
        grant_type: 'authorization_code'
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
    }

    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileRes.json();
    if (!profileRes.ok || !profile.id) {
      throw new Error('Failed to fetch Google user profile');
    }

    const { user, channelId } = ensureChannelForGoogleUser(profile);
    const sessionToken = signToken(
      { userId: user.id, email: user.email, linkedChannelId: channelId, exp: Date.now() + 7 * 24 * 3600 * 1000 },
      cfg.googleAuth.sessionSecret
    );

    res.setHeader('Set-Cookie', [
      buildSessionCookieAttr('lt_session', encodeURIComponent(sessionToken), 7 * 24 * 3600, req),
      buildSessionCookieAttr('lt_oauth_state', '', 0, req)
    ]);
    return res.redirect(`${targetBase}/?auth=google_ok`);
  } catch (err) {
    return res.redirect(`${targetBase}/?auth_error=${encodeURIComponent(err.message || 'oauth_failed')}`);
  }
});

router.post('/auth/logout', (req, res) => {
  const viewer = resolveViewerContext(req);
  if (viewer.viewerId) {
    updateViewerSettings(viewer.viewerId, { active_channel_id: '' });
  }
  res.setHeader('Set-Cookie', buildSessionCookieAttr('lt_session', '', 0, req));
  res.json({ ok: true });
});

module.exports = router;
module.exports.buildSessionCookieAttr = buildSessionCookieAttr;
