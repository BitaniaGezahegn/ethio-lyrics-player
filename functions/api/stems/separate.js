/**
 * Cloudflare Pages Function: Dual-Stem Separation Cache Check & Modal SSE Proxy
 * Route:
 *   POST /api/stems/separate
 *
 * 1. Checks Cloudflare R2 (`MEDIA_BUCKET`) for both:
 *      stems/{trackId}/vocals.mp3
 *      stems/{trackId}/instrumental.mp3
 *    If both exist, returns HTTP 200 JSON `{ status: "ready", cached: true, vocalUrl, instrumentalUrl }`.
 * 2. On cache miss, forwards POST to `env.MODAL_VOCAL_SEPARATOR_URL` with
 *    `Authorization: Bearer ${env.MODAL_WEBHOOK_SECRET}` and pipes the
 *    `text/event-stream` response directly to the browser without buffering.
 */

const DEFAULT_R2_PUBLIC_BASE = 'https://pub-be2150892c704dc9b69b81b3d76f7984.r2.dev';
const ALLOWED_CORS_ORIGINS = new Set([
  'https://ethio-lyrics-player.pages.dev',
  'https://ethio-lyrics-player.web.app',
  'https://ethio-lyrics-player.firebaseapp.com'
]);

function getCorsHeaders(request) {
  const origin = request?.headers?.get?.('Origin') || '';
  if (!origin || !ALLOWED_CORS_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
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

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    }
  });
}

export function sanitizeStemTrackId(trackId) {
  const cleaned = String(trackId || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  return cleaned;
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(context.request)
  });
}

export async function onRequestPost(context) {
  try {
    return withCors(await _handlePost(context), context.request);
  } catch (err) {
    return withCors(
      jsonResponse({ error: err?.message || 'Unexpected stem separation error.' }, 500),
      context.request
    );
  }
}

async function _handlePost(context) {
  const { request, env = {} } = context;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
  }

  const safeTrackId = sanitizeStemTrackId(body?.trackId);
  const audioUrl = String(body?.audioUrl || '').trim();
  const hasRange = body?.startSec !== undefined && body?.startSec !== null
    || body?.endSec !== undefined && body?.endSec !== null;
  let startSec = null;
  let endSec = null;

  if (hasRange) {
    startSec = Number(body?.startSec);
    endSec = Number(body?.endSec);
    if (!Number.isFinite(startSec) || startSec < 0 || !Number.isFinite(endSec) || endSec <= startSec) {
      return jsonResponse({ error: 'endSec must be greater than startSec (>= 0).' }, 400);
    }
  }

  if (!safeTrackId) {
    return jsonResponse({ error: 'A valid trackId is required.' }, 400);
  }
  if (!/^https?:\/\//i.test(audioUrl)) {
    return jsonResponse({ error: 'A valid public HTTP(S) audioUrl is required.' }, 400);
  }

  const effectiveTrackId = hasRange
    ? `${safeTrackId}__clip_${Math.round(startSec * 100)}_${Math.round(endSec * 100)}`
    : safeTrackId;
  const vocalKey = `stems/${effectiveTrackId}/vocals.mp3`;
  const instKey = `stems/${effectiveTrackId}/instrumental.mp3`;
  const publicBase = String(env.PUBLIC_R2_BASE_URL || DEFAULT_R2_PUBLIC_BASE)
    .trim()
    .replace(/\/+$/, '');
  const vocalUrl = `${publicBase}/${vocalKey}`;
  const instUrl = `${publicBase}/${instKey}`;

  // 1. Dual-Stem R2 Cache Check First
  if (env.MEDIA_BUCKET && typeof env.MEDIA_BUCKET.head === 'function') {
    try {
      const [vocalHead, instHead] = await Promise.all([
        env.MEDIA_BUCKET.head(vocalKey),
        env.MEDIA_BUCKET.head(instKey)
      ]);
      if (vocalHead && instHead) {
        return jsonResponse({
          status: 'ready',
          cached: true,
          vocalUrl,
          instrumentalUrl: instUrl
        }, 200);
      }
    } catch (err) {
      console.warn('R2 stem cache head check warning:', err);
    }
  }

  // 2. Cache Miss -> Stream Proxy to Modal GPU Endpoint
  const modalUrl = String(env.MODAL_VOCAL_SEPARATOR_URL || '').trim();
  const modalSecret = String(env.MODAL_WEBHOOK_SECRET || '').trim();
  if (!modalUrl || !modalSecret) {
    return jsonResponse({
      error: 'MODAL_VOCAL_SEPARATOR_URL or MODAL_WEBHOOK_SECRET is not configured in environment variables.'
    }, 503);
  }

  const modalPayload = {
    trackId: effectiveTrackId,
    audioUrl
  };
  if (hasRange) {
    modalPayload.startSec = startSec;
    modalPayload.endSec = endSec;
  }

  const modalRes = await fetch(modalUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${modalSecret}`,
      'Accept': 'text/event-stream'
    },
    body: JSON.stringify(modalPayload)
  });

  if (!modalRes.ok) {
    const errText = await modalRes.text().catch(() => '');
    return jsonResponse({
      error: errText || `Modal stem separation failed (${modalRes.status}).`
    }, modalRes.status >= 400 ? modalRes.status : 502);
  }

  if (!modalRes.body) {
    return jsonResponse({ error: 'Modal endpoint returned an empty response stream.' }, 502);
  }

  return new Response(modalRes.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no'
    }
  });
}
