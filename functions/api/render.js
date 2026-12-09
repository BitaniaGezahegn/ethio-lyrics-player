/**
 * Cloudflare Pages Function: Admin-Only Cloud Video Render Orchestrator
 * Routes:
 *   POST   /api/render                         -> Dispatch GitHub Actions render workflow
 *   GET    /api/render?action=status           -> List R2 rendered MP4s & GitHub Actions runs
 *   GET    /api/render?action=download&artifactId=... -> Stream GitHub artifact ZIP to admin
 *   DELETE /api/render?key=renders/...         -> Delete rendered MP4 from R2
 */

const FIREBASE_PROJECT_ID = 'ethio-lyrics-player';
const ADMIN_EMAIL = 'bitaniagezahegn3@gmail.com';
const R2_PUBLIC_BASE = 'https://pub-be2150892c704dc9b69b81b3d76f7984.r2.dev';
const DEFAULT_GITHUB_REPO = 'BitaniaGezahegn/ethio-lyrics-player';
const DEFAULT_WORKFLOW_ID = 'render-video.yml';
const DEFAULT_GITHUB_REF = 'main';
const ALLOWED_CORS_ORIGINS = new Set([
  'https://ethio-lyrics-player.pages.dev',
  'https://ethio-lyrics-player.web.app',
  'https://ethio-lyrics-player.firebaseapp.com'
]);

let cachedCerts = null;
let certsExpiresAt = 0;

function getCorsHeaders(request) {
  const origin = request?.headers?.get?.('Origin') || '';
  if (!origin || !ALLOWED_CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Vary': 'Origin'
  };
}

function withCors(response, request) {
  const cors = getCorsHeaders(request);
  const keys = Object.keys(cors);
  if (keys.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const k of keys) headers.set(k, cors[k]);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(context.request)
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    }
  });
}

function base64UrlToUint8Array(b64url) {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function getGoogleJwks() {
  const now = Date.now();
  if (cachedCerts && now < certsExpiresAt) return cachedCerts;
  const res = await fetch(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) throw new Error('Failed to fetch Firebase token verification keys');
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/);
  const maxAgeMs = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) * 1000 : 300000;
  const data = await res.json();
  cachedCerts = data.keys || [];
  certsExpiresAt = now + maxAgeMs;
  return cachedCerts;
}

async function verifyFirebaseIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64)));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64)));

  if (header.alg !== 'RS256' || !header.kid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) return null;
  if (payload.aud !== FIREBASE_PROJECT_ID) return null;
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
  if (!payload.sub) return null;

  const jwks = await getGoogleJwks();
  const jwk = jwks.find((k) => k.kid === header.kid);
  if (!jwk) return null;

  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signedBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigBytes = base64UrlToUint8Array(sigB64);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, signedBytes);
  return valid ? payload : null;
}

async function requireAdminUser(request) {
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return { errorResponse: jsonResponse({ error: 'Authentication required.' }, 401) };
  }
  let decoded = null;
  try {
    decoded = await verifyFirebaseIdToken(token);
  } catch (err) {
    return { errorResponse: jsonResponse({ error: 'Authentication verification failed: ' + err.message }, 401) };
  }
  if (!decoded || !decoded.email) {
    return { errorResponse: jsonResponse({ error: 'Invalid or expired authentication token.' }, 401) };
  }
  if (String(decoded.email).trim().toLowerCase() !== ADMIN_EMAIL.toLowerCase()) {
    return { errorResponse: jsonResponse({ error: 'Forbidden: Cloud Video Studio is restricted to Admin only.' }, 403) };
  }
  return { user: decoded };
}

function getGitHubConfig(env = {}) {
  return {
    pat: env.GITHUB_PAT || '',
    repo: env.GITHUB_REPO || DEFAULT_GITHUB_REPO,
    workflowId: env.GITHUB_WORKFLOW_ID || DEFAULT_WORKFLOW_ID,
    ref: env.GITHUB_REF || DEFAULT_GITHUB_REF
  };
}

