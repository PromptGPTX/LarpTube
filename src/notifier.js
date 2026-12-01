const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const { getRuntimeConfig } = require('./env');

async function emitWebhook(eventName, payload = {}) {
  const cfg = getRuntimeConfig();
  const url = cfg.developerApi.webhookUrl;
  if (!url) return { sent: false, reason: 'no_webhook_url' };

  const body = JSON.stringify({
    event: eventName,
    timestamp: Date.now(),
    site: cfg.site.name,
    data: payload
  });
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'LarpTube-Webhook/2.0',
    'X-LarpTube-Event': eventName
  };
  if (cfg.developerApi.webhookSecret) {
    const sig = crypto.createHmac('sha256', cfg.developerApi.webhookSecret).update(body).digest('hex');
    headers['X-LarpTube-Signature'] = `sha256=${sig}`;
  }

  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
    return { sent: res.ok, status: res.status };
  } catch (err) {
    return { sent: false, error: err.message };
  }
}

function readSmtpReply(socket) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || '';
      if (/^\d{3} /.test(last)) {
        cleanup();
        resolve(buf);
      }
    };
    const onErr = (e) => { cleanup(); reject(e); };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onErr);
    };
    socket.on('data', onData);
    socket.on('error', onErr);
  });
}

async function smtpCmd(socket, line, expectedPrefix = '2') {
  if (line !== null) socket.write(`${line}\r\n`);
  const reply = await readSmtpReply(socket);
  if (!reply.startsWith(expectedPrefix)) {
    throw new Error(`SMTP error for "${String(line).split(' ')[0]}": ${reply.trim()}`);
  }
  return reply;
}

async function sendSmtpMail({ host, port, secure, user, pass, from, to, subject, text }) {
  let socket = await new Promise((resolve, reject) => {
    const s = secure
      ? tls.connect({ host, port, rejectUnauthorized: false }, () => resolve(s))
      : net.createConnection({ host, port }, () => resolve(s));
    s.setTimeout(8000, () => reject(new Error('SMTP timeout')));
    s.on('error', reject);
  });

  try {
    await smtpCmd(socket, null, '220');
    await smtpCmd(socket, 'EHLO larptube.local', '250');

    if (!secure && port !== 25) {
      try {
        await smtpCmd(socket, 'STARTTLS', '220');
        socket = await new Promise((resolve, reject) => {
          const ts = tls.connect({ socket, rejectUnauthorized: false }, () => resolve(ts));
          ts.on('error', reject);
        });
        await smtpCmd(socket, 'EHLO larptube.local', '250');
      } catch {
        // Proceed plain if STARTTLS unsupported (e.g. local Mailpit)
      }
    }

    if (user && pass) {
      await smtpCmd(socket, 'AUTH LOGIN', '334');
      await smtpCmd(socket, Buffer.from(user).toString('base64'), '334');
      await smtpCmd(socket, Buffer.from(pass).toString('base64'), '235');
    }

    await smtpCmd(socket, `MAIL FROM:<${from}>`, '250');
    await smtpCmd(socket, `RCPT TO:<${to}>`, '250');
    await smtpCmd(socket, 'DATA', '354');
    const msg = [
      `From: LarpTube Security <${from}>`,
      `To: <${to}>`,
      `Subject: ${subject}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
      '.'
    ].join('\r\n');
    await smtpCmd(socket, msg, '250');
    await smtpCmd(socket, 'QUIT', '221').catch(() => {});
  } finally {
    try { socket.end(); } catch {}
  }
}

async function sendOfficialOtpCode({ toEmail, code, channelName, username }) {
  const cfg = getRuntimeConfig();
  let via = 'console';

  // Local dev fallback file inside gitignored data/ (chmod 0600, never exposed over HTTP)
  try {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(cfg.dataDir, '.official_otp'),
      JSON.stringify({ code, email: toEmail, issuedAt: Date.now(), expiresAt: Date.now() + 5 * 60 * 1000 }),
      { mode: 0o600 }
    );
  } catch { /* ignore */ }

  if (cfg.smtp.host && cfg.smtp.user) {
    try {
      await sendSmtpMail({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        user: cfg.smtp.user,
        pass: cfg.smtp.pass,
        from: cfg.smtp.from,
        to: toEmail,
        subject: `${cfg.site.name} Official Channel Verification Code: ${code}`,
        text: [
          `Official Channel login verification for ${channelName} (@${username})`,
          '',
          `Your 6-digit verification code is: ${code}`,
          '',
          'This code expires in 5 minutes. Never share this code or your final secret word.'
        ].join('\n')
      });
      via = 'smtp';
    } catch (err) {
      console.error('[Official Auth SMTP failed, falling back to console]', err.message);
    }
  }

  if (cfg.developerApi.webhookUrl) {
    emitWebhook('official.otp_issued', { email: toEmail, channelName, codeSent: true }).catch(() => {});
  }

  console.log(`\n[OFFICIAL AUTH OTP] Verification code for ${toEmail} (@${username}): ${code} (valid 5 min, channel=${via})\n`);
  return { via };
}

module.exports = {
  emitWebhook,
  sendOfficialOtpCode
};
