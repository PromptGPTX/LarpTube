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

// Ephemeral fallback session secret for local quickstart when AUTH_SESSION_SECRET is left blank.
const FALLBACK_SESSION_SECRET = crypto
  .createHash('sha256')
  .update(`larptube:${ROOT_DIR}:${process.pid}`)
  .digest('hex');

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

function getRuntimeConfig() {
  const portMain = Number(process.env.PORT_MAIN || process.env.PORT) || 3000;
  const portKids = Number(process.env.PORT_KIDS) || 3001;
  const portMusic = Number(process.env.PORT_MUSIC) || 3002;
  const portStudio = Number(process.env.PORT_STUDIO) || 3003;

  const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const googleRedirectUri = (process.env.GOOGLE_REDIRECT_URI || '').trim()
    || `http://localhost:${portMain}/api/auth/google/callback`;

  return {
    rootDir: ROOT_DIR,
    ports: {
      main: portMain,
      kids: portKids,
      music: portMusic,
      studio: portStudio
    },
    publicUrls: {
      main: (process.env.PUBLIC_URL_MAIN || '').trim(),
      kids: (process.env.PUBLIC_URL_KIDS || '').trim(),
      music: (process.env.PUBLIC_URL_MUSIC || '').trim(),
      studio: (process.env.PUBLIC_URL_STUDIO || '').trim()
    },
    corsOrigins: (process.env.CORS_ORIGINS || '*').trim(),
    dataDir: resolveDir('DATA_DIR', 'data'),
    dbPath: (process.env.DB_PATH || '').trim()
      ? (path.isAbsolute(process.env.DB_PATH.trim()) ? process.env.DB_PATH.trim() : path.resolve(ROOT_DIR, process.env.DB_PATH.trim()))
      : path.join(resolveDir('DATA_DIR', 'data'), 'larptube.db'),
    uploadsDir: resolveDir('UPLOADS_DIR', 'uploads'),
    maxUploadMb: Math.max(50, Number(process.env.MAX_UPLOAD_MB) || 2048),
    googleAuth: {
      enabled: Boolean(googleClientId && googleClientSecret) && parseBool(process.env.GOOGLE_AUTH_ENABLED, true),
      clientId: googleClientId,
      clientSecret: googleClientSecret,
      redirectUri: googleRedirectUri,
      scopes: (process.env.GOOGLE_AUTH_SCOPES || 'openid email profile').trim(),
      sessionSecret: (process.env.AUTH_SESSION_SECRET || '').trim() || FALLBACK_SESSION_SECRET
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