function githubHeaders(pat) {
  return {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${pat}`,
    'User-Agent': 'ethio-lyrics-player-render-orchestrator',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

export async function onRequestPost(context) {
  try {
    return withCors(await _handlePost(context), context.request);
  } catch (err) {
    return withCors(jsonResponse({ error: err?.message || 'Unexpected render dispatch error.' }, 500), context.request);
  }
}

async function _handlePost(context) {
  const { request, env = {} } = context;
  const auth = await requireAdminUser(request);
  if (auth.errorResponse) return auth.errorResponse;

  const gh = getGitHubConfig(env);
  if (!gh.pat) {
    return jsonResponse({
      error: 'GITHUB_PAT is not configured in Cloudflare Pages Environment Variables.'
    }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const audioUrl = String(body.audioUrl || '').trim();
  if (!/^https?:\/\//i.test(audioUrl)) {
    return jsonResponse({ error: 'A valid public HTTPS audioUrl is required.' }, 400);
  }

  const allowedFormats = new Set(['9x16', '16x9', 'both']);
  const format = allowedFormats.has(body.format) ? body.format : '9x16';
  const allowedThemes = new Set([
    'theme-apple-kinetic',
    'theme-ethio-classic',
    'theme-sacred-player',
    'theme-minimal-devotion',
    'theme-live-stage'
  ]);
  const theme = allowedThemes.has(body.theme) ? body.theme : 'theme-apple-kinetic';
  const fps = Number(body.fps) === 60 ? 60 : 30;
  const startSec = Math.max(0, Number(body.startSec) || 0);
  const duration = Math.max(1, Number(body.duration) || 180);
  const rawEnd = Number(body.endSec);
  const endSec = isFinite(rawEnd) && rawEnd > startSec ? rawEnd : duration;

  if (endSec <= startSec) {
    return jsonResponse({ error: 'endSec must be greater than startSec.' }, 400);
  }

  const rawLyricStart = body.lyricStartSec !== null && body.lyricStartSec !== undefined
    ? Number(body.lyricStartSec)
    : NaN;
  const lyricStartSec = isFinite(rawLyricStart) && rawLyricStart >= startSec && rawLyricStart < endSec
    ? rawLyricStart
    : null;
  const clipIntroFx = ['off', 'breath-swell', 'sanctuary-chime', 'cinematic-whoosh'].includes(body.clipIntroFx)
    ? body.clipIntroFx
    : (lyricStartSec !== null && lyricStartSec - startSec >= 0.35 ? 'breath-swell' : 'off');

  const jobId = `render_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const jobSpec = {
    jobId,
    trackId: String(body.trackId || ''),
    title: String(body.title || 'Untitled Mezmur'),
    artist: String(body.artist || ''),
    artistEn: String(body.artistEn || ''),
    album: String(body.album || ''),
    year: String(body.year || ''),
    audioUrl,
    audioSourceTrimmed: Boolean(body.audioSourceTrimmed),
    coverUrl: String(body.coverUrl || ''),
    lrc: String(body.lrc || ''),
    duration,
    format,
    theme,
    fps,
    startSec,
    endSec,
    lyricStartSec,
    clipIntroFx,
    onlyClipLyrics: body.onlyClipLyrics !== false,
    estimatedRenderSec: Math.max(15, Math.min(3600, Math.round(Number(body.estimatedRenderSec) || 60))),
    renderOptions: body.renderOptions && typeof body.renderOptions === 'object' ? {
      lyricSize: ['auto', 'compact', 'standard', 'large', 'xlarge'].includes(body.renderOptions.lyricSize)
        ? body.renderOptions.lyricSize
        : 'auto',
      progressBarMode: ['auto', 'on', 'off'].includes(body.renderOptions.progressBarMode)
        ? body.renderOptions.progressBarMode
        : 'auto',
      normalizeAudio: body.renderOptions.normalizeAudio !== false,
      smoothFades: body.renderOptions.smoothFades !== false,
      filmGrain: body.renderOptions.filmGrain !== false,
      highContrastLyrics: body.renderOptions.highContrastLyrics !== false,
      particlesEnabled: body.renderOptions.particlesEnabled !== false,
      classicBroadcast: body.renderOptions.classicBroadcast !== false,
      showWatermark: body.renderOptions.showWatermark !== false,
      showAlbumPill: body.renderOptions.showAlbumPill !== false,
      audioReactive: body.renderOptions.audioReactive !== false,
      spectrumRing: body.renderOptions.spectrumRing !== false,
      lineSweep: body.renderOptions.lineSweep !== false,
      endCard: body.renderOptions.endCard !== false,
      hookText: String(body.renderOptions.hookText || '').trim().slice(0, 90),
      twoToneLyrics: body.renderOptions.twoToneLyrics !== false,
      kenBurns: body.renderOptions.kenBurns !== false,
      preRollStar: body.renderOptions.preRollStar !== false,
      showLyrics: body.renderOptions.showLyrics !== false,
      textPosition: ['auto', 'upper', 'middle', 'lower'].includes(body.renderOptions.textPosition)
        ? body.renderOptions.textPosition
        : 'auto',
      scrimLevel: ['light', 'balanced', 'moody'].includes(body.renderOptions.scrimLevel)
        ? body.renderOptions.scrimLevel
        : 'balanced',
      bgPreset: ['auto', 'candlelight', 'midnight-cross', 'warm-gold', 'custom'].includes(body.renderOptions.bgPreset)
        ? body.renderOptions.bgPreset
        : 'auto',
      fontStyle: ['poster-black', 'sacred-serif', 'manuscript', 'modern'].includes(body.renderOptions.fontStyle)
        ? body.renderOptions.fontStyle
        : 'poster-black'
    } : null,
    audioFx: body.audioFx && typeof body.audioFx === 'object' ? {
      preset: ['original', 'slowed-reverb', 'sacred-reverb', 'choir-clarity', '8d-ethereal', 'sped-up'].includes(body.audioFx.preset)
        ? body.audioFx.preset
        : 'original',
      speedRate: Math.max(0.75, Math.min(1.25, Number(body.audioFx.speedRate) || 1.0)),
      shiftPitch: Boolean(body.audioFx.shiftPitch),
      reverbLevel: ['none', 'room', 'cathedral', 'deep'].includes(body.audioFx.reverbLevel)
        ? body.audioFx.reverbLevel
        : 'none',
      warmthPreset: ['flat', 'analog', 'choir', 'bass', 'bright'].includes(body.audioFx.warmthPreset)
        ? body.audioFx.warmthPreset
        : 'flat',
      spatial8d: Boolean(body.audioFx.spatial8d)
    } : null,
    stemMix: body.stemMix && typeof body.stemMix === 'object' ? {
      stemMode: ['full', 'vocals', 'instrumental', 'custom'].includes(body.stemMix.stemMode)
        ? body.stemMix.stemMode
        : 'full',
      engine: ['dsp', 'ai'].includes(body.stemMix.engine)
        ? body.stemMix.engine
        : 'dsp',
      vocalGain: isFinite(Number(body.stemMix.vocalGain))
        ? Math.max(0, Math.min(1.5, Number(body.stemMix.vocalGain)))
        : 1.0,
      instGain: isFinite(Number(body.stemMix.instGain))
        ? Math.max(0, Math.min(1.5, Number(body.stemMix.instGain)))
        : 1.0
    } : null,
    bgMedia: body.bgMedia && typeof body.bgMedia === 'object' ? {
      bgMediaUrl: /^https?:\/\//i.test(String(body.bgMedia.bgMediaUrl || '').trim())
        ? String(body.bgMedia.bgMediaUrl).trim()
        : '',
      bgMediaType: ['image', 'video'].includes(body.bgMedia.bgMediaType) ? body.bgMedia.bgMediaType : 'none'
    } : null,
    lyricsPrefs: body.lyricsPrefs && typeof body.lyricsPrefs === 'object' ? {
      viewMode: body.lyricsPrefs.viewMode === 'sheet' ? 'sheet' : 'synced',
      fontSize: ['compact', 'standard', 'large', 'xlarge'].includes(body.lyricsPrefs.fontSize)
        ? body.lyricsPrefs.fontSize
        : 'standard'
    } : null,
    createdAt: new Date().toISOString(),
    requestedBy: auth.user.email
  };

  let jobUrl = '';
  if (env.MEDIA_BUCKET) {
    const jobKey = `render-jobs/${jobId}.json`;
    await env.MEDIA_BUCKET.put(jobKey, JSON.stringify(jobSpec), {
      httpMetadata: {
        contentType: 'application/json',
        cacheControl: 'no-store'
      }
    });
    jobUrl = `${R2_PUBLIC_BASE}/${jobKey}`;
  }

  const dispatchRes = await fetch(
    `https://api.github.com/repos/${gh.repo}/actions/workflows/${encodeURIComponent(gh.workflowId)}/dispatches`,
    {
      method: 'POST',
      headers: {
        ...githubHeaders(gh.pat),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        ref: gh.ref,
        inputs: {
          job_id: jobId,
          job_url: jobUrl,
          track_id: jobSpec.trackId,
          format,
          theme,
          fps: String(fps),
          start_sec: String(startSec),
          end_sec: String(endSec),
          only_clip_lyrics: String(jobSpec.onlyClipLyrics)
        }
      })
    }
  );

  if (!dispatchRes.ok) {
    const errText = await dispatchRes.text().catch(() => '');
    return jsonResponse({
      error: `GitHub workflow dispatch failed (${dispatchRes.status}): ${errText || dispatchRes.statusText}`
    }, 502);
  }

  return jsonResponse({
    ok: true,
    jobId,
    jobUrl,
    format,
    theme,
    fps,
    startSec,
    endSec
  }, 202);
}

