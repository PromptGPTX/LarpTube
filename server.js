const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

const { getRuntimeConfig } = require('./src/env');
const { db } = require('./src/db');

const mediaRoutes = require('./src/routes/media');
const channelRoutes = require('./src/routes/channels');
const musicRoutes = require('./src/routes/music');
const kidsRoutes = require('./src/routes/kids');
const communityRoutes = require('./src/routes/community');
const commentRoutes = require('./src/routes/comments');
const libraryRoutes = require('./src/routes/library');
const authRoutes = require('./src/routes/auth');
const officialAuth = require('./src/routes/officialAuth');
const apiV1Routes = require('./src/routes/apiV1');
const notificationRoutes = require('./src/routes/notifications');
const { notifySubscribersOfUpload } = require('./src/routes/notifications');
const { HAS_FFMPEG } = require('./src/mediaTools');
const { getBaseUrl, injectSeoIntoHtml, generateSitemapXml } = require('./src/seo');
const { canViewerAccessVideo } = require('./src/viewer');

const cfg = getRuntimeConfig();
const PORT_MAIN = cfg.ports.main;
const PORT_KIDS = cfg.ports.kids;
const PORT_MUSIC = cfg.ports.music;
const PORT_STUDIO = cfg.ports.studio;

const PUBLIC_DIR = path.join(__dirname, 'public');
const KIDS_DIR = path.join(__dirname, 'apps', 'kids');
const MUSIC_DIR = path.join(__dirname, 'apps', 'music');
const STUDIO_DIR = path.join(__dirname, 'apps', 'studio');
const UPLOADS_DIR = cfg.uploadsDir;

[PUBLIC_DIR, KIDS_DIR, MUSIC_DIR, STUDIO_DIR, UPLOADS_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));

function resolveAppRedirect(req, appKey, defaultPort) {
  const freshCfg = getRuntimeConfig();
  if (freshCfg.publicUrls[appKey]) return freshCfg.publicUrls[appKey];
  const hostOnly = String(req.headers.host || 'localhost:3000').split(':')[0].replace(/[^\w.-]/g, '');
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = req.secure || fwdProto === 'https' ? 'https' : 'http';
  return `${proto}://${hostOnly}:${defaultPort}`;
}

function isLocalSuiteOrigin(origin = '') {
  try {
    const u = new URL(origin);
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') &&
      [String(PORT_MAIN), String(PORT_KIDS), String(PORT_MUSIC), String(PORT_STUDIO)].includes(String(u.port || '80'));
  } catch {
    return false;
  }
}

function publishDueScheduledVideos() {
  const due = db.prepare(`
    SELECT * FROM videos
    WHERE visibility = 'private' AND scheduled_at != ''
  `).all();
  const now = Date.now();
  for (const row of due) {
    const ts = Date.parse(row.scheduled_at);
    if (Number.isFinite(ts) && ts <= now) {
      db.prepare("UPDATE videos SET visibility = 'public' WHERE id = ?").run(row.id);
      notifySubscribersOfUpload(row.channel_id, { ...row, visibility: 'public' });
    }
  }
}

setInterval(() => {
  try { publishDueScheduledVideos(); } catch { /* ignore */ }
}, 30000).unref();

