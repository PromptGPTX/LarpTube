const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
require('./env');

const execFileAsync = promisify(execFile);

function resolveExecutable(envVar, binNames, extraCandidates = []) {
  const explicit = (process.env[envVar] || '').trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const isWin = process.platform === 'win32';
  const locator = isWin ? 'where.exe' : 'which';
  for (const name of binNames) {
    try {
      const out = execFileSync(locator, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (out && fs.existsSync(out)) return out;
    } catch { /* ignore */ }
  }

  for (const candidate of extraCandidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return '';
}

const BIN_DIR = path.join(__dirname, '..', 'bin');
const FFMPEG_PATH = resolveExecutable('FFMPEG_PATH', process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'], [
  path.join(BIN_DIR, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'Scripts', 'ffmpeg.exe') : '',
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python311', 'Scripts', 'ffmpeg.exe') : '',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  '/usr/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg'
]);
const HAS_FFMPEG = Boolean(FFMPEG_PATH && fs.existsSync(FFMPEG_PATH));

const YTDLP_PATH = resolveExecutable('YTDLP_PATH', process.platform === 'win32' ? ['yt-dlp.exe', 'yt-dlp'] : ['yt-dlp'], [
  path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'),
  '/usr/local/bin/yt-dlp',
  '/usr/bin/yt-dlp'
]);
const HAS_YTDLP = Boolean(YTDLP_PATH && fs.existsSync(YTDLP_PATH));

function formatSecondsToDuration(totalSec = 0) {
  const s = Math.max(0, Math.round(Number(totalSec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

async function inspectMediaTechnicalChecks(filePath) {
  const base = {
    status: 'passed',
    durationSeconds: 0,
    resolution: 'Unknown',
    videoCodec: '',
    audioCodec: '',
    hasAudio: false,
    hasVideo: false,
    issues: []
  };
  if (!HAS_FFMPEG || !fs.existsSync(filePath)) return base;

  try {
    const { stderr } = await execFileAsync(FFMPEG_PATH, ['-i', filePath]).catch((err) => ({ stderr: err.stderr || '' }));
    const raw = String(stderr || '');
    const durM = raw.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (durM) {
      base.durationSeconds = Math.round(Number(durM[1]) * 3600 + Number(durM[2]) * 60 + Number(durM[3]));
    }
    const vidM = raw.match(/Stream #[^\n]*Video:\s*([^,\s]+).*?,\s*(\d{2,5}x\d{2,5})/i);
    if (vidM) {
      base.hasVideo = true;
      base.videoCodec = vidM[1];
      base.resolution = vidM[2];
    }
    const audM = raw.match(/Stream #[^\n]*Audio:\s*([^,\s]+)/i);
    if (audM) {
      base.hasAudio = true;
      base.audioCodec = audM[1];
    }
    return base;
  } catch {
    return base;
  }
}

async function probeDurationSeconds(filePath) {
  const info = await inspectMediaTechnicalChecks(filePath);
  return info.durationSeconds || 0;
}

async function extractThumbnailFromVideo(videoPath, outImagePath, atSeconds = 1) {
  if (!HAS_FFMPEG || !fs.existsSync(videoPath)) return false;
  try {
    await execFileAsync(FFMPEG_PATH, [
      '-y',
      '-ss', String(Math.max(0, atSeconds)),
      '-i', videoPath,
      '-frames:v', '1',
      '-q:v', '3',
      outImagePath
    ]);
    return fs.existsSync(outImagePath);
  } catch {
    try {
      await execFileAsync(FFMPEG_PATH, [
        '-y',
        '-i', videoPath,
        '-frames:v', '1',
        '-q:v', '3',
        outImagePath
      ]);
      return fs.existsSync(outImagePath);
    } catch {
      return false;
    }
  }
}

async function extractMultipleThumbnails(videoPath, outDir, baseId, durationSeconds = 0) {
  if (!HAS_FFMPEG || !fs.existsSync(videoPath)) return [];
  const dur = Math.max(2, Number(durationSeconds || 0));
  const marks = [
    Math.min(1, dur * 0.1),
    Math.max(1, Math.floor(dur * 0.4)),
    Math.max(1, Math.floor(dur * 0.75))
  ];
  const candidates = [];
  for (let i = 0; i < marks.length; i++) {
    const fname = `thumb_${baseId}_${i}.jpg`;
    const full = path.join(outDir, fname);
    const ok = await extractThumbnailFromVideo(videoPath, full, marks[i]);
    if (ok) candidates.push(`/uploads/channels/${fname}`);
  }
  return [...new Set(candidates)];
}

async function convertToMp3(inputPath, outputMp3Path) {
  if (!HAS_FFMPEG) throw new Error('ffmpeg not found for MP3 conversion');
  if (fs.existsSync(outputMp3Path) && fs.statSync(outputMp3Path).size > 1000) return outputMp3Path;
  await execFileAsync(FFMPEG_PATH, ['-y', '-i', inputPath, '-vn', '-ab', '192k', '-f', 'mp3', outputMp3Path]);
  return outputMp3Path;
}

function srtToVtt(srtText = '') {
  const clean = String(srtText).replace(/\r\n/g, '\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return clean.trimStart().startsWith('WEBVTT') ? clean : `WEBVTT\n\n${clean}`;
}

function computeFileSha256Async(filePath) {
  return new Promise((resolve) => {
    if (!filePath || !fs.existsSync(filePath)) return resolve('');
    try {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', () => resolve(''));
    } catch {
      resolve('');
    }
  });
}

function computeFileSha256(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const fd = fs.openSync(filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const buf = Buffer.alloc(65536);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } catch {
    return '';
  } finally {
    fs.closeSync(fd);
  }
}

async function transcodeAdaptiveVariants(inputPath, outDir, baseId, sourceResolution = '') {
  if (!HAS_FFMPEG || !fs.existsSync(inputPath)) return {};
  const m = String(sourceResolution || '').match(/(\d+)x(\d+)/);
  const srcH = m ? Number(m[2]) : 1080;
  const variants = { Original: `/uploads/videos/${path.basename(inputPath)}` };
  const targets = [];
  if (srcH >= 700) targets.push({ label: '720p', height: 720, crf: '24' });
  if (srcH >= 360) targets.push({ label: '360p', height: 360, crf: '27' });

  for (const t of targets) {
    const outName = `v_${baseId}_${t.label}.mp4`;
    const outFull = path.join(outDir, outName);
    try {
      await execFileAsync(FFMPEG_PATH, [
        '-y', '-i', inputPath,
        '-vf', `scale=-2:${t.height}`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', t.crf,
        '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
        outFull
      ]);
      if (fs.existsSync(outFull) && fs.statSync(outFull).size > 1000) {
        variants[t.label] = `/uploads/videos/${outName}`;
      }
    } catch { /* ignore non-critical variant failure */ }
  }
  return variants;
}

async function importVideoViaYtdlp(sourceUrl, outDir, baseId) {
  if (!HAS_YTDLP) {
    throw new Error('yt-dlp binary is not available on this server. Set YTDLP_PATH in .env or upload an MP4/WebM file.');
  }
  const u = new URL(String(sourceUrl || '').trim());
  if (!['http:', 'https:'].includes(u.protocol)) {
    throw new Error('Only http/https URLs are supported.');
  }
  const outTmpl = path.join(outDir, `v_${baseId}_import.%(ext)s`);
  await execFileAsync(YTDLP_PATH, [
    '--no-playlist',
    '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b',
    '--merge-output-format', 'mp4',
    '-o', outTmpl,
    u.toString()
  ], { timeout: 120000 });
  const files = fs.readdirSync(outDir).filter((f) => f.startsWith(`v_${baseId}_import.`));
  if (!files.length) throw new Error('yt-dlp did not produce an output file');
  return path.join(outDir, files[0]);
}

module.exports = {
  FFMPEG_PATH,
  HAS_FFMPEG,
  YTDLP_PATH,
  HAS_YTDLP,
  formatSecondsToDuration,
  inspectMediaTechnicalChecks,
  probeDurationSeconds,
  extractThumbnailFromVideo,
  extractMultipleThumbnails,
  convertToMp3,
  srtToVtt,
  computeFileSha256,
  computeFileSha256Async,
  transcodeAdaptiveVariants,
  importVideoViaYtdlp
};
