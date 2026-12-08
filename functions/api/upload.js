/**
 * Cloudflare Pages Function: Authenticated Media Upload & Lifecycle Manager for R2
 * Routes:
 *   POST   /api/upload            -> Upload audio/cover to R2 (pending/ for users, live for Admin)
 *                                    or JSON { action: 'promote', urls/keys } (Admin) / { action: 'delete', ... }
 *   GET    /api/upload?action=list -> Admin-only R2 storage audit & usage breakdown
 *   DELETE /api/upload            -> Delete R2 media (Admin: any key; Owner: own pending/ key only)
 *
 * Requires Cloudflare Pages R2 bucket binding named `MEDIA_BUCKET`.
 */

const FIREBASE_PROJECT_ID = 'ethio-lyrics-player';
const ADMIN_EMAIL = 'bitaniagezahegn3@gmail.com';
const R2_PUBLIC_BASE = 'https://pub-be2150892c704dc9b69b81b3d76f7984.r2.dev';
const ALLOWED_CORS_ORIGINS = new Set([
  'https://ethio-lyrics-player.pages.dev',
  'https://ethio-lyrics-player.web.app',
  'https://ethio-lyrics-player.firebaseapp.com'
]);
const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // 25 MB (after client-side MP3 compression)
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;  // 2 MB (after client-side WebP/JPEG compression)
const MAX_RENDER_BG_IMAGE_BYTES = 20 * 1024 * 1024;  // 20 MB custom backdrop photo for Video Studio
const MAX_RENDER_BG_VIDEO_BYTES = 500 * 1024 * 1024; // 500 MB custom backdrop video (direct stream <= 40 MB, R2 multipart > 40 MB)
const MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024;       // 8 MB per part (mobile-reliable, >= 5 MB R2 minimum, under 100 MB cap)

const DEFAULT_BURST_LIMIT = 4;
const DEFAULT_BURST_WINDOW_SEC = 60;
const DEFAULT_HOURLY_LIMIT = 10;
const DEFAULT_HOURLY_WINDOW_SEC = 3600;
const ADMIN_HOURLY_LIMIT = 120;

// Per-isolate fallback store when KV is not bound (and used in local/unit tests)
const memoryRateLimitStore = new Map();

// Cache Google public certs briefly per edge isolate
let cachedCerts = null;
let certsExpiresAt = 0;