export async function onRequestGet(context) {
  try {
    return withCors(await _handleGet(context), context.request);
  } catch (err) {
    return withCors(jsonResponse({ error: err?.message || 'Unexpected render status error.' }, 500), context.request);
  }
}

async function _handleGet(context) {
  const { request, env = {} } = context;
  const auth = await requireAdminUser(request);
  if (auth.errorResponse) return auth.errorResponse;

  const gh = getGitHubConfig(env);
  if (!gh.pat) {
    return jsonResponse({
      error: 'GITHUB_PAT is not configured in Cloudflare Pages Environment Variables.'
    }, 503);
  }

  const url = new URL(request.url);
  const action = url.searchParams.get('action') || 'status';

  if (action === 'download') {
    const artifactId = url.searchParams.get('artifactId') || '';
    if (!/^\d+$/.test(artifactId)) {
      return jsonResponse({ error: 'Valid numeric artifactId is required.' }, 400);
    }

    const ghRes = await fetch(
      `https://api.github.com/repos/${gh.repo}/actions/artifacts/${artifactId}/zip`,
      {
        headers: githubHeaders(gh.pat),
        redirect: 'follow'
      }
    );
    if (!ghRes.ok) {
      return jsonResponse({ error: `Failed to fetch GitHub artifact (${ghRes.status}).` }, ghRes.status);
    }
    return new Response(ghRes.body, {
      status: 200,
      headers: {
        'Content-Type': ghRes.headers.get('Content-Type') || 'application/zip',
        'Content-Disposition': `attachment; filename="mezmur-render-${artifactId}.zip"`,
        'Cache-Control': 'no-store'
      }
    });
  }

  // Default: action === 'status'
  const r2Files = [];
  const jobSpecs = [];
  if (env.MEDIA_BUCKET) {
    try {
      const listed = await env.MEDIA_BUCKET.list({ prefix: 'renders/', limit: 25 });
      const objects = Array.isArray(listed.objects) ? listed.objects : [];
      objects
        .sort((a, b) => new Date(b.uploaded || 0) - new Date(a.uploaded || 0))
        .forEach((obj) => {
          r2Files.push({
            key: obj.key,
            name: obj.key.replace(/^renders\//, ''),
            size: obj.size || 0,
            uploaded: obj.uploaded || null,
            url: `${R2_PUBLIC_BASE}/${encodeURIComponent(obj.key).replace(/%2F/g, '/')}`
          });
        });

      const jobsListed = await env.MEDIA_BUCKET.list({ prefix: 'render-jobs/', limit: 30 });
      const jobObjs = (Array.isArray(jobsListed.objects) ? jobsListed.objects : [])
        .filter((o) => o.key && !o.key.endsWith('.progress.json'));
      const recentJobObjs = jobObjs
        .sort((a, b) => new Date(b.uploaded || 0) - new Date(a.uploaded || 0))
        .slice(0, 10);
      const specs = await Promise.all(
        recentJobObjs.map(async (obj) => {
          try {
            const r2Obj = await env.MEDIA_BUCKET.get(obj.key);
            if (!r2Obj) return null;
            return await r2Obj.json();
          } catch {
            return null;
          }
        })
      );
      specs.filter(Boolean).forEach((s) => jobSpecs.push(s));
    } catch (err) {
      console.warn('R2 renders list warning:', err);
    }
  }

  const runsRes = await fetch(
    `https://api.github.com/repos/${gh.repo}/actions/workflows/${encodeURIComponent(gh.workflowId)}/runs?per_page=10`,
    { headers: githubHeaders(gh.pat) }
  );

  if (!runsRes.ok) {
    const errText = await runsRes.text().catch(() => '');
    return jsonResponse({
      error: `Failed to query GitHub workflow runs (${runsRes.status}): ${errText}`
    }, 502);
  }

  const runsData = await runsRes.json();
  const rawRuns = Array.isArray(runsData.workflow_runs) ? runsData.workflow_runs : [];

  const runs = await Promise.all(
    rawRuns.map(async (run) => {
      let artifacts = [];
      let currentStep = '';
      if (run.status === 'completed' && run.conclusion === 'success') {
        try {
          const artRes = await fetch(
            `https://api.github.com/repos/${gh.repo}/actions/runs/${run.id}/artifacts`,
            { headers: githubHeaders(gh.pat) }
          );
          if (artRes.ok) {
            const artJson = await artRes.json();
            artifacts = (artJson.artifacts || [])
              .filter((a) => !a.expired)
              .map((a) => ({
                id: a.id,
                name: a.name,
                sizeInBytes: a.size_in_bytes
              }));
          }
        } catch { }
      } else if (run.status !== 'completed') {
        try {
          const jobsRes = await fetch(
            `https://api.github.com/repos/${gh.repo}/actions/runs/${run.id}/jobs`,
            { headers: githubHeaders(gh.pat) }
          );
          if (jobsRes.ok) {
            const jobsJson = await jobsRes.json();
            const job = (jobsJson.jobs || [])[0];
            if (job && Array.isArray(job.steps)) {
              const activeStep = job.steps.find((s) => s.status === 'in_progress');
              if (activeStep) currentStep = activeStep.name;
            }
          }
        } catch { }
      }

      const runTimeMs = Date.parse(run.created_at || '') || 0;
      let matchedSpec = null;
      let bestDiff = 180000; // match within 3 minutes of creation
      for (const spec of jobSpecs) {
        const specMs = Date.parse(spec.createdAt || '') || 0;
        const diff = Math.abs(runTimeMs - specMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          matchedSpec = spec;
        }
      }

      const specStart = matchedSpec ? Math.max(0, Number(matchedSpec.startSec) || 0) : 0;
      const specEnd = matchedSpec ? Number(matchedSpec.endSec) : 0;
      const specDur = matchedSpec
        ? (isFinite(specEnd) && specEnd > specStart ? (specEnd - specStart) : Math.max(1, Number(matchedSpec.duration) || 0))
        : 0;
      const specSpeed = matchedSpec?.audioFx?.speedRate ? Math.max(0.75, Math.min(1.25, Number(matchedSpec.audioFx.speedRate) || 1)) : 1;
      const specOutDur = specDur > 0 ? (specDur / specSpeed) : 0;
      const specFps = matchedSpec ? (Number(matchedSpec.fps) === 60 ? 60 : 30) : null;
      const specFormatCount = matchedSpec && matchedSpec.format === 'both' ? 2 : 1;
      const specTotalFrames = (specOutDur > 0 && specFps) ? Math.ceil(specOutDur * specFps) * specFormatCount : null;

      let liveProgress = null;
      if (run.status !== 'completed' && matchedSpec?.jobId && env?.MEDIA_BUCKET) {
        try {
          const progObj = await env.MEDIA_BUCKET.get(`render-jobs/${matchedSpec.jobId}.progress.json`);
          if (progObj) {
            liveProgress = await progObj.json();
          }
        } catch { }
      }

      return {
        id: run.id,
        runNumber: run.run_number,
        displayTitle: run.display_title || run.name,
        status: run.status,
        conclusion: run.conclusion,
        createdAt: run.created_at,
        runStartedAt: run.run_started_at || run.created_at,
        updatedAt: run.updated_at || null,
        htmlUrl: run.html_url,
        currentStep,
        trackTitle: matchedSpec ? matchedSpec.title : '',
        format: matchedSpec ? matchedSpec.format : '',
        fps: specFps,
        clipDurationSec: specOutDur > 0 ? Math.round(specOutDur * 10) / 10 : null,
        totalFrames: specTotalFrames,
        estimatedTotalSec: matchedSpec ? matchedSpec.estimatedRenderSec : null,
        liveProgress,
        artifacts
      };
    })
  );

  return jsonResponse({
    ok: true,
    r2Files,
    runs
  }, 200);
}

export async function onRequestDelete(context) {
  try {
    return withCors(await _handleDelete(context), context.request);
  } catch (err) {
    return withCors(jsonResponse({ error: err?.message || 'Unexpected render delete error.' }, 500), context.request);
  }
}

async function _handleDelete(context) {
  const { request, env = {} } = context;
  const auth = await requireAdminUser(request);
  if (auth.errorResponse) return auth.errorResponse;

  if (!env.MEDIA_BUCKET) {
    return jsonResponse({ error: 'R2 bucket binding "MEDIA_BUCKET" is not configured.' }, 503);
  }

  const url = new URL(request.url);
  const key = (url.searchParams.get('key') || '').trim();
  if (!key || (!key.startsWith('renders/') && !key.startsWith('render-jobs/') && !key.startsWith('render-bg/'))) {
    return jsonResponse({ error: 'Valid renders/, render-jobs/, or render-bg/ key is required.' }, 400);
  }

  await env.MEDIA_BUCKET.delete(key);
  return jsonResponse({ ok: true, deleted: key }, 200);
}
