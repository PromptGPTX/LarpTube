const { db, safeParseJson } = require('./db');
const { getRuntimeConfig } = require('./env');
const { formatChannel, formatVideo } = require('./serializers');
const { extractChapters } = require('./algorithm');

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toIsoDuration(totalSec = 0) {
  const s = Math.max(0, Math.round(Number(totalSec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `PT${h > 0 ? `${h}H` : ''}${m > 0 || h > 0 ? `${m}M` : ''}${rem}S`;
}

function toAbsUrl(baseUrl, maybeRel) {
  const u = String(maybeRel || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return `${baseUrl}${u.startsWith('/') ? '' : '/'}${u}`;
}

function getBaseUrl(req, fallbackPort = 3000, appName = 'LarpTube') {
  const cfg = getRuntimeConfig();
  const byApp = {
    'LarpTube': cfg.publicUrls.main,
    'LarpTube Kids': cfg.publicUrls.kids,
    'LarpTube Music': cfg.publicUrls.music,
    'LarpTube Studio': cfg.publicUrls.studio
  };
  if (byApp[appName]) return byApp[appName];

  const rawHost = String(req?.headers?.host || `localhost:${fallbackPort}`).replace(/[^\w.:-]/g, '');
  const fwdProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = cfg.publicUrls.main && fwdProto === 'https'
    ? 'https'
    : (req?.secure ? 'https' : 'http');
  return `${proto}://${rawHost}`;
}

function buildSeoPayload(req, appName, baseUrl) {
  const reqPath = req.path || '/';
  const cleanUrl = `${baseUrl}${req.originalUrl || '/'}`;

  // Default app-level metadata
  const defaults = {
    'LarpTube': {
      title: 'LarpTube — Ad-Free Standalone Video Platform',
      description: 'Watch, upload, and discover ad-free videos, Shorts, live streams, and creator communities on LarpTube.',
      keywords: 'LarpTube, videos, shorts, ad-free video platform, creators'
    },
    'LarpTube Music': {
      title: 'LarpTube Music — Ad-Free Songs, Albums & Music Videos',
      description: 'Stream standalone music tracks, mixes, lyrics, and music videos without ads on LarpTube Music.',
      keywords: 'LarpTube Music, music streaming, songs, playlists, lyrics'
    },
    'LarpTube Kids': {
      title: 'LarpTube Kids — Safe Video Space for Children',
      description: 'Curated, playful, parent-controlled educational shows, music, and learning videos on LarpTube Kids.',
      keywords: 'LarpTube Kids, kids videos, parental controls, learning'
    },
    'LarpTube Studio': {
      title: 'LarpTube Studio — Creator Dashboard, Analytics & Uploads',
      description: 'Manage your LarpTube channel, 4-step video uploads, SEO optimization, subtitles, VIP tiers, and settings.',
      keywords: 'LarpTube Studio, creator studio, upload videos, video SEO'
    }
  };

  const base = defaults[appName] || defaults.LarpTube;
  let meta = {
    title: base.title,
    description: base.description,
    keywords: base.keywords,
    canonical: cleanUrl,
    robots: appName === 'LarpTube Studio' ? 'noindex, nofollow' : 'index, follow',
    ogType: 'website',
    ogImage: '',
    ogVideo: '',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: appName,
      url: baseUrl,
      potentialAction: appName === 'LarpTube' ? {
        '@type': 'SearchAction',
        target: `${baseUrl}/results?search_query={search_term_string}`,
        'query-input': 'required name=search_term_string'
      } : undefined
    }
  };

  if (appName === 'LarpTube') {
    if (reqPath === '/watch' && req.query?.v) {
      const vRow = db.prepare('SELECT * FROM videos WHERE id = ?').get(String(req.query.v));
      if (vRow && vRow.visibility !== 'private' && vRow.copyright_status !== 'strike' && !vRow.members_only) {
        const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(vRow.channel_id);
        const v = formatVideo(vRow, chRow);
        const ch = formatChannel(chRow);
        const likes = db.prepare("SELECT COUNT(*) AS c FROM video_reactions WHERE video_id = ? AND reaction = 'like'").get(v.videoId)?.c || 0;
        const chapters = extractChapters(v.description);
        const kwList = [...new Set([
          ...(v.tags || []),
          ...String(vRow.seo_keywords || '').split(',').map((k) => k.trim()).filter(Boolean),
          v.category
        ])].filter(Boolean);
        const absThumb = toAbsUrl(baseUrl, v.thumbnail);
        const absStream = `${baseUrl}/api/stream/${encodeURIComponent(v.videoId)}`;
        const desc = (v.description || `Watch ${v.title} by ${ch?.name || 'Creator'} on LarpTube.`).replace(/\s+/g, ' ').slice(0, 160);
        const robots = v.visibility === 'public' ? 'index, follow' : 'noindex, nofollow';
        const canon = `${baseUrl}/watch?v=${encodeURIComponent(v.videoId)}`;

        meta = {
          title: `${v.title} - ${ch?.name || 'LarpTube'} | LarpTube`,
          description: desc,
          keywords: kwList.join(', ') || base.keywords,
          canonical: canon,
          robots,
          ogType: 'video.other',
          ogImage: absThumb,
          ogVideo: absStream,
          jsonLd: {
            '@context': 'https://schema.org',
            '@type': 'VideoObject',
            name: v.title,
            description: v.description || desc,
            thumbnailUrl: absThumb ? [absThumb] : undefined,
            uploadDate: new Date(v.createdAt || Date.now()).toISOString(),
            duration: toIsoDuration(v.durationSeconds),
            contentUrl: absStream,
            embedUrl: canon,
            interactionStatistic: [
              { '@type': 'InteractionCounter', interactionType: { '@type': 'WatchAction' }, userInteractionCount: v.views },
              { '@type': 'InteractionCounter', interactionType: { '@type': 'LikeAction' }, userInteractionCount: Number(likes) }
            ],
            author: ch ? {
              '@type': 'Person',
              name: ch.name,
              url: `${baseUrl}/channel/${encodeURIComponent(ch.id)}`
            } : undefined,
            hasPart: chapters.length ? chapters.map((cp) => ({
              '@type': 'Clip',
              name: cp.name,
              startOffset: cp.startOffset,
              url: `${canon}&t=${cp.startOffset}`
            })) : undefined
          }
        };
      } else if (vRow) {
        meta = {
          ...meta,
          title: vRow.members_only ? 'Members-Only Video | LarpTube' : 'Private or Unavailable Video | LarpTube',
          description: 'Sign in or join this channel to view restricted content.',
          robots: 'noindex, nofollow'
        };
      }
    } else if (reqPath.startsWith('/channel/') || reqPath.startsWith('/@')) {
      const key = decodeURIComponent(reqPath.startsWith('/@') ? reqPath.slice(1).split('/')[0] : reqPath.replace('/channel/', '').split('/')[0]);
      const handleAttempt = key.startsWith('@') ? key : `@${key}`;
      const chRow = db.prepare('SELECT * FROM channels WHERE id = ? OR LOWER(handle) = LOWER(?)').get(key, handleAttempt);
      if (chRow) {
        const ch = formatChannel(chRow);
        const chDesc = (ch.bio || `${ch.name} (${ch.handle}) official channel on LarpTube.`).replace(/\s+/g, ' ').slice(0, 160);
        const chUrl = `${baseUrl}/channel/${encodeURIComponent(ch.id)}`;
        const chImg = toAbsUrl(baseUrl, ch.avatar || ch.banner);
        meta = {
          title: `${ch.name} (${ch.handle}) | LarpTube`,
          description: chDesc,
          keywords: ch.studioSettings?.channel?.keywords || `${ch.name}, ${ch.handle}, LarpTube`,
          canonical: chUrl,
          robots: 'index, follow',
          ogType: 'profile',
          ogImage: chImg,
          ogVideo: '',
          jsonLd: {
            '@context': 'https://schema.org',
            '@type': 'ProfilePage',
            mainEntity: {
              '@type': 'Person',
              name: ch.name,
              alternateName: ch.handle,
              description: chDesc,
              image: chImg || undefined,
              url: chUrl,
              interactionStatistic: {
                '@type': 'InteractionCounter',
                interactionType: { '@type': 'FollowAction' },
                userInteractionCount: ch.subscribersCount
              }
            }
          }
        };
      }
    } else if (reqPath === '/results') {
      const q = String(req.query?.search_query || '').trim();
      meta.title = q ? `${q} - Search | LarpTube` : 'Search | LarpTube';
      meta.robots = 'noindex, follow';
    } else if (reqPath === '/shorts') {
      meta.title = 'Shorts | LarpTube';
      meta.canonical = `${baseUrl}/shorts`;
    }
  }

  return meta;
}

function renderSeoHeadHtml(meta) {
  const tags = [
    `<title>${escHtml(meta.title)}</title>`,
    `<meta name="description" content="${escHtml(meta.description)}" />`,
    `<meta name="keywords" content="${escHtml(meta.keywords)}" />`,
    `<meta name="robots" content="${escHtml(meta.robots)}" />`,
    `<link rel="canonical" href="${escHtml(meta.canonical)}" />`,
    `<meta property="og:type" content="${escHtml(meta.ogType)}" />`,
    `<meta property="og:title" content="${escHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escHtml(meta.description)}" />`,
    `<meta property="og:url" content="${escHtml(meta.canonical)}" />`,
    `<meta name="twitter:card" content="${meta.ogImage ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${escHtml(meta.title)}" />`,
    `<meta name="twitter:description" content="${escHtml(meta.description)}" />`
  ];
  if (meta.ogImage) {
    tags.push(`<meta property="og:image" content="${escHtml(meta.ogImage)}" />`);
    tags.push(`<meta name="twitter:image" content="${escHtml(meta.ogImage)}" />`);
  }
  if (meta.ogVideo) {
    tags.push(`<meta property="og:video" content="${escHtml(meta.ogVideo)}" />`);
  }
  if (meta.jsonLd) {
    const safeJson = JSON.stringify(meta.jsonLd).replace(/</g, '\\u003c');
    tags.push(`<script type="application/ld+json" id="dynamicJsonLd">${safeJson}</script>`);
  }
  return tags.join('\n  ');
}

function injectSeoIntoHtml(htmlTemplate, req, appName, port) {
  const baseUrl = getBaseUrl(req, port, appName);
  const cfg = getRuntimeConfig();
  const meta = buildSeoPayload(req, appName, baseUrl);
  const seoBlock = renderSeoHeadHtml(meta);
  let out = htmlTemplate;
  if (out.includes('<!-- SEO_HEAD_START -->') && out.includes('<!-- SEO_HEAD_END -->')) {
    out = out.replace(/<!-- SEO_HEAD_START -->[\s\S]*?<!-- SEO_HEAD_END -->/, `<!-- SEO_HEAD_START -->\n  ${seoBlock}\n  <!-- SEO_HEAD_END -->`);
  } else {
    out = out.replace(/<title>.*?<\/title>/i, seoBlock);
  }
  return out;
}

function generateSitemapXml(baseUrl, appName) {
  const urls = [{ loc: `${baseUrl}/`, changefreq: 'daily', priority: '1.0' }];

  if (appName === 'LarpTube') {
    urls.push({ loc: `${baseUrl}/shorts`, changefreq: 'daily', priority: '0.8' });
    const channels = db.prepare('SELECT id, updated_at FROM channels ORDER BY updated_at DESC').all();
    for (const c of channels) {
      urls.push({
        loc: `${baseUrl}/channel/${encodeURIComponent(c.id)}`,
        lastmod: new Date(c.updated_at || Date.now()).toISOString(),
        changefreq: 'weekly',
        priority: '0.7'
      });
    }
    const videos = db.prepare("SELECT id, title, description, thumbnail_url, duration_seconds, views, created_at, content_kind FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' AND COALESCE(members_only, 0) = 0 ORDER BY created_at DESC").all();
    for (const v of videos) {
      const pageLoc = v.content_kind === 'short'
        ? `${baseUrl}/shorts?v=${encodeURIComponent(v.id)}`
        : `${baseUrl}/watch?v=${encodeURIComponent(v.id)}`;
      urls.push({
        loc: pageLoc,
        lastmod: new Date(v.created_at || Date.now()).toISOString(),
        changefreq: 'weekly',
        priority: '0.9',
        video: {
          thumbnail_loc: toAbsUrl(baseUrl, v.thumbnail_url) || `${baseUrl}/`,
          title: v.title,
          description: (v.description || v.title).slice(0, 200),
          content_loc: `${baseUrl}/api/stream/${encodeURIComponent(v.id)}`,
          duration: Math.max(0, Math.round(Number(v.duration_seconds || 0))),
          view_count: Number(v.views || 0)
        }
      });
    }
  } else if (appName === 'LarpTube Music') {
    const tracks = db.prepare("SELECT id, created_at FROM videos WHERE visibility = 'public' AND (content_kind = 'music' OR LOWER(category) = 'music')").all();
    for (const t of tracks) {
      urls.push({ loc: `${baseUrl}/?track=${encodeURIComponent(t.id)}`, lastmod: new Date(t.created_at || Date.now()).toISOString(), priority: '0.8' });
    }
  } else if (appName === 'LarpTube Kids') {
    const kids = db.prepare("SELECT id, created_at FROM videos WHERE visibility = 'public' AND (made_for_kids = 1 OR content_kind = 'kids')").all();
    for (const k of kids) {
      urls.push({ loc: `${baseUrl}/?watch=${encodeURIComponent(k.id)}`, lastmod: new Date(k.created_at || Date.now()).toISOString(), priority: '0.8' });
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
${urls.map((u) => `  <url>
    <loc>${escXml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${escXml(u.lastmod)}</lastmod>` : ''}${u.changefreq ? `\n    <changefreq>${u.changefreq}</changefreq>` : ''}${u.priority ? `\n    <priority>${u.priority}</priority>` : ''}${u.video ? `
    <video:video>
      <video:thumbnail_loc>${escXml(u.video.thumbnail_loc)}</video:thumbnail_loc>
      <video:title>${escXml(u.video.title)}</video:title>
      <video:description>${escXml(u.video.description)}</video:description>
      <video:content_loc>${escXml(u.video.content_loc)}</video:content_loc>${u.video.duration > 0 ? `\n      <video:duration>${u.video.duration}</video:duration>` : ''}
      <video:view_count>${u.video.view_count}</video:view_count>
    </video:video>` : ''}
  </url>`).join('\n')}
</urlset>`;
}

module.exports = {
  getBaseUrl,
  buildSeoPayload,
  injectSeoIntoHtml,
  generateSitemapXml
};
