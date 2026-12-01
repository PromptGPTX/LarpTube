const express = require('express');
const crypto = require('node:crypto');
const { db, ensureOfficialChannel, updateViewerSettings } = require('../db');
const { getRuntimeConfig } = require('../env');
const { signToken, verifyToken, safeTimingEqual } = require('../tokens');
const { sendOfficialOtpCode } = require('../notifier');
const { buildSessionCookieAttr } = require('./auth');

const router = express.Router();

// Server-side sequential challenges & OTP records (keyed by challengeId)
const challenges = new Map();
const rateLimitMap = new Map();

function hashStr(v) {
  return crypto.createHash('sha256').update(String(v || '')).digest('hex');
}

function maskEmail(email = '') {
  const parts = String(email).split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const shown = local.slice(0, 2);
  return `${shown}${'*'.repeat(Math.max(2, local.length - 2))}@${domain}`;
}

function checkGateRateLimit(ip) {
  const now = Date.now();
  const winStart = now - 15 * 60 * 1000;
  const list = (rateLimitMap.get(ip) || []).filter((ts) => ts > winStart);
  if (list.length >= 25) {
    rateLimitMap.set(ip, list);
    return false;
  }
  list.push(now);
  rateLimitMap.set(ip, list);
  return true;
}

function pruneChallenges() {
  const now = Date.now();
  for (const [k, v] of challenges.entries()) {
    if (v.expiresAt <= now) challenges.delete(k);
  }
}

