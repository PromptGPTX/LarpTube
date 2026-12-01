const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT_DIR = path.join(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function loadEnvFile(filePath = ENV_PATH) {
  if (!fs.existsSync(filePath)) return {};
  const loaded = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    let val = cleaned.slice(eqIdx + 1).trim();
    if (!key) continue;
    val = stripInlineComment(val);
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1).replace(/\\n/g, '\n');
    }
    loaded[key] = val;
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  return loaded;
}

loadEnvFile();

function parseBool(v, def = false) {
  if (v === undefined || v === null || v === '') return def;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return def;
}

function parseList(v = '') {
  return String(v || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function resolveDir(envKey, defaultRel) {
  const raw = (process.env[envKey] || '').trim();
  if (!raw) return path.join(ROOT_DIR, defaultRel);
  return path.isAbsolute(raw) ? raw : path.resolve(ROOT_DIR, raw);
}

function firstEnv(...names) {
  for (const name of names) {
    const val = process.env[name];
    if (val !== undefined && String(val).trim() !== '') return String(val).trim();
  }
  return '';
}

let cachedPersistentSecret = '';
function getOrCreateSessionSecret(dataDir) {
  const explicit = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (explicit) return explicit;
  if (cachedPersistentSecret) return cachedPersistentSecret;

  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const secretFile = path.join(dataDir, '.session_secret');
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf8').trim();
      if (existing.length >= 32) {
        cachedPersistentSecret = existing;
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    cachedPersistentSecret = generated;
    return generated;
  } catch {
    cachedPersistentSecret = crypto.createHash('sha256').update(`larptube-fallback:${ROOT_DIR}`).digest('hex');
    return cachedPersistentSecret;
  }
}

function normalizeRouteSlug(rawSlug) {
  const trimmed = String(rawSlug || '').trim();
  if (!trimmed) return '';
  const noQuery = trimmed.split('?')[0].split('#')[0].trim();
  if (!noQuery) return '';
  const prefixed = noQuery.startsWith('/') ? noQuery : `/${noQuery}`;
  return prefixed.replace(/\/+$/, '') || '';
}

function getRuntimeConfig() {
  const portMain = Number(process.env.PORT_MAIN || process.env.PORT) || 3000;
  const portKids = Number(process.env.PORT_KIDS) || 3001;
  const portMusic = Number(process.env.PORT_MUSIC) || 3002;
  const portStudio = Number(process.env.PORT_STUDIO) || 3003;

  const dataDir = resolveDir('DATA_DIR', 'data');
  const corsRaw = (process.env.CORS_ORIGINS || '*').trim();
  const corsOriginsList = parseList(corsRaw);

  const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const googleRedirectUri = (process.env.GOOGLE_REDIRECT_URI || '').trim()
    || `http://localhost:${portMain}/api/auth/google/callback`;

  const siteName = firstEnv('SITE_NAME', 'Name') || 'LarpTube';
  const siteShortName = firstEnv('SITE_SHORT_NAME', 'Short Name') || 'LT';

  const offLink = normalizeRouteSlug(firstEnv('OFFICIAL_CHANNEL_PAGE_LINK', 'Offcial Channel Page Link', 'Official Channel Page Link'));
  const offPassword = firstEnv('OFFICIAL_CHANNEL_PASSWORD', 'Ofcial Channel Password', 'Official Channel Password');
  const offEmail = firstEnv('OFFICIAL_CHANNEL_EMAIL', 'Offcial Channel Email', 'Official Channel Email');
  const offUsername = firstEnv('OFFICIAL_CHANNEL_USERNAME', 'Offcial Channel Username', 'Official Channel Username') || siteName;
  const offSecretWord = firstEnv('OFFICIAL_CHANNEL_SECRET_WORD', 'Secret Word');

  return {
    rootDir: ROOT_DIR,
    site: {
      name: siteName,
      shortName: siteShortName
    },
    ports: {
      main: portMain,
      kids: portKids,
      music: portMusic,
      studio: portStudio
    },
    publicUrls: {
      main: (process.env.PUBLIC_URL_MAIN || '').trim().replace(/\/+$/, ''),
      kids: (process.env.PUBLIC_URL_KIDS || '').trim().replace(/\/+$/, ''),
      music: (process.env.PUBLIC_URL_MUSIC || '').trim().replace(/\/+$/, ''),
      studio: (process.env.PUBLIC_URL_STUDIO || '').trim().replace(/\/+$/, '')
    },
    corsOrigins: corsRaw,
    corsOriginsList: corsOriginsList.length ? corsOriginsList : ['*'],
    dataDir,
    dbPath: (process.env.DB_PATH || '').trim()
      ? (path.isAbsolute(process.env.DB_PATH.trim()) ? process.env.DB_PATH.trim() : path.resolve(ROOT_DIR, process.env.DB_PATH.trim()))
      : path.join(dataDir, 'larptube.db'),
    uploadsDir: resolveDir('UPLOADS_DIR', 'uploads'),
    maxUploadMb: Math.max(50, Number(process.env.MAX_UPLOAD_MB) || 2048),
    googleAuth: {
      enabled: Boolean(googleClientId && googleClientSecret) && parseBool(process.env.GOOGLE_AUTH_ENABLED, true),
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      redirectUri: googleRedirectUri,
      scopes: (process.env.GOOGLE_AUTH_SCOPES || 'openid email profile').trim(),
      sessionSecret: getOrCreateSessionSecret(dataDir)
    },
    youtubeApi: {
      apiKey: (process.env.YOUTUBE_API_KEY || '').trim(),
      enabled: Boolean((process.env.YOUTUBE_API_KEY || '').trim())
    },
    developerApi: {
      enabled: parseBool(process.env.LARPTUBE_API_ENABLED, true),
      requireKey: parseBool(process.env.LARPTUBE_API_REQUIRE_KEY, false),
      envKeys: parseList(process.env.LARPTUBE_API_KEYS || ''),
      rateLimitPerMin: Math.max(10, Number(process.env.LARPTUBE_API_RATE_LIMIT) || 120),
      webhookUrl: (process.env.LARPTUBE_WEBHOOK_URL || '').trim(),
      webhookSecret: (process.env.LARPTUBE_WEBHOOK_SECRET || '').trim()
    },
    officialChannel: {
      enabled: Boolean(offLink && offEmail && offPassword && offSecretWord),
      pageLink: offLink,
      email: offEmail,
      username: offUsername.replace(/^@/, ''),
      password: offPassword,
      secretWord: offSecretWord
    },
    smtp: {
      host: (process.env.SMTP_HOST || '').trim(),
      port: Number(process.env.SMTP_PORT) || 587,
      secure: parseBool(process.env.SMTP_SECURE, false),
      user: (process.env.SMTP_USER || '').trim(),
      pass: (process.env.SMTP_PASS || '').trim(),
      from: (process.env.SMTP_FROM || '').trim() || (process.env.SMTP_USER || 'no-reply@larptube.local').trim()
    }
  };
}

module.exports = {
  ROOT_DIR,
  ENV_PATH,
  loadEnvFile,
  parseBool,
  parseList,
  getRuntimeConfig
};
