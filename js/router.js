/**
 * Client-side route parser & URL builder for ELM (Ethio Lyrics Media).
 * Maps clean paths (e.g. /zemarian, /zemarian/:id, /collections, /lyrics)
 * to app view state and back without external router dependencies.
 */

const APP_BASE_TITLE = 'ELM | Ethio Lyrics Media';

export function normalizePathname(pathname = '/') {
  let clean = String(pathname || '/').trim();
  if (!clean.startsWith('/')) clean = '/' + clean;
  clean = clean.replace(/\/{2,}/g, '/');
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1);
  }
  return clean || '/';
}

export function safeDecodeSegment(seg) {
  try {
    return decodeURIComponent(String(seg || ''));
  } catch {
    return String(seg || '');
  }
}

/**
 * Parse a pathname + optional search string into a structured route descriptor.
 */
export function parseRoute(pathname = '/', search = '') {
  const normPath = normalizePathname(pathname);
  let searchParams;
  try {
    searchParams = new URLSearchParams(search || '');
  } catch {
    searchParams = new URLSearchParams();
  }

  const modeParam = (searchParams.get('mode') || '').trim().toLowerCase();
  const mode = modeParam === 'local' ? 'local' : (modeParam === 'cloud' ? 'cloud' : '');
  const queryRoom = (searchParams.get('room') || searchParams.get('join') || '').trim();

  if (queryRoom && (normPath === '/' || normPath === '/index.html')) {
    const cleanCode = queryRoom.toUpperCase();
    return {
      name: 'room',
      tab: 'home',
      libraryTab: null,
      entityId: null,
      roomCode: cleanCode,
      mode,
      canonicalPath: `/room/${encodeURIComponent(cleanCode)}`
    };
  }

  if (normPath === '/' || normPath === '/index.html') {
    return {
      name: 'home',
      tab: 'home',
      libraryTab: null,
      entityId: null,
      roomCode: null,
      mode: '',
      canonicalPath: '/'
    };
  }

  const rawSegments = normPath.slice(1).split('/').filter(Boolean);
  const head = safeDecodeSegment(rawSegments[0]).toLowerCase();

  if (rawSegments.length === 1) {
    if (head === 'mezmurs' || head === 'library') {
      return {
        name: 'mezmurs',
        tab: 'library',
        libraryTab: 'global',
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/mezmurs'
      };
    }
    if (head === 'zemarian' || head === 'zemariyan' || head === 'artists') {
      return {
        name: 'zemarian',
        tab: 'library',
        libraryTab: 'artists',
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/zemarian'
      };
    }
    if (head === 'collections' || head === 'albums') {
      return {
        name: 'collections',
        tab: 'library',
        libraryTab: 'albums',
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/collections'
      };
    }
    if (head === 'playlists') {
      return {
        name: 'playlists',
        tab: 'library',
        libraryTab: 'playlists',
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/playlists'
      };
    }
    if (head === 'offline') {
      return {
        name: 'offline',
        tab: 'library',
        libraryTab: 'offline',
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/offline'
      };
    }
    if (head === 'upload') {
      return {
        name: 'upload',
        tab: 'library',
        libraryTab: 'global',
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/upload'
      };
    }
    if (head === 'lyrics' || head === 'stage') {
      return {
        name: 'lyrics',
        tab: 'lyrics',
        libraryTab: null,
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/lyrics'
      };
    }
    if (head === 'settings') {
      return {
        name: 'settings',
        tab: 'settings',
        libraryTab: null,
        entityId: null,
        roomCode: null,
        mode: '',
        canonicalPath: '/settings'
      };
    }
  }

  if (rawSegments.length === 2) {
    const id = safeDecodeSegment(rawSegments[1]).trim();
    if (id) {
      if (head === 'mezmurs') {
        return {
          name: 'mezmur-detail',
          tab: 'library',
          libraryTab: 'global',
          entityId: id,
          roomCode: null,
          mode: '',
          canonicalPath: `/mezmurs/${encodeURIComponent(id)}`
        };
      }
      if (head === 'zemarian' || head === 'zemariyan' || head === 'artists') {
        return {
          name: 'zemari-detail',
          tab: 'library',
          libraryTab: 'artists',
          entityId: id,
          roomCode: null,
          mode: '',
          canonicalPath: `/zemarian/${encodeURIComponent(id)}`
        };
      }
      if (head === 'collections' || head === 'albums') {
        return {
          name: 'collection-detail',
          tab: 'library',
          libraryTab: 'albums',
          entityId: id,
          roomCode: null,
          mode: '',
          canonicalPath: `/collections/${encodeURIComponent(id)}`
        };
      }
      if (head === 'playlists') {
        const lowId = id.toLowerCase();
        if (lowId === 'liked' || lowId === 'recent') {
          return {
            name: 'playlist-smart',
            tab: 'library',
            libraryTab: 'playlists',
            entityId: lowId,
            roomCode: null,
            mode: '',
            canonicalPath: `/playlists/${lowId}`
          };
        }
        return {
          name: 'playlist-detail',
          tab: 'library',
          libraryTab: 'playlists',
          entityId: id,
          roomCode: null,
          mode: '',
          canonicalPath: `/playlists/${encodeURIComponent(id)}`
        };
      }
      if (head === 'lyrics' || head === 'stage') {
        return {
          name: 'lyrics',
          tab: 'lyrics',
          libraryTab: null,
          entityId: id,
          roomCode: null,
          mode: '',
          canonicalPath: `/lyrics/${encodeURIComponent(id)}`
        };
      }
      if (head === 'room') {
        const cleanCode = id.toUpperCase();
        return {
          name: 'room',
          tab: 'home',
          libraryTab: null,
          entityId: null,
          roomCode: cleanCode,
          mode,
          canonicalPath: `/room/${encodeURIComponent(cleanCode)}`
        };
      }
    }
  }

  return {
    name: 'not-found',
    tab: 'not-found',
    libraryTab: null,
    entityId: null,
    roomCode: null,
    mode: '',
    missingPath: normPath,
    canonicalPath: normPath
  };
}

