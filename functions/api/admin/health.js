/**
 * Cloudflare Pages Function: Admin-Only System Health & Monitoring Endpoint
 * Route:
 *   GET /api/admin/health -> Checks Cloudflare bindings, R2 latency, GitHub Actions API, Modal GPU endpoint
 */

const FIREBASE_PROJECT_ID = 'ethio-lyrics-player';
const ADMIN_EMAIL = 'bitaniagezahegn3@gmail.com';
const DEFAULT_GITHUB_REPO = 'BitaniaGezahegn/ethio-lyrics-player';
const DEFAULT_WORKFLOW_ID = 'render-video.yml';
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
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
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
    return { errorResponse: jsonResponse({ error: 'Forbidden: Admin access required.' }, 403) };
  }
  return { user: decoded };
}

async function probeR2(env) {
  if (!env || !env.MEDIA_BUCKET) {
    return { status: 'unconfigured', latencyMs: null, error: 'MEDIA_BUCKET binding not attached' };
  }
  const t0 = Date.now();
  try {
    await env.MEDIA_BUCKET.list({ limit: 1 });
    return { status: 'ok', latencyMs: Date.now() - t0 };
  } catch (err) {
    return { status: 'error', latencyMs: Date.now() - t0, error: err?.message || 'R2 list failed' };
  }
}

async function probeGitHub(env) {
  const pat = String(env?.GITHUB_PAT || '').trim();
  const repo = String(env?.GITHUB_REPO || DEFAULT_GITHUB_REPO).trim();
  const workflowId = String(env?.GITHUB_WORKFLOW_ID || DEFAULT_WORKFLOW_ID).trim();
  if (!pat) {
    return { status: 'unconfigured', latencyMs: null, error: 'GITHUB_PAT not configured' };
  }
  const headers = {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${pat}`,
    'User-Agent': 'ethio-lyrics-player-admin-monitor',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const t0 = Date.now();
  try {
    const [rateRes, runsRes] = await Promise.all([
      fetch('https://api.github.com/rate_limit', { headers, signal: AbortSignal.timeout(4500) }),
      fetch(`https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflowId)}/runs?per_page=8`, {
        headers,
        signal: AbortSignal.timeout(4500)
      })
    ]);
    const latencyMs = Date.now() - t0;
    if (!rateRes.ok && !runsRes.ok) {
      return { status: 'error', latencyMs, httpStatus: runsRes.status };
    }
    const rateJson = rateRes.ok ? await rateRes.json().catch(() => ({})) : {};
    const runsJson = runsRes.ok ? await runsRes.json().catch(() => ({})) : {};
    const runs = Array.isArray(runsJson.workflow_runs) ? runsJson.workflow_runs : [];
    const activeRuns = runs.filter((r) => r.status !== 'completed').length;
    const failedRecent = runs.filter((r) => r.status === 'completed' && r.conclusion && r.conclusion !== 'success').length;
    const coreRate = rateJson?.resources?.core || {};

    return {
      status: 'ok',
      latencyMs,
      rateRemaining: typeof coreRate.remaining === 'number' ? coreRate.remaining : null,
      rateLimit: typeof coreRate.limit === 'number' ? coreRate.limit : null,
      activeRuns,
      recentRunsChecked: runs.length,
      failedRecent
    };
  } catch (err) {
    return { status: 'error', latencyMs: Date.now() - t0, error: err?.message || 'GitHub API unreachable' };
  }
}

async function probeModal(env) {
  const modalUrl = String(env?.MODAL_VOCAL_SEPARATOR_URL || '').trim();
  const hasSecret = Boolean(String(env?.MODAL_WEBHOOK_SECRET || '').trim());
  if (!modalUrl || !hasSecret) {
    return {
      status: 'unconfigured',
      latencyMs: null,
      error: !modalUrl ? 'MODAL_VOCAL_SEPARATOR_URL missing' : 'MODAL_WEBHOOK_SECRET missing'
    };
  }
  const t0 = Date.now();
  try {
    const res = await fetch(modalUrl, {
      method: 'OPTIONS',
      signal: AbortSignal.timeout(4000)
    });
    const latencyMs = Date.now() - t0;
    // Modal FastAPI endpoints respond to OPTIONS/GET even if POST is the main handler (405 means host is up)
    const reachable = res.status < 500;
    return {
      status: reachable ? 'ok' : 'degraded',
      latencyMs,
      httpStatus: res.status
    };
  } catch (err) {
    return { status: 'error', latencyMs: Date.now() - t0, error: err?.message || 'Modal endpoint unreachable' };
  }
}

export async function onRequestGet(context) {
  try {
    return withCors(await _handleGet(context), context.request);
  } catch (err) {
    return withCors(
      jsonResponse({ error: err?.message || 'Unexpected health check error.' }, 500),
      context.request
    );
  }
}

async function _handleGet(context) {
  const { request, env = {} } = context;
  const auth = await requireAdminUser(request);
  if (auth.errorResponse) return auth.errorResponse;

  const [r2, github, modal] = await Promise.all([
    probeR2(env),
    probeGitHub(env),
    probeModal(env)
  ]);

  return jsonResponse({
    ok: true,
    timestamp: new Date().toISOString(),
    checkedBy: auth.user.email,
    bindings: {
      mediaBucket: Boolean(env.MEDIA_BUCKET),
      uploadRateLimitKv: Boolean(env.UPLOAD_RATE_LIMIT_KV),
      githubPat: Boolean(env.GITHUB_PAT),
      modalUrlConfigured: Boolean(env.MODAL_VOCAL_SEPARATOR_URL),
      modalSecretConfigured: Boolean(env.MODAL_WEBHOOK_SECRET)
    },
    checks: {
      pagesFunctions: { status: 'ok', latencyMs: 0 },
      r2,
      github,
      modal
    }
  }, 200);
}