function getCorsHeaders(request) {
  const origin = request?.headers?.get?.('Origin') || '';
  if (!origin || !ALLOWED_CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Upload-Kind, X-File-Name, X-Upload-Scope, X-Content-Hash, X-File-Size, X-Upload-Id, X-Part-Number, X-R2-Key',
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

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

function getClientIp(request) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get('X-Forwarded-For');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

function pruneMemoryRateLimits(nowMs) {
  if (memoryRateLimitStore.size < 256) return;
  for (const [k, entry] of memoryRateLimitStore.entries()) {
    if (!entry || entry.resetAt <= nowMs) {
      memoryRateLimitStore.delete(k);
    }
  }
}

async function readRateLimitEntry(bucketKey, env, nowMs) {
  if (env && env.UPLOAD_RATE_LIMIT_KV && typeof env.UPLOAD_RATE_LIMIT_KV.get === 'function') {
    try {
      const raw = await env.UPLOAD_RATE_LIMIT_KV.get(bucketKey, 'json');
      if (raw && typeof raw.count === 'number' && typeof raw.resetAt === 'number' && raw.resetAt > nowMs) {
        return raw;
      }
      return null;
    } catch { }
  }

  if (typeof caches !== 'undefined' && caches.default) {
    try {
      const cacheReq = new Request(`https://rate-limit.internal/upload/${encodeURIComponent(bucketKey)}`);
      const cached = await caches.default.match(cacheReq);
      if (cached) {
        const data = await cached.json();
        if (data && typeof data.count === 'number' && typeof data.resetAt === 'number' && data.resetAt > nowMs) {
          return data;
        }
      }
    } catch { }
  }

  const mem = memoryRateLimitStore.get(bucketKey);
  if (mem && mem.resetAt > nowMs) {
    return mem;
  }
  return null;
}

async function writeRateLimitEntry(bucketKey, entry, windowSec, env, nowMs) {
  pruneMemoryRateLimits(nowMs);
  memoryRateLimitStore.set(bucketKey, entry);

  if (env && env.UPLOAD_RATE_LIMIT_KV && typeof env.UPLOAD_RATE_LIMIT_KV.put === 'function') {
    try {
      const ttl = Math.max(60, Math.ceil((entry.resetAt - nowMs) / 1000));
      await env.UPLOAD_RATE_LIMIT_KV.put(bucketKey, JSON.stringify(entry), { expirationTtl: ttl });
      return;
    } catch { }
  }

  if (typeof caches !== 'undefined' && caches.default) {
    try {
      const ttl = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
      const cacheReq = new Request(`https://rate-limit.internal/upload/${encodeURIComponent(bucketKey)}`);
      const cacheRes = new Response(JSON.stringify(entry), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${ttl}`
        }
      });
      await caches.default.put(cacheReq, cacheRes);
    } catch { }
  }
}

/**
 * Fixed-window rate limit check for /api/upload.
 * Supports Cloudflare KV (`UPLOAD_RATE_LIMIT_KV`), Edge Cache API, and in-memory fallback.
 */
export async function checkUploadRateLimit({ key, limit, windowSec, env = {}, nowMs = Date.now() }) {
  const windowMs = Math.max(1000, Number(windowSec) * 1000);
  const existing = await readRateLimitEntry(key, env, nowMs);
  const entry = existing && existing.resetAt > nowMs
    ? { count: existing.count + 1, resetAt: existing.resetAt }
    : { count: 1, resetAt: nowMs + windowMs };

  const allowed = entry.count <= limit;
  if (allowed) {
    await writeRateLimitEntry(key, entry, windowSec, env, nowMs);
  }

  const remaining = Math.max(0, limit - entry.count);
  const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
  return {
    allowed,
    limit,
    remaining,
    resetAt: entry.resetAt,
    retryAfterSec
  };
}

export function resetUploadRateLimitForTests() {
  memoryRateLimitStore.clear();
}

async function enforceUploadRateLimits(decodedUser, request, env = {}) {
  const email = String(decodedUser?.email || '').trim().toLowerCase();
  const isAdmin = email && email === ADMIN_EMAIL.toLowerCase();

  const configuredHourly = Number(env.UPLOAD_RATE_LIMIT_MAX);
  const configuredWindow = Number(env.UPLOAD_RATE_LIMIT_WINDOW_SEC);
  const hourlyLimit = isAdmin
    ? ADMIN_HOURLY_LIMIT
    : (Number.isFinite(configuredHourly) && configuredHourly > 0 ? Math.floor(configuredHourly) : DEFAULT_HOURLY_LIMIT);
  const hourlyWindowSec = Number.isFinite(configuredWindow) && configuredWindow > 0
    ? Math.floor(configuredWindow)
    : DEFAULT_HOURLY_WINDOW_SEC;

  const userKey = `user:${decodedUser.sub}`;
  const checks = [
    { key: `hr:${userKey}`, limit: hourlyLimit, windowSec: hourlyWindowSec }
  ];

  if (!isAdmin) {
    checks.unshift({ key: `burst:${userKey}`, limit: DEFAULT_BURST_LIMIT, windowSec: DEFAULT_BURST_WINDOW_SEC });
    const ip = getClientIp(request);
    if (ip && ip !== 'unknown') {
      checks.push({ key: `hr:ip:${ip}`, limit: hourlyLimit * 2, windowSec: hourlyWindowSec });
    }
  }

  let tightest = null;
  for (const cfg of checks) {
    const res = await checkUploadRateLimit({ ...cfg, env });
    if (!res.allowed) {
      return { blocked: true, result: res };
    }
    if (!tightest || res.remaining < tightest.remaining) {
      tightest = res;
    }
  }

  return { blocked: false, result: tightest };
}

function base64UrlToUint8Array(b64url) {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Use Google securetoken JWK endpoint for RS256 Firebase ID token verification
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
  const jwk = jwks.find(k => k.kid === header.kid);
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

async function sha256Hex(bufferOrString, len = 16) {
  const bytes = typeof bufferOrString === 'string'
    ? new TextEncoder().encode(bufferOrString)
    : bufferOrString;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return hex.slice(0, len);
}

function sanitizeFileName(name, fallbackExt = 'mp3') {
  const cleaned = String(name || `track.${fallbackExt}`)
    .normalize('NFKD')
    .replace(/[^\w.\-()\u1200-\u137F]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || `upload_${Date.now()}.${fallbackExt}`;
}

function isAdminUser(decodedUser) {
  const email = String(decodedUser?.email || '').trim().toLowerCase();
  return Boolean(email && email === ADMIN_EMAIL.toLowerCase());
}

function extractKeyFromUrlOrKey(item) {
  if (!item || typeof item !== 'string') return '';
  let clean = item.trim();
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    try {
      const parsed = new URL(clean);
      clean = parsed.pathname.replace(/^\/+/, '');
    } catch {
      return '';
    }
  }
  try {
    clean = decodeURIComponent(clean);
  } catch { }
  return clean.replace(/^\/+/, '');
}

function buildPublicUrl(key) {
  return `${R2_PUBLIC_BASE}/${encodeURIComponent(key).replace(/%2F/g, '/')}`;
}

export function buildR2ObjectKey({ folder, hashHex, safeName, scope = 'pending', userHash = '' }) {
  if (folder === 'render-bg') {
    return `render-bg/${hashHex}_${safeName}`;
  }
  const cleanFolder = folder === 'covers' ? 'covers' : 'tracks';
  if (scope === 'live') {
    return `${cleanFolder}/${hashHex}_${safeName}`;
  }
  const ownerTag = userHash ? `${userHash}_` : '';
  return `pending/${cleanFolder}/${hashHex}_${ownerTag}${safeName}`;
}

export function deriveLiveKeyFromPending(pendingKey) {
  if (!pendingKey || !pendingKey.startsWith('pending/')) return pendingKey;
  const rest = pendingKey.slice('pending/'.length);
  // pending/tracks/<hash16>_<userHash8>_<safeName> -> tracks/<hash16>_<safeName>
  const match = rest.match(/^(tracks|covers)\/([0-9a-f]{16})_[0-9a-f]{8}_(.+)$/i);
  if (match) {
    return `${match[1]}/${match[2]}_${match[3]}`;
  }
  return rest;
}

async function authenticateRequest(request) {
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return { errorResponse: jsonResponse({ error: 'Please sign in with Google first.' }, 401) };
  }
  try {
    const decodedUser = await verifyFirebaseIdToken(token);
    if (!decodedUser) {
      return { errorResponse: jsonResponse({ error: 'Invalid or expired authentication token.' }, 401) };
    }
    return { user: decodedUser };
  } catch (err) {
    return { errorResponse: jsonResponse({ error: 'Authentication verification failed: ' + err.message }, 401) };
  }
}

async function handlePromotePending(body, decodedUser, env) {
  if (!isAdminUser(decodedUser)) {
    return jsonResponse({ error: 'Unauthorized: Only the admin can approve/promote pending media in R2.' }, 403);
  }

  const rawItems = [];
  if (Array.isArray(body.urls)) rawItems.push(...body.urls);
  if (Array.isArray(body.keys)) rawItems.push(...body.keys);
  if (typeof body.url === 'string') rawItems.push(body.url);
  if (typeof body.key === 'string') rawItems.push(body.key);

  const promoted = {};
  for (const item of rawItems) {
    if (!item || typeof item !== 'string') continue;
    const pendingKey = extractKeyFromUrlOrKey(item);
    if (!pendingKey || !pendingKey.startsWith('pending/')) continue;

    const liveKey = deriveLiveKeyFromPending(pendingKey);
    const liveUrl = buildPublicUrl(liveKey);

    try {
      const existingLive = typeof env.MEDIA_BUCKET.head === 'function'
        ? await env.MEDIA_BUCKET.head(liveKey)
        : null;

      if (!existingLive) {
        const pendingObj = await env.MEDIA_BUCKET.get(pendingKey);
        if (!pendingObj) continue;
        const buf = await pendingObj.arrayBuffer();
        await env.MEDIA_BUCKET.put(liveKey, buf, {
          httpMetadata: pendingObj.httpMetadata || { cacheControl: 'public, max-age=31536000' },
          customMetadata: {
            ...(pendingObj.customMetadata || {}),
            promotedBy: decodedUser.email || 'admin',
            promotedAt: new Date().toISOString()
          }
        });
      }

      await env.MEDIA_BUCKET.delete(pendingKey);
      promoted[item] = liveUrl;
      if (item !== buildPublicUrl(pendingKey)) {
        promoted[buildPublicUrl(pendingKey)] = liveUrl;
      }
    } catch (err) {
      console.warn('Failed to promote pending key', pendingKey, err);
    }
  }

  return jsonResponse({ ok: true, promoted }, 200);
}

export async function onRequestGet(context) {
  return withCors(await _handleGet(context), context.request);
}

async function _handleGet(context) {
  const { request, env = {} } = context;
  if (!env || !env.MEDIA_BUCKET) {
    return jsonResponse({
      error: 'R2 bucket binding "MEDIA_BUCKET" is not configured on Cloudflare Pages.'
    }, 503);
  }

  const auth = await authenticateRequest(request);
  if (auth.errorResponse) return auth.errorResponse;
  if (!isAdminUser(auth.user)) {
    return jsonResponse({ error: 'Forbidden: Only Admin can inspect R2 storage.' }, 403);
  }

  const objects = [];
  const byPrefix = {
    tracks: { count: 0, bytes: 0 },
    covers: { count: 0, bytes: 0 },
    pending: { count: 0, bytes: 0 },
    renders: { count: 0, bytes: 0 },
    renderJobs: { count: 0, bytes: 0 },
    renderBg: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 }
  };

  let cursor = undefined;
  let truncated = true;
  let pages = 0;

  while (truncated && pages < 20) {
    pages++;
    const listed = await env.MEDIA_BUCKET.list({ cursor, limit: 500 });
    const batch = Array.isArray(listed.objects) ? listed.objects : [];
    for (const obj of batch) {
      const key = obj.key || '';
      const size = Number(obj.size) || 0;
      let bucketGroup = 'other';
      if (key.startsWith('pending/')) bucketGroup = 'pending';
      else if (key.startsWith('tracks/')) bucketGroup = 'tracks';
      else if (key.startsWith('covers/')) bucketGroup = 'covers';
      else if (key.startsWith('renders/')) bucketGroup = 'renders';
      else if (key.startsWith('render-jobs/')) bucketGroup = 'renderJobs';
      else if (key.startsWith('render-bg/')) bucketGroup = 'renderBg';

      byPrefix[bucketGroup].count++;
      byPrefix[bucketGroup].bytes += size;

      objects.push({
        key,
        url: buildPublicUrl(key),
        size,
        uploaded: obj.uploaded || null,
        group: bucketGroup
      });
    }
    truncated = Boolean(listed.truncated);
    cursor = listed.cursor;
    if (!cursor) break;
  }

  const totalBytes = objects.reduce((acc, o) => acc + o.size, 0);
  objects.sort((a, b) => new Date(b.uploaded || 0) - new Date(a.uploaded || 0));

  return jsonResponse({
    ok: true,
    totalCount: objects.length,
    totalBytes,
    truncated,
    byPrefix,
    objects
  }, 200);
}

export async function onRequestPost(context) {
  try {
    return withCors(await _handlePost(context), context.request);
  } catch (err) {
    return withCors(jsonResponse({ error: err?.message || 'Unexpected upload failure.' }, 500), context.request);
  }
}

async function _handlePost(context) {
  const { request, env = {} } = context;

  if (!env || !env.MEDIA_BUCKET) {
    return jsonResponse({
      error: 'R2 bucket binding "MEDIA_BUCKET" is not configured on Cloudflare Pages. Add it in Pages > Settings > Functions > R2 bucket bindings.'
    }, 503);
  }

  const auth = await authenticateRequest(request);
  if (auth.errorResponse) return auth.errorResponse;
  const decodedUser = auth.user;

  const contentType = request.headers.get('Content-Type') || '';

  // Optional POST action routing (delete / promote / multipart backdrop upload)
  if (contentType.includes('application/json')) {
    let body = null;
    try {
      const cloned = request.clone();
      body = await cloned.json();
    } catch (e) { }
    if (body && body.action === 'delete') {
      return await _handleDelete(context);
    }
    if (body && body.action === 'promote') {
      return await handlePromotePending(body, decodedUser, env);
    }
    if (body && (body.action === 'multipart-init' || body.action === 'multipart-complete' || body.action === 'multipart-abort')) {
      return await _handleRenderBgMultipartAction(body, decodedUser, request, env);
    }
  }

  let kind = (request.headers.get('X-Upload-Kind') || 'audio').toLowerCase();
  const admin = isAdminUser(decodedUser);

  // Raw binary part upload for Admin chunked R2 multipart video backdrops (exempt from per-part rate quota)
  if (kind === 'render-bg-part') {
    return _handleRenderBgMultipartPart(request, decodedUser, env);
  }

  // Enforce per-user & per-IP upload rate limits
  const rateCheck = await enforceUploadRateLimits(decodedUser, request, env);
  if (rateCheck.blocked) {
    const r = rateCheck.result;
    return jsonResponse({
      error: `Upload rate limit exceeded. Please wait ${r.retryAfterSec}s before uploading again.`,
      retryAfterSec: r.retryAfterSec,
      limit: r.limit,
      remaining: 0,
      resetAt: r.resetAt
    }, 429, {
      'Retry-After': String(r.retryAfterSec),
      'X-RateLimit-Limit': String(r.limit),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(Math.ceil(r.resetAt / 1000))
    });
  }
  const rateHeaders = rateCheck.result ? {
    'X-RateLimit-Limit': String(rateCheck.result.limit),
    'X-RateLimit-Remaining': String(rateCheck.result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(rateCheck.result.resetAt / 1000))
  } : {};

  const isRenderBg = kind === 'render-bg';
  if (isRenderBg && !admin) {
    return jsonResponse({ error: 'Forbidden: Only Admin can upload Video Studio backdrops.' }, 403);
  }

  // Zero-RAM streaming fast path for large Video Studio backdrops inside Cloudflare Workers
  const clientHashRaw = (request.headers.get('X-Content-Hash') || '').trim().toLowerCase();
  const clientSizeRaw = Number(request.headers.get('X-File-Size') || request.headers.get('Content-Length') || 0);
  const headerMime = contentType || 'video/mp4';
  const headerName = (() => {
    try {
      return decodeURIComponent(request.headers.get('X-File-Name') || 'backdrop.mp4');
    } catch {
      return 'backdrop.mp4';
    }
  })();
  const isHeaderBgVideo = isRenderBg && (headerMime.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(headerName));
  const streamMaxBytes = isHeaderBgVideo ? MAX_RENDER_BG_VIDEO_BYTES : MAX_RENDER_BG_IMAGE_BYTES;

  if (
    isRenderBg &&
    !contentType.includes('multipart/form-data') &&
    typeof FixedLengthStream === 'function' &&
    request.body &&
    /^[0-9a-f]{16,64}$/.test(clientHashRaw) &&
    Number.isFinite(clientSizeRaw) &&
    clientSizeRaw > 0
  ) {
    if (clientSizeRaw > streamMaxBytes) {
      try { await request.body.cancel(); } catch { }
      return jsonResponse({
        error: `File too large (${(clientSizeRaw / (1024 * 1024)).toFixed(1)}MB). Max allowed is ${Math.round(streamMaxBytes / (1024 * 1024))}MB.`
      }, 413, rateHeaders);
    }
    const validBgImg = headerMime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(headerName);
    if (!isHeaderBgVideo && !validBgImg) {
      try { await request.body.cancel(); } catch { }
      return jsonResponse({ error: 'Video Studio backdrop must be an image or video (.mp4, .webm, .mov).' }, 400);
    }

    const hashHex = clientHashRaw.slice(0, 16);
    const safeName = sanitizeFileName(headerName, isHeaderBgVideo ? 'mp4' : 'jpg');
    const requestedScope = (request.headers.get('X-Upload-Scope') || '').toLowerCase();
    const scope = admin && requestedScope !== 'pending' ? 'live' : 'pending';
    const key = buildR2ObjectKey({ folder: 'render-bg', hashHex, safeName, scope });

    let deduplicated = false;
    if (typeof env.MEDIA_BUCKET.head === 'function') {
      try {
        const existing = await env.MEDIA_BUCKET.head(key);
        if (existing) deduplicated = true;
      } catch { }
    }

    if (deduplicated) {
      try { await request.body.cancel(); } catch { }
    } else {
      const { readable, writable } = new FixedLengthStream(clientSizeRaw);
      await Promise.all([
        request.body.pipeTo(writable),
        env.MEDIA_BUCKET.put(key, readable, {
          httpMetadata: {
            contentType: headerMime,
            cacheControl: scope === 'live' ? 'public, max-age=31536000' : 'public, max-age=86400'
          },
          customMetadata: {
            uploadedBy: decodedUser.email || decodedUser.sub || 'user',
            uploadedBySub: String(decodedUser.sub || ''),
            scope,
            sha256: hashHex
          }
        })
      ]);
    }

    return jsonResponse({
      ok: true,
      key,
      url: buildPublicUrl(key),
      scope,
      deduplicated,
      size: clientSizeRaw,
      contentType: headerMime
    }, 200, rateHeaders);
  }

  let fileBuffer = null;
  let fileMime = 'audio/mpeg';
  let originalName = 'track.mp3';

  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || typeof file.arrayBuffer !== 'function') {
        return jsonResponse({ error: 'Missing file in form data.' }, 400);
      }
      kind = String(form.get('kind') || kind).toLowerCase();
      originalName = file.name || originalName;
      fileMime = file.type || fileMime;
      fileBuffer = await file.arrayBuffer();
    } else {
      originalName = decodeURIComponent(request.headers.get('X-File-Name') || originalName);
      fileMime = contentType || fileMime;
      fileBuffer = await request.arrayBuffer();
    }
  } catch (err) {
    return jsonResponse({ error: 'Failed to read upload payload: ' + err.message }, 400);
  }

  if (!fileBuffer || fileBuffer.byteLength === 0) {
    return jsonResponse({ error: 'Empty upload payload.' }, 400);
  }

  const isRenderBgEffective = kind === 'render-bg';
  if (isRenderBgEffective && !admin) {
    return jsonResponse({ error: 'Forbidden: Only Admin can upload Video Studio backdrops.' }, 403);
  }

  const isCover = kind === 'cover';
  const isBgVideo = isRenderBgEffective && (fileMime.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(originalName));
  const isBgImage = isRenderBgEffective && !isBgVideo;
  const maxBytes = isRenderBgEffective
    ? (isBgVideo ? MAX_RENDER_BG_VIDEO_BYTES : MAX_RENDER_BG_IMAGE_BYTES)
    : (isCover ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES);

  if (fileBuffer.byteLength > maxBytes) {
    return jsonResponse({
      error: `File too large (${(fileBuffer.byteLength / (1024 * 1024)).toFixed(1)}MB). Max allowed is ${Math.round(maxBytes / (1024 * 1024))}MB.`
    }, 413);
  }

  if (isRenderBgEffective) {
    const validBgImg = fileMime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(originalName);
    if (!isBgVideo && !validBgImg) {
      return jsonResponse({ error: 'Video Studio backdrop must be an image or video (.mp4, .webm, .mov).' }, 400);
    }
  } else if (isCover && !fileMime.startsWith('image/')) {
    return jsonResponse({ error: 'Cover upload must be an image file.' }, 400);
  } else if (!isCover && !fileMime.startsWith('audio/') && !/\.(mp3|m4a|wav|ogg|aac|flac)$/i.test(originalName)) {
    return jsonResponse({ error: 'Track upload must be an audio file.' }, 400);
  }

  const folder = isRenderBgEffective ? 'render-bg' : (isCover ? 'covers' : 'tracks');
  const fallbackExt = isBgVideo ? 'mp4' : (isCover || isBgImage ? 'jpg' : 'mp3');
  const safeName = sanitizeFileName(originalName, fallbackExt);
  const hashHex = await sha256Hex(fileBuffer, 16);
  const requestedScope = (request.headers.get('X-Upload-Scope') || '').toLowerCase();
  const scope = admin && requestedScope !== 'pending' ? 'live' : 'pending';
  const userHash = scope === 'pending' ? await sha256Hex(String(decodedUser.sub), 8) : '';

  const key = buildR2ObjectKey({ folder, hashHex, safeName, scope, userHash });

  // Content-hash deduplication: reuse identical existing object instead of writing a duplicate
  let deduplicated = false;
  if (typeof env.MEDIA_BUCKET.head === 'function') {
    try {
      const existing = await env.MEDIA_BUCKET.head(key);
      if (existing) {
        deduplicated = true;
      }
    } catch { }
  }

  if (!deduplicated) {
    await env.MEDIA_BUCKET.put(key, fileBuffer, {
      httpMetadata: {
        contentType: fileMime,
        cacheControl: scope === 'live' ? 'public, max-age=31536000' : 'public, max-age=86400'
      },
      customMetadata: {
        uploadedBy: decodedUser.email || decodedUser.sub || 'user',
        uploadedBySub: String(decodedUser.sub || ''),
        scope,
        sha256: hashHex
      }
    });
  }

  const publicUrl = buildPublicUrl(key);
  return jsonResponse({
    ok: true,
    key,
    url: publicUrl,
    scope,
    deduplicated,
    size: fileBuffer.byteLength,
    contentType: fileMime
  }, 200, rateHeaders);
}

async function _handleRenderBgMultipartAction(body, decodedUser, request, env) {
  if (!isAdminUser(decodedUser)) {
    return jsonResponse({ error: 'Forbidden: Only Admin can upload Video Studio backdrops.' }, 403);
  }
  if (typeof env.MEDIA_BUCKET.createMultipartUpload !== 'function' || typeof env.MEDIA_BUCKET.resumeMultipartUpload !== 'function') {
    return jsonResponse({ error: 'R2 multipart uploads are not supported in this bucket runtime.' }, 501);
  }

  if (body.action === 'multipart-init') {
    const rateCheck = await enforceUploadRateLimits(decodedUser, request, env);
    if (rateCheck.blocked) {
      const r = rateCheck.result;
      return jsonResponse({
        error: `Upload rate limit exceeded. Please wait ${r.retryAfterSec}s before uploading again.`,
        retryAfterSec: r.retryAfterSec
      }, 429);
    }
    const rateHeaders = rateCheck.result ? {
      'X-RateLimit-Limit': String(rateCheck.result.limit),
      'X-RateLimit-Remaining': String(rateCheck.result.remaining),
      'X-RateLimit-Reset': String(Math.ceil(rateCheck.result.resetAt / 1000))
    } : {};

    const fileName = String(body.fileName || 'backdrop.mp4');
    const mime = String(body.contentType || 'video/mp4').split(';')[0].trim() || 'video/mp4';
    const fileSize = Number(body.fileSize || 0);
    const contentHashRaw = String(body.contentHash || '').trim().toLowerCase();
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return jsonResponse({ error: 'Invalid fileSize for multipart upload.' }, 400);
    }

    const isVideo = mime.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(fileName);
    const isImage = mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(fileName);
    if (!isVideo && !isImage) {
      return jsonResponse({ error: 'Video Studio backdrop must be an image or video (.mp4, .webm, .mov).' }, 400);
    }

    const maxBytes = isVideo ? MAX_RENDER_BG_VIDEO_BYTES : MAX_RENDER_BG_IMAGE_BYTES;
    if (fileSize > maxBytes) {
      return jsonResponse({
        error: `File too large (${(fileSize / (1024 * 1024)).toFixed(1)}MB). Max allowed is ${Math.round(maxBytes / (1024 * 1024))}MB.`
      }, 413, rateHeaders);
    }

    const hashHex = /^[0-9a-f]{16,64}$/.test(contentHashRaw)
      ? contentHashRaw.slice(0, 16)
      : await sha256Hex(new TextEncoder().encode(`${fileName}:${fileSize}:${Date.now()}`), 16);
    const safeName = sanitizeFileName(fileName, isVideo ? 'mp4' : 'jpg');
    const requestedScope = String(body.scope || 'live').toLowerCase();
    const scope = requestedScope !== 'pending' ? 'live' : 'pending';
    const key = buildR2ObjectKey({ folder: 'render-bg', hashHex, safeName, scope });

    if (typeof env.MEDIA_BUCKET.head === 'function') {
      try {
        const existing = await env.MEDIA_BUCKET.head(key);
        if (existing) {
          return jsonResponse({
            ok: true,
            deduplicated: true,
            key,
            url: buildPublicUrl(key),
            scope,
            size: fileSize,
            contentType: mime
          }, 200, rateHeaders);
        }
      } catch { }
    }

    const multipart = await env.MEDIA_BUCKET.createMultipartUpload(key, {
      httpMetadata: {
        contentType: mime,
        cacheControl: scope === 'live' ? 'public, max-age=31536000' : 'public, max-age=86400'
      },
      customMetadata: {
        uploadedBy: decodedUser.email || decodedUser.sub || 'user',
        uploadedBySub: String(decodedUser.sub || ''),
        scope,
        sha256: hashHex
      }
    });

    return jsonResponse({
      ok: true,
      deduplicated: false,
      key,
      uploadId: multipart.uploadId,
      chunkSize: MULTIPART_CHUNK_BYTES,
      scope
    }, 200, rateHeaders);
  }

  const key = String(body.key || '');
  const uploadId = String(body.uploadId || '');
  if (!key.startsWith('render-bg/') || !uploadId) {
    return jsonResponse({ error: 'Valid render-bg/ key and uploadId are required.' }, 400);
  }

  const multipart = env.MEDIA_BUCKET.resumeMultipartUpload(key, uploadId);

  if (body.action === 'multipart-abort') {
    try { await multipart.abort(); } catch { }
    return jsonResponse({ ok: true, aborted: true }, 200);
  }

  const rawParts = Array.isArray(body.parts) ? body.parts : [];
  if (rawParts.length === 0) {
    return jsonResponse({ error: 'At least one uploaded part is required to complete upload.' }, 400);
  }
  const sortedParts = rawParts
    .map((p) => ({
      partNumber: Number(p && p.partNumber),
      etag: String((p && p.etag) || '')
    }))
    .filter((p) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.etag)
    .sort((a, b) => a.partNumber - b.partNumber);

  if (sortedParts.length !== rawParts.length) {
    return jsonResponse({ error: 'Invalid uploaded part metadata.' }, 400);
  }

  await multipart.complete(sortedParts);
  return jsonResponse({
    ok: true,
    key,
    url: buildPublicUrl(key),
    scope: 'live',
    size: Number(body.fileSize || 0),
    contentType: String(body.contentType || 'video/mp4')
  }, 200);
}

async function _handleRenderBgMultipartPart(request, decodedUser, env) {
  if (!isAdminUser(decodedUser)) {
    return jsonResponse({ error: 'Forbidden: Only Admin can upload Video Studio backdrops.' }, 403);
  }
  if (typeof env.MEDIA_BUCKET.resumeMultipartUpload !== 'function') {
    return jsonResponse({ error: 'R2 multipart uploads are not supported in this bucket runtime.' }, 501);
  }

  let key = String(request.headers.get('X-R2-Key') || '');
  try { key = decodeURIComponent(key); } catch { }
  const uploadId = String(request.headers.get('X-Upload-Id') || '');
  const partNumber = Number(request.headers.get('X-Part-Number') || 0);
  const partSize = Number(request.headers.get('X-File-Size') || request.headers.get('Content-Length') || 0);

  if (!key.startsWith('render-bg/') || !uploadId || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
    try { if (request.body) await request.body.cancel(); } catch { }
    return jsonResponse({ error: 'Valid X-R2-Key, X-Upload-Id, and X-Part-Number headers are required.' }, 400);
  }
  if (!Number.isFinite(partSize) || partSize <= 0 || partSize > 64 * 1024 * 1024) {
    try { if (request.body) await request.body.cancel(); } catch { }
    return jsonResponse({ error: 'Invalid part size (must be > 0 and <= 64MB).' }, 413);
  }

  const multipart = env.MEDIA_BUCKET.resumeMultipartUpload(key, uploadId);
  let uploadedPart = null;

  if (typeof FixedLengthStream === 'function' && request.body) {
    const { readable, writable } = new FixedLengthStream(partSize);
    const [, partRes] = await Promise.all([
      request.body.pipeTo(writable),
      multipart.uploadPart(partNumber, readable)
    ]);
    uploadedPart = partRes;
  } else {
    const buf = await request.arrayBuffer();
    uploadedPart = await multipart.uploadPart(partNumber, buf);
  }

  return jsonResponse({
    ok: true,
    partNumber,
    etag: uploadedPart?.etag || ''
  }, 200);
}

export async function onRequestDelete(context) {
  return withCors(await _handleDelete(context), context.request);
}

async function _handleDelete(context) {
  const { request, env = {} } = context;

  if (!env || !env.MEDIA_BUCKET) {
    return jsonResponse({
      error: 'R2 bucket binding "MEDIA_BUCKET" is not configured on Cloudflare Pages.'
    }, 503);
  }

  const auth = await authenticateRequest(request);
  if (auth.errorResponse) return auth.errorResponse;
  const decodedUser = auth.user;
  const admin = isAdminUser(decodedUser);

  let items = [];
  try {
    const contentType = request.headers.get('Content-Type') || '';
    if (contentType.includes('application/json')) {
      const body = await request.json();
      if (Array.isArray(body.keys)) items.push(...body.keys);
      if (Array.isArray(body.urls)) items.push(...body.urls);
      if (body.key && typeof body.key === 'string') items.push(body.key);
      if (body.url && typeof body.url === 'string') items.push(body.url);
    }
  } catch (e) {}

  if (items.length === 0) {
    try {
      const urlObj = new URL(request.url);
      const qKey = urlObj.searchParams.get('key');
      const qUrl = urlObj.searchParams.get('url');
      if (qKey) items.push(qKey);
      if (qUrl) items.push(qUrl);
    } catch (e) {}
  }

  if (items.length === 0) {
    return jsonResponse({ error: 'No keys or URLs provided for deletion.' }, 400);
  }

  const keysToDelete = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'string') continue;
    let clean = item.trim();
    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      try {
        const parsed = new URL(clean);
        clean = parsed.pathname.replace(/^\/+/, '');
      } catch {
        continue;
      }
    }
    if (clean) {
      keysToDelete.add(clean);
      try {
        const decoded = decodeURIComponent(clean);
        if (decoded) keysToDelete.add(decoded);
      } catch { }
    }
  }

  if (!admin) {
    // Non-admin users may only roll back their own pending/ uploads
    for (const k of keysToDelete) {
      if (!k.startsWith('pending/')) {
        return jsonResponse({ error: 'Unauthorized: Only the admin can delete live media from Cloudflare R2.' }, 403);
      }
      if (typeof env.MEDIA_BUCKET.head === 'function') {
        const headObj = await env.MEDIA_BUCKET.head(k);
        if (headObj && headObj.customMetadata?.uploadedBySub && headObj.customMetadata.uploadedBySub !== String(decodedUser.sub)) {
          return jsonResponse({ error: 'Unauthorized: Cannot delete another user’s pending upload.' }, 403);
        }
      }
    }
  }

  const keyList = Array.from(keysToDelete);
  const deleted = [];
  const failed = [];

  // Prefer Cloudflare R2 batch delete (up to 500 keys per call), falling back to single-key delete
  for (let i = 0; i < keyList.length; i += 500) {
    const chunk = keyList.slice(i, i + 500);
    let batchHandled = false;
    if (chunk.length > 1) {
      try {
        await env.MEDIA_BUCKET.delete(chunk);
        deleted.push(...chunk);
        batchHandled = true;
      } catch {
        batchHandled = false;
      }
    }
    if (!batchHandled) {
      for (const k of chunk) {
        try {
          await env.MEDIA_BUCKET.delete(k);
          deleted.push(k);
        } catch (delErr) {
          console.warn('R2 delete error for key', k, delErr);
          failed.push(k);
        }
      }
    }
  }

  return jsonResponse({
    ok: failed.length === 0,
    deleted,
    failed
  }, 200);
}