/**
 * Build a URL path (plus query string when applicable) from a route descriptor.
 */
export function buildPath(route = {}) {
  if (!route || !route.name) return '/';
  switch (route.name) {
    case 'home':
      return '/';
    case 'mezmurs':
      return '/mezmurs';
    case 'mezmur-detail':
      return route.entityId ? `/mezmurs/${encodeURIComponent(route.entityId)}` : '/mezmurs';
    case 'zemarian':
      return '/zemarian';
    case 'zemari-detail':
      return route.entityId ? `/zemarian/${encodeURIComponent(route.entityId)}` : '/zemarian';
    case 'collections':
      return '/collections';
    case 'collection-detail':
      return route.entityId ? `/collections/${encodeURIComponent(route.entityId)}` : '/collections';
    case 'playlists':
      return '/playlists';
    case 'playlist-smart':
      return route.entityId ? `/playlists/${encodeURIComponent(route.entityId)}` : '/playlists';
    case 'playlist-detail':
      return route.entityId ? `/playlists/${encodeURIComponent(route.entityId)}` : '/playlists';
    case 'offline':
      return '/offline';
    case 'upload':
      return '/upload';
    case 'lyrics':
      return route.entityId ? `/lyrics/${encodeURIComponent(route.entityId)}` : '/lyrics';
    case 'settings':
      return '/settings';
    case 'room': {
      const code = String(route.roomCode || '').trim().toUpperCase();
      if (!code) return '/';
      const base = `/room/${encodeURIComponent(code)}`;
      return route.mode ? `${base}?mode=${encodeURIComponent(route.mode)}` : base;
    }
    case 'not-found':
      return normalizePathname(route.canonicalPath || route.missingPath || '/');
    default:
      return '/';
  }
}

/**
 * Resolve a descriptive document.title for a route and optional entity label.
 */
export function getRouteTitle(route = {}, entityLabel = '') {
  const cleanLabel = String(entityLabel || '').trim();
  switch (route?.name) {
    case 'home':
      return `${APP_BASE_TITLE} — Synced Ethiopian Mezmur & Lyrics`;
    case 'mezmurs':
      return `Mezmurs — ${APP_BASE_TITLE}`;
    case 'mezmur-detail':
      return cleanLabel ? `${cleanLabel} — ${APP_BASE_TITLE}` : `Mezmur Details — ${APP_BASE_TITLE}`;
    case 'zemarian':
      return `Zemariyan — ${APP_BASE_TITLE}`;
    case 'zemari-detail':
      return cleanLabel ? `${cleanLabel} — Zemariyan | ELM` : `Zemari — ${APP_BASE_TITLE}`;
    case 'collections':
      return `Collections — ${APP_BASE_TITLE}`;
    case 'collection-detail':
      return cleanLabel ? `${cleanLabel} — Collections | ELM` : `Collection — ${APP_BASE_TITLE}`;
    case 'playlists':
      return `Playlists — ${APP_BASE_TITLE}`;
    case 'playlist-smart':
      return `${route.entityId === 'recent' ? 'Recently Played' : 'Liked Mezmurs'} — ${APP_BASE_TITLE}`;
    case 'playlist-detail':
      return cleanLabel ? `${cleanLabel} — Playlists | ELM` : `Playlist — ${APP_BASE_TITLE}`;
    case 'offline':
      return `Saved Offline — ${APP_BASE_TITLE}`;
    case 'upload':
      return `Upload Mezmur — ${APP_BASE_TITLE}`;
    case 'lyrics':
      return cleanLabel ? `${cleanLabel} — Lyrics | ELM` : `Lyrics Stage — ${APP_BASE_TITLE}`;
    case 'settings':
      return `Settings — ${APP_BASE_TITLE}`;
    case 'room':
      return route.roomCode ? `Room ${route.roomCode} — Listen Together | ELM` : `Listen Together — ${APP_BASE_TITLE}`;
    case 'not-found':
      return `Page Not Found (404) — ${APP_BASE_TITLE}`;
    default:
      return APP_BASE_TITLE;
  }
}