function createApp(appName, staticDir, port, fallbackRedirects = null) {
  const app = express();
  app.set('trust proxy', 1);

  // Strict CORS handling: never combine wildcard '*' with Allow-Credentials: true;
  // handle multi-origin CORS_ORIGINS list cleanly by echoing only the matched request Origin.
  app.use((req, res, next) => {
    const freshCfg = getRuntimeConfig();
    const reqOrigin = req.headers.origin;
    const allowList = freshCfg.corsOriginsList;

    if (reqOrigin) {
      if (allowList.includes(reqOrigin) || (allowList.includes('*') && isLocalSuiteOrigin(reqOrigin))) {
        res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      } else if (allowList.includes('*')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
    } else if (allowList.includes('*')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, x-larptube-visitor');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  app.use('/uploads', (req, res, next) => {
    if (/\.(svg|svgz|html|htm)$/i.test(req.path)) {
      return res.status(403).type('text/plain').send('Blocked unsafe active content.');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  }, express.static(UPLOADS_DIR));

  app.use(express.static(staticDir, {
    index: false,
    setHeaders: (res, filePath) => {
      if (/\.(js|css|html)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store');
      }
    }
  }));

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    if (appName === 'LarpTube Studio') {
      return res.send('User-agent: *\nDisallow: /\n');
    }
    const baseUrl = getBaseUrl(req, port, appName);
    res.send([
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/',
      'Disallow: /results',
      'Disallow: /feed/',
      `Sitemap: ${baseUrl}/sitemap.xml`
    ].join('\n'));
  });

  app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml');
    res.send(generateSitemapXml(getBaseUrl(req, port, appName), appName));
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      platform: appName,
      siteName: getRuntimeConfig().site.name,
      port,
      ffmpegAvailable: HAS_FFMPEG,
      uptimeSeconds: Math.floor(process.uptime())
    });
  });

  if (appName === 'LarpTube') {
    app.get('/embed/:id', (req, res) => {
      const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
      if (!row) return res.status(404).send('Video not found');
      if (!row.allow_embedding) return res.status(403).send('Embedding is disabled by the video owner.');
      const access = canViewerAccessVideo(row, req);
      if (!access.allowed) return res.status(access.status).send(access.error || 'Unavailable');
      const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      const start = Math.max(0, Number(req.query.t || 0));
      res.type('text/html').send(`<!doctype html><html><head><meta charset="utf-8" /><title>${esc(row.title)} | ${esc(cfg.site.name)}</title>
        <style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}video{width:100%;height:100%;object-fit:contain}</style></head>
        <body><video controls playsinline ${row.thumbnail_url ? `poster="${esc(row.thumbnail_url)}"` : ''} src="/api/stream/${encodeURIComponent(row.id)}${start ? `#t=${start}` : ''}"></video></body></html>`);
    });
  }

  // Hidden Official Channel 5-Step Verification Page when configured in .env
  if (cfg.officialChannel.enabled && cfg.officialChannel.pageLink) {
    app.get(cfg.officialChannel.pageLink, officialAuth.handlePortalPage);
  }

  app.use('/api', mediaRoutes);
  app.use('/api', channelRoutes);
  app.use('/api', musicRoutes);
  app.use('/api', kidsRoutes);
  app.use('/api', communityRoutes);
  app.use('/api', commentRoutes);
  app.use('/api', libraryRoutes);
  app.use('/api', authRoutes);
  app.use('/api', officialAuth.router);
  app.use('/api', apiV1Routes);
  app.use('/api', notificationRoutes);

  if (typeof fallbackRedirects === 'function') {
    fallbackRedirects(app);
  }

  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    const idx = path.join(staticDir, 'index.html');
    if (!fs.existsSync(idx)) return res.status(404).send(`${appName} not built yet.`);
    const rawHtml = fs.readFileSync(idx, 'utf8');
    res.type('text/html').send(injectSeoIntoHtml(rawHtml, req, appName, port));
  });

  app.use((err, _req, res, _next) => {
    console.error(`[${appName} Error]`, err);
    res.status(err.status || 500).json({ error: err.message || 'Internal Server Error' });
  });

  return app;
}

const appMain = createApp('LarpTube', PUBLIC_DIR, PORT_MAIN, (app) => {
  app.get('/kids', (req, res) => res.redirect(resolveAppRedirect(req, 'kids', PORT_KIDS)));
  app.get('/music', (req, res) => res.redirect(resolveAppRedirect(req, 'music', PORT_MUSIC)));
  app.get('/studio', (req, res) => res.redirect(resolveAppRedirect(req, 'studio', PORT_STUDIO)));
});

const appKids = createApp('LarpTube Kids', KIDS_DIR, PORT_KIDS);
const appMusic = createApp('LarpTube Music', MUSIC_DIR, PORT_MUSIC);
const appStudio = createApp('LarpTube Studio', STUDIO_DIR, PORT_STUDIO);

appMain.listen(PORT_MAIN, () => console.log(`LarpTube Main running at http://localhost:${PORT_MAIN}`));
appKids.listen(PORT_KIDS, () => console.log(`LarpTube Kids running at http://localhost:${PORT_KIDS}`));
appMusic.listen(PORT_MUSIC, () => console.log(`LarpTube Music running at http://localhost:${PORT_MUSIC}`));
appStudio.listen(PORT_STUDIO, () => console.log(`LarpTube Studio running at http://localhost:${PORT_STUDIO}`));
