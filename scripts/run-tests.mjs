import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';

import { escapeHtml, sanitizeUrl } from '../js/utils/sanitize.js';
import { LyricsParser } from '../js/lyrics-parser.js';
import { computeTarget, DriftController, GuestSyncEngine, HostBroadcaster } from '../js/party-sync.js';
import { RecommendationEngine } from '../js/recommendation-engine.js';
import { EthiopianCalendar } from '../js/ethiopian-calendar.js';
import { CatalogSchema, makeArtistId, makeAlbumId } from '../js/catalog-schema.js';
import { searchCatalog } from '../js/utils/search.js';
import { PaletteExtractor } from '../js/palette.js';
import { EQ_PRESETS } from '../js/utils/audio-eq.js';
import { shouldCompressAudio, chooseTargetBitrateKbps } from '../js/utils/media-compressor.js';
import { Mp3Encoder } from '../js/libs/lamejs.esm.js';
import { parseRoute, buildPath, getRouteTitle } from '../js/router.js';
import { AuthPromptController, SpotlightTourController, ONBOARDING_COPY, TOUR_STOP_SELECTORS } from '../js/components/onboarding-modal.js';
import {
  THEMES,
  ThemeManager,
  LYRICS_FONT_STYLES,
  normalizeStageThemeId
} from '../js/theme-manager.js';
import {
  onRequestPost as uploadPostHandler,
  onRequestGet as uploadGetHandler,
  onRequestDelete as uploadDeleteHandler,
  onRequestOptions as uploadOptionsHandler,
  checkUploadRateLimit,
  resetUploadRateLimitForTests,
  buildR2ObjectKey,
  deriveLiveKeyFromPending
} from '../functions/api/upload.js';
import {
  onRequestPost as renderPostHandler,
  onRequestGet as renderGetHandler,
  onRequestDelete as renderDeleteHandler,
  onRequestOptions as renderOptionsHandler
} from '../functions/api/render.js';

const ROOT = process.cwd();

