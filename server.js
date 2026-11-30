const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

const { getRuntimeConfig } = require('./src/env');
require('./src/db');

const mediaRoutes = require('./src/routes/media');
const channelRoutes = require('./src/routes/channels');
const musicRoutes = require('./src/routes/music');
const kidsRoutes = require('./src/routes/kids');
const communityRoutes = require('./src/routes/community');
const commentRoutes = require('./src/routes/comments');
const libraryRoutes = require('./src/routes/library');
const authRoutes = require('./src/routes/auth');
const apiV1Routes = require('./src/routes/apiV1');
const { HAS_FFMPEG } = require('./src/mediaTools');
const { getBaseUrl, injectSeoIntoHtml, generateSitemapXml } = require('./src/seo');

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

function createApp(appName, staticDir, port, fallbackRedirects = null) {
  const app = express();
  app.set('trust proxy', 1);

  // Allow cross-port API & static media access cleanly across 3000-3003 (and configured CORS origins)
  app.use((req, res, next) => {
    const reqOrigin = req.headers.origin;
    const allowOrigin = cfg.corsOrigins === '*' ? (reqOrigin || '*') : cfg.corsOrigins;
    res.setHeader('Access-Control-Allow-Origin', allowOrigin);
    if (reqOrigin) res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, x-larptube-visitor');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  app.use('/uploads', express.static(UPLOADS_DIR));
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
    const baseUrl = getBaseUrl(req, port);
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
    res.send(generateSitemapXml(getBaseUrl(req, port), appName));
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      platform: appName,
      port,
      ffmpegAvailable: HAS_FFMPEG,
      uptimeSeconds: Math.floor(process.uptime())
    });
  });

  app.use('/api', mediaRoutes);
  app.use('/api', channelRoutes);
  app.use('/api', musicRoutes);
  app.use('/api', kidsRoutes);
  app.use('/api', communityRoutes);
  app.use('/api', commentRoutes);
  app.use('/api', libraryRoutes);
  app.use('/api', authRoutes);
  app.use('/api', apiV1Routes);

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
  app.get('/kids', (req, res) => res.redirect(`http://${(req.headers.host || 'localhost').split(':')[0]}:${PORT_KIDS}`));
  app.get('/music', (req, res) => res.redirect(`http://${(req.headers.host || 'localhost').split(':')[0]}:${PORT_MUSIC}`));
  app.get('/studio', (req, res) => res.redirect(`http://${(req.headers.host || 'localhost').split(':')[0]}:${PORT_STUDIO}`));
});

const appKids = createApp('LarpTube Kids', KIDS_DIR, PORT_KIDS);
const appMusic = createApp('LarpTube Music', MUSIC_DIR, PORT_MUSIC);
const appStudio = createApp('LarpTube Studio', STUDIO_DIR, PORT_STUDIO);

appMain.listen(PORT_MAIN, () => console.log(`LarpTube Main running at http://localhost:${PORT_MAIN}`));
appKids.listen(PORT_KIDS, () => console.log(`LarpTube Kids running at http://localhost:${PORT_KIDS}`));
appMusic.listen(PORT_MUSIC, () => console.log(`LarpTube Music running at http://localhost:${PORT_MUSIC}`));
appStudio.listen(PORT_STUDIO, () => console.log(`LarpTube Studio running at http://localhost:${PORT_STUDIO}`));
