const express = require('express');
const crypto = require('node:crypto');
const { db, getSettings, updateSettings } = require('../db');
const { getRuntimeConfig } = require('../env');
const { DEFAULT_STUDIO_SETTINGS } = require('../db');

const router = express.Router();

function base64UrlEncode(bufOrStr) {
  return Buffer.from(bufOrStr)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecode(str) {
  let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return Buffer.from(b64, 'base64').toString('utf8');
}

function signToken(payload, secret) {
  const data = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(crypto.createHmac('sha256', secret).update(data).digest());
  return `${data}.${sig}`;
}

function verifyToken(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = base64UrlEncode(crypto.createHmac('sha256', secret).update(data).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(base64UrlDecode(data));
  } catch {
    return null;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const seg of String(header).split(';')) {
    const idx = seg.indexOf('=');
    if (idx <= 0) continue;
    const k = seg.slice(0, idx).trim();
    const v = seg.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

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

function ensureChannelForGoogleUser(profile) {
  const sub = String(profile.id || profile.sub || '');
  const now = Date.now();
  const existingUser = db.prepare("SELECT * FROM users_auth WHERE provider = 'google' AND provider_sub = ?").get(sub);

  let channelId = existingUser?.linked_channel_id || '';
  if (channelId && !db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId)) {
    channelId = '';
  }

  if (!channelId) {
    const cleanName = String(profile.name || profile.email?.split('@')[0] || 'Google Creator').trim().slice(0, 60);
    let baseSlug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'creator';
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
          subscribers_count, base_subscribers_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'Global', '[]', ?, ?, ?, ?, 0, 0, ?, ?)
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
        now,
        now
      );
    }
  }

  const userId = existingUser?.id || `usr_g_${crypto.createHash('sha1').update(sub).digest('hex').slice(0, 12)}`;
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

  updateSettings({ active_channel_id: channelId });
  return {
    user: db.prepare('SELECT id, provider, email, name, avatar, linked_channel_id, created_at, last_login_at FROM users_auth WHERE id = ?').get(userId),
    channelId
  };
}

router.get('/auth/status', (req, res) => {
  const cfg = getRuntimeConfig();
  const cookies = parseCookies(req.headers.cookie || '');
  const settings = getSettings();

  let user = null;
  if (cookies.lt_session) {
    const payload = verifyToken(cookies.lt_session, cfg.googleAuth.sessionSecret);
    if (payload && payload.exp > Date.now() && payload.userId) {
      user = db.prepare('SELECT id, provider, email, name, avatar, linked_channel_id, last_login_at FROM users_auth WHERE id = ?').get(payload.userId) || null;
    }
  }

  res.json({
    googleConfigured: Boolean(cfg.googleAuth.clientId && cfg.googleAuth.clientSecret),
    googleAuthEnabled: cfg.googleAuth.enabled,
    redirectUri: cfg.googleAuth.redirectUri,
    scopes: cfg.googleAuth.scopes,
    youtubeApiConfigured: cfg.youtubeApi.enabled,
    developerApiEnabled: cfg.developerApi.enabled,
    developerApiRequireKey: cfg.developerApi.requireKey,
    authenticated: Boolean(user),
    user,
    activeChannelId: settings.active_channel_id || ''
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
  const statePayload = { nonce, fromApp, ts: Date.now() };
  const stateToken = signToken(statePayload, cfg.googleAuth.sessionSecret);

  res.setHeader('Set-Cookie', `lt_oauth_state=${encodeURIComponent(nonce)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`);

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

    const { user } = ensureChannelForGoogleUser(profile);
    const sessionToken = signToken(
      { userId: user.id, email: user.email, exp: Date.now() + 7 * 24 * 3600 * 1000 },
      cfg.googleAuth.sessionSecret
    );

    res.setHeader('Set-Cookie', [
      `lt_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}`,
      'lt_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
    ]);
    return res.redirect(`${targetBase}/?auth=google_ok`);
  } catch (err) {
    return res.redirect(`${targetBase}/?auth_error=${encodeURIComponent(err.message || 'oauth_failed')}`);
  }
});

router.post('/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', 'lt_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

module.exports = router;