async function run() {
  console.log('1. Checking JS syntax across all modules...');
  const jsFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'libs') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) jsFiles.push(full);
    }
  };
  walk(ROOT);
  for (const f of jsFiles) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  }
  console.log(`   OK (${jsFiles.length} JS files syntax-checked)`);

  console.log('2. Checking HTML DOM IDs & CSS integrity...');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/id=["']([^"']+)["']/g)].map(m => m[1]));
  const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const dynamicToastId = new Set(['appGlobalToast', 'btnEmptyUploadTrack', 'btnNoLyricsUploadLrc']);
  const jsGetIds = [...appJs.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)].map(m => m[1]);
  const missingIds = [...new Set(jsGetIds.filter(id => !htmlIds.has(id) && !dynamicToastId.has(id)))];
  assert.deepEqual(missingIds, [], `Missing HTML IDs referenced in app.js: ${missingIds.join(', ')}`);

  // Standalone Admin Console DOM IDs & no-native-dialog integrity
  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8');
  const adminIds = new Set([...adminHtml.matchAll(/id=["']([^"']+)["']/g)].map(m => m[1]));
  const adminJs = fs.readFileSync(path.join(ROOT, 'js/admin.js'), 'utf8');
  const adminVideoJs = fs.readFileSync(path.join(ROOT, 'js/admin-video-studio.js'), 'utf8');
  const adminCss = fs.readFileSync(path.join(ROOT, 'css/admin.css'), 'utf8');
  const adminDynamicIds = new Set(['adminGlobalToast']);
  const adminGetIds = [...`${adminJs}\n${adminVideoJs}`.matchAll(/document\.getElementById\(["']([^"']+)["']\)/g)].map(m => m[1]);
  const missingAdminIds = [...new Set(adminGetIds.filter(id => !adminIds.has(id) && !adminDynamicIds.has(id)))];
  assert.deepEqual(missingAdminIds, [], `Missing HTML IDs referenced in admin scripts: ${missingAdminIds.join(', ')}`);
  assert.ok(!/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/.test(`${adminJs}\n${adminVideoJs}`.replace(/AppDialog\.(alert|confirm|prompt)\s*\(/g, '')), 'Admin scripts must not call native alert/confirm/prompt');

  const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
  assert.ok(css.includes('.app-global-toast'), 'Missing .app-global-toast CSS rule');
  assert.ok(css.includes('.empty-library-state'), 'Missing .empty-library-state CSS rule');
  assert.ok(css.includes('.scrubber-buffered'), 'Missing .scrubber-buffered CSS rule');
  assert.ok(css.includes('.volume-container.tray-active'), 'Missing .volume-container.tray-active CSS rule');
  assert.ok(css.includes('.player-bar-dock.is-collapsed'), 'Missing .player-bar-dock.is-collapsed CSS rule');
  assert.ok(css.includes('.btn-dock-collapse'), 'Missing .btn-dock-collapse CSS rule');
  assert.ok(css.includes('.btn-tray-mute'), 'Missing .btn-tray-mute CSS rule');
  assert.ok(css.includes('.track-card-actions'), 'Missing .track-card-actions CSS rule');
  assert.ok(css.includes('.btn-track-icon'), 'Missing .btn-track-icon CSS rule');
  assert.ok(css.includes('.scrubber-track.is-scrubbing'), 'Missing .scrubber-track.is-scrubbing CSS rule');
  assert.ok(css.includes('#app.perf-lite'), 'Missing #app.perf-lite CSS optimization rules');
  assert.ok(css.includes('.perf-mode-btn'), 'Missing .perf-mode-btn CSS rule');
  assert.ok(css.includes('.app-dialog-card'), 'Missing .app-dialog-card CSS rule');
  assert.ok(css.includes('.track-menu-surface'), 'Missing .track-menu-surface CSS rule');
  assert.ok(css.includes('.lyrics-stage-quickbar'), 'Missing .lyrics-stage-quickbar CSS rule');
  assert.ok(css.includes('.elm-dropdown-menu'), 'Missing .elm-dropdown-menu CSS rule');
  assert.ok(css.includes('.lyrics-stage-col'), 'Missing .lyrics-stage-col CSS rule');
  assert.ok(css.includes('.lyric-share-card-modal'), 'Missing .lyric-share-card-modal CSS rule');
  assert.ok(css.includes('.playlist-cover-mosaic'), 'Missing .playlist-cover-mosaic CSS rule');
  assert.ok(css.includes('.library-view-toolbar'), 'Missing .library-view-toolbar CSS rule');
  assert.ok(css.includes('.library-tracks-grid'), 'Missing .library-tracks-grid CSS rule');
  assert.ok(css.includes('#app:not(.tab-lyrics-active) #btnToggleFullscreen'), 'Missing lyrics-only fullscreen button CSS rule');
  assert.ok(css.includes('.jump-card.elm-skeleton-card'), 'Missing Continue Listening skeleton CSS rule');
  assert.ok(css.includes('#listenTogetherBtnText'), 'Missing responsive Listen Together text hide CSS rule');
  assert.ok(css.includes('.entity-card-delete-btn'), 'Missing .entity-card-delete-btn CSS rule');
  assert.ok(!htmlIds.has('btnDeleteArtist') && !htmlIds.has('btnDeleteAlbum') && !htmlIds.has('btnDeleteEntity') && !htmlIds.has('adminModal'), 'Main WebApp index.html must stay 100% pure listener without admin UI');
  const firebaseSvcSrc = fs.readFileSync(path.join(ROOT, 'js/firebase-service.js'), 'utf8');
  assert.ok(firebaseSvcSrc.includes('async deleteArtistCatalog(') && firebaseSvcSrc.includes('async deleteAlbumCatalog('), 'firebase-service.js must define deleteArtistCatalog and deleteAlbumCatalog');
  assert.ok(adminJs.includes('handleCatalogAction(') && !appJs.includes('handleDeleteEntity('), 'Admin cascade deletion must live exclusively in admin.js');
  assert.ok(!htmlIds.has('userNameLabel'), 'Top bar profile pill should not render userNameLabel');
  assert.ok(!fs.existsSync(path.join(ROOT, 'assets/abinet_portrait.jpg')), 'Duplicate abinet_portrait.jpg should be removed');
  assert.ok(!fs.existsSync(path.join(ROOT, 'js/data/sample-songs.js')), 'Unused sample-songs.js should be removed');
  assert.ok(!/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/.test(appJs.replace(/AppDialog\.(alert|confirm|prompt)\s*\(/g, '')), 'app.js must not call native alert/confirm/prompt');
  console.log('   OK');

  console.log('3. Testing sanitize utilities...');
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(sanitizeUrl('javascript:alert(1)'), 'brand/elm-default-cover.svg');
  assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), 'brand/elm-default-cover.svg');
  assert.equal(sanitizeUrl('https://pub-123.r2.dev/cover.jpg'), 'https://pub-123.r2.dev/cover.jpg');
  assert.equal(sanitizeUrl('assets/weleta_cover.jpg'), 'assets/weleta_cover.jpg');
  assert.equal(sanitizeUrl('brand/elm-default-cover.svg'), 'brand/elm-default-cover.svg');
  assert.equal(sanitizeUrl('assets/../local-sync-server.js'), 'brand/elm-default-cover.svg');
  console.log('   OK');

  console.log('4. Testing LyricsParser...');
  const parsed = LyricsParser.parse('\uFEFF[ti:Test]\n[00:10.50]First line\n[00:20.00][00:30.00]Chorus');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].text, 'First line');
  assert.equal(LyricsParser.getActiveIndex(parsed, 0), -1);
  assert.equal(LyricsParser.getActiveIndex(parsed, 10.5), 0);
  assert.equal(LyricsParser.getActiveIndex(parsed, 15), 0);
  assert.equal(LyricsParser.getActiveIndex(parsed, 25), 1);
  assert.equal(LyricsParser.getActiveIndex(parsed, 99), 2);
  assert.equal(LyricsParser.getActiveIndex([], 10), -1);
  assert.equal(LyricsParser.estimateDurationFromLrc('[01:00.00]End'), 65);
  console.log('   OK');

  console.log('5. Testing RecommendationEngine...');
  const sampleTracks = [
    { id: 't1', title: 'Tizita', artist: 'Abinet', year: '2005', lrc: '[00:05.00]Line one\n[00:10.00]Line two\n[00:15.00]Line three' },
    { id: 't2', title: 'Selam', artist: 'Abinet', year: '2006', lrc: '' },
    { id: 't3', title: 'Addis', artist: 'Teddy', year: '2018', lrc: '' }
  ];
  const recs = RecommendationEngine.getPersonalizedRecommendations(sampleTracks, { favorites: ['t1'], recentlyPlayed: ['t2'], limit: 3 });
  assert.equal(recs.length, 3);
  const because = RecommendationEngine.getBecauseYouListenedShelf(sampleTracks, { recentlyPlayed: ['t1'] });
  assert.ok(because && because.seedArtist === 'Abinet' && because.tracks.length >= 1);
  assert.equal(RecommendationEngine.getBecauseYouListenedShelf([sampleTracks[0]], {}), null);
  console.log('   OK');

  console.log('6. Testing PartySync engine...');
  assert.equal(computeTarget({ state: 'playing', positionSec: 10, anchorServerMs: 1000, rate: 1 }, 3500), 12.5);
  const ctrl = new DriftController();
  const d = ctrl.decide(0.1, 5000);
  assert.equal(d.action, 'rate');
  assert.ok(d.rate > 1 && d.rate <= 1.04);

  let published = null;
  const hb = new HostBroadcaster({
    getState: () => ({ trackId: 't1', state: 'playing', positionSec: 5, rate: 1 }),
    publish: async (a) => { published = a; },
    clock: { now: () => 2000 },
    getLatencySec: () => 0
  });
  hb.flush(true, 'manual');
  assert.ok(published && published.epoch === 1 && published.trackId === 't1');
  hb.stop();

  let guestPos = 0;
  const gs = new GuestSyncEngine({
    player: {
      getPosition: () => guestPos,
      isPlaying: () => true,
      getDuration: () => 200,
      seek: (s) => { guestPos = s; },
      play: async () => true,
      pause: () => {},
      setRateMultiplier: () => {},
      setBaseRate: () => {}
    },
    clock: { now: () => 2000 },
    getLatencySec: () => 0
  });
  gs.setTrackReady(true);
  gs.setAnchor({ trackId: 't1', state: 'playing', positionSec: 20, anchorServerMs: 2000, rate: 1, epoch: 1 });
  assert.ok(guestPos >= 20);
  gs.stop();
  console.log('   OK');

  console.log('7. Testing local-sync-server.js HTTP security & streaming...');
  execFileSync(process.execPath, ['local-sync-server.js', '--test'], { stdio: 'pipe' });

  const testPort = 3987;
  const srv = spawn(process.execPath, ['local-sync-server.js'], {
    env: { ...process.env, PORT: String(testPort) },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const waitReady = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timeout')), 4000);
    srv.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('Status: Active')) {
        clearTimeout(timer);
        resolve();
      }
    });
    srv.stderr.on('data', (chunk) => {
      // ignore non-fatal
    });
  });

  const req = (reqPath, opts = {}) => new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port: testPort, path: reqPath, method: opts.method || 'GET', headers: opts.headers || {} }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });

  try {
    await waitReady();
    const tRes = await req('/api/time');
    assert.equal(tRes.status, 200);
    assert.equal(JSON.parse(tRes.body.toString()).ok, true);

    const badUri = await req('/%E0%A4%A');
    assert.equal(badUri.status, 400);

    const dotBlocked = await req('/.gitignore');
    assert.equal(dotBlocked.status, 403);

    const srvBlocked = await req('/local-sync-server.js');
    assert.equal(srvBlocked.status, 403);

    const docsBlocked = await req('/docs/PARTY_MODE_SYNC.md');
    assert.equal(docsBlocked.status, 403);

    const upRes = await req('/api/stream/upload/track_test', {
      method: 'POST',
      headers: { 'Content-Type': 'audio/mpeg' },
      body: Buffer.from('0123456789ABCDEF')
    });
    assert.equal(upRes.status, 200);

    const rangeOk = await req('/api/stream/audio/track_test', { headers: { Range: 'bytes=0-3' } });
    assert.equal(rangeOk.status, 206);
    assert.equal(rangeOk.body.toString(), '0123');

    const rangeBad = await req('/api/stream/audio/track_test', { headers: { Range: 'bytes=999-1000' } });
    assert.equal(rangeBad.status, 416);
    console.log('   OK');
  } finally {
    srv.kill();
  }

  console.log('8. Testing AudioPlayer progressive streaming & no-synth fallback...');
  const listenersMap = {};
  const fakeAudioEl = {
    preload: '',
    crossOrigin: '',
    src: '',
    volume: 1,
    playbackRate: 1,
    duration: 180,
    currentTime: 0,
    buffered: { length: 1, start: () => 0, end: () => 45 },
    paused: true,
    error: null,
    addEventListener: (evt, fn) => { listenersMap[evt] = fn; },
    getAttribute: (attr) => (attr === 'src' ? (fakeAudioEl.src || null) : null),
    removeAttribute: (attr) => {
      if (attr === 'src') fakeAudioEl.src = '';
      if (attr === 'crossOrigin') fakeAudioEl.crossOrigin = '';
    },
    pause: () => { fakeAudioEl.paused = true; },
    play: async () => { fakeAudioEl.paused = false; },
    load: () => {}
  };
  const origAudio = globalThis.Audio;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  globalThis.Audio = function () { return fakeAudioEl; };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.URL.createObjectURL = () => 'blob:mock';
  globalThis.URL.revokeObjectURL = () => {};
  try {
    const { AudioPlayer } = await import('../js/player.js');
    const testPlayer = new AudioPlayer();
    let lastPlayerError = null;
    let lastBufferPct = 0;
    testPlayer.onError = (msg) => { lastPlayerError = msg; };
    testPlayer.onBufferUpdate = (pct) => { lastBufferPct = pct; };

    // Real track missing audio must NOT enable synthetic fallback
    testPlayer.loadTrack({ id: 'pub_missing', title: 'No Audio Track' });
    assert.equal(testPlayer.isSynthetic, false);
    assert.equal(testPlayer.hasAudioSource, false);
    const playedMissing = await testPlayer.play();
    assert.equal(playedMissing, false);
    assert.ok(lastPlayerError && lastPlayerError.includes('No audio stream'), 'Should report missing audio stream');

    // Streaming track uses metadata preload initially, switches to auto on play, and encodes non-ASCII URLs
    testPlayer.loadTrack({ id: 'pub_stream', title: 'Stream', audioUrl: 'https://pub-test.r2.dev/በስምህ ታምኛለው.mp3' });
    assert.equal(testPlayer.hasAudioSource, true);
    assert.equal(fakeAudioEl.preload, 'metadata');
    assert.ok(!fakeAudioEl.src.includes(' '), 'Stream URL spaces must be percent-encoded');
    listenersMap.progress();
    assert.equal(lastBufferPct, 25);
    const playedStream = await testPlayer.play();
    assert.equal(playedStream, true);
    assert.equal(fakeAudioEl.preload, 'auto');

    // Simulate buffering transitions
    let bufEvents = [];
    testPlayer.onBufferingChange = (state) => bufEvents.push(state);
    testPlayer.isPlaying = true;
    listenersMap.waiting();
    listenersMap.playing();
    assert.deepEqual(bufEvents, [true, false], 'Buffering callback should toggle waiting->true and playing->false');

    // Verify complete MediaSession handler registration
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const msActions = new Set();
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaSession: {
          setActionHandler(action) { msActions.add(action); },
          setPositionState() {}
        }
      }
    });
    try {
      testPlayer.updateMediaSession({ id: 'ms1', title: 'Song' }, {
        onPlay: () => {},
        onPause: () => {},
        onPrevioustrack: () => {},
        onNexttrack: () => {},
        onSeekTo: () => {},
        onSeekBackward: () => {},
        onSeekForward: () => {}
      });
      for (const act of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward']) {
        assert.ok(msActions.has(act), `MediaSession missing ${act} handler`);
      }
      assert.equal(typeof testPlayer.prefetchTrack, 'function', 'AudioPlayer must expose prefetchTrack for background caching');
      assert.equal(testPlayer._isCacheableAudioUrl('https://pub-test.r2.dev/tracks/a.mp3'), true);
      assert.equal(testPlayer._isCacheableAudioUrl('blob:mock'), false);
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    }

    // Simulate CORS retry + MediaError.code without accessing MediaError.message
    fakeAudioEl.crossOrigin = 'anonymous';
    fakeAudioEl.error = { code: 2 };
    listenersMap.error();
    assert.equal(fakeAudioEl.crossOrigin, '');
    listenersMap.error();
    assert.ok(lastPlayerError && lastPlayerError.includes('Network error'), 'Should emit code-mapped audio error');
    testPlayer.pause();

    const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.ok(swSrc.includes('url.origin !== self.location.origin'), 'Service worker must skip all cross-origin requests');
    const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const manifestJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assert.equal(pkgJson.version, manifestJson.version, 'package.json and manifest.json version must match');
    assert.ok(appJs.includes(`this.appVersion = 'v${pkgJson.version}'`), 'app.js appVersion must match package.json');
    const swCacheMatch = swSrc.match(/CACHE_NAME\s*=\s*['"]ethio-lyrics-cache-(v\d+)['"]/);
    assert.ok(swCacheMatch && appJs.includes(`this.cacheVersion = '${swCacheMatch[1]}'`), 'app.js cacheVersion must match sw.js CACHE_NAME');
    const staticAssetsBlock = swSrc.match(/const STATIC_ASSETS = \[([\s\S]*?)\];/);
    assert.ok(staticAssetsBlock, 'sw.js must define STATIC_ASSETS');
    for (const m of staticAssetsBlock[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (m[1] === './') continue;
      const rel = m[1].replace(/^\.\//, '');
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing STATIC_ASSETS file on disk: ${m[1]}`);
    }
  } finally {
    globalThis.Audio = origAudio;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
  }
  console.log('   OK');

  console.log('9. Testing functions/api/upload.js Cloudflare R2 guardrails...');
  const noBucketRes = await uploadPostHandler({
    request: new Request('https://example.com/api/upload', { method: 'POST' }),
    env: {}
  });
  assert.equal(noBucketRes.status, 503);

  const noAuthRes = await uploadPostHandler({
    request: new Request('https://example.com/api/upload', { method: 'POST' }),
    env: { MEDIA_BUCKET: { put: async () => {} } }
  });
  assert.equal(noAuthRes.status, 401);

  const noBucketDel = await uploadDeleteHandler({
    request: new Request('https://example.com/api/upload', { method: 'DELETE' }),
    env: {}
  });
  assert.equal(noBucketDel.status, 503);

  const noAuthDel = await uploadDeleteHandler({
    request: new Request('https://example.com/api/upload', { method: 'DELETE' }),
    env: { MEDIA_BUCKET: { delete: async () => {} } }
  });
  assert.equal(noAuthDel.status, 401);

  resetUploadRateLimitForTests();
  const baseNow = 1_700_000_000_000;
  const r1 = await checkUploadRateLimit({ key: 'user:test_u1', limit: 2, windowSec: 60, nowMs: baseNow });
  const r2 = await checkUploadRateLimit({ key: 'user:test_u1', limit: 2, windowSec: 60, nowMs: baseNow + 1000 });
  const r3 = await checkUploadRateLimit({ key: 'user:test_u1', limit: 2, windowSec: 60, nowMs: baseNow + 2000 });
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r3.allowed, false);
  assert.ok(r3.retryAfterSec >= 58);
  const rReset = await checkUploadRateLimit({ key: 'user:test_u1', limit: 2, windowSec: 60, nowMs: baseNow + 61_000 });
  assert.equal(rReset.allowed, true);
  assert.equal(rReset.remaining, 1);
  resetUploadRateLimitForTests();

  const fbSvcSrc = fs.readFileSync(path.join(ROOT, 'js/firebase-service.js'), 'utf8');
  assert.ok(fbSvcSrc.includes('firebase-analytics.js') && fbSvcSrc.includes('trackEvent('), 'firebase-service.js must wire Firebase Analytics');
  assert.ok(fbSvcSrc.includes('promotePendingMediaToR2'), 'firebase-service.js must support promoting pending R2 uploads on approval');
  for (const evt of ['play_mezmur', 'create_listen_room', 'join_listen_room', 'leave_listen_room', 'room_reaction']) {
    assert.ok(appJs.includes(`'${evt}'`), `app.js must track analytics event: ${evt}`);
  }

  // Test R2 pending staging key derivation, audit guardrails, and compression heuristics
  const noBucketAudit = await uploadGetHandler({
    request: new Request('https://example.com/api/upload?action=list', { method: 'GET' }),
    env: {}
  });
  assert.equal(noBucketAudit.status, 503);
  const noAuthAudit = await uploadGetHandler({
    request: new Request('https://example.com/api/upload?action=list', { method: 'GET' }),
    env: { MEDIA_BUCKET: { list: async () => ({ objects: [] }) } }
  });
  assert.equal(noAuthAudit.status, 401);

  const pendingKey = buildR2ObjectKey({
    folder: 'tracks',
    hashHex: '0123456789abcdef',
    safeName: 'mezmur.mp3',
    scope: 'pending',
    userHash: 'deadbeef'
  });
  assert.equal(pendingKey, 'pending/tracks/0123456789abcdef_deadbeef_mezmur.mp3');
  assert.equal(deriveLiveKeyFromPending(pendingKey), 'tracks/0123456789abcdef_mezmur.mp3');

  assert.equal(shouldCompressAudio({ bytes: 25 * 1024 * 1024, durationSec: 200, mimeType: 'audio/wav', fileName: 'a.wav' }).compress, true);
  assert.equal(shouldCompressAudio({ bytes: 8 * 1024 * 1024, durationSec: 200, mimeType: 'audio/mpeg', fileName: 'hi.mp3' }).compress, true);
  assert.equal(shouldCompressAudio({ bytes: 3 * 1024 * 1024, durationSec: 200, mimeType: 'audio/mpeg', fileName: 'ok.mp3' }).compress, false);
  assert.equal(chooseTargetBitrateKbps(240), 128);
  assert.equal(chooseTargetBitrateKbps(500), 96);

  const enc = new Mp3Encoder(1, 44100, 128);
  const mp3Frame = enc.encodeBuffer(new Int16Array(1152));
  const mp3Tail = enc.flush();
  assert.ok((mp3Frame.length + mp3Tail.length) > 100, 'lamejs Mp3Encoder must encode PCM frames');
  console.log('   OK');

  console.log('10. Testing CatalogSchema normalization & grouping...');
  const abinetId = makeArtistId('አቢነት አጎናፍር', 'Abinet Agonafir');
  const teddyId = makeArtistId('Teddy Afro');
  assert.notEqual(abinetId, teddyId);
  assert.ok(abinetId.startsWith('art_'));
  assert.ok(makeAlbumId(abinetId, 'Weleta').startsWith(`alb_${abinetId}_`));

  const catalogIdx = CatalogSchema.buildCatalogIndex([
    { id: 's1', title: 'Weleta', artist: 'አቢነት አጎናፍር', artistEn: 'Abinet Agonafir', album: 'Weleta', year: '2006', trackNumber: 2, genre: 'Tizita' },
    { id: 's2', title: 'Athijibegn', artist: 'አቢነት አጎናፍር', artistEn: 'Abinet Agonafir', album: 'Weleta', year: '2006', trackNumber: 1, genre: 'Tizita' },
    { id: 's3', title: 'Tikur Sew', artist: 'Teddy Afro', album: 'Tikur Sew', year: '2012', genre: 'Reggae' },
    { id: 's4', title: 'Freestyle', artist: 'Teddy Afro', album: 'Single', year: '2020' }
  ], [
    { id: abinetId, name: 'አቢነት አጎናፍር', nameEn: 'Abinet Agonafir', bio: 'Choir Leader' }
  ]);
  assert.equal(catalogIdx.artists.length, 2);
  assert.equal(catalogIdx.getArtist(abinetId).bio, 'Choir Leader');
  assert.equal(catalogIdx.albums.length, 3);
  const abinetAlbums = catalogIdx.getAlbumsByArtist(abinetId);
  assert.equal(abinetAlbums.length, 1);
  assert.equal(abinetAlbums[0].tracks[0].title, 'Athijibegn');
  assert.equal(abinetAlbums[0].tracks[1].title, 'Weleta');
  const teddyAlbums = catalogIdx.getAlbumsByArtist(teddyId);
  assert.equal(teddyAlbums.length, 2);
  const trackDerivedIdx = CatalogSchema.buildCatalogIndex([
    {
      id: 'tx1',
      title: 'Tizita',
      artist: 'Ezra',
      artistEn: 'Ezra HayleMikael',
      album: 'Single',
      cover: 'https://example.com/song.jpg',
      artistBio: 'St. Mary Debir Choir',
      artistCover: 'https://example.com/ezra.jpg'
    }
  ]);
  const ezraArt = trackDerivedIdx.artists[0];
  assert.equal(ezraArt.bio, 'St. Mary Debir Choir');
  assert.equal(ezraArt.cover, 'https://example.com/ezra.jpg');

  // Verify 4-tier Mezmur cover cascade: Mezmur cover -> Collection artwork -> Zemari image -> ELM default
  const z1Id = makeArtistId('Zemari One');
  const z2Id = makeArtistId('Zemari Two');
  const col1Id = makeAlbumId(z1Id, 'Vol 1');
  const cascadeIdx = CatalogSchema.buildCatalogIndex([
    { id: 'c_own', title: 'Own Art', artist: 'Zemari One', album: 'Vol 1', cover: 'https://example.com/own.jpg' },
    { id: 'c_col', title: 'Collection Fallback', artist: 'Zemari One', album: 'Vol 1' },
    { id: 'c_zem', title: 'Zemari Fallback', artist: 'Zemari One', album: 'Single' },
    { id: 'c_single_other', title: 'Single With Art', artist: 'Zemari Two', album: 'Single', cover: 'https://example.com/single2.jpg' },
    { id: 'c_def', title: 'Default Fallback', artist: 'Zemari Two', album: 'Single' }
  ], [
    { id: z1Id, name: 'Zemari One', cover: 'https://example.com/zemari1.jpg' }
  ], [
    { id: col1Id, title: 'Vol 1', artistId: z1Id, artistName: 'Zemari One', cover: 'https://example.com/col1.jpg' }
  ]);
  // Verify artwork resolution rule:
  // - 'player' mode: Mezmur cover -> Zemari image -> Collection artwork -> ELM default
  // - 'card' mode: Mezmur cover -> ELM default (triggers Title ፊደላት typographic fallback)
  assert.equal(CatalogSchema.resolveTrackCover(cascadeIdx.tracks.find(t => t.id === 'c_own'), cascadeIdx), 'https://example.com/own.jpg');
  assert.equal(CatalogSchema.resolveTrackCover(cascadeIdx.tracks.find(t => t.id === 'c_col'), cascadeIdx), 'https://example.com/zemari1.jpg');
  assert.equal(CatalogSchema.resolveTrackCover(cascadeIdx.tracks.find(t => t.id === 'c_zem'), cascadeIdx), 'https://example.com/zemari1.jpg');
  assert.equal(CatalogSchema.resolveTrackCover(cascadeIdx.tracks.find(t => t.id === 'c_def'), cascadeIdx), 'brand/elm-default-cover.svg');
  assert.equal(CatalogSchema.resolveTrackCover(cascadeIdx.tracks.find(t => t.id === 'c_own'), cascadeIdx, { mode: 'card' }), 'https://example.com/own.jpg');
  assert.equal(CatalogSchema.resolveTrackCover(cascadeIdx.tracks.find(t => t.id === 'c_col'), cascadeIdx, { mode: 'card' }), 'brand/elm-default-cover.svg');
  // Collection-only fallback when Zemari has no image
  const colOnlyArtistId = makeArtistId('Zemari NoImg');
  const colOnlyAlbumId = makeAlbumId(colOnlyArtistId, 'Col Only');
  const colOnlyIdx = CatalogSchema.buildCatalogIndex([
    { id: 'c_col_only', title: 'Col Only Track', artist: 'Zemari NoImg', album: 'Col Only' }
  ], [], [
    { id: colOnlyAlbumId, title: 'Col Only', artistId: colOnlyArtistId, artistName: 'Zemari NoImg', cover: 'https://example.com/col_only.jpg' }
  ]);
  assert.equal(CatalogSchema.resolveTrackCover(colOnlyIdx.tracks[0], colOnlyIdx, { mode: 'player' }), 'https://example.com/col_only.jpg');
  assert.equal(CatalogSchema.resolveTrackCover(colOnlyIdx.tracks[0], colOnlyIdx, { mode: 'card' }), 'brand/elm-default-cover.svg');

  // Verify legacy copied Zemari/Collection covers on track.cover are NOT treated as dedicated track artwork
  const legacyCopyIdx = CatalogSchema.buildCatalogIndex([
    { id: 'c_legacy_zem', title: 'Legacy Zemari Copy', artist: 'Zemari One', album: 'Vol 1', cover: 'https://example.com/zemari1.jpg', artistCover: 'https://example.com/zemari1.jpg' },
    { id: 'c_legacy_col', title: 'Legacy Col Copy', artist: 'Zemari One', album: 'Vol 1', cover: 'https://example.com/col1.jpg', albumCover: 'https://example.com/col1.jpg' }
  ], [
    { id: z1Id, name: 'Zemari One', cover: 'https://example.com/zemari1.jpg' }
  ], [
    { id: col1Id, title: 'Vol 1', artistId: z1Id, artistName: 'Zemari One', cover: 'https://example.com/col1.jpg' }
  ]);
  assert.equal(CatalogSchema.resolveTrackCover(legacyCopyIdx.tracks[0], legacyCopyIdx, { mode: 'card' }), 'brand/elm-default-cover.svg');
  assert.equal(CatalogSchema.resolveTrackCover(legacyCopyIdx.tracks[1], legacyCopyIdx, { mode: 'card' }), 'brand/elm-default-cover.svg');
  assert.equal(CatalogSchema.resolveTrackCover(legacyCopyIdx.tracks[1], legacyCopyIdx, { mode: 'player' }), 'https://example.com/zemari1.jpg');

  // Verify encoded URL legacy copy detection works
  const encodedLegacyIdx = CatalogSchema.buildCatalogIndex([
    { id: 'c_enc_col', title: 'Encoded Col Copy', artist: 'Zemari One', album: 'Vol 1', cover: 'https://example.com/my%20col.jpg', albumCover: 'https://example.com/my col.jpg' }
  ], [
    { id: z1Id, name: 'Zemari One', cover: 'https://example.com/zemari1.jpg' }
  ], [
    { id: col1Id, title: 'Vol 1', artistId: z1Id, artistName: 'Zemari One', cover: 'https://example.com/my col.jpg' }
  ]);
  assert.equal(CatalogSchema.resolveTrackCover(encodedLegacyIdx.tracks[0], encodedLegacyIdx, { mode: 'card' }), 'brand/elm-default-cover.svg');

  // Verify renderMusicGrid uses 'card' mode, Hero hides default SVG over fallback, and Library Grid doesn't override hide
  const appSrcForArt = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const cssSrcForArt = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
  assert.ok(/renderMusicGrid\(container, tracks, emptyMessage\)\s*\{[\s\S]{0,1200}resolveTrackCover\(track, 'card'\)/.test(appSrcForArt), 'renderMusicGrid must resolve covers in card mode');
  assert.ok(cssSrcForArt.includes('.hero-spotlight-art.has-fallback .hero-artwork-img'), 'Hero spotlight CSS must hide img when has-fallback is active');
  assert.ok(!/\.library-tracks-grid\s*\{[^}]*display:\s*grid\s*!important/i.test(cssSrcForArt), '.library-tracks-grid must not force display: grid !important');

  // Verify changing/setting a Collection cover never overwrites or changes its Zemari's artwork
  const colArtistId = makeArtistId('Zemari Three');
  const colAlbumId = makeAlbumId(colArtistId, 'Collection X');
  const isolatedIdx = CatalogSchema.buildCatalogIndex([
    { id: 'cx1', title: 'Track X', artist: 'Zemari Three', album: 'Collection X', cover: 'https://example.com/col-new.jpg' }
  ], [
    { id: colArtistId, name: 'Zemari Three', cover: 'brand/elm-default-cover.svg' }
  ], [
    { id: colAlbumId, title: 'Collection X', artistId: colArtistId, artistName: 'Zemari Three', cover: 'https://example.com/col-new.jpg' }
  ]);
  assert.equal(isolatedIdx.getArtist(colArtistId).cover, 'brand/elm-default-cover.svg');
  assert.equal(isolatedIdx.getAlbum(colAlbumId).cover, 'https://example.com/col-new.jpg');
  assert.ok(!firebaseSvcSrc.includes('await this.saveArtist({\n        id: newArtistId,\n        name: newArtistName,\n        nameEn: newArtistEn,\n        cover: newCover'), 'updateAlbumCatalog must never pass collection cover to saveArtist');
  console.log('   OK');

  console.log('11. Testing Bilingual & LRC full-text search...');
  const searchPool = [
    {
      id: 'q1',
      title: 'ውለታ',
      titleEn: 'Weleta',
      artist: 'አቢነት አጎናፍር',
      artistEn: 'Abinet Agonafir',
      album: 'Weleta',
      lyrics: '[00:12.00]ልቤ ሆይ ተረጋጋ\n[00:24.50]አዲስ ቀን ይመጣል'
    },
    {
      id: 'q2',
      title: 'Tizita',
      titleEn: 'Tizita',
      artist: 'Aster Aweke',
      artistEn: 'Aster Aweke',
      album: 'Hagere',
      lyrics: '[00:08.00]Memories flow through the night'
    },
    {
      id: 'q3',
      title: 'አምንሀለሁ',
      titleEn: 'Amnihalehu',
      artist: 'ዘማሪ',
      artistEn: 'Zemari',
      album: 'Single',
      lrc: '[00:42.50]በምሕረትህ ብዛት ቆሜአለሁ\n[00:50.00]ብሥራት ነው ለዓለም ፀሎትና ኃይል'
    }
  ];
  const enSearch = searchCatalog(searchPool, 'weleta');
  assert.equal(enSearch.results.length, 1);
  assert.equal(enSearch.results[0].track.id, 'q1');
  const artistEnSearch = searchCatalog(searchPool, 'agonafir');
  assert.equal(artistEnSearch.results[0].track.id, 'q1');
  assert.equal(artistEnSearch.artists.length, 1);
  const lrcSearch = searchCatalog(searchPool, 'Memories flow');
  assert.equal(lrcSearch.results.length, 1);
  assert.equal(lrcSearch.results[0].matchType, 'lyrics');
  assert.equal(lrcSearch.results[0].matchedLyric.time, 8);
  const lrcFieldSearch = searchCatalog(searchPool, 'በምሕረትህ ብዛት');
  assert.equal(lrcFieldSearch.results.length, 1);
  assert.equal(lrcFieldSearch.results[0].track.id, 'q3');
  assert.equal(lrcFieldSearch.results[0].matchType, 'lyrics');
  assert.equal(lrcFieldSearch.results[0].matchedLyric.time, 42.5);
  // Homophonous Fidel (ሞክሼ ፊደላት) search checks
  const homo1 = searchCatalog(searchPool, 'ብስራት');
  assert.equal(homo1.results[0].track.id, 'q3');
  assert.equal(homo1.results[0].matchedLyric.time, 50);
  const homo2 = searchCatalog(searchPool, 'ጸሎት');
  assert.equal(homo2.results[0].track.id, 'q3');
  const homo3 = searchCatalog(searchPool, 'አለም');
  assert.equal(homo3.results[0].track.id, 'q3');
  const homo4 = searchCatalog(searchPool, 'ሀይል');
  assert.equal(homo4.results[0].track.id, 'q3');
  const amSearch = searchCatalog(searchPool, 'ተረጋጋ');
  assert.equal(amSearch.results[0].track.id, 'q1');
  assert.equal(amSearch.results[0].matchedLyric.time, 12);
  console.log('   OK');

  console.log('12. Testing Storage resume, queue persistence & playlist reordering...');
  const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const lsMem = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (lsMem.has(k) ? lsMem.get(k) : null),
      setItem: (k, v) => lsMem.set(k, String(v)),
      removeItem: (k) => lsMem.delete(k)
    }
  });
  try {
    const { Storage } = await import('../js/storage.js');
    Storage.setLastPositionSec(94.6);
    assert.equal(Storage.getLastPositionSec(), 94);
    Storage.setLastQueueIds(['q1', 'q2']);
    assert.deepEqual(Storage.getLastQueueIds(), ['q1', 'q2']);
    const pl = Storage.createPlaylist({ title: 'Ordered', trackIds: ['t1', 't2', 't3'] });
    assert.equal(Storage.reorderPlaylistTracks(pl.id, 2, 0), true);
    assert.deepEqual(Storage.getPlaylist(pl.id).trackIds, ['t3', 't1', 't2']);
  } finally {
    if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
  }
  console.log('   OK');

  console.log('13. Testing PaletteExtractor contrast clamp & AudioEQ presets...');
  const clampedDark = PaletteExtractor._clampAccentRgb({ r: 5, g: 5, b: 8 }, { minL: 0.44, maxL: 0.66, minS: 0.42 });
  assert.ok(Math.max(clampedDark.r, clampedDark.g, clampedDark.b) >= 120, 'Dark accent should be boosted above dark glass threshold');
  const clampedBright = PaletteExtractor._clampAccentRgb({ r: 254, g: 254, b: 254 }, { minL: 0.44, maxL: 0.66, minS: 0.42 });
  assert.ok(Math.max(clampedBright.r, clampedBright.g, clampedBright.b) <= 185, 'Bright accent should be clamped so white typography keeps contrast');
  assert.ok(EQ_PRESETS.flat && EQ_PRESETS.tizita && EQ_PRESETS.tizita.gains.length === 5);
  console.log('   OK');

  console.log('14. Testing Mezmur metadata normalization, search & recommendation scoring...');
  const rawMezmur = {
    id: 'm1',
    title: 'ይትባረክ እግዚአብሔር',
    artist: 'ዘማሪ ይልማ ኃይሉ',
    hymnCategory: 'Misgana (Praise & Thanksgiving)',
    liturgicalSeason: 'Tinsae / Easter (ትንሣኤ)',
    feastOrDedication: 'Medhane Alem',
    zemaMode: "Ge'ez (ግዕዝ)",
    vocalStyle: 'Solo Zemari (ነጠላ ዘማሪ)',
    language: 'Amharic (አማርኛ)',
    devotionalMood: 'Joyful & Festive (ደስታና ምስጋና)',
    era: 'Classical / Traditional (ቀደምት)',
    composer: 'Traditional',
    scriptureReference: 'Psalm 118',
    churchDebir: 'Kidist Silassie',
    externalUrl: 'https://youtube.com/watch?v=example',
    tags: 'praise, resurrection, morning'
  };
  const normMezmur = CatalogSchema.normalizeTrack(rawMezmur);
  assert.equal(normMezmur.hymnCategory, 'Misgana (Praise & Thanksgiving)');
  assert.equal(normMezmur.genre, 'Misgana (Praise & Thanksgiving)');
  assert.equal(normMezmur.scriptureReference, 'Psalm 118');
  assert.equal(normMezmur.churchDebir, 'Kidist Silassie');
  assert.equal(normMezmur.externalUrl, 'https://youtube.com/watch?v=example');
  assert.deepEqual(normMezmur.tags, ['praise', 'resurrection', 'morning']);
  assert.equal(CatalogSchema.normalizeTrack({ ...rawMezmur, externalUrl: 'javascript:alert(1)' }).externalUrl, '');

  const mezmurPool = [
    normMezmur,
    CatalogSchema.normalizeTrack({
      id: 'm2',
      title: 'እንደ ቸርነትህ',
      artist: 'ዘማሪ ቴዎድሮስ ዮሴፍ',
      hymnCategory: 'Nisiha (Repentance & Mercy)',
      liturgicalSeason: 'Abiy Tsom / Great Lent (ዐቢይ ጾም)',
      zemaMode: 'Begena / Traditional',
      tags: ['mercy', 'lent']
    }),
    CatalogSchema.normalizeTrack({
      id: 'm3',
      title: 'ተነሣ ክርስቶስ',
      artist: 'መዘምራን',
      hymnCategory: 'Misgana (Praise & Thanksgiving)',
      liturgicalSeason: 'Tinsae / Easter (ትንሣኤ)',
      zemaMode: "Ge'ez (ግዕዝ)",
      tags: ['resurrection']
    })
  ];
  const debirSearch = searchCatalog(mezmurPool, 'Silassie');
  assert.equal(debirSearch.results.length, 1);
  assert.equal(debirSearch.results[0].track.id, 'm1');
  const scriptureSearch = searchCatalog(mezmurPool, 'Psalm 118');
  assert.equal(scriptureSearch.results.length, 1);
  const seasonSearch = searchCatalog(mezmurPool, 'Abiy Tsom');
  assert.equal(seasonSearch.results.length, 1);
  assert.equal(seasonSearch.results[0].track.id, 'm2');

  const mezmurRecs = RecommendationEngine.getPersonalizedRecommendations(mezmurPool, {
    favorites: ['m1'],
    recentlyPlayed: ['m1'],
    currentTrack: normMezmur,
    limit: 3
  });
  assert.equal(mezmurRecs.length, 3);
  const related = RecommendationEngine.getBecauseYouListenedShelf(mezmurPool, { currentTrack: normMezmur });
  assert.ok(related && related.tracks[0].id === 'm3');
  console.log('   OK');

  console.log('15. Testing Cloud Video Render mode CSS, script syntax & /api/render auth guard...');
  execFileSync(process.execPath, ['--check', path.join(ROOT, 'scripts/render-video.mjs')], { stdio: 'pipe' });
  const renderScriptSrc = fs.readFileSync(path.join(ROOT, 'scripts/render-video.mjs'), 'utf8');
  assert.ok(renderScriptSrc.includes('@napi-rs/canvas') && renderScriptSrc.includes('rawvideo'), 'render-video.mjs must use native @napi-rs/canvas rawvideo pipe');
  assert.ok(renderScriptSrc.includes('normalizeVideoTheme') && renderScriptSrc.includes('isFullBleedVideoTheme'), 'render-video.mjs must use shared multi-screen theme helpers');
  assert.ok(renderScriptSrc.includes('overlay=0:0:shortest=1'), 'render-video.mjs must composite custom background videos cleanly via FFmpeg overlay');
  assert.ok(renderScriptSrc.includes('setpts=PTS/') && renderScriptSrc.includes('playbackSpeed'), 'render-video.mjs must scale background video and canvas animation speed to match audio speedRate');
  assert.ok(renderScriptSrc.includes('prepareProcessedAudio') && renderScriptSrc.includes('buildFfmpegAudioFilters'), 'render-video.mjs must pre-process altered audio via shared FFmpeg FX builder');
  const videoCanvasSrc = fs.readFileSync(path.join(ROOT, 'js/video-canvas-renderer.js'), 'utf8');
  assert.ok(videoCanvasSrc.includes('createGrainTileSprite') && videoCanvasSrc.includes('drawSongProgressBar') && videoCanvasSrc.includes('drawStudioBeacon'), 'video-canvas-renderer.js must support Tier 1 grain, progress bar, and 1999 broadcast beacon');
  assert.ok(videoCanvasSrc.includes('drawAudioReactiveDiscHalo') && videoCanvasSrc.includes('drawSleeveSheen') && videoCanvasSrc.includes('drawBilingualIntroBanner') && videoCanvasSrc.includes('drawBilingualOutroCard'), 'video-canvas-renderer.js must support Tier 2/3 audio-reactive halo, sleeve sheen, and bilingual intro/outro cards');
  assert.ok(
    adminIds.has('btnPresetTikTokShort') &&
    adminIds.has('btnPresetYouTubeFull') &&
    adminIds.has('btnVideoStudioCopyCaption') &&
    adminIds.has('videoStudioAudioReactive') &&
    adminIds.has('videoStudioSpectrumRing') &&
    adminIds.has('videoStudioLineSweep') &&
    adminIds.has('videoStudioEndCard') &&
    adminIds.has('videoStudioHookText'),
    'admin.html must include Video Studio Tier 2/3 presets, toggles, hook input, and caption copy controls'
  );
  assert.ok(appJs.includes('lyricsPrefs') && appJs.includes('translate3d(0, ${(-this._renderScrollTop)'), 'app.js must sync lyricsPrefs and use subpixel translate3d scrolling in renderMode');
  assert.ok(css.includes('#app.render-mode.render-vertical .tiktok-watermark-overlay'), 'Missing vertical safe-zone watermark CSS');
  assert.ok(css.includes('#app.render-mode.render-vertical .stage-split'), 'Missing vertical safe-zone stage padding CSS');
  assert.ok(css.includes('#app.render-mode .lyrics-container'), 'Missing render-mode overflow hidden CSS');
  assert.ok(fs.existsSync(path.join(ROOT, '.github/workflows/render-video.yml')), 'Missing GitHub Actions render workflow');

  const unauthPost = await renderPostHandler({
    request: new Request('https://example.com/api/render', { method: 'POST', body: '{}' }),
    env: { GITHUB_PAT: 'test' }
  });
  assert.equal(unauthPost.status, 401);

  const unauthGet = await renderGetHandler({
    request: new Request('https://example.com/api/render?action=status', { method: 'GET' }),
    env: { GITHUB_PAT: 'test' }
  });
  assert.equal(unauthGet.status, 401);

  const unauthDel = await renderDeleteHandler({
    request: new Request('https://example.com/api/render?key=renders/test.mp4', { method: 'DELETE' }),
    env: {}
  });
  assert.equal(unauthDel.status, 401);

  const renderPreflight = await renderOptionsHandler({
    request: new Request('https://example.com/api/render', {
      method: 'OPTIONS',
      headers: { Origin: 'https://ethio-lyrics-player.pages.dev' }
    })
  });
  assert.equal(renderPreflight.status, 204);
  assert.equal(renderPreflight.headers.get('Access-Control-Allow-Origin'), 'https://ethio-lyrics-player.pages.dev');

  const uploadPreflight = await uploadOptionsHandler({
    request: new Request('https://example.com/api/upload', {
      method: 'OPTIONS',
      headers: { Origin: 'https://ethio-lyrics-player.pages.dev' }
    })
  });
  assert.ok((uploadPreflight.headers.get('Access-Control-Allow-Headers') || '').includes('X-Content-Hash'));
  assert.ok(adminVideoJs.includes('_xhrUploadBlob('), 'admin-video-studio.js must use XHR upload with progress & retry for custom video backdrops');
  console.log('   OK');

  console.log('16. Testing client-side router, SPA base href, 404 view & SW precache...');
  assert.ok(html.includes('<base href="/">'), 'index.html must include <base href="/"> for nested routes');
  assert.ok(htmlIds.has('tabViewNotFound') && htmlIds.has('btnNotFoundHome'), 'index.html must include 404 view');
  assert.ok(css.includes('.not-found-card'), 'css/style.css must style .not-found-card');
  const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.ok(swSrc.includes('./js/router.js'), 'sw.js must precache ./js/router.js');
  assert.ok(appJs.includes('popstate') && appJs.includes('showNotFoundView('), 'app.js must handle popstate and 404 view');

  assert.equal(parseRoute('/').name, 'home');
  assert.equal(parseRoute('/zemarian').name, 'zemarian');
  assert.equal(parseRoute('/zemarian/').canonicalPath, '/zemarian');
  assert.equal(parseRoute('/artists').canonicalPath, '/zemarian');
  assert.equal(parseRoute('/library').canonicalPath, '/mezmurs');
  assert.equal(parseRoute('/albums').canonicalPath, '/collections');
  assert.equal(parseRoute('/collections').name, 'collections');
  assert.equal(parseRoute('/playlists').name, 'playlists');
  assert.equal(parseRoute('/playlists/liked').name, 'playlist-smart');
  assert.equal(parseRoute('/playlists/recent').entityId, 'recent');
  assert.equal(parseRoute('/offline').name, 'offline');
  assert.equal(parseRoute('/upload').name, 'upload');
  assert.equal(parseRoute('/lyrics').name, 'lyrics');
  assert.equal(parseRoute('/settings').name, 'settings');

  const amharicArtist = parseRoute('/zemarian/%E1%8B%98%E1%88%9B%E1%88%AA');
  assert.equal(amharicArtist.name, 'zemari-detail');
  assert.equal(amharicArtist.entityId, 'ዘማሪ');
  assert.equal(buildPath({ name: 'zemari-detail', entityId: 'ዘማሪ' }), '/zemarian/%E1%8B%98%E1%88%9B%E1%88%AA');

  const colRoute = parseRoute('/collections/alb_123');
  assert.equal(colRoute.name, 'collection-detail');
  assert.equal(colRoute.entityId, 'alb_123');

  const songRoute = parseRoute('/mezmurs/trk_99');
  assert.equal(songRoute.name, 'mezmur-detail');
  assert.equal(songRoute.entityId, 'trk_99');

  const lyricsTrackRoute = parseRoute('/lyrics/trk_99');
  assert.equal(lyricsTrackRoute.name, 'lyrics');
  assert.equal(lyricsTrackRoute.entityId, 'trk_99');

  const roomPathRoute = parseRoute('/room/ethio-4b2c', '?mode=local');
  assert.equal(roomPathRoute.name, 'room');
  assert.equal(roomPathRoute.roomCode, 'ETHIO-4B2C');
  assert.equal(roomPathRoute.mode, 'local');
  assert.equal(buildPath(roomPathRoute), '/room/ETHIO-4B2C?mode=local');

  const legacyRoomRoute = parseRoute('/', '?room=ethio-abcd&mode=cloud');
  assert.equal(legacyRoomRoute.name, 'room');
  assert.equal(legacyRoomRoute.roomCode, 'ETHIO-ABCD');

  const notFoundRoute = parseRoute('/does-not-exist/nested');
  assert.equal(notFoundRoute.name, 'not-found');
  assert.equal(notFoundRoute.tab, 'not-found');
  assert.equal(notFoundRoute.missingPath, '/does-not-exist/nested');
  assert.ok(getRouteTitle(notFoundRoute).includes('404'));
  console.log('   OK');

  console.log('18. Testing Video Studio clip lyric filtering, preview module & collapsible jobs UI...');
  const {
    filterLyricsForRange,
    VIDEO_THEMES,
    VIDEO_FONT_STYLES,
    normalizeVideoTheme,
    resolveEthiopicFontSpec,
    splitTwoToneLyricLines,
    measureMusicTextWidth,
    createVideoScene
  } = await import('../js/video-canvas-renderer.js');
  const {
    AUDIO_FX_PRESETS,
    normalizeAudioFxOptions,
    estimateOutputDurationSec,
    buildFfmpegAudioFilters,
    resolveClipTiming,
    buildFfmpegIntroSfxSpec
  } = await import('../js/utils/video-audio-fx.js');

  assert.equal(VIDEO_THEMES.length, 5, 'Video renderer must expose all 5 screen templates');
  assert.equal(VIDEO_FONT_STYLES.length, 4, 'Video renderer must expose 4 Amharic font styles');
  assert.ok(resolveEthiopicFontSpec('poster-black').family.includes('Noto Sans Ethiopic'));
  assert.ok(resolveEthiopicFontSpec('sacred-serif').family.includes('Noto Serif Ethiopic'));
  assert.equal(Object.keys(AUDIO_FX_PRESETS).length, 6, 'Should expose 6 viral audio FX presets');

  const slowedFx = normalizeAudioFxOptions({ preset: 'slowed-reverb' });
  assert.equal(slowedFx.speedRate, 0.88);
  assert.equal(slowedFx.shiftPitch, true);
  assert.equal(slowedFx.reverbLevel, 'cathedral');
  const stretchedDur = estimateOutputDurationSec(30, slowedFx);
  assert.ok(stretchedDur > 34 && stretchedDur < 36, `Slowed 30s clip should stretch to ~34.8s, got ${stretchedDur}`);

  const slowedFilters = buildFfmpegAudioFilters(slowedFx, { normalizeAudio: true, smoothFades: true, sourceClipSec: 30, startSec: 10 });
  assert.ok(slowedFilters.some((f) => f.includes('asetrate=48000*0.88')), 'Slowed pitch-shift must use rate-normalized asetrate');
  assert.ok(slowedFilters.some((f) => f.includes('aecho=')), 'Cathedral reverb must emit multi-tap aecho filter');
  assert.ok(slowedFilters.some((f) => f.includes('loudnorm=I=-14')), 'Must apply -14 LUFS loudness normalization');

  const spatialFilters = buildFfmpegAudioFilters({ preset: '8d-ethereal' }, { normalizeAudio: true, smoothFades: true, sourceClipSec: 20, startSec: 0 });
  assert.ok(spatialFilters.some((f) => f.includes('apulsator=')), '8D spatial must include apulsator panning filter');

  const naturalSlowFilters = buildFfmpegAudioFilters({ preset: 'slowed-reverb', shiftPitch: false }, { sourceClipSec: 20 });
  assert.ok(naturalSlowFilters.some((f) => f.startsWith('atempo=0.88')), 'Keeping natural pitch must use atempo instead of asetrate');

  assert.ok(
    adminIds.has('videoStudioAudioFxChips') &&
    adminIds.has('videoStudioAudioSpeed') &&
    adminIds.has('videoStudioAudioPitchShift') &&
    adminIds.has('videoStudioAudioReverb') &&
    adminIds.has('videoStudioAudioWarmth') &&
    adminIds.has('videoStudioAudio8d') &&
    adminIds.has('videoStudioFontStyle') &&
    adminIds.has('btnVideoStudioAuditionAudio') &&
    adminIds.has('btnVideoStudioFullscreenPreview') &&
    adminIds.has('videoStudioLyricPickerBox') &&
    adminIds.has('btnClipPickStart') &&
    adminIds.has('btnClipPickEnd') &&
    adminIds.has('videoStudioLyricPickerList') &&
    adminIds.has('btnVideoStudioResetPrefs') &&
    adminIds.has('videoStudioBgCard'),
    'admin.html must include Video Studio Audio FX presets, fine-tune controls, Amharic font picker, Sound Audition, Fullscreen toggle, and 2-tap lyric picker'
  );
  assert.ok(
    adminVideoJs.includes('_buildSceneConfig()') &&
    adminVideoJs.includes('_updateAudioFxState()') &&
    adminVideoJs.includes('togglePreviewAudio()') &&
    adminVideoJs.includes('togglePreviewFullscreen()') &&
    adminVideoJs.includes('_renderLyricPicker()'),
    'admin-video-studio.js must define core Video Studio config, Audio FX sync, audition, fullscreen, and lyric range picker methods'
  );
  assert.ok(css.includes('.modal-body > *') && css.includes('flex-shrink: 0'), 'Modal body children must not crush tabs vertically on small viewports');
  assert.ok(css.includes('.settings-admin-banner') && css.includes('flex-wrap: wrap'), 'Settings admin banner must wrap cleanly on mobile widths');
  assert.ok(adminHtml.includes('id="videoStudioAudioSpeed" type="range" min="0.75" max="1.25" step="0.01"'), 'Speed slider must use step=0.01 so presets match cleanly');
  assert.ok(swSrc.includes('./js/utils/video-audio-fx.js'), 'sw.js must precache ./js/utils/video-audio-fx.js');
  assert.equal(VIDEO_THEMES.length, 5, 'Video renderer must expose all 5 screen templates');
  assert.equal(normalizeVideoTheme('theme-sacred-player'), 'theme-sacred-player');
  assert.equal(normalizeVideoTheme('theme-minimal-devotion'), 'theme-minimal-devotion');
  assert.equal(normalizeVideoTheme('theme-live-stage'), 'theme-live-stage');
  assert.equal(normalizeVideoTheme('invalid-theme'), 'theme-apple-kinetic');

  const fakeMeasureCtx = { measureText: (t) => ({ width: String(t).length * 24 }) };
  const splitTwo = splitTwoToneLyricLines(fakeMeasureCtx, 'ጎጆዬን ከምላሽ ሞላልኝ', 600);
  assert.equal(splitTwo.length, 2, 'splitTwoToneLyricLines should balance multi-word single-line lyrics cleanly');

  assert.equal(buildR2ObjectKey({ folder: 'render-bg', hashHex: '0123456789abcdef', safeName: 'candle.jpg', scope: 'live' }), 'render-bg/0123456789abcdef_candle.jpg');

  assert.ok(
    adminIds.has('videoStudioScreenGrid') &&
    adminIds.has('videoStudioBgChips') &&
    adminIds.has('btnVideoStudioPickBg') &&
    adminIds.has('videoStudioBgFileInput') &&
    adminIds.has('videoStudioBgFileChip') &&
    adminIds.has('btnVideoStudioClearBg') &&
    adminIds.has('videoStudioTextPosition') &&
    adminIds.has('videoStudioScrimLevel') &&
    adminIds.has('videoStudioTwoToneLyrics') &&
    adminIds.has('videoStudioKenBurns'),
    'admin.html must include visual screen selector cards, media picker, and composition controls'
  );
  const clipSample = [
    { time: 10, text: 'Before clip' },
    { time: 20, text: 'Active at start' },
    { time: 28, text: 'Inside clip' },
    { time: 45, text: 'After clip' }
  ];
  const filtered = filterLyricsForRange(clipSample, 22, 35, true);
  assert.deepEqual(filtered.map((l) => l.text), ['Active at start', 'Inside clip']);
  const strictClipSample = [
    { time: 62.45, text: 'እመቤቴ ማርያም ይድረስሽ ሰላምታ' },
    { time: 67.45, text: 'ሕይወቱን የሠጠ ፍጹም ለሰላም' },
    { time: 72.10, text: 'ሁሉንም የሚችል ያለ በአርያም' },
    { time: 84.10, text: 'ጌታ የመረጠሽ እስከ ዘለአለም' },
    { time: 89.40, text: 'የአምላክ ማደሪያ ድንግል ማርያም' }
  ];
  const strictTiming = resolveClipTiming({
    startSec: 67.45,
    endSec: 89.22,
    rangeMode: 'clip',
    clipIntroFx: 'breath-swell',
    audioFx: slowedFx
  });
  assert.equal(strictTiming.lyricStartSec, 67.45);
  assert.equal(strictTiming.audioStartSec, 66.45);
  assert.equal(strictTiming.preRollSec, 1.0);
  const strictFiltered = filterLyricsForRange(
    strictClipSample,
    strictTiming.audioStartSec,
    strictTiming.endSec,
    true,
    strictTiming.lyricStartSec
  );
  assert.equal(strictFiltered[0].text, 'ሕይወቱን የሠጠ ፍጹም ለሰላም', 'Pre-roll audio start must not pull in preceding 1:02 line');
  assert.equal(strictFiltered[strictFiltered.length - 1].text, 'ጌታ የመረጠሽ እስከ ዘለአለም', 'Closing line must not bleed into next 1:29 line');

  // Verify moving audio start 60 seconds (1 minute) back still starts strictly at the selected start lyric
  const longLeadTiming = resolveClipTiming({
    startSec: 67.45,
    endSec: 89.22,
    rangeMode: 'clip',
    clipIntroFx: 'off',
    audioLeadSec: 60.0,
    audioFx: slowedFx
  });
  assert.equal(longLeadTiming.lyricStartSec, 67.45);
  assert.equal(longLeadTiming.audioStartSec, 7.45);
  assert.equal(longLeadTiming.preRollSec, 60.0);
  const longLeadFiltered = filterLyricsForRange(
    strictClipSample,
    longLeadTiming.audioStartSec,
    longLeadTiming.endSec,
    true,
    longLeadTiming.lyricStartSec
  );
  assert.equal(longLeadFiltered[0].text, 'ሕይወቱን የሠጠ ፍጹም ለሰላም', 'Moving audio start 60s back must still start on the selected lyric');

  const breathSpec = buildFfmpegIntroSfxSpec('breath-swell', 1.0);
  const whooshSpec = buildFfmpegIntroSfxSpec('cinematic-whoosh', 1.0);
  assert.ok(breathSpec?.lavfiInput.startsWith('anoisesrc=color=pink'), 'breath-swell must use FFmpeg anoisesrc audio source');
  assert.ok(breathSpec?.sfxFilter.includes('afade=t=in'));
  assert.ok(whooshSpec?.lavfiInput.startsWith('anoisesrc=color=pink'), 'cinematic-whoosh must use FFmpeg anoisesrc audio source');
  assert.ok(buildFfmpegIntroSfxSpec('sanctuary-chime', 1.0)?.lavfiInput.startsWith('sine='));
  assert.equal(buildFfmpegIntroSfxSpec('off', 1.0), null);
  assert.ok(
    adminIds.has('videoStudioClipIntroFx') &&
    adminIds.has('videoStudioPreRollStar') &&
    adminIds.has('videoStudioShowLyrics') &&
    adminIds.has('btnVideoStudioAudioBack1') &&
    adminIds.has('btnVideoStudioAudioBack5') &&
    adminIds.has('btnVideoStudioAudioFwd1') &&
    adminIds.has('btnVideoStudioAudioFwd5') &&
    adminIds.has('videoStudioAudioLeadBar') &&
    adminIds.has('videoStudioAudioLeadBadge') &&
    adminIds.has('btnVideoStudioAudioLeadReset') &&
    adminVideoJs.includes('nudgeAudioLead('),
    'Clip intro FX selector, star/lyrics toggles, and audio lead nudge controls must be wired in Admin Video Studio'
  );

  const noteW = measureMusicTextWidth(fakeMeasureCtx, '♪ ዘማሪ ♪');
  const plainW = measureMusicTextWidth(fakeMeasureCtx, ' ዘማሪ ');
  assert.ok(noteW > plainW, 'measureMusicTextWidth must allocate proportional width for vector music notes');

  const ymlSrc = fs.readFileSync(path.join(ROOT, '.github/workflows/render-video.yml'), 'utf8');
  assert.ok(ymlSrc.includes('NotoSansSymbols-Bold.ttf') && ymlSrc.includes('NotoSansSymbols2-Regular.ttf'), 'Workflow must download Noto Sans Symbols fonts for Linux fallback');

  // Verify preRollStar=false removes the star cue cleanly during pre-roll (and showLyrics=false hides lyrics)
  const mockCanvasFactory = (w, h) => {
    const calls = [];
    return {
      width: w,
      height: h,
      _calls: calls,
      getContext: () => ({
        save() {}, restore() {}, setTransform() {}, translate() {}, scale() {}, rotate() {}, beginPath() {}, closePath() {},
        moveTo() { calls.push('moveTo'); }, lineTo() {}, arcTo() {}, quadraticCurveTo() {}, bezierCurveTo() {},
        arc() { calls.push('arc'); }, ellipse() { calls.push('ellipse'); }, rect() {}, setLineDash() {},
        fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clearRect() {}, clip() {}, drawImage() {},
        measureText: (t) => ({ width: String(t).length * 20 }),
        fillText(t) { calls.push(`fillText:${t}`); },
        strokeText(t) { calls.push(`strokeText:${t}`); },
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createPattern: () => ({})
      })
    };
  };
  const starTestTrack = { title: '♪ መዝሙር ♪', artist: 'ዘማሪ', lrc: '[00:05.00]♪ መጀመሪያ ♪\n[00:10.00]ሁለተኛ' };
  const noStarScene = createVideoScene({
    createCanvas: mockCanvasFactory,
    track: starTestTrack,
    format: '9x16',
    theme: 'theme-sacred-player',
    startSec: 4,
    lyricStartSec: 5,
    endSec: 12,
    renderOptions: { preRollStar: false, particlesEnabled: false, filmGrain: false, showLyrics: true }
  });
  const noStarCanvas = noStarScene.renderFrame(4.2, 16.7, true, 0.3, 0.2);
  assert.ok(!noStarCanvas._calls.some((c) => c.includes('✦')), 'preRollStar=false must not draw ✦ during pre-roll');
  const droppedLyricCanvas = noStarScene.renderFrame(5.2, 16.7, true, 0.3, 1.2);
  assert.ok(
    droppedLyricCanvas._calls.includes('ellipse') && droppedLyricCanvas._calls.some((c) => c.includes('መጀመሪያ')),
    'Vector note line should render elliptical noteheads and lyric text chunks cleanly once lyrics begin'
  );

  const noLyricsScene = createVideoScene({
    createCanvas: mockCanvasFactory,
    track: starTestTrack,
    format: '9x16',
    theme: 'theme-sacred-player',
    startSec: 5,
    lyricStartSec: 5,
    endSec: 12,
    renderOptions: { showLyrics: false, particlesEnabled: false, filmGrain: false }
  });
  const noLyricsCanvas = noLyricsScene.renderFrame(6.0, 16.7, true, 0.3, 1.0);
  assert.ok(!noLyricsCanvas._calls.some((c) => c.includes('መጀመሪያ') || c.includes('ሁለተኛ')), 'showLyrics=false must hide all synced lyric lines');

  // Verify smooth cross-fade from pre-roll star into first lyric (star dissolves as first lyric fades in)
  const crossFadeScene = createVideoScene({
    createCanvas: mockCanvasFactory,
    track: starTestTrack,
    format: '9x16',
    theme: 'theme-sacred-player',
    startSec: 3,
    lyricStartSec: 5,
    endSec: 12,
    renderOptions: { preRollStar: true, particlesEnabled: false, filmGrain: false, showLyrics: true }
  });
  const preStarCanvas = crossFadeScene.renderFrame(4.2, 16.7, true, 0.3, 1.2);
  assert.ok(!preStarCanvas._calls.some((c) => c.includes('መጀመሪያ')), 'Lyric must not appear before lyricStartSec');
  const handoffCanvas = crossFadeScene.renderFrame(4.98, 16.7, true, 0.3, 1.98);
  assert.ok(handoffCanvas._calls.some((c) => c.includes('መጀመሪያ')) && handoffCanvas._calls.includes('arc'), 'Cross-fade window should overlap dissolving star glow and emerging first lyric');

  // Verify interactive R2 Storage Cleaner DOM, admin methods, and render-bg key support
  assert.ok(
    adminIds.has('r2CleanerDrawer') &&
    adminIds.has('r2CleanerFilters') &&
    adminIds.has('r2CleanerSearch') &&
    adminIds.has('r2CleanerSort') &&
    adminIds.has('r2CleanerList') &&
    adminIds.has('btnOpenR2Cleaner') &&
    adminIds.has('btnR2DeleteSelected') &&
    adminIds.has('btnR2SelectSafeJunk'),
    'admin.html must include interactive R2 Storage Cleaner drawer and controls'
  );
  assert.ok(
    adminJs.includes('renderR2Cleaner(') &&
    adminJs.includes('deleteSelectedR2Objects(') &&
    adminVideoJs.includes('updateEstimate('),
    'admin scripts must implement interactive R2 Storage Cleaner and Video Studio estimation'
  );
  assert.ok(
    adminCss.includes('.r2-cleaner-drawer') && adminCss.includes('.video-studio-estimate-banner'),
    'admin.css must include R2 cleaner drawer and Video Studio estimate banner styles'
  );
  assert.ok(
    fs.readFileSync(path.join(ROOT, 'scripts/render-video.mjs'), 'utf8').includes('createR2ProgressReporter') &&
    fs.readFileSync(path.join(ROOT, 'functions/api/render.js'), 'utf8').includes('liveProgress') &&
    adminVideoJs.includes('data-live-pct'),
    'Live R2 frame progress reporting must be wired across render-video.mjs, /api/render, and admin-video-studio.js'
  );
  assert.ok(
    fs.readFileSync(path.join(ROOT, 'js/firebase-service.js'), 'utf8').includes("val.startsWith('render-bg/')"),
    'firebase-service.js isR2Url must recognize render-bg/ keys'
  );
  const unfiltered = filterLyricsForRange(clipSample, 22, 35, false);
  assert.equal(unfiltered.length, 4);
  assert.ok(swSrc.includes('./js/video-canvas-renderer.js'), 'sw.js must precache ./js/video-canvas-renderer.js');
  assert.ok(adminHtml.includes('id="videoStudioOnlyClipLyrics" type="checkbox" checked'), 'Clip lyrics checkbox must be checked by default');
  assert.ok(adminHtml.includes('id="videoStudioHistoryDetails"') && !adminHtml.includes('id="videoStudioHistoryDetails" open'), 'Workflow history details must be collapsed by default');
  assert.ok(adminHtml.includes('id="videoStudioPreviewCanvas"'), 'Admin Video Studio must include live preview canvas');
  console.log('   OK');

  console.log('19. Testing Unified Lyrics Stage Themes & Configurable Settings...');
  assert.equal(THEMES.length, 3, 'Lyrics stage must expose 3 distinct non-image themes');
  assert.ok(
    !THEMES.some((t) => [
      'theme-artwork-ambient',
      'theme-karaoke-neon',
      'theme-sacred-player',
      'theme-minimal-devotion',
      'theme-live-stage'
    ].includes(t.id)),
    'Removed legacy and photo-backdrop themes must not remain in THEMES'
  );
  assert.equal(normalizeStageThemeId('theme-artwork-ambient'), 'theme-apple-kinetic');
  assert.equal(normalizeStageThemeId('theme-karaoke-neon'), 'theme-apple-kinetic');
  assert.equal(normalizeStageThemeId('theme-sacred-player'), 'theme-apple-kinetic');
  assert.equal(normalizeStageThemeId('theme-minimal-devotion'), 'theme-apple-kinetic');
  assert.equal(normalizeStageThemeId('theme-live-stage'), 'theme-apple-kinetic');
  assert.equal(normalizeStageThemeId('theme-ethio-classic'), 'theme-ethio-classic');
  assert.equal(normalizeStageThemeId('theme-cinema-horizon'), 'theme-cinema-horizon');
  assert.equal(LYRICS_FONT_STYLES.length, 4);

  const mockClassSet = new Set();
  const mockAppEl = {
    classList: {
      add: (...cls) => cls.forEach((c) => mockClassSet.add(c)),
      remove: (...cls) => cls.forEach((c) => mockClassSet.delete(c)),
      contains: (c) => mockClassSet.has(c)
    }
  };
  const tm = new ThemeManager(mockAppEl);
  assert.equal(tm.currentTheme, 'theme-apple-kinetic');
  tm.applyTheme('theme-ethio-classic');
  assert.ok(mockClassSet.has('theme-ethio-classic') && mockClassSet.has('theme-layout-classic'));
  assert.ok(!mockClassSet.has('theme-apple-kinetic') && !mockClassSet.has('theme-layout-split'));
  tm.applyTheme('theme-cinema-horizon');
  assert.ok(mockClassSet.has('theme-cinema-horizon') && mockClassSet.has('theme-layout-cinema'));

  const themesCss = fs.readFileSync(path.join(ROOT, 'css/themes.css'), 'utf8');
  assert.ok(
    !themesCss.includes('theme-artwork-ambient') &&
    !themesCss.includes('theme-karaoke-neon') &&
    !themesCss.includes('stage-backdrop-image') &&
    !themesCss.includes('lyrics-bullet') &&
    !themesCss.includes('lyric-wrap-top'),
    'themes.css must completely remove legacy themes, cover backdrop image, bullet dot, and two-tone wrap classes'
  );
  assert.ok(
    themesCss.includes('--lyric-sweep') &&
    themesCss.includes('.lyric-line-text::after'),
    'themes.css must define progressive active lyric underline sweep'
  );
  assert.ok(
    !htmlIds.has('stageBackdropImage') &&
    !htmlIds.has('stageBackdropChips') &&
    !htmlIds.has('selectStageScrim') &&
    !htmlIds.has('toggleLyricsTwoTone') &&
    !htmlIds.has('toggleStageMotion') &&
    !htmlIds.has('toggleLyricsBullet') &&
    !htmlIds.has('toggleLyricsTimestamps') &&
    htmlIds.has('selectLyricsFontStyle') &&
    htmlIds.has('toggleLyricsUnderline') &&
    htmlIds.has('settingsAudioFxCard') &&
    htmlIds.has('settingsAudioFxChips') &&
    htmlIds.has('settingsAudioSpeed') &&
    htmlIds.has('selectSettingsReverb') &&
    htmlIds.has('selectEqPreset'),
    'index.html must exclude removed theme/bullet/timestamp controls and include underline & Audio FX Mastering card'
  );
  assert.ok(
    appJs.includes('_updateActiveLyricSweep(') &&
    appJs.includes('applyLyricsUnderlineSetting(') &&
    appJs.includes('applyLyricsFontStyleSetting(') &&
    appJs.includes('initSettingsAudioFx(') &&
    !appJs.includes('_rebalanceWrappedLyrics('),
    'app.js must implement active underline sweep, Audio FX Settings, and remove wrap-only two-tone splitter'
  );
  const rulesText = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
  const firebaseSvcText = fs.readFileSync(path.join(ROOT, 'js/firebase-service.js'), 'utf8');
  assert.ok(
    rulesText.includes("'lyricsFontStyle'") &&
    rulesText.includes("'lyricsUnderline'") &&
    rulesText.includes("'eqPreset'") &&
    rulesText.includes("'liveAudioFx'") &&
    rulesText.includes('isValidLiveAudioFx'),
    'firestore.rules isValidUserSync must allow lyricsFontStyle, lyricsUnderline, eqPreset, and liveAudioFx'
  );
  assert.ok(
    firebaseSvcText.includes('usedFallback') &&
    firebaseSvcText.includes('hasPendingWrites'),
    'firebase-service.js saveUserSync/subscribeUserSync must report status, handle permission-denied fallback, and pass snapshot metadata'
  );
  assert.ok(
    appJs.includes('remoteThemeChanged') &&
    appJs.includes('_lastRemoteTheme') &&
    appJs.includes('_serializeDisplayPrefs'),
    'app.js Cloud Sync must only apply theme/display prefs when remote state actually changed'
  );
  const uploadFnText = fs.readFileSync(path.join(ROOT, 'functions/api/upload.js'), 'utf8');
  const renderScriptText = fs.readFileSync(path.join(ROOT, 'scripts/render-video.mjs'), 'utf8');
  assert.ok(
    uploadFnText.includes('500 * 1024 * 1024') &&
    uploadFnText.includes('multipart-init') &&
    uploadFnText.includes('multipart-complete') &&
    uploadFnText.includes('render-bg-part'),
    'functions/api/upload.js must support up to 500 MB R2 multipart video backdrop uploads'
  );
  assert.ok(
    adminVideoJs.includes('500 * 1024 * 1024') &&
    adminVideoJs.includes('_hashBackdropBlobFingerprint(') &&
    adminVideoJs.includes('multipart-complete'),
    'js/admin-video-studio.js must support up to 500 MB video backdrops with sampled hashing and R2 multipart upload'
  );
  assert.ok(
    renderScriptText.includes('Readable.fromWeb'),
    'scripts/render-video.mjs must stream downloaded backdrop videos to disk'
  );
  const localGpuSrc = fs.readFileSync(path.join(ROOT, 'js/local-gpu-renderer.js'), 'utf8');
  const muxerSrc = fs.readFileSync(path.join(ROOT, 'js/libs/mp4-muxer.mjs'), 'utf8');
  assert.ok(
    localGpuSrc.includes("hardwareAcceleration: accel") &&
    localGpuSrc.includes('prefer-hardware') &&
    localGpuSrc.includes('VideoEncoder') &&
    localGpuSrc.includes('AudioEncoder') &&
    localGpuSrc.includes('stretchStereoWsola'),
    'js/local-gpu-renderer.js must implement hardware GPU WebCodecs encoding and OfflineAudioContext FX'
  );
  assert.ok(
    muxerSrc.includes('ArrayBufferTarget') && muxerSrc.includes('Muxer'),
    'js/libs/mp4-muxer.mjs must export Muxer and ArrayBufferTarget'
  );
  assert.ok(
    adminIds.has('btnStartLocalRender') &&
    adminIds.has('btnCancelLocalRender') &&
    adminIds.has('videoStudioLocalResolution') &&
    adminIds.has('videoStudioLocalReadyList') &&
    adminIds.has('videoStudioGpuBadge'),
    'admin.html must expose local GPU render UI controls and ready MP4 container'
  );
  assert.ok(
    adminVideoJs.includes('startLocalGpuRender(') &&
    adminVideoJs.includes('new Uint8Array(await chunk.arrayBuffer())'),
    'js/admin-video-studio.js must wire startLocalGpuRender and Android-safe materialized upload chunks'
  );
  assert.ok(
    swSrc.includes('./js/local-gpu-renderer.js') &&
    swSrc.includes('./js/libs/mp4-muxer.mjs'),
    'sw.js must precache local GPU renderer and MP4 muxer assets'
  );
  assert.ok(
    htmlIds.has('editReviewCoverBox') &&
    htmlIds.has('editReviewCoverImg') &&
    htmlIds.has('btnUploadEditReviewCover') &&
    htmlIds.has('btnResetEditReviewCover') &&
    htmlIds.has('inputEditReviewCoverFile') &&
    firebaseSvcText.includes('updatePublicTrackMetadata(') &&
    appJs.includes('_editReviewCoverFile'),
    'editSongReviewModal must accept direct artwork image uploads and direct Admin catalog saves'
  );
  console.log('   OK');

  console.log('20. Testing Sign-In First Flow, Game-Like Spotlight Tour & Google Auth...');
  assert.ok(ONBOARDING_COPY.am && ONBOARDING_COPY.en, 'Onboarding must provide both Amharic and English copy');
  for (const langCode of ['am', 'en']) {
    const c = ONBOARDING_COPY[langCode];
    assert.ok(c.auth?.title && c.auth?.googleCta && c.auth?.guestCta && c.closeLabel, `${langCode} auth copy incomplete`);
    assert.ok(!c.auth?.appleCta, `${langCode} auth copy must not include Apple Sign-In`);
    assert.ok(c.tour?.next && c.tour?.back && c.tour?.finish, `${langCode} tour copy incomplete`);
    assert.equal(c.tour?.stops?.length, 5, `${langCode} tour must define 5 spotlight stops`);
    for (const stop of c.tour.stops) {
      assert.ok(stop.id && stop.tag && stop.title && stop.desc, `${langCode} tour stop missing fields: ${stop?.id}`);
      assert.ok(Array.isArray(TOUR_STOP_SELECTORS[stop.id]) && TOUR_STOP_SELECTORS[stop.id].length > 0, `Missing target selectors for stop: ${stop.id}`);
    }
  }
  assert.equal(
    AuthPromptController.shouldAutoShow({ isRenderMode: false, hasActiveRoom: false, isRoomRoute: false, currentUser: null }),
    true,
    'Signed-out visitor should always see Sign-In / Guest card'
  );
  assert.equal(
    AuthPromptController.shouldAutoShow({ isRenderMode: true, hasActiveRoom: false, isRoomRoute: false, currentUser: null, hasCompletedOverride: false }),
    false,
    'Headless renderMode must suppress Sign-In prompt'
  );
  assert.equal(
    AuthPromptController.shouldAutoShow({ isRenderMode: false, hasActiveRoom: false, isRoomRoute: true, currentUser: null, hasCompletedOverride: false }),
    false,
    'Room invites must suppress Sign-In prompt'
  );
  assert.equal(
    AuthPromptController.shouldAutoShow({ isRenderMode: false, hasActiveRoom: false, isRoomRoute: false, currentUser: { uid: 'u1' }, hasCompletedOverride: false }),
    false,
    'Already signed-in users must skip Sign-In prompt'
  );
  assert.equal(
    SpotlightTourController.shouldAutoShow({ isRenderMode: false, hasActiveRoom: false, isRoomRoute: false, hasCompletedOverride: false }),
    true,
    'New user who has not completed the tour should see spotlight tour'
  );
  assert.equal(
    SpotlightTourController.shouldAutoShow({ isRenderMode: false, hasActiveRoom: false, isRoomRoute: false, hasCompletedOverride: true }),
    false,
    'Returning user must not re-see spotlight tour automatically'
  );
  assert.ok(
    htmlIds.has('welcomeAuthModal') &&
    htmlIds.has('btnAuthLangAm') &&
    htmlIds.has('btnAuthLangEn') &&
    htmlIds.has('btnAuthSkip') &&
    htmlIds.has('btnAuthGoogle') &&
    !htmlIds.has('btnAuthApple') &&
    htmlIds.has('btnAuthGuest') &&
    htmlIds.has('elmSpotlightTour') &&
    htmlIds.has('elmTourSpotlightBox') &&
    htmlIds.has('elmTourCard') &&
    htmlIds.has('btnTourLangAm') &&
    htmlIds.has('btnTourLangEn') &&
    htmlIds.has('btnTourSkip') &&
    htmlIds.has('btnTourBack') &&
    htmlIds.has('btnTourNext') &&
    !htmlIds.has('btnSettingsAppleSignIn') &&
    htmlIds.has('btnOpenWelcomeGuide'),
    'index.html must include Google/Guest auth card, spotlight tour, and Settings tour DOM IDs without Apple Sign-In'
  );
  assert.ok(
    css.includes('.welcome-auth-card') &&
    css.includes('.elm-spotlight-tour') &&
    css.includes('.elm-tour-spotlight-box') &&
    css.includes('.elm-tour-card') &&
    !css.includes('.btn-apple-signin'),
    'css/style.css must define compact auth card and spotlight tour styles without Apple Sign-In'
  );
  assert.ok(
    !firebaseSvcSrc.includes('apple.com') &&
    !firebaseSvcSrc.includes('loginWithApple'),
    'js/firebase-service.js must not include Apple OAuthProvider'
  );
  assert.ok(
    swSrc.includes('./js/components/onboarding-modal.js'),
    'sw.js must precache js/components/onboarding-modal.js'
  );
  console.log('   OK');

  console.log('21. Testing Video Studio Hybrid Vocal & Instrumental Stem Separation...');
  const stemMod = await import('../js/utils/audio-stem-separator.js');
  const fullCfg = stemMod.resolveStemGains({ stemMode: 'full', engine: 'dsp' });
  assert.equal(fullCfg.isActive, false, 'full mix should not activate stem splitter');
  assert.equal(fullCfg.vocalGain, 1);
  assert.equal(fullCfg.instGain, 1);

  const vocCfg = stemMod.resolveStemGains({ stemMode: 'vocals', engine: 'ai' });
  assert.equal(vocCfg.isActive, true);
  assert.equal(vocCfg.vocalGain, 1);
  assert.equal(vocCfg.instGain, 0);
  assert.equal(vocCfg.engine, 'ai');

  const instCfg = stemMod.resolveStemGains({ stemMode: 'instrumental', engine: 'dsp' });
  assert.equal(instCfg.isActive, true);
  assert.equal(instCfg.vocalGain, 0);
  assert.equal(instCfg.instGain, 1);

  // Synthetic stereo track: 80Hz center bass + 1200Hz center vocal + 520Hz stereo side synth
  const sr = 48000;
  const nSamples = 4800; // 0.1s
  const synL = new Float32Array(nSamples);
  const synR = new Float32Array(nSamples);
  for (let i = 0; i < nSamples; i++) {
    const t = i / sr;
    const bass = 0.35 * Math.sin(2 * Math.PI * 80 * t);
    const vocal = 0.45 * Math.sin(2 * Math.PI * 1200 * t);
    const sideSynth = 0.35 * Math.sin(2 * Math.PI * 520 * t);
    synL[i] = bass + vocal + sideSynth;
    synR[i] = bass + vocal - sideSynth;
  }
  const dspStereo = stemMod.separateStemsDsp(synL, synR, sr);
  assert.equal(dspStereo.isMonoFallback, false, 'Stereo test signal must use Mid/Side separation');
  const rms = (arr) => Math.sqrt(arr.reduce((acc, v) => acc + v * v, 0) / arr.length);
  assert.ok(rms(dspStereo.vocals.left) > 0.1, 'DSP vocals stem must have signal');
  assert.ok(rms(dspStereo.instrumental.left) > 0.1, 'DSP instrumental stem must preserve bass/stereo signal');

  // Mono fallback test (L === R must not go silent)
  const monoSig = new Float32Array(nSamples);
  for (let i = 0; i < nSamples; i++) {
    const t = i / sr;
    monoSig[i] = 0.35 * Math.sin(2 * Math.PI * 90 * t) + 0.45 * Math.sin(2 * Math.PI * 1300 * t);
  }
  const dspMono = stemMod.separateStemsDsp(monoSig, monoSig, sr);
  assert.equal(dspMono.isMonoFallback, true, 'Mono signal must trigger spectral fallback');
  assert.ok(rms(dspMono.instrumental.left) > 0.08, 'Mono instrumental fallback must not go silent');
  assert.ok(rms(dspMono.vocals.left) > 0.08, 'Mono vocal fallback must not go silent');

  const mixed = stemMod.mixSeparatedStems(dspStereo.vocals, dspStereo.instrumental, instCfg);
  assert.equal(mixed.left.length, nSamples);
  assert.ok(rms(mixed.left) > 0.1);

  assert.equal(stemMod.buildFfmpegStemSeparatorFilter(fullCfg), '');
  const ffFilter = stemMod.buildFfmpegStemSeparatorFilter(instCfg);
  assert.ok(ffFilter.includes('lowpass=f=220') && ffFilter.includes('amix=inputs=2'));

  const resampled44 = stemMod.resampleStereoFloat32(synL, synR, 48000, 44100);
  assert.equal(resampled44.left.length, Math.round(nSamples * (44100 / 48000)));
  const wavBlob = stemMod.encodeStereoToWavBlob(synL, synR, sr);
  const wavBytes = new Uint8Array(await wavBlob.arrayBuffer());
  assert.equal(String.fromCharCode(...wavBytes.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wavBytes.slice(8, 12)), 'WAVE');

  assert.ok(
    adminIds.has('videoStudioStemPanel') &&
    adminIds.has('videoStudioStemModeChips') &&
    adminIds.has('videoStudioStemProgressWrap') &&
    adminIds.has('videoStudioStemProgressBar') &&
    adminIds.has('videoStudioStemProgressPct') &&
    adminIds.has('videoStudioStemErrorWrap') &&
    adminIds.has('btnVideoStudioStemRetry'),
    'admin.html must include Video Studio 3-mode stem selector & realtime progress controls'
  );
  assert.ok(
    swSrc.includes('./js/utils/audio-stem-separator.js'),
    'sw.js must precache js/utils/audio-stem-separator.js'
  );
  const renderApiSrc = fs.readFileSync(path.join(ROOT, 'functions/api/render.js'), 'utf8');
  assert.ok(renderApiSrc.includes('stemMix'), 'functions/api/render.js must forward stemMix options');

  console.log('22. Testing /api/stems/separate R2 cache check & Modal SSE proxy...');
  const stemsApi = await import('../functions/api/stems/separate.js');
  assert.equal(stemsApi.sanitizeStemTrackId('mezmur/01?a=b'), 'mezmur_01_a_b');

  // Cache hit when both vocals.mp3 and instrumental.mp3 exist in R2
  const cacheHitRes = await stemsApi.onRequestPost({
    request: new Request('https://ethio-lyrics-player.pages.dev/api/stems/separate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: 'track_123', audioUrl: 'https://example.com/audio.mp3' })
    }),
    env: {
      PUBLIC_R2_BASE_URL: 'https://cdn.example.r2.dev',
      MEDIA_BUCKET: {
        async head(key) {
          if (key === 'stems/track_123/vocals.mp3' || key === 'stems/track_123/instrumental.mp3') {
            return { key, size: 1024 };
          }
          return null;
        }
      }
    }
  });
  assert.equal(cacheHitRes.status, 200);
  const cacheHitJson = await cacheHitRes.json();
  assert.equal(cacheHitJson.status, 'ready');
  assert.equal(cacheHitJson.cached, true);
  assert.equal(cacheHitJson.vocalUrl, 'https://cdn.example.r2.dev/stems/track_123/vocals.mp3');
  assert.equal(cacheHitJson.instrumentalUrl, 'https://cdn.example.r2.dev/stems/track_123/instrumental.mp3');

  // Cache miss when only one or neither stem exists -> proxies SSE stream to Modal
  const origFetch = globalThis.fetch;
  try {
    let forwardedAuth = '';
    let forwardedBody = null;
    globalThis.fetch = async (url, init) => {
      forwardedAuth = init?.headers?.Authorization || '';
      forwardedBody = JSON.parse(init?.body || '{}');
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"stage":"downloading","progress":10}\n\n'));
          controller.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    };
    const cacheMissRes = await stemsApi.onRequestPost({
      request: new Request('https://ethio-lyrics-player.pages.dev/api/stems/separate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: 'track_456', audioUrl: 'https://example.com/audio.mp3', startSec: 12.5, endSec: 45 })
      }),
      env: {
        MODAL_VOCAL_SEPARATOR_URL: 'https://modal.example/separate',
        MODAL_WEBHOOK_SECRET: 'secret-xyz',
        MEDIA_BUCKET: { async head() { return null; } }
      }
    });
    assert.equal(cacheMissRes.status, 200);
    assert.equal(forwardedAuth, 'Bearer secret-xyz');
    assert.equal(forwardedBody.trackId, 'track_456__clip_1250_4500');
    assert.equal(forwardedBody.startSec, 12.5);
    assert.equal(forwardedBody.endSec, 45);
    assert.ok((cacheMissRes.headers.get('Content-Type') || '').includes('text/event-stream'));
    const sseText = await cacheMissRes.text();
    assert.ok(sseText.includes('"stage":"downloading"'));
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log('   OK');

  console.log('23. Testing /api/admin/health auth guard, standalone Admin assets & Pure Listener separation...');
  const adminHealthApi = await import('../functions/api/admin/health.js');
  const unauthHealthRes = await adminHealthApi.onRequestGet({
    request: new Request('https://ethio-lyrics-player.pages.dev/api/admin/health', { method: 'GET' }),
    env: {}
  });
  assert.equal(unauthHealthRes.status, 401, '/api/admin/health must require Authorization Bearer token');
  const optHealthRes = await adminHealthApi.onRequestOptions({
    request: new Request('https://ethio-lyrics-player.pages.dev/api/admin/health', {
      method: 'OPTIONS',
      headers: { Origin: 'https://ethio-lyrics-player.pages.dev' }
    })
  });
  assert.equal(optHealthRes.status, 204);
  assert.ok(
    swSrc.includes('./admin.html') &&
    swSrc.includes('./css/admin.css') &&
    swSrc.includes('./js/admin.js') &&
    swSrc.includes('./js/admin-video-studio.js'),
    'sw.js must include standalone Admin Dashboard assets'
  );
  assert.ok(
    !htmlIds.has('adminModal') &&
    !htmlIds.has('settingsAdminRow') &&
    !htmlIds.has('btnTopBarVideoStudio') &&
    !appJs.includes('isAdmin'),
    'Main WebApp index.html and app.js must remain 100% Pure Listener UI'
  );
  assert.ok(
    appJs.includes("AUDIO_FX_PRESETS") && appJs.includes("normalizeAudioFxOptions") &&
    appJs.includes("from './utils/video-audio-fx.js'") &&
    !appJs.includes('renderQueueView('),
    'js/app.js must import AUDIO_FX_PRESETS/normalizeAudioFxOptions and avoid missing renderQueueView()'
  );
  assert.ok(
    adminJs.includes('this.healthData?.checks') &&
    adminJs.includes('r.isActive !== false') &&
    adminJs.includes('d.zeroResultSearches') &&
    adminJs.includes('l.kind || l.type'),
    'admin.js must align with /api/admin/health checks, listen_rooms.isActive, analytics_daily fields, and telemetry kind'
  );
  assert.ok(
    adminCss.includes('.elm-native-select-hidden') &&
    adminCss.includes('.elm-dropdown-menu') &&
    adminCss.includes('.app-global-toast.visible') &&
    adminCss.includes('.modal-overlay.open'),
    'admin.css must hide enhanced native selects and style CustomDropdown, open modals, and Admin toasts'
  );
  assert.ok(
    adminJs.includes('pushRef(t.audioUrl)') &&
    adminJs.includes('t.lrc || t.lyrics') &&
    adminJs.includes('extractR2Key') &&
    adminIds.has('trkArtistSelect') &&
    adminIds.has('trkAlbumSelect') &&
    adminIds.has('btnOpenNewArtistModal') &&
    adminIds.has('btnOpenNewAlbumModal') &&
    adminIds.has('entPrefixes') &&
    adminIds.has('btnEndAllActiveRooms') &&
    adminIds.has('btnClearAllTelemetryLogs') &&
    adminIds.has('view-jobs') &&
    adminIds.has('btnAuditCatalogAudio') &&
    adminIds.has('trkFeastMulti') &&
    adminIds.has('btnAddCustomFeast') &&
    adminJs.includes('_buildMergedSubmissions(') &&
    adminJs.includes('_addCustomFeast(') &&
    adminJs.includes('_computeLineDiff(') &&
    adminJs.includes('_enqueueTrackPublishJob(') &&
    adminJs.includes('elm_admin_job_queue_db') &&
    adminJs.includes('_restoreJobsAndResume(') &&
    adminJs.includes('job-step-chip') &&
    adminJs.includes('auditCatalogAudioAndR2(') &&
    adminJs.includes("typeof res === 'string' ? res : (res?.url || '')"),
    'admin.js must support full CRUD, bulk monitoring, merged diffs, Live Jobs queue, Audio/R2 audit, and string upload URLs'
  );
  assert.ok(
    !appJs.includes('entity-card-edit-btn') &&
    htmlIds.has('btnEditArtist') &&
    htmlIds.has('btnEditAlbum') &&
    appJs.includes('artist.prefixes') &&
    css.includes('has-announcement'),
    'Main WebApp must hide directory card pencils, keep detail edit buttons, show Zemari prefixes, and offset banner'
  );
  assert.ok(
    adminVideoJs.includes('rangeValid:') &&
    adminVideoJs.includes('data.r2Files') &&
    adminVideoJs.includes("'is-landscape'") &&
    adminVideoJs.includes('bgMedia: {'),
    'admin-video-studio.js must match render.js & local-gpu-renderer.js schemas'
  );
  console.log('   OK');

  console.log('24. Testing EthiopianCalendar, Cultural Recommendations, Visual Diversity & Home Redesign...');
  // Ethiopian date conversion: Sept 11, 2026 is Meskerem 1, 2019 E.C.
  const ethEnkutatash = EthiopianCalendar.toEthiopianDate(new Date(2026, 8, 11));
  assert.equal(ethEnkutatash.year, 2019);
  assert.equal(ethEnkutatash.month, 1);
  assert.equal(ethEnkutatash.day, 1);

  // Ethiopian Easter 2018 E.C. (Gregorian April 12, 2026 -> Miazia 4, 2018)
  const easter2018 = EthiopianCalendar.getEthiopianEasterDate(2018);
  assert.equal(easter2018.year, 2018);
  assert.equal(easter2018.month, 8);
  assert.equal(easter2018.day, 4);
  const easterSeason = EthiopianCalendar.getLiturgicalSeason(new Date(2026, 3, 12));
  assert.equal(easterSeason.id, 'tinsae');

  // Annual feast priority & Genna leap-year rule
  const hidar12 = EthiopianCalendar.getDailyCommemorations({ year: 2019, month: 3, day: 12 });
  assert.ok(hidar12.some(c => c.isAnnualFeast && c.am.includes('ኅዳር ሚካኤል')));
  const gennaLeap = EthiopianCalendar.getDailyCommemorations({ year: 2016, month: 4, day: 28 });
  assert.ok(gennaLeap.some(c => c.isAnnualFeast && c.am.includes('ልደት')));

  // Admin overrides in CulturalContext
  const overrideCtx = EthiopianCalendar.getCulturalContext(new Date(2026, 8, 11), {
    saintOverride: 'ቅዱስ ጊዮርጊስ',
    liturgicalSeasonOverride: 'Abiy Tsom / Great Lent (ዐቢይ ጾም)'
  });
  assert.equal(overrideCtx.primarySaint.am, 'ቅዱስ ጊዮርጊስ');
  assert.equal(overrideCtx.season.nameAm, 'Abiy Tsom / Great Lent (ዐቢይ ጾም)');

  // Cultural Recommendations & Visual Diversity
  const culturalPool = [
    { id: 'c1', title: 'ቅዱስ ሚካኤል', artist: 'Zemari A', cover: 'https://cdn.example.com/same.jpg', lrc: '[00:05.00]ሊቀ መላእክት ሚካኤል', feastOrDedication: 'Kidus Michael' },
    { id: 'c2', title: 'የአእላፋት ዝማሬ 1', artist: 'Zemari B', cover: 'https://cdn.example.com/same.jpg', lrc: '[00:05.00]የአእላፋት ዝማሬ', album: 'የአእላፋት ዝማሬ' },
    { id: 'c3', title: 'ትንሣኤ ሆነ', artist: 'Zemari C', cover: 'https://cdn.example.com/other.jpg', lrc: '[00:05.00]ክርስቶስ ተንሥአ እሙታን', liturgicalSeason: 'Tinsae / Easter (ትንሣኤ)' }
  ];
  const diversified = RecommendationEngine._enforceVisualDiversity([culturalPool[0], culturalPool[1], culturalPool[2]]);
  assert.equal(diversified[0].id, 'c1');
  assert.equal(diversified[1].id, 'c3', 'Visual diversity should separate consecutive identical covers');

  const spotlightPinned = RecommendationEngine.getDayCommemorationSpotlight(culturalPool, {
    siteConfig: { featuredTrackId: 'c3' }
  });
  assert.equal(spotlightPinned?.track?.id, 'c3');
  assert.equal(spotlightPinned?.reason, 'pinned');

  const trending = RecommendationEngine.getTrendingTracks(culturalPool, {
    siteConfig: { trendingCollection: 'የአእላፋት ዝማሬ', boostedTrackIds: ['c2'] }
  });
  assert.equal(trending[0].id, 'c2');

  const seasonal = RecommendationEngine.getSeasonalTracks(culturalPool, {
    context: { season: { nameAm: 'ትንሣኤ', nameEn: 'Tinsae', keywords: ['ትንሣኤ', 'tinsae'] }, primarySaint: { keywords: [] } }
  });
  assert.equal(seasonal[0].id, 'c3');

  // Home & Admin DOM/CSS checks
  assert.ok(htmlIds.has('homeEthioContextBar') && htmlIds.has('heroSpotlightCard') && htmlIds.has('gridSeasonal') && htmlIds.has('gridTrending') && htmlIds.has('gridCollections'));
  assert.ok(css.includes('.hero-spotlight-card') && css.includes('.elm-art-fallback') && css.includes('.jump-card-progress') && css.includes('.home-collections-grid'));

  // Collections recommendation check
  const sampleCatalogIdx = {
    albums: [
      { id: 'a1', title: 'Single', artistName: 'Zemari A', isSingle: true, tracks: [culturalPool[0]] },
      { id: 'a2', title: 'የአእላፋት ዝማሬ', artistName: 'Zemari B', isSingle: false, cover: 'https://cdn.example.com/alb.jpg', tracks: [culturalPool[1], culturalPool[2]] }
    ]
  };
  const recCollections = RecommendationEngine.getRecommendedCollections(sampleCatalogIdx, { allTracks: culturalPool });
  assert.equal(recCollections.length, 1);
  assert.equal(recCollections[0].id, 'a2');
  console.log('   OK');

  console.log('\nALL TESTS PASSED!');
}

run().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