function renderOfficialPortalHtml(cfg, gateToken) {
  const siteName = cfg.site.name || 'LarpTube';
  const shortName = cfg.site.shortName || 'LT';
  const maskedEmail = maskEmail(cfg.officialChannel.email);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${siteName} Official Channel Access</title>
  <style>
    :root { --bg: #0b0b0f; --card: #16161c; --border: #2a2a36; --text: #f3f4f6; --muted: #9ca3af; --accent: #ff0033; --blue: #3ea6ff; --green: #2ba640; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: radial-gradient(circle at top, #1b1118 0%, var(--bg) 55%); color: var(--text); display: grid; place-items: center; padding: 20px; }
    .gate-card { width: 100%; max-width: 460px; background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.55); }
    .brand-row { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; }
    .badge { width: 40px; height: 40px; border-radius: 11px; background: var(--accent); display: grid; place-items: center; font-weight: 800; font-size: 16px; color: #fff; }
    .steps-bar { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; margin-bottom: 22px; }
    .step-dot { height: 5px; border-radius: 99px; background: #2b2b36; transition: background 0.25s; }
    .step-dot.done { background: var(--green); }
    .step-dot.active { background: var(--blue); }
    h1 { margin: 0 0 6px; font-size: 20px; }
    .sub { margin: 0 0 18px; color: var(--muted); font-size: 13px; line-height: 1.5; }
    label { display: block; font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; }
    input { width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid #353545; background: #0e0e13; color: var(--text); font-size: 15px; outline: none; }
    input:focus { border-color: var(--blue); }
    .btn-row { display: flex; gap: 10px; margin-top: 16px; }
    button { flex: 1; padding: 12px 16px; border-radius: 10px; border: none; background: var(--blue); color: #0b0b0f; font-weight: 700; font-size: 14px; cursor: pointer; }
    button.secondary { flex: 0 0 auto; background: #262632; color: var(--text); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .err { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: rgba(255,0,51,0.12); border: 1px solid rgba(255,0,51,0.4); color: #ff8a9e; font-size: 13px; display: none; }
    .info { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: rgba(62,166,255,0.12); border: 1px solid rgba(62,166,255,0.35); color: #9ed4ff; font-size: 13px; display: none; }
    .done-links { display: grid; gap: 10px; margin-top: 16px; }
    .done-link { display: block; text-align: center; padding: 12px 16px; border-radius: 10px; background: var(--blue); color: #0a0a0f; text-decoration: none; font-weight: 700; }
    .done-link.alt { background: #262632; color: var(--text); }
  </style>
</head>
<body>
  <main class="gate-card">
    <div class="brand-row">
      <div class="badge">${shortName.replace(/</g, '&lt;')}</div>
      <div>
        <div style="font-weight:700;font-size:15px;">${siteName.replace(/</g, '&lt;')} · Official Channel</div>
        <div style="color:var(--muted);font-size:12px;">Sequential 5-Step Owner Verification</div>
      </div>
    </div>
    <div class="steps-bar" id="stepsBar">
      <div class="step-dot active"></div><div class="step-dot"></div><div class="step-dot"></div><div class="step-dot"></div><div class="step-dot"></div>
    </div>
    <form id="stepForm" autocomplete="off">
      <h1 id="stepTitle">Step 1 of 5 · Official Email</h1>
      <p class="sub" id="stepDesc">Enter the Official Channel email configured in <code>.env</code>.</p>
      <label id="stepLabel" for="stepInput">Official Channel Email</label>
      <input id="stepInput" type="email" placeholder="name@example.com" autofocus required />
      <div class="btn-row">
        <button type="button" id="resendBtn" class="secondary" style="display:none;">Resend Code</button>
        <button type="submit" id="submitBtn">Continue →</button>
      </div>
      <div class="info" id="infoBox"></div>
      <div class="err" id="errBox"></div>
    </form>
    <div id="doneBox" style="display:none;">
      <h1>Official Channel Unlocked</h1>
      <p class="sub">All 5 security checks passed. This browser session now owns the Official Channel.</p>
      <div class="done-links" id="doneLinks"></div>
    </div>
  </main>

  <script>
    (function () {
      const GATE_TOKEN = ${JSON.stringify(gateToken)};
      const STEPS = [
        { key: 'email', title: 'Step 1 of 5 · Official Email', desc: 'Enter the Official Channel email address to begin verification.', label: 'Official Channel Email', type: 'email', placeholder: 'Enter official email' },
        { key: 'username', title: 'Step 2 of 5 · Channel Username', desc: 'Email confirmed. Next, enter the Official Channel username.', label: 'Official Channel Username', type: 'text', placeholder: 'e.g. LarpTube' },
        { key: 'password', title: 'Step 3 of 5 · Channel Password', desc: 'Username confirmed. Enter the Official Channel password to trigger a verification code.', label: 'Official Channel Password', type: 'password', placeholder: 'Enter password' },
        { key: 'code', title: 'Step 4 of 5 · Verification Code', desc: 'A 6-digit verification code has been dispatched for ${maskedEmail.replace(/</g, '&lt;')} (check email or server console/data OTP if offline).', label: '6-Digit Verification Code', type: 'text', placeholder: '123456' },
        { key: 'secretWord', title: 'Step 5 of 5 · Final Secret Word', desc: 'Code verified. Enter the final secret word to unlock Official Channel & Studio access.', label: 'Final Secret Word', type: 'password', placeholder: 'Enter secret word' }
      ];

      let stepIdx = 0;
      let challengeToken = '';

      const form = document.getElementById('stepForm');
      const titleEl = document.getElementById('stepTitle');
      const descEl = document.getElementById('stepDesc');
      const labelEl = document.getElementById('stepLabel');
      const inputEl = document.getElementById('stepInput');
      const errBox = document.getElementById('errBox');
      const infoBox = document.getElementById('infoBox');
      const submitBtn = document.getElementById('submitBtn');
      const resendBtn = document.getElementById('resendBtn');
      const dots = Array.from(document.querySelectorAll('#stepsBar .step-dot'));

      function paintStep() {
        const s = STEPS[stepIdx];
        dots.forEach((d, i) => {
          d.classList.toggle('done', i < stepIdx);
          d.classList.toggle('active', i === stepIdx);
        });
        titleEl.textContent = s.title;
        descEl.textContent = s.desc;
        labelEl.textContent = s.label;
        inputEl.type = s.type;
        inputEl.value = '';
        inputEl.placeholder = s.placeholder;
        inputEl.focus();
        resendBtn.style.display = s.key === 'code' ? 'inline-block' : 'none';
        submitBtn.textContent = stepIdx === STEPS.length - 1 ? 'Unlock Official Channel' : 'Continue →';
      }

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errBox.style.display = 'none';
        infoBox.style.display = 'none';
        submitBtn.disabled = true;
        try {
          const s = STEPS[stepIdx];
          const res = await fetch('/api/official-auth/step', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              gateToken: GATE_TOKEN,
              challengeToken,
              step: s.key,
              value: inputEl.value
            })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Verification failed');
          challengeToken = data.challengeToken || challengeToken;
          if (data.completed) {
            form.style.display = 'none';
            dots.forEach((d) => { d.classList.remove('active'); d.classList.add('done'); });
            const links = document.getElementById('doneLinks');
            links.innerHTML = '';
            const st = document.createElement('a');
            st.className = 'done-link';
            st.href = data.studioUrl || 'http://localhost:3003';
            st.textContent = '🎬 Open LarpTube Studio (Official Channel)';
            const ch = document.createElement('a');
            ch.className = 'done-link alt';
            ch.href = data.channelUrl || '/';
            ch.textContent = '📺 View Official Channel Page';
            links.append(st, ch);
            document.getElementById('doneBox').style.display = 'block';
            return;
          }
          if (data.notice) {
            infoBox.textContent = data.notice;
            infoBox.style.display = 'block';
          }
          stepIdx += 1;
          paintStep();
        } catch (err) {
          errBox.textContent = err.message;
          errBox.style.display = 'block';
          inputEl.select();
        } finally {
          submitBtn.disabled = false;
        }
      });

      resendBtn.addEventListener('click', async () => {
        errBox.style.display = 'none';
        infoBox.style.display = 'none';
        try {
          const res = await fetch('/api/official-auth/resend', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gateToken: GATE_TOKEN, challengeToken })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to resend code');
          infoBox.textContent = data.notice || 'A fresh verification code was sent.';
          infoBox.style.display = 'block';
        } catch (err) {
          errBox.textContent = err.message;
          errBox.style.display = 'block';
        }
      });
    })();
  </script>
</body>
</html>`;
}

function handlePortalPage(req, res) {
  const cfg = getRuntimeConfig();
  if (!cfg.officialChannel.enabled) {
    return res.status(404).send('Not Found');
  }
  const gateToken = signToken(
    { purpose: 'official_gate', nonce: crypto.randomBytes(12).toString('hex'), exp: Date.now() + 20 * 60 * 1000 },
    cfg.googleAuth.sessionSecret
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.type('text/html').send(renderOfficialPortalHtml(cfg, gateToken));
}

router.post('/official-auth/step', async (req, res) => {
  pruneChallenges();
  const cfg = getRuntimeConfig();
  if (!cfg.officialChannel.enabled) {
    return res.status(404).json({ error: 'Official channel gate is not configured.' });
  }

  const ip = String(req.ip || req.socket?.remoteAddress || 'local');
  if (!checkGateRateLimit(ip)) {
    return res.status(429).json({ error: 'Too many verification attempts. Please wait 15 minutes and try again.' });
  }

  const gatePayload = verifyToken(req.body?.gateToken, cfg.googleAuth.sessionSecret);
  if (!gatePayload || gatePayload.purpose !== 'official_gate' || gatePayload.exp <= Date.now()) {
    return res.status(403).json({ error: 'Verification gate expired. Reload the Official Channel link to start again.' });
  }

  const step = String(req.body?.step || '');
  const value = String(req.body?.value ?? '').trim();

  if (step === 'email') {
    if (!safeTimingEqual(value.toLowerCase(), cfg.officialChannel.email.toLowerCase())) {
      return res.status(401).json({ error: 'Official channel email does not match.' });
    }
    const id = crypto.randomBytes(16).toString('hex');
    challenges.set(id, {
      id,
      stepDone: 1,
      otpHash: '',
      otpAttempts: 0,
      expiresAt: Date.now() + 15 * 60 * 1000
    });
    const nextToken = signToken({ cid: id, step: 1, exp: Date.now() + 15 * 60 * 1000 }, cfg.googleAuth.sessionSecret);
    return res.json({ ok: true, nextStep: 'username', challengeToken: nextToken });
  }

  const chPayload = verifyToken(req.body?.challengeToken, cfg.googleAuth.sessionSecret);
  const rec = chPayload?.cid ? challenges.get(chPayload.cid) : null;
  if (!chPayload || !rec || rec.expiresAt <= Date.now()) {
    return res.status(403).json({ error: 'Verification session expired. Please reload and start from Step 1.' });
  }

  if (step === 'username') {
    if (rec.stepDone !== 1) return res.status(400).json({ error: 'Complete Step 1 (email) first.' });
    const cleanUser = value.replace(/^@/, '').toLowerCase();
    if (!safeTimingEqual(cleanUser, cfg.officialChannel.username.toLowerCase())) {
      return res.status(401).json({ error: 'Official channel username does not match.' });
    }
    rec.stepDone = 2;
    const nextToken = signToken({ cid: rec.id, step: 2, exp: rec.expiresAt }, cfg.googleAuth.sessionSecret);
    return res.json({ ok: true, nextStep: 'password', challengeToken: nextToken });
  }

  if (step === 'password') {
    if (rec.stepDone !== 2) return res.status(400).json({ error: 'Complete Step 2 (username) first.' });
    if (!safeTimingEqual(value, cfg.officialChannel.password)) {
      return res.status(401).json({ error: 'Official channel password does not match.' });
    }
    const code = String(crypto.randomInt(100000, 1000000));
    rec.otpHash = hashStr(`${rec.id}:${code}`);
    rec.otpExpiresAt = Date.now() + 5 * 60 * 1000;
    rec.otpAttempts = 0;
    rec.stepDone = 3;

    const delivery = await sendOfficialOtpCode({
      toEmail: cfg.officialChannel.email,
      code,
      channelName: cfg.site.name,
      username: cfg.officialChannel.username
    });
    const nextToken = signToken({ cid: rec.id, step: 3, exp: rec.expiresAt }, cfg.googleAuth.sessionSecret);
    return res.json({
      ok: true,
      nextStep: 'code',
      challengeToken: nextToken,
      notice: `Verification code sent (${delivery.via}) for ${maskEmail(cfg.officialChannel.email)}.`
    });
  }

  if (step === 'code') {
    if (rec.stepDone !== 3) return res.status(400).json({ error: 'Verify password before entering the verification code.' });
    if (!rec.otpHash || Date.now() > rec.otpExpiresAt) {
      return res.status(401).json({ error: 'Verification code expired. Click Resend Code.' });
    }
    rec.otpAttempts += 1;
    if (rec.otpAttempts > 5) {
      challenges.delete(rec.id);
      return res.status(403).json({ error: 'Too many invalid codes. Restart verification from Step 1.' });
    }
    if (!safeTimingEqual(hashStr(`${rec.id}:${value}`), rec.otpHash)) {
      return res.status(401).json({ error: 'Incorrect verification code.' });
    }
    rec.stepDone = 4;
    const nextToken = signToken({ cid: rec.id, step: 4, exp: rec.expiresAt }, cfg.googleAuth.sessionSecret);
    return res.json({ ok: true, nextStep: 'secretWord', challengeToken: nextToken });
  }

  if (step === 'secretWord') {
    if (rec.stepDone !== 4) return res.status(400).json({ error: 'Complete verification code check first.' });
    if (!safeTimingEqual(value, cfg.officialChannel.secretWord)) {
      return res.status(401).json({ error: 'Incorrect Secret Word.' });
    }
    challenges.delete(rec.id);

    const officialId = ensureOfficialChannel() || 'LT_OFFICIAL_MAIN';
    const ch = db.prepare('SELECT id, handle FROM channels WHERE id = ?').get(officialId);
    const now = Date.now();
    const userId = 'usr_official_admin';

    db.prepare(`
      INSERT INTO users_auth (id, provider, provider_sub, email, name, avatar, linked_channel_id, created_at, last_login_at)
      VALUES (?, 'official', ?, ?, ?, '', ?, ?, ?)
      ON CONFLICT(provider, provider_sub) DO UPDATE SET
        email = excluded.email,
        name = excluded.name,
        linked_channel_id = excluded.linked_channel_id,
        last_login_at = excluded.last_login_at
    `).run(userId, officialId, cfg.officialChannel.email, cfg.site.name, officialId, now, now);

    updateViewerSettings(`usr:${userId}`, { active_channel_id: officialId });

    const sessionToken = signToken(
      {
        userId,
        email: cfg.officialChannel.email,
        isOfficialAdmin: true,
        officialChannelId: officialId,
        linkedChannelId: officialId,
        exp: Date.now() + 24 * 3600 * 1000
      },
      cfg.googleAuth.sessionSecret
    );

    res.setHeader('Set-Cookie', buildSessionCookieAttr('lt_session', encodeURIComponent(sessionToken), 24 * 3600, req));
    const host = (req.headers.host || `localhost:${cfg.ports.main}`).split(':')[0];
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const studioUrl = cfg.publicUrls.studio || `${proto}://${host}:${cfg.ports.studio}`;
    const mainUrl = cfg.publicUrls.main || `${proto}://${host}:${cfg.ports.main}`;
    return res.json({
      ok: true,
      completed: true,
      channelId: officialId,
      studioUrl: `${studioUrl}/`,
      channelUrl: `${mainUrl}/${ch?.handle || `channel/${officialId}`}`
    });
  }

  return res.status(400).json({ error: 'Invalid verification step.' });
});

router.post('/official-auth/resend', async (req, res) => {
  pruneChallenges();
  const cfg = getRuntimeConfig();
  if (!cfg.officialChannel.enabled) return res.status(404).json({ error: 'Not configured' });

  const chPayload = verifyToken(req.body?.challengeToken, cfg.googleAuth.sessionSecret);
  const rec = chPayload?.cid ? challenges.get(chPayload.cid) : null;
  if (!rec || rec.stepDone < 3) {
    return res.status(403).json({ error: 'Complete password verification before requesting a new code.' });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  rec.otpHash = hashStr(`${rec.id}:${code}`);
  rec.otpExpiresAt = Date.now() + 5 * 60 * 1000;
  rec.otpAttempts = 0;

  const delivery = await sendOfficialOtpCode({
    toEmail: cfg.officialChannel.email,
    code,
    channelName: cfg.site.name,
    username: cfg.officialChannel.username
  });
  return res.json({ ok: true, notice: `Fresh 6-digit verification code sent (${delivery.via}).` });
});

module.exports = {
  router,
  handlePortalPage
};
