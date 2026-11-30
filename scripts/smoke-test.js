const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { FFMPEG_PATH } = require('../src/mediaTools');

const MAIN = 'http://localhost:3000';
const KIDS = 'http://localhost:3001';
const MUSIC = 'http://localhost:3002';
const STUDIO = 'http://localhost:3003';

async function req(base, p, opts = {}) {
  const res = await fetch(`${base}${p}`, opts);
  const ct = res.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, body };
}

async function main() {
  console.log('1. Checking all 4 standalone servers (Main 3000, Kids 3001, Music 3002, Studio 3003)...');
  const [hMain, hKids, hMusic, hStudio] = await Promise.all([
    req(MAIN, '/api/health'),
    req(KIDS, '/api/health'),
    req(MUSIC, '/api/health'),
    req(STUDIO, '/api/health')
  ]);
  assert.strictEqual(hMain.body.platform, 'LarpTube');
  assert.strictEqual(hKids.body.platform, 'LarpTube Kids');
  assert.strictEqual(hMusic.body.platform, 'LarpTube Music');
  assert.strictEqual(hStudio.body.platform, 'LarpTube Studio');

  const [htmlMain, htmlKids, htmlMusic, htmlStudio] = await Promise.all([
    req(MAIN, '/'),
    req(KIDS, '/'),
    req(MUSIC, '/'),
    req(STUDIO, '/')
  ]);
  assert(htmlMain.body.includes('<title>LarpTube') && htmlMain.body.includes('rel="canonical"'));
  assert(htmlKids.body.includes('<title>LarpTube Kids') && htmlKids.body.includes('rel="canonical"'));
  assert(htmlMusic.body.includes('<title>LarpTube Music') && htmlMusic.body.includes('rel="canonical"'));
  assert(htmlStudio.body.includes('<title>LarpTube Studio') && htmlStudio.body.includes('noindex'));

  const initFeed = await req(MAIN, '/api/feed');
  const initChs = await req(MAIN, '/api/channels');
  const prevActiveId = initChs.body.activeChannelId || '';
  const prevChCount = initChs.body.channels.length;
  const prevVidCount = initFeed.body.videos.length;
  console.log(`   All 4 standalone servers verified! (Existing channels: ${prevChCount}, videos: ${prevVidCount})`);

  console.log('2. Creating test channel & configuring Studio Settings (with blocked word filter)...');
  const chRes = await req(STUDIO, '/api/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Studio Smoke Test', handle: '@studiosmoketest', bio: '4-step wizard test' })
  });
  assert.strictEqual(chRes.status, 201);
  const channelId = chRes.body.channel.id;

  const setSave = await req(STUDIO, '/api/studio/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      channelId,
      studioSettings: {
        general: { currency: 'AED — UAE Dirham', defaultSpeed: 1 },
        uploadDefaults: { category: 'Coding', commentsMode: 'on' },
        communityModeration: { blockedWords: 'bannedword' }
      }
    })
  });
  assert.strictEqual(setSave.status, 200);
  assert.strictEqual(setSave.body.studioSettings.general.currency, 'AED — UAE Dirham');

  console.log('3. Testing Studio 4-Step Upload Wizard (init draft -> thumbnails -> checks -> subtitles -> publish)...');
  const tmpMp4 = path.join(__dirname, '..', 'data', 'cache', 'wizard_sample.mp4');
  execFileSync(FFMPEG_PATH, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    tmpMp4
  ], { stdio: 'ignore' });
  const mp4Bytes = fs.readFileSync(tmpMp4);

  const wizForm = new FormData();
  wizForm.append('channelId', channelId);
  wizForm.append('media', new Blob([mp4Bytes], { type: 'video/mp4' }), 'Screen_Recording_Demo.mp4');
  const draftRes = await req(STUDIO, '/api/studio/upload-init', { method: 'POST', body: wizForm });
  assert.strictEqual(draftRes.status, 201);
  assert.strictEqual(draftRes.body.video.visibility, 'private');
  assert(draftRes.body.thumbnailCandidates.length >= 1, 'Expected auto-extracted video frame thumbnails');
  assert.strictEqual(draftRes.body.checks.status, 'passed');
  const videoId = draftRes.body.video.videoId;

  const subRes = await req(STUDIO, `/api/studio/videos/${videoId}/subtitles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'English', lang: 'en', vttText: '00:00:00.500 --> 00:00:02.500\nHello LarpTube!' })
  });
  assert.strictEqual(subRes.status, 200);
  assert.strictEqual(subRes.body.subtitles.length, 1);

  const pubRes = await req(STUDIO, `/api/studio/videos/${videoId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'Wizard Final Video — Complete SEO & Chapters Guide',
      description: '0:00 Intro\n1:30 Full Walkthrough of LarpTube SEO and Ranking Algorithm',
      seoKeywords: 'larptube, algorithm, seo tutorial',
      visibility: 'public',
      aiAltered: true,
      paidPromotion: true,
      tags: ['demo', 'wizard', 'seo']
    })
  });
  assert.strictEqual(pubRes.status, 200);
  assert.strictEqual(pubRes.body.video.visibility, 'public');
  assert.strictEqual(pubRes.body.video.aiAltered, true);
  assert(pubRes.body.video.seo && pubRes.body.video.seo.score >= 70, 'Expected strong SEO score for rich metadata');
  assert(pubRes.body.video.seo.chapters.length === 2, 'Expected 2 parsed description chapters');

  async function quickUp(fields) {
    const f = new FormData();
    Object.entries(fields).forEach(([k, v]) => f.append(k, String(v)));
    f.append('media', new Blob([mp4Bytes], { type: 'video/mp4' }), 'clip.mp4');
    return req(STUDIO, '/api/studio/videos', { method: 'POST', body: f });
  }
  const musUp = await quickUp({ channelId, contentKind: 'music', title: 'LoFi Chill Track', category: 'Music', musicGenre: 'Lo-Fi', lyrics: 'La la la' });
  const kidUp = await quickUp({ channelId, contentKind: 'kids', title: 'Counting 123', madeForKids: 'true', kidsAgeGroup: 'preschool', kidsCategory: 'Learning' });

  const musicFeed = await req(MUSIC, '/api/music/home?genre=Lo-Fi');
  assert(musicFeed.body.tracks.some((t) => t.title === 'LoFi Chill Track'));
  const kidsFeed = await req(KIDS, '/api/kids/feed?category=Learning');
  assert(kidsFeed.body.videos.some((v) => v.title === 'Counting 123'));
  console.log('   4-step Upload Wizard, Subtitles, Music (3002), and Kids (3001) verified!');

  console.log('4. Verifying Studio blockedWords enforcement & Image/GIF-only comments...');
  const blockedCmt = await req(MAIN, '/api/comments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetType: 'video', targetId: videoId, content: 'This has bannedword inside' })
  });
  assert.strictEqual(blockedCmt.status, 400);

  const gifBuf = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary');
  const gForm = new FormData();
  gForm.append('files', new Blob([gifBuf], { type: 'image/gif' }), 'ok.gif');
  const gUp = await req(MAIN, '/api/upload/comment-image', { method: 'POST', body: gForm });
  assert.strictEqual(gUp.status, 200);

  const badForm = new FormData();
  badForm.append('files', new Blob([mp4Bytes], { type: 'video/mp4' }), 'bad.mp4');
  const badUp = await req(MAIN, '/api/upload/comment-image', { method: 'POST', body: badForm });
  assert.strictEqual(badUp.status, 400);
  console.log('   Blocked words + Image/GIF comment rules verified!');

  console.log('5. Verifying no self-sub / self-VIP, 3% watch threshold, deduplicated views, algorithm & SEO...');
  // Creator cannot subscribe or buy VIP membership on own channel
  const selfSub = await req(MAIN, '/api/subscriptions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId })
  });
  assert.strictEqual(selfSub.status, 400);
  const selfMem = await req(MAIN, '/api/memberships', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId, tierName: 'VIP Insider' })
  });
  assert.strictEqual(selfMem.status, 400);

  // Create 100-min (6000s) test video owned by channelId to verify 3% (180s = 3 min) threshold cleanly
  const longVidRes = await quickUp({
    channelId,
    contentKind: 'video',
    title: '100 Min Deep Dive Course',
    description: '0:00 Start\n3:00 Core Topic\n10:00 Wrap Up',
    durationSeconds: 6000,
    seoKeywords: 'deep dive, long video seo',
    tags: 'course, tutorial'
  });
  assert.strictEqual(longVidRes.status, 201);
  const longVidId = longVidRes.body.video.videoId;

  // Owner watching own video for >= 3% NEVER counts as view
  for (let i = 0; i < 7; i++) {
    const ownerView = await req(MAIN, `/api/video/${longVidId}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deltaSeconds: 30, durationSeconds: 6000 })
    });
    assert.strictEqual(ownerView.body.isOwner, true);
    assert.strictEqual(ownerView.body.counted, false);
    assert.strictEqual(ownerView.body.views, 0);
  }

  // Create Viewer B channel & switch active viewer
  const chBRes = await req(STUDIO, '/api/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Viewer B', handle: '@viewerb_smoke', bio: 'Viewer account' })
  });
  assert.strictEqual(chBRes.status, 201);
  const viewerBId = chBRes.body.channel.id;

  // Page refresh / GET /api/video/:id NEVER increments view
  await req(MAIN, `/api/video/${longVidId}`);
  await req(MAIN, `/api/video/${longVidId}`);
  assert.strictEqual((await req(MAIN, `/api/video/${longVidId}`)).body.views, 0);

  // Viewer B watches 179s (< 3% of 6000s = 180s) -> view still 0!
  for (const chunk of [30, 30, 30, 30, 30, 29]) {
    const r = await req(MAIN, `/api/video/${longVidId}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deltaSeconds: chunk, durationSeconds: 6000 })
    });
    assert.strictEqual(r.body.counted, false);
    assert.strictEqual(r.body.views, 0);
  }

  // Viewer B watches 1s more -> crosses 180s (3.0%) -> view becomes 1!
  const crossRes = await req(MAIN, `/api/video/${longVidId}/view`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deltaSeconds: 1, durationSeconds: 6000 })
  });
  assert.strictEqual(crossRes.body.counted, true);
  assert.strictEqual(crossRes.body.views, 1);

  // Viewer B watches even more / refreshes -> STAYS 1 view (1 person = max 1 view)
  const extraWatch = await req(MAIN, `/api/video/${longVidId}/view`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deltaSeconds: 30, durationSeconds: 6000 })
  });
  assert.strictEqual(extraWatch.body.views, 1);
  assert.strictEqual((await req(MAIN, `/api/video/${longVidId}`)).body.views, 1);

  // Viewer B CAN subscribe & join VIP on Creator channel
  const subOk = await req(MAIN, '/api/subscriptions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId })
  });
  assert.strictEqual(subOk.status, 200);
  assert.strictEqual(subOk.body.subscribersCount, 1);
  const memOk = await req(MAIN, '/api/memberships', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channelId, tierName: 'VIP Insider' })
  });
  assert.strictEqual(memOk.status, 200);

  // Viewer B CANNOT promote or delete Creator's video (403)
  const nonOwnerProm = await req(MAIN, `/api/videos/${videoId}/promote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ promoted: true })
  });
  assert.strictEqual(nonOwnerProm.status, 403);
  const nonOwnerDel = await req(MAIN, `/api/videos/${longVidId}`, { method: 'DELETE' });
  assert.strictEqual(nonOwnerDel.status, 403);

  // Content Detection SHA-256 duplicate scan + Claim / Strike + Dispute / Retract
  const dupForm = new FormData();
  dupForm.append('channelId', viewerBId);
  dupForm.append('media', new Blob([mp4Bytes], { type: 'video/mp4' }), 'Reupload_Test.mp4');
  const dupRes = await req(STUDIO, '/api/studio/upload-init', { method: 'POST', body: dupForm });
  assert.strictEqual(dupRes.status, 201);
  assert.strictEqual(dupRes.body.checks.status, 'claim_found', 'SHA-256 content detection must flag exact reupload');
  const dupVidId = dupRes.body.video.videoId;
  await req(STUDIO, `/api/studio/videos/${dupVidId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visibility: 'public' }) });

  const cpListB = await req(STUDIO, `/api/studio/copyright?channelId=${viewerBId}`);
  assert(cpListB.body.claims.length >= 1, 'Expected automatic copyright claim recorded for duplicate video');
  const autoClaimId = cpListB.body.claims[0].id;
  await req(STUDIO, `/api/studio/copyright/${autoClaimId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'dispute', note: 'Fair use review' }) });

  // Creator issues Copyright Strike -> hides dupVidId from public feed; retracting restores it
  const strikeRes = await req(STUDIO, '/api/studio/copyright', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ claimantChannelId: channelId, videoId: dupVidId, eventType: 'strike', reason: 'Unauthorized reupload' })
  });
  assert.strictEqual(strikeRes.status, 201);
  assert.strictEqual(strikeRes.body.copyrightStatus, 'strike');
  const feedDuringStrike = await req(MAIN, '/api/feed?sort=latest');
  assert(!feedDuringStrike.body.videos.some((v) => v.videoId === dupVidId), 'Striked video must be excluded from public feed');
  await req(STUDIO, `/api/studio/copyright/${strikeRes.body.event.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'retract' }) });

  // Creator CAN promote own video & delete own video after confirming
  await req(MAIN, '/api/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active_channel_id: channelId })
  });
  const ownerProm = await req(MAIN, `/api/videos/${videoId}/promote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ promoted: true, headline: 'Smoke Featured' })
  });
  assert.strictEqual(ownerProm.status, 200);
  assert.strictEqual(ownerProm.body.promoted, true);

  // Community Posts: scheduled, archive, image poll, dislike + Channel Customization Profile/Home tab + Report History
  const schedPost = await req(MAIN, '/api/posts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      channelId,
      postType: 'poll',
      content: 'Which thumbnail?',
      pollOptions: [{ text: 'Option A' }, { text: 'Option B' }],
      status: 'scheduled',
      scheduledAt: '2027-01-01T10:00'
    })
  });
  assert.strictEqual(schedPost.status, 201);
  assert.strictEqual(schedPost.body.post.status, 'scheduled');
  const pubPost = await req(MAIN, `/api/posts/${schedPost.body.post.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'published' })
  });
  assert.strictEqual(pubPost.body.post.status, 'published');
  const disPost = await req(MAIN, `/api/posts/${schedPost.body.post.id}/dislike`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(disPost.body.userDisliked, true);

  const custSave = await req(STUDIO, `/api/channels/${channelId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contactEmail: 'creator@larptube.local', returningVideoId: videoId })
  });
  assert.strictEqual(custSave.body.channel.contactEmail, 'creator@larptube.local');

  const repRes = await req(MAIN, '/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetType: 'video', targetId: dupVidId, targetTitle: 'Test Report', reason: 'Spam or misleading' })
  });
  assert.strictEqual(repRes.status, 201);
  const repList = await req(MAIN, '/api/reports');
  assert(repList.body.reports.some((r) => r.id === repRes.body.report.id));
  await req(MAIN, `/api/reports/${repRes.body.report.id}`, { method: 'DELETE' });

  await req(STUDIO, `/api/studio/videos/${dupVidId}`, { method: 'DELETE' });
  const ownerDel = await req(MAIN, `/api/videos/${longVidId}`, { method: 'DELETE' });
  assert.strictEqual(ownerDel.status, 200);
  assert.strictEqual((await req(MAIN, `/api/video/${longVidId}`)).status, 404);

  // Verify Algorithm sorting, Multi-token SEO Search, SSR Meta/JSON-LD, robots.txt & sitemap.xml
  const feedTrend = await req(MAIN, '/api/feed?sort=trending');
  assert(feedTrend.body.videos.length >= 2);
  const seoSearch = await req(MAIN, '/api/search?q=algorithm+tutorial');
  assert(seoSearch.body.videos.some((v) => v.videoId === videoId), 'Tokenized SEO keyword search should find Wizard video');

  const watchHtml = await req(MAIN, `/watch?v=${encodeURIComponent(videoId)}`);
  assert(watchHtml.body.includes('property="og:title"') && watchHtml.body.includes('VideoObject'), 'Watch SSR SEO & VideoObject JSON-LD missing');
  const robots = await req(MAIN, '/robots.txt');
  assert(robots.body.includes('Sitemap: http://localhost:3000/sitemap.xml'));
  const sitemap = await req(MAIN, '/sitemap.xml');
  assert(sitemap.body.includes(`<loc>http://localhost:3000/watch?v=${videoId}</loc>`));
  console.log('   View rules (no owner view, 3% threshold, 1 view/viewer), no self-sub/VIP, algorithm & SEO verified!');

  console.log('5b. Verifying Developer REST API (/api/v1), API Key scopes & Auth status...');
  const authStatus = await req(MAIN, '/api/auth/status');
  assert.strictEqual(authStatus.status, 200);
  assert.strictEqual(authStatus.body.developerApiEnabled, true);
  const intgStatus = await req(STUDIO, '/api/studio/integrations');
  assert.strictEqual(intgStatus.status, 200);
  const apiIndex = await req(MAIN, '/api/v1');
  assert.strictEqual(apiIndex.status, 200);
  const openApiSpec = await req(MAIN, '/api/v1/openapi.json');
  assert.strictEqual(openApiSpec.status, 200);
  assert.strictEqual(openApiSpec.body.openapi, '3.0.3');
  const unauthApiCmt = await req(MAIN, '/api/v1/comments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId, content: 'Should fail without key' })
  });
  assert.strictEqual(unauthApiCmt.status, 401);
  const keyCreate = await req(STUDIO, '/api/studio/api-keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Smoke API Bot', channelId, scopes: ['read', 'write'] })
  });
  assert.strictEqual(keyCreate.status, 201);
  const rawApiKey = keyCreate.body.apiKey.rawKey;
  assert(rawApiKey.startsWith('lt_live_'));
  const apiVids = await req(MAIN, '/api/v1/videos', { headers: { 'x-api-key': rawApiKey } });
  assert.strictEqual(apiVids.status, 200);
  assert(apiVids.body.videos.some((v) => v.videoId === videoId));
  const apiCmt = await req(MAIN, '/api/v1/comments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawApiKey}` },
    body: JSON.stringify({ videoId, content: 'Automated API comment check!' })
  });
  assert.strictEqual(apiCmt.status, 201);
  const revokeKey = await req(STUDIO, `/api/studio/api-keys/${keyCreate.body.apiKey.id}`, { method: 'DELETE' });
  assert.strictEqual(revokeKey.status, 200);
  const revokedCall = await req(MAIN, '/api/v1/comments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': rawApiKey },
    body: JSON.stringify({ videoId, content: 'Revoked key should be rejected' })
  });
  assert.strictEqual(revokedCall.status, 401);
  await req(STUDIO, `/api/studio/api-keys/${keyCreate.body.apiKey.id}?purge=1`, { method: 'DELETE' });
  console.log('   Developer API (/api/v1), OpenAPI 3.0 spec, Bearer keys & Auth status verified!');

  console.log('6. Cleaning up ONLY smoke-test files & restoring active channel...');
  const filesToDelete = [
    tmpMp4,
    ...[
      draftRes.body.video.mediaUrl,
      ...(draftRes.body.thumbnailCandidates || []),
      ...(subRes.body.subtitles || []).map((s) => s.url),
      musUp.body.video?.mediaUrl,
      ...(musUp.body.video?.thumbnailCandidates || []),
      kidUp.body.video?.mediaUrl,
      ...(kidUp.body.video?.thumbnailCandidates || []),
      longVidRes.body.video?.mediaUrl,
      ...(longVidRes.body.video?.thumbnailCandidates || []),
      dupRes.body.video?.mediaUrl,
      ...(dupRes.body.thumbnailCandidates || []),
      gUp.body.attachments?.[0]?.url
    ].filter(Boolean).map((u) => path.join(__dirname, '..', u.replace(/^\//, '')))
  ];
  for (const fp of filesToDelete) {
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  }

  await req(STUDIO, `/api/channels/${viewerBId}`, { method: 'DELETE' });
  await req(STUDIO, `/api/channels/${channelId}`, { method: 'DELETE' });
  if (prevActiveId) {
    await req(MAIN, '/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active_channel_id: prevActiveId })
    });
  }
  await req(KIDS, '/api/kids/controls', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ timerMinutes: 0, searchEnabled: true })
  });
  assert.strictEqual((await req(MAIN, '/api/feed')).body.videos.length, prevVidCount);
  assert.strictEqual((await req(MAIN, '/api/channels')).body.channels.length, prevChCount);
  console.log('\nALL 4-APP LARPTUBE TESTS PASSED!');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
