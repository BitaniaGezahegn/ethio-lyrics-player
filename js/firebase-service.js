/**
 * Firebase Auth & Cloud Firestore Integration Service
 * Configured for Ethio Lyrics Player with Cloudflare R2 integration
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAnalytics,
  logEvent,
  isSupported as isAnalyticsSupported
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js';
import { makeArtistId, makeAlbumId, isSingleAlbumName, isCustomCover, normalizeTags } from './catalog-schema.js';
import {
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  signOut,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  collection,
  getDocs,
  getDoc,
  doc,
  setDoc,
  updateDoc,
  addDoc,
  deleteDoc,
  deleteField,
  query,
  where,
  limit,
  orderBy,
  serverTimestamp,
  onSnapshot,
  arrayUnion,
  arrayRemove,
  runTransaction,
  increment
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export const firebaseConfig = {
  apiKey: "AIzaSyDf0VvlUp1edtOjSJXZfyOeN75eYXrROsk",
  authDomain: "ethio-lyrics-player.firebaseapp.com",
  projectId: "ethio-lyrics-player",
  storageBucket: "ethio-lyrics-player.firebasestorage.app",
  messagingSenderId: "750847163095",
  appId: "1:750847163095:web:98aaa0a74d5a315ef48e92",
  measurementId: "G-06S2GTN3HL"
};

export const ADMIN_EMAIL = 'bitaniagezahegn3@gmail.com';
export const R2_PUBLIC_BASE = 'https://pub-be2150892c704dc9b69b81b3d76f7984.r2.dev';

let app = null;
let auth = null;
let db = null;
let googleProvider = null;
let analytics = null;
let analyticsInitPromise = null;

function isHeadlessRenderMode() {
  try {
    return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('renderMode') === '1';
  } catch {
    return false;
  }
}

function sanitizeAnalyticsParams(params = {}) {
  const clean = {};
  if (!params || typeof params !== 'object') return clean;
  for (const [rawKey, rawVal] of Object.entries(params)) {
    if (rawVal === undefined || rawVal === null) continue;
    const key = String(rawKey).replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
    if (!key) continue;
    if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (trimmed) clean[key] = trimmed.slice(0, 100);
    } else if (typeof rawVal === 'number') {
      if (Number.isFinite(rawVal)) clean[key] = rawVal;
    } else if (typeof rawVal === 'boolean') {
      clean[key] = rawVal ? 1 : 0;
    }
  }
  return clean;
}

try {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  try {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      experimentalAutoDetectLongPolling: true
    });
  } catch (fsCacheErr) {
    try {
      db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
    } catch (fsErr) {
      db = getFirestore(app);
    }
  }
  googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: 'select_account' });
} catch (err) {
  console.warn('Firebase initialization error (possibly offline):', err);
}

let serverTimeOffsetMs = 0;
let lastCalibrationMeta = { offset: 0, rtt: 0, method: 'none', timestamp: 0 };
const _telemetryLastSent = new Map();
let _telemetrySessionCount = 0;

function getUtcDateKey(dateObj = new Date()) {
  const y = dateObj.getUTCFullYear();
  const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function sanitizeRollupKey(raw = '', maxLen = 40) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u1200-\u137f_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLen);
}

export const FirebaseService = {
  get isInitialized() {
    return !!(app && auth && db);
  },

  async initAnalytics() {
    if (analytics) return analytics;
    if (!app || isHeadlessRenderMode()) return null;
    if (!analyticsInitPromise) {
      analyticsInitPromise = (async () => {
        try {
          const supported = await isAnalyticsSupported();
          if (!supported) return null;
          analytics = getAnalytics(app);
          return analytics;
        } catch (err) {
          console.warn('Firebase Analytics init skipped:', err?.message || err);
          return null;
        }
      })();
    }
    return analyticsInitPromise;
  },

  async trackEvent(eventName, params = {}) {
    if (!eventName || !app || isHeadlessRenderMode()) return;
    const cleanName = String(eventName).slice(0, 40);
    const cleanParams = sanitizeAnalyticsParams(params);
    try {
      const instance = analytics || await this.initAnalytics();
      if (instance) {
        logEvent(instance, cleanName, cleanParams);
      }
    } catch (err) {
      // Analytics must never interrupt playback or UI flows
    }
    // Mirror core engagement events to first-party daily Firestore rollups
    this._mirrorAnalyticsEvent(cleanName, cleanParams).catch(() => { });
  },

  async _mirrorAnalyticsEvent(eventName, params = {}) {
    if (!db || isHeadlessRenderMode()) return;
    switch (eventName) {
      case 'play_mezmur':
        await Promise.allSettled([
          this.recordDailyMetric('plays'),
          this.recordTrackPlay({
            trackId: params.track_id,
            title: params.title,
            artist: params.artist,
            hymnCategory: params.hymn_category
          })
        ]);
        break;
      case 'search': {
        const term = sanitizeRollupKey(params.search_term || params.query || '', 36);
        const zeroRes = Number(params.results_count) === 0;
        await this.recordDailyMetric('searches', {
          extraCounter: zeroRes ? 'zeroResultSearches' : '',
          searchTerm: term
        });
        break;
      }
      case 'submit_mezmur':
        await this.recordDailyMetric('submissions');
        break;
      case 'theme_change':
        await this.recordDailyMetric('', { theme: sanitizeRollupKey(params.theme, 32) });
        break;
      case 'create_listen_room':
        await this.recordDailyMetric('roomsCreated');
        break;
      case 'join_listen_room':
        await this.recordDailyMetric('roomJoins');
        break;
      case 'room_reaction':
        await this.recordDailyMetric('reactions');
        break;
      case 'login':
        await this.recordDailyMetric('logins');
        break;
      case 'page_view':
        await this.recordDailyMetric('pageViews');
        break;
      default:
        break;
    }
  },

  async recordDailyMetric(counterField = '', { extraCounter = '', theme = '', searchTerm = '' } = {}) {
    if (!db || isHeadlessRenderMode()) return;
    const allowedCounters = new Set([
      'plays', 'searches', 'zeroResultSearches', 'submissions',
      'roomsCreated', 'roomJoins', 'reactions', 'pageViews', 'logins'
    ]);
    const dateKey = getUtcDateKey();
    const payload = {
      date: dateKey,
      updatedAt: serverTimestamp()
    };
    let hasUpdate = false;
    if (counterField && allowedCounters.has(counterField)) {
      payload[counterField] = increment(1);
      hasUpdate = true;
    }
    if (extraCounter && allowedCounters.has(extraCounter)) {
      payload[extraCounter] = increment(1);
      hasUpdate = true;
    }
    if (theme) {
      payload.themes = { [theme]: increment(1) };
      hasUpdate = true;
    }
    if (searchTerm) {
      payload.searchTerms = { [searchTerm]: increment(1) };
      hasUpdate = true;
    }
    if (!hasUpdate) return;
    try {
      await setDoc(doc(db, 'analytics_daily', dateKey), payload, { merge: true });
    } catch { }
  },

  async recordTrackPlay({ trackId, title = '', artist = '', hymnCategory = '' } = {}) {
    if (!db || !trackId || isHeadlessRenderMode()) return;
    const safeId = String(trackId).trim().replace(/[\/\\.#$[\]]/g, '_').slice(0, 180);
    if (!safeId) return;
    try {
      await setDoc(doc(db, 'analytics_tracks', safeId), {
        trackId: safeId,
        title: String(title || 'Untitled').slice(0, 200),
        artist: String(artist || 'Unknown Zemari').slice(0, 200),
        hymnCategory: String(hymnCategory || '').slice(0, 100),
        plays: increment(1),
        lastPlayedAt: serverTimestamp()
      }, { merge: true });
    } catch { }
  },

  async reportTelemetryError({ kind = 'js_error', message = '', stack = '', source = '', trackId = null, path = '' } = {}) {
    if (!db || isHeadlessRenderMode()) return;
    const cleanMsg = String(message || '').trim().slice(0, 1000);
    if (!cleanMsg) return;
    const allowedKinds = new Set(['js_error', 'promise_rejection', 'audio_error', 'api_error', 'sync_error']);
    const safeKind = allowedKinds.has(kind) ? kind : 'js_error';

    const dedupeKey = `${safeKind}:${cleanMsg.slice(0, 120)}`;
    const now = Date.now();
    const lastMs = _telemetryLastSent.get(dedupeKey) || 0;
    if (now - lastMs < 10000 || _telemetrySessionCount >= 15) return;
    _telemetryLastSent.set(dedupeKey, now);
    _telemetrySessionCount++;

    const user = this.getCurrentUser();
    const currentPath = path || (typeof window !== 'undefined' ? (window.location?.pathname || '/') : '/');
    const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '').slice(0, 500) : '';

    try {
      await addDoc(collection(db, 'telemetry_logs'), {
        kind: safeKind,
        message: cleanMsg,
        stack: String(stack || '').slice(0, 4000),
        source: String(source || '').slice(0, 500),
        trackId: trackId ? String(trackId).slice(0, 200) : null,
        path: String(currentPath).slice(0, 300),
        userAgent: ua,
        uid: user?.uid ? String(user.uid).slice(0, 128) : null,
        resolved: false,
        createdAt: serverTimestamp()
      });
    } catch { }
  },

  getCurrentUser() {
    return auth ? auth.currentUser : null;
  },

  isAdmin(user = null) {
    const u = user || this.getCurrentUser();
    if (!u || !u.email) return false;
    return u.email.trim().toLowerCase() === ADMIN_EMAIL.toLowerCase();
  },

  onAuthChanged(callback) {
    if (!auth) {
      callback(null, false);
      return () => { };
    }
    return onAuthStateChanged(auth, (user) => {
      const admin = this.isAdmin(user);
      callback(user, admin);
    });
  },

  async checkRedirectResult() {
    if (!auth) return null;
    try {
      const result = await getRedirectResult(auth);
      return result ? result.user : null;
    } catch (err) {
      console.warn('Firebase redirect result check error:', err);
      return null;
    }
  },

  async loginWithGoogle() {
    if (!auth) throw new Error('Firebase Auth not available (check internet connection).');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      return result.user;
    } catch (popupErr) {
      console.warn('Popup login failed:', popupErr?.code || popupErr?.message);
      const redirectFallbackCodes = [
        'auth/popup-blocked',
        'auth/cancelled-popup-request',
        'auth/internal-error',
        'auth/operation-not-supported-in-this-environment'
      ];
      if (redirectFallbackCodes.includes(popupErr?.code)) {
        try {
          console.info('Attempting redirect Google Sign-In fallback...');
          await signInWithRedirect(auth, googleProvider);
          return null;
        } catch (redirectErr) {
          if (redirectErr?.code === 'auth/internal-error' || redirectErr?.code === 'auth/network-request-failed') {
            throw new Error('Google Sign-In scripts (apis.google.com) are blocked by Firefox Tracking Protection, resistFingerprinting, an ad-blocker, or network firewall. Turn off tracking protection for this site (shield icon in address bar) and retry.');
          }
          throw redirectErr;
        }
      }
      throw popupErr;
    }
  },

  async logout() {
    if (!auth) return;
    await signOut(auth);
  },

  // -------------------------------------------------------------
  // Cloudflare R2 Direct Media Upload (via Pages Function /api/upload)
  // -------------------------------------------------------------
  _getUploadApiUrl(query = '') {
    try {
      const host = typeof window !== 'undefined' ? (window.location?.hostname || '').toLowerCase() : '';
      if (host.endsWith('.web.app') || host.endsWith('.firebaseapp.com')) {
        return `https://ethio-lyrics-player.pages.dev/api/upload${query}`;
      }
    } catch {}
    return `/api/upload${query}`;
  },

  async uploadMediaToR2(fileOrBlob, { kind = 'audio', fileName = 'media.bin', scope = '', onProgress = null } = {}) {
    if (!fileOrBlob) throw new Error('No file provided for upload.');
    const user = this.getCurrentUser();
    if (!user) {
      throw new Error('Please sign in with Google first to upload media to Cloudflare R2.');
    }

    const idToken = await user.getIdToken();
    const resolvedName = fileName || fileOrBlob.name || (kind === 'cover' ? 'cover.jpg' : 'track.mp3');
    const mimeType = fileOrBlob.type || (kind === 'cover' ? 'image/jpeg' : 'audio/mpeg');

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', this._getUploadApiUrl(), true);
      xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
      xhr.setRequestHeader('Content-Type', mimeType);
      xhr.setRequestHeader('X-Upload-Kind', kind);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(resolvedName));
      if (scope) {
        xhr.setRequestHeader('X-Upload-Scope', scope);
      }

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && typeof onProgress === 'function') {
          onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
        }
      };

      xhr.onload = () => {
        let parsed = null;
        try { parsed = JSON.parse(xhr.responseText || '{}'); } catch (e) { }
        if (xhr.status >= 200 && xhr.status < 300 && parsed && parsed.url) {
          if (typeof onProgress === 'function') onProgress(100);
          resolve(parsed.url);
        } else {
          const msg = (parsed && parsed.error) ? parsed.error : `R2 upload failed (HTTP ${xhr.status})`;
          reject(new Error(msg));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading to Cloudflare R2.'));
      xhr.send(fileOrBlob);
    });
  },

  isR2Url(val) {
    return typeof val === 'string' && (
      val.includes('r2.dev') ||
      val.includes('.r2.') ||
      val.startsWith('tracks/') ||
      val.startsWith('covers/') ||
      val.startsWith('pending/') ||
      val.startsWith('renders/') ||
      val.startsWith('render-jobs/') ||
      val.startsWith('render-bg/')
    );
  },

  async promotePendingMediaToR2(urlsOrKeys) {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be signed in as Admin to promote media in R2.');
    const items = (Array.isArray(urlsOrKeys) ? urlsOrKeys : [urlsOrKeys]).filter((u) => this.isR2Url(u) && u.includes('pending/'));
    if (items.length === 0) return {};

    const idToken = await user.getIdToken();
    const res = await fetch(this._getUploadApiUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`
      },
      body: JSON.stringify({ action: 'promote', urls: items })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `R2 promote failed (${res.status})`);
    }
    const data = await res.json();
    return data.promoted || {};
  },

  async listR2Media() {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be signed in as Admin to inspect R2 storage.');
    const idToken = await user.getIdToken();
    const res = await fetch(this._getUploadApiUrl('?action=list'), {
      headers: {
        'Authorization': `Bearer ${idToken}`
      }
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `R2 audit failed (${res.status})`);
    }
    return await res.json();
  },

  async deleteMediaFromR2(urlsOrKeys, { rawKeys = false } = {}) {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be signed in to delete media from R2.');
    const idToken = await user.getIdToken();
    const items = (Array.isArray(urlsOrKeys) ? urlsOrKeys : [urlsOrKeys]).filter(Boolean);
    const r2Items = rawKeys ? items : items.filter((u) => this.isR2Url(u));
    if (r2Items.length === 0) return { ok: true, deleted: [], failed: [] };

    const res = await fetch(this._getUploadApiUrl(), {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`
      },
      body: JSON.stringify(rawKeys ? { keys: r2Items } : { urls: r2Items })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `R2 delete failed (${res.status})`);
    }
    return await res.json();
  },

  // -------------------------------------------------------------
  // Normalized Artists & Albums Collections
  // -------------------------------------------------------------
  async getArtists() {
    if (!db) return [];
    try {
      const snapshot = await getDocs(collection(db, 'artists'));
      const list = [];
      snapshot.forEach(docSnap => list.push({ id: docSnap.id, ...docSnap.data() }));
      return list;
    } catch (e) {
      if (e?.code !== 'permission-denied') {
        console.warn('Could not fetch artists collection:', e);
      }
      return [];
    }
  },

  async saveArtist(artistData, { preserveExistingCover = true } = {}) {
    if (!db || !artistData) return null;
    const name = (artistData.name || 'Unknown Zemari').trim();
    const nameEn = (artistData.nameEn || name).trim();
    const id = artistData.id || makeArtistId(name, nameEn);
    try {
      const ref = doc(db, 'artists', id);
      let existingData = null;
      if (preserveExistingCover) {
        try {
          const snap = await getDoc(ref);
          if (snap.exists()) existingData = snap.data() || {};
        } catch (readErr) {
          console.warn('Could not read existing artist doc before saveArtist:', readErr?.message || readErr);
        }
      }

      const incomingCover = isCustomCover(artistData.cover) ? artistData.cover : 'brand/elm-default-cover.svg';
      const resolvedCover = existingData
        ? (isCustomCover(existingData.cover) ? existingData.cover : (existingData.cover || incomingCover))
        : incomingCover;

      const payload = {
        name,
        nameEn,
        cover: resolvedCover,
        updatedAt: serverTimestamp()
      };
      if (typeof artistData.bio === 'string' && (!existingData || !existingData.bio)) {
        payload.bio = artistData.bio.trim();
      }
      if (Array.isArray(artistData.genres)) {
        const cleanGenres = artistData.genres.filter(Boolean);
        if (!existingData || !Array.isArray(existingData.genres) || existingData.genres.length === 0) {
          payload.genres = cleanGenres;
        }
      }
      if (artistData.prefixes !== undefined) {
        payload.prefixes = normalizeTags(artistData.prefixes).slice(0, 10);
      }
      await setDoc(ref, payload, { merge: true });
      return { id, ...payload };
    } catch (e) {
      console.warn('saveArtist skipped (offline or rules):', e?.message || e);
      return null;
    }
  },

  async updateArtistCatalog(oldArtist = {}, updates = {}) {
    if (!db) throw new Error('Firestore not initialized');
    const oldId = oldArtist.id || makeArtistId(oldArtist.name || '', oldArtist.nameEn || '');
    const oldName = (oldArtist.name || '').trim();
    const oldCover = oldArtist.cover || 'brand/elm-default-cover.svg';

    const newName = (updates.name || oldName || 'Unknown Zemari').trim();
    const newNameEn = (updates.nameEn || newName).trim();
    const newBio = typeof updates.bio === 'string' ? updates.bio.trim() : (oldArtist.bio || '');
    const newCover = (updates.cover || oldCover || 'brand/elm-default-cover.svg').trim();
    const newGenres = Array.isArray(updates.genres) ? updates.genres.filter(Boolean) : (oldArtist.genres || []);
    const newPrefixes = updates.prefixes !== undefined
      ? normalizeTags(updates.prefixes).slice(0, 10)
      : normalizeTags(oldArtist.prefixes || []).slice(0, 10);
    const newId = makeArtistId(newName, newNameEn);

    try {
      await setDoc(doc(db, 'artists', newId), {
        name: newName,
        nameEn: newNameEn,
        bio: newBio,
        cover: newCover,
        genres: newGenres,
        prefixes: newPrefixes,
        updatedAt: serverTimestamp()
      }, { merge: true });

      if (oldId && oldId !== newId) {
        await deleteDoc(doc(db, 'artists', oldId)).catch(() => {});
      }
    } catch (e) {
      console.warn('artists catalog write skipped (offline or rules):', e?.message || e);
    }

    // Best-effort update of normalized albums collection belonging to this artist
    const albumIdMap = new Map();
    try {
      const albSnap = await getDocs(collection(db, 'albums'));
      const albumJobs = [];
      albSnap.forEach((docSnap) => {
        const alb = docSnap.data() || {};
        const matchesArtist = alb.artistId === oldId || (oldName && (alb.artistName || '').trim() === oldName);
        if (!matchesArtist) return;
        const targetAlbumId = makeAlbumId(newId, alb.title || 'Single');
        albumIdMap.set(docSnap.id, targetAlbumId);
        albumJobs.push(async () => {
          await setDoc(doc(db, 'albums', targetAlbumId), {
            ...alb,
            artistId: newId,
            artistName: newName,
            updatedAt: serverTimestamp()
          }, { merge: true });
          if (targetAlbumId !== docSnap.id) {
            await deleteDoc(doc(db, 'albums', docSnap.id)).catch(() => {});
          }
        });
      });
      for (const job of albumJobs) await job();
    } catch (e) {
      console.warn('albums catalog sync skipped (offline or rules):', e?.message || e);
    }

    // Update authoritative matching public_tracks documents (persists Zemari bio & photo even if artists collection is read-only)
    const tracksSnap = await getDocs(collection(db, 'public_tracks'));
    const trackJobs = [];
    tracksSnap.forEach((docSnap) => {
      const tr = docSnap.data() || {};
      const derivedId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
      if (derivedId !== oldId && (!oldName || (tr.artist || '').trim() !== oldName)) return;
      const patch = {
        artist: newName,
        artistEn: newNameEn,
        artistId: newId,
        artistBio: newBio,
        artistCover: newCover,
        artistPrefixes: newPrefixes,
        albumId: tr.albumId && albumIdMap.has(tr.albumId)
          ? albumIdMap.get(tr.albumId)
          : makeAlbumId(newId, tr.album || 'Single'),
        updatedAt: serverTimestamp()
      };
      trackJobs.push(setDoc(doc(db, 'public_tracks', docSnap.id), patch, { merge: true }));
    });
    await Promise.all(trackJobs);
    return { id: newId, name: newName, nameEn: newNameEn, bio: newBio, cover: newCover, genres: newGenres, prefixes: newPrefixes };
  },

  async getAlbums() {
    if (!db) return [];
    try {
      const snapshot = await getDocs(collection(db, 'albums'));
      const list = [];
      snapshot.forEach(docSnap => list.push({ id: docSnap.id, ...docSnap.data() }));
      return list;
    } catch (e) {
      if (e?.code !== 'permission-denied') {
        console.warn('Could not fetch albums collection:', e);
      }
      return [];
    }
  },

  async saveAlbum(albumData) {
    if (!db || !albumData) return null;
    const title = (albumData.title || 'Single').trim();
    if (isSingleAlbumName(title)) return null;
    const artistName = (albumData.artistName || albumData.artist || 'Unknown Zemari').trim();
    const artistId = albumData.artistId || makeArtistId(artistName, albumData.artistEn);
    const id = albumData.id || makeAlbumId(artistId, title);
    try {
      const payload = {
        title,
        artistId,
        artistName,
        year: albumData.year ? String(albumData.year).trim() : '',
        genre: albumData.genre || '',
        cover: isCustomCover(albumData.cover) ? albumData.cover : 'brand/elm-default-cover.svg',
        isSingle: false,
        updatedAt: serverTimestamp()
      };
      await setDoc(doc(db, 'albums', id), payload, { merge: true });
      return { id, ...payload };
    } catch (e) {
      console.warn('saveAlbum skipped (offline or rules):', e?.message || e);
      return null;
    }
  },

  async updateAlbumCatalog(oldAlbum = {}, updates = {}) {
    if (!db) throw new Error('Firestore not initialized');
    const oldArtistId = oldAlbum.artistId || makeArtistId(oldAlbum.artistName || '', '');
    const oldTitle = (oldAlbum.title || 'Single').trim();
    const oldId = oldAlbum.id || makeAlbumId(oldArtistId, oldTitle);
    const oldCover = oldAlbum.cover || 'brand/elm-default-cover.svg';

    const newTitle = (updates.title || oldTitle || 'Single').trim();
    const newArtistName = (updates.artistName || oldAlbum.artistName || 'Unknown Zemari').trim();
    const newArtistEn = (updates.artistEn || updates.artistName || newArtistName).trim();
    const newArtistId = updates.artistId || makeArtistId(newArtistName, newArtistEn);
    const newYear = updates.year !== undefined ? String(updates.year).trim() : (oldAlbum.year || '');
    const newGenre = updates.genre !== undefined ? String(updates.genre).trim() : (oldAlbum.genre || '');
    const newCover = (updates.cover || oldCover || 'brand/elm-default-cover.svg').trim();
    const newIsSingle = isSingleAlbumName(newTitle);
    const newId = makeAlbumId(newArtistId, newTitle);

    try {
      if (!newIsSingle) {
        await setDoc(doc(db, 'albums', newId), {
          title: newTitle,
          artistId: newArtistId,
          artistName: newArtistName,
          year: newYear,
          cover: newCover,
          genre: newGenre,
          isSingle: false,
          updatedAt: serverTimestamp()
        }, { merge: true });
      }

      if (oldId && oldId !== newId) {
        await deleteDoc(doc(db, 'albums', oldId)).catch(() => {});
      }
    } catch (e) {
      console.warn('albums catalog write skipped (offline or rules):', e?.message || e);
    }

    // Ensure target artist record exists without overwriting the Zemari's own artwork
    if (newArtistId && newArtistName) {
      await this.saveArtist({
        id: newArtistId,
        name: newArtistName,
        nameEn: newArtistEn,
        cover: 'brand/elm-default-cover.svg',
        genres: newGenre ? [newGenre] : []
      }, { preserveExistingCover: true });
    }

    const tracksSnap = await getDocs(collection(db, 'public_tracks'));
    const jobs = [];
    tracksSnap.forEach((docSnap) => {
      const tr = docSnap.data() || {};
      const trArtistId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
      const trAlbumId = tr.albumId || makeAlbumId(trArtistId, tr.album || 'Single');
      if (trAlbumId !== oldId) return;

      const patch = {
        album: newTitle,
        albumId: newId,
        artist: newArtistName,
        artistEn: newArtistEn,
        artistId: newArtistId,
        updatedAt: serverTimestamp()
      };
      if (newYear) patch.year = newYear;
      if (newGenre) {
        patch.genre = newGenre;
        patch.hymnCategory = newGenre;
      }
      if (!newIsSingle && newCover) {
        patch.albumCover = newCover;
      }
      jobs.push(setDoc(doc(db, 'public_tracks', docSnap.id), patch, { merge: true }));
    });
    await Promise.all(jobs);
    return {
      id: newId,
      title: newTitle,
      artistId: newArtistId,
      artistName: newArtistName,
      year: newYear,
      genre: newGenre,
      cover: newCover,
      isSingle: newIsSingle
    };
  },

  // -------------------------------------------------------------
  // Public Tracks (Global Catalog)
  // -------------------------------------------------------------
  async getPublicTracks() {
    if (!db) return [];
    try {
      const colRef = collection(db, 'public_tracks');
      const snapshot = await getDocs(colRef);
      const tracks = [];
      snapshot.forEach(docSnap => {
        tracks.push({
          id: docSnap.id,
          ...docSnap.data()
        });
      });
      tracks.sort((a, b) => {
        const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : (Number(a.createdAt) || 0);
        const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : (Number(b.createdAt) || 0);
        return tb - ta;
      });
      return tracks;
    } catch (err) {
      console.error('Failed to fetch public tracks from Firestore:', err);
      return [];
    }
  },

  async publishTrack(trackData) {
    if (!db) throw new Error('Firestore not initialized');
    const trackId = trackData.id || `pub_${Date.now()}`;
    const docRef = doc(db, 'public_tracks', trackId);

    const artist = trackData.artist || 'Unknown Zemari';
    const artistEn = trackData.artistEn || artist;
    const album = trackData.album || 'Single';
    const artistId = trackData.artistId || makeArtistId(artist, artistEn);
    const albumId = trackData.albumId || makeAlbumId(artistId, album);
    const hymnCategory = trackData.hymnCategory || trackData.genre || '';

    const clampStr = (val, maxLen) => String(val ?? '').trim().slice(0, maxLen);
    const rawDur = Number(trackData.duration);
    const safeDuration = Number.isFinite(rawDur) && rawDur >= 0 && rawDur <= 86400 ? Math.round(rawDur) : 180;

    const payload = {
      title: clampStr(trackData.title, 200) || 'Untitled',
      titleEn: clampStr(trackData.titleEn || trackData.title, 200) || 'Untitled',
      artist: clampStr(artist, 200) || 'Unknown Zemari',
      artistEn: clampStr(artistEn, 200) || 'Unknown Zemari',
      artistId: clampStr(artistId, 200),
      album: clampStr(album, 200) || 'Single',
      albumId: clampStr(albumId, 200),
      genre: clampStr(trackData.genre || hymnCategory, 100),
      hymnCategory: clampStr(hymnCategory, 100),
      liturgicalSeason: clampStr(trackData.liturgicalSeason, 100),
      feastOrDedication: clampStr(trackData.feastOrDedication, 200),
      zemaMode: clampStr(trackData.zemaMode, 100),
      vocalStyle: clampStr(trackData.vocalStyle, 100),
      language: clampStr(trackData.language, 100),
      devotionalMood: clampStr(trackData.devotionalMood, 100),
      era: clampStr(trackData.era, 100),
      composer: clampStr(trackData.composer, 200),
      scriptureReference: clampStr(trackData.scriptureReference, 300),
      churchDebir: clampStr(trackData.churchDebir, 200),
      externalUrl: clampStr(trackData.externalUrl, 1000),
      tags: Array.isArray(trackData.tags) ? trackData.tags.map((t) => clampStr(t, 60)).filter(Boolean).slice(0, 30) : [],
      trackNumber: Number.isFinite(Number(trackData.trackNumber)) && Number(trackData.trackNumber) > 0 ? Number(trackData.trackNumber) : null,
      year: clampStr(trackData.year || new Date().getFullYear().toString(), 20),
      cover: this._sanitizeCloudUrlForFirestore(trackData.cover, 'brand/elm-default-cover.svg'),
      discCenter: this._sanitizeCloudUrlForFirestore(trackData.discCenter || trackData.cover, 'brand/elm-default-cover.svg'),
      duration: safeDuration,
      lrc: String(trackData.lrc || '').slice(0, 60000),
      lrcEn: String(trackData.lrcEn || '').slice(0, 60000),
      audioUrl: this._sanitizeCloudUrlForFirestore(trackData.audioUrl, ''),
      localSourceTrackId: trackData.localSourceTrackId ? clampStr(trackData.localSourceTrackId, 200) : null,
      publishedBy: clampStr(trackData.publishedBy || ADMIN_EMAIL, 200),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    await setDoc(docRef, payload, { merge: true });
    // Best-effort normalized entity sync
    this.saveArtist({ id: artistId, name: artist, nameEn: artistEn, cover: payload.cover, genres: payload.genre ? [payload.genre] : [] });
    if (!isSingleAlbumName(album)) {
      this.saveAlbum({ id: albumId, title: album, artistId, artistName: artist, year: payload.year, cover: payload.cover, genre: payload.genre });
    }
    return { id: trackId, ...payload };
  },

  async updatePublicTrackMetadata(trackId, fields = {}) {
    if (!db) throw new Error('Firestore not initialized');
    if (!trackId) throw new Error('Target track ID is required');
    const docRef = doc(db, 'public_tracks', trackId);
    const artist = fields.artist || 'Unknown Zemari';
    const artistEn = fields.artistEn || artist;
    const hymnCategory = fields.hymnCategory || fields.genre || '';
    const artistId = fields.artistId || makeArtistId(artist, artistEn);
    const album = fields.album || 'Single';
    const albumId = fields.albumId || makeAlbumId(artistId, album);

    const updateData = {
      title: fields.title,
      titleEn: fields.titleEn || fields.title,
      artist,
      artistEn,
      artistId,
      album,
      albumId,
      genre: fields.genre || hymnCategory || '',
      hymnCategory,
      liturgicalSeason: fields.liturgicalSeason || '',
      feastOrDedication: fields.feastOrDedication || '',
      zemaMode: fields.zemaMode || '',
      vocalStyle: fields.vocalStyle || '',
      language: fields.language || '',
      devotionalMood: fields.devotionalMood || '',
      era: fields.era || '',
      composer: fields.composer || '',
      scriptureReference: fields.scriptureReference || '',
      churchDebir: fields.churchDebir || '',
      externalUrl: fields.externalUrl || '',
      tags: Array.isArray(fields.tags) ? fields.tags : [],
      trackNumber: fields.trackNumber ? Number(fields.trackNumber) : null,
      year: fields.year || '2024',
      lrc: fields.lrc || '',
      lrcEn: fields.lrcEn || '',
      updatedAt: serverTimestamp()
    };

    if (fields.resetCover || fields.cover === 'brand/elm-default-cover.svg') {
      updateData.cover = 'brand/elm-default-cover.svg';
      updateData.discCenter = 'brand/elm-default-cover.svg';
    } else {
      const resolvedCover = fields.cover
        ? this._sanitizeCloudUrlForFirestore(fields.cover, 'brand/elm-default-cover.svg')
        : '';
      if (resolvedCover) {
        updateData.cover = resolvedCover;
        updateData.discCenter = this._sanitizeCloudUrlForFirestore(fields.discCenter || resolvedCover, resolvedCover);
      }
    }
    if (fields.audioUrl) {
      updateData.audioUrl = fields.audioUrl;
    }

    await setDoc(docRef, updateData, { merge: true });
    return { id: trackId, ...updateData };
  },

  _collectR2Candidates(record, targetSet) {
    if (!record || typeof record !== 'object') return;
    for (const key of ['audioUrl', 'cover', 'discCenter', 'artistCover', 'albumCover']) {
      const val = record[key];
      if (this.isR2Url(val) && !String(val).includes('weleta_cover')) {
        targetSet.add(val);
      }
    }
  },

  async _deleteUnreferencedR2Media(
    candidates,
    { excludeTrackIds = new Set(), excludeArtistIds = new Set(), excludeAlbumIds = new Set(), snaps = null } = {}
  ) {
    const uniqueCandidates = Array.from(candidates || []).filter(
      (u) => this.isR2Url(u) && !String(u).includes('weleta_cover')
    );
    if (uniqueCandidates.length === 0) return [];

    try {
      const [tracksSnap, artistsSnap, albumsSnap] = snaps || await Promise.all([
        getDocs(collection(db, 'public_tracks')),
        getDocs(collection(db, 'artists')),
        getDocs(collection(db, 'albums'))
      ]);
      const stillReferenced = new Set();
      tracksSnap.forEach((d) => {
        if (excludeTrackIds.has(d.id)) return;
        const tr = d.data() || {};
        if (tr.audioUrl) stillReferenced.add(tr.audioUrl);
        if (tr.cover) stillReferenced.add(tr.cover);
        if (tr.discCenter) stillReferenced.add(tr.discCenter);
        if (tr.artistCover) stillReferenced.add(tr.artistCover);
      });
      artistsSnap.forEach((d) => {
        if (excludeArtistIds.has(d.id)) return;
        const a = d.data() || {};
        if (a.cover) stillReferenced.add(a.cover);
      });
      albumsSnap.forEach((d) => {
        if (excludeAlbumIds.has(d.id)) return;
        const al = d.data() || {};
        if (al.cover) stillReferenced.add(al.cover);
      });
      const toDelete = uniqueCandidates.filter((u) => !stillReferenced.has(u));
      if (toDelete.length > 0) {
        await this.deleteMediaFromR2(toDelete);
        console.info('Deleted unreferenced R2 assets:', toDelete);
      }
      return toDelete;
    } catch (r2Err) {
      console.warn('R2 media deletion warning (will continue Firestore deletion):', r2Err);
      return [];
    }
  },

  async deleteArtistCatalog(artistOrId) {
    if (!db) throw new Error('Firestore not initialized');
    const isObj = typeof artistOrId === 'object' && artistOrId !== null;
    const targetId = typeof artistOrId === 'string'
      ? artistOrId
      : (artistOrId?.id || makeArtistId(artistOrId?.name || '', artistOrId?.nameEn || ''));
    const targetName = isObj ? (artistOrId.name || '').trim() : '';
    const targetNameEn = isObj ? (artistOrId.nameEn || '').trim() : '';

    const [tracksSnap, artistsSnap, albumsSnap] = await Promise.all([
      getDocs(collection(db, 'public_tracks')),
      getDocs(collection(db, 'artists')),
      getDocs(collection(db, 'albums'))
    ]);

    const artistDocIds = new Set();
    const albumDocIds = new Set();
    const trackDocIds = new Set();
    const r2Candidates = new Set();
    if (isObj) this._collectR2Candidates(artistOrId, r2Candidates);

    artistsSnap.forEach((d) => {
      const a = d.data() || {};
      const nameMatch = targetName && (a.name || '').trim() === targetName;
      const enMatch = targetNameEn && (a.nameEn || '').trim() === targetNameEn;
      if (d.id === targetId || nameMatch || enMatch) {
        artistDocIds.add(d.id);
        this._collectR2Candidates(a, r2Candidates);
      }
    });
    if (targetId) artistDocIds.add(targetId);

    albumsSnap.forEach((d) => {
      const alb = d.data() || {};
      const matchesArtist = (alb.artistId && artistDocIds.has(alb.artistId)) ||
        (targetName && (alb.artistName || '').trim() === targetName);
      if (matchesArtist) {
        albumDocIds.add(d.id);
        this._collectR2Candidates(alb, r2Candidates);
      }
    });

    tracksSnap.forEach((d) => {
      const tr = d.data() || {};
      const derivedId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
      const matchesTrack = artistDocIds.has(derivedId) ||
        (tr.artistId && artistDocIds.has(tr.artistId)) ||
        (targetName && (tr.artist || '').trim() === targetName);
      if (matchesTrack) {
        trackDocIds.add(d.id);
        this._collectR2Candidates(tr, r2Candidates);
      }
    });

    await this._deleteUnreferencedR2Media(r2Candidates, {
      excludeTrackIds: trackDocIds,
      excludeArtistIds: artistDocIds,
      excludeAlbumIds: albumDocIds,
      snaps: [tracksSnap, artistsSnap, albumsSnap]
    });

    const deleteJobs = [];
    trackDocIds.forEach((id) => deleteJobs.push(deleteDoc(doc(db, 'public_tracks', id))));
    albumDocIds.forEach((id) => deleteJobs.push(deleteDoc(doc(db, 'albums', id))));
    artistDocIds.forEach((id) => deleteJobs.push(deleteDoc(doc(db, 'artists', id))));
    await Promise.all(deleteJobs);

    return {
      deletedTracks: trackDocIds.size,
      deletedAlbums: albumDocIds.size,
      deletedArtists: artistDocIds.size
    };
  },

  async deleteAlbumCatalog(albumOrId) {
    if (!db) throw new Error('Firestore not initialized');
    const isObj = typeof albumOrId === 'object' && albumOrId !== null;
    const targetArtistId = isObj ? (albumOrId.artistId || makeArtistId(albumOrId.artistName || '', '')) : '';
    const targetTitle = isObj ? (albumOrId.title || 'Single').trim() : '';
    const targetAlbumId = typeof albumOrId === 'string'
      ? albumOrId
      : (albumOrId?.id || makeAlbumId(targetArtistId, targetTitle));

    const [tracksSnap, artistsSnap, albumsSnap] = await Promise.all([
      getDocs(collection(db, 'public_tracks')),
      getDocs(collection(db, 'artists')),
      getDocs(collection(db, 'albums'))
    ]);

    const albumDocIds = new Set();
    const trackDocIds = new Set();
    const orphanArtistIds = new Set();
    const r2Candidates = new Set();
    if (isObj) this._collectR2Candidates(albumOrId, r2Candidates);

    let resolvedArtistId = targetArtistId;
    albumsSnap.forEach((d) => {
      if (d.id === targetAlbumId) {
        const alb = d.data() || {};
        albumDocIds.add(d.id);
        if (!resolvedArtistId && alb.artistId) resolvedArtistId = alb.artistId;
        this._collectR2Candidates(alb, r2Candidates);
      }
    });
    if (targetAlbumId && !(isObj && albumOrId.isSingle)) {
      albumDocIds.add(targetAlbumId);
    }

    tracksSnap.forEach((d) => {
      const tr = d.data() || {};
      const trArtistId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
      const trAlbumId = tr.albumId || makeAlbumId(trArtistId, tr.album || 'Single');
      if (trAlbumId === targetAlbumId) {
        trackDocIds.add(d.id);
        if (!resolvedArtistId && trArtistId) resolvedArtistId = trArtistId;
        this._collectR2Candidates(tr, r2Candidates);
      }
    });

    // Clean up parent artist doc only if no remaining cloud tracks belong to it
    if (resolvedArtistId) {
      let hasRemainingArtistTrack = false;
      tracksSnap.forEach((d) => {
        if (trackDocIds.has(d.id)) return;
        const tr = d.data() || {};
        const trArtistId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
        if (trArtistId === resolvedArtistId) hasRemainingArtistTrack = true;
      });
      if (!hasRemainingArtistTrack) {
        artistsSnap.forEach((d) => {
          if (d.id === resolvedArtistId) {
            orphanArtistIds.add(d.id);
            this._collectR2Candidates(d.data() || {}, r2Candidates);
          }
        });
      }
    }

    await this._deleteUnreferencedR2Media(r2Candidates, {
      excludeTrackIds: trackDocIds,
      excludeArtistIds: orphanArtistIds,
      excludeAlbumIds: albumDocIds,
      snaps: [tracksSnap, artistsSnap, albumsSnap]
    });

    const deleteJobs = [];
    trackDocIds.forEach((id) => deleteJobs.push(deleteDoc(doc(db, 'public_tracks', id))));
    albumDocIds.forEach((id) => deleteJobs.push(deleteDoc(doc(db, 'albums', id))));
    orphanArtistIds.forEach((id) => deleteJobs.push(deleteDoc(doc(db, 'artists', id))));
    await Promise.all(deleteJobs);

    return {
      deletedTracks: trackDocIds.size,
      deletedAlbums: albumDocIds.size,
      deletedArtists: orphanArtistIds.size
    };
  },

  async deletePublicTrack(trackOrId) {
    if (!db) throw new Error('Firestore not initialized');
    const trackId = typeof trackOrId === 'string' ? trackOrId : trackOrId?.id;
    let trackObj = typeof trackOrId === 'object' && trackOrId !== null ? trackOrId : null;

    if (!trackObj && trackId) {
      try {
        const snap = await getDoc(doc(db, 'public_tracks', trackId));
        if (snap.exists()) {
          trackObj = snap.data();
        }
      } catch (e) {
        console.warn('Could not fetch public track before deletion:', e);
      }
    }

    // Delete associated R2 audio and custom cover only if no other catalog item references them
    if (trackObj) {
      const candidates = new Set();
      if (this.isR2Url(trackObj.audioUrl)) candidates.add(trackObj.audioUrl);
      if (this.isR2Url(trackObj.cover) && !String(trackObj.cover).includes('weleta_cover')) {
        candidates.add(trackObj.cover);
      }
      await this._deleteUnreferencedR2Media(candidates, {
        excludeTrackIds: trackId ? new Set([trackId]) : new Set()
      });
    }

    if (trackId) {
      const docRef = doc(db, 'public_tracks', trackId);
      await deleteDoc(docRef);
    }
    return true;
  },

  // -------------------------------------------------------------
  // Community Submissions & Metadata Review Pipeline
  // -------------------------------------------------------------
  _sanitizeCloudUrlForFirestore(rawUrl, fallback = '') {
    const clean = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!clean) return fallback;
    if (/^(data|blob):/i.test(clean) || clean.length > 1000) {
      return fallback;
    }
    return clean;
  },

  async submitForReview(submission) {
    if (!db) throw new Error('Firestore not initialized');
    const colRef = collection(db, 'submissions');
    const user = this.getCurrentUser();
    if (!user) {
      throw new Error('Please sign in with Google to submit edits or mezmurs.');
    }

    const artist = String(submission.artist || 'Unknown Zemari').trim().slice(0, 200) || 'Unknown Zemari';
    const artistEn = String(submission.artistEn || artist).trim().slice(0, 200) || artist;
    const album = String(submission.album || 'Single').trim().slice(0, 200) || 'Single';
    const title = String(submission.title || 'Untitled').trim().slice(0, 200) || 'Untitled';
    const titleEn = String(submission.titleEn || title).trim().slice(0, 200) || title;
    const artistId = String(submission.artistId || makeArtistId(artist, artistEn)).slice(0, 200);
    const albumId = String(submission.albumId || makeAlbumId(artistId, album)).slice(0, 200);
    const hymnCategory = String(submission.hymnCategory || submission.genre || '').slice(0, 100);
    const safeCover = this._sanitizeCloudUrlForFirestore(submission.cover, 'brand/elm-default-cover.svg');
    const safeOriginalCover = submission.originalCover
      ? this._sanitizeCloudUrlForFirestore(submission.originalCover, 'brand/elm-default-cover.svg')
      : null;

    const trimOptId = (val) => (val ? String(val).slice(0, 200) : null);

    const payload = {
      type: submission.type || (submission.targetTrackId ? 'metadata_edit' : 'new_song'),
      targetTrackId: trimOptId(submission.targetTrackId || submission.originalTrackId),
      targetArtistId: trimOptId(submission.targetArtistId),
      targetAlbumId: trimOptId(submission.targetAlbumId),
      originalArtistId: trimOptId(submission.originalArtistId),
      originalCover: safeOriginalCover,
      originalTitle: submission.originalTitle ? String(submission.originalTitle).slice(0, 200) : null,
      originalArtist: submission.originalArtist ? String(submission.originalArtist).slice(0, 200) : null,
      title,
      titleEn,
      artist,
      artistEn,
      artistId,
      album,
      albumId,
      bio: String(submission.bio || '').slice(0, 10000),
      genres: Array.isArray(submission.genres) ? submission.genres.filter(Boolean).slice(0, 20) : [],
      genre: String(submission.genre || hymnCategory || '').slice(0, 100),
      hymnCategory,
      liturgicalSeason: String(submission.liturgicalSeason || '').slice(0, 100),
      feastOrDedication: String(submission.feastOrDedication || '').slice(0, 200),
      zemaMode: String(submission.zemaMode || '').slice(0, 100),
      vocalStyle: String(submission.vocalStyle || '').slice(0, 100),
      language: String(submission.language || '').slice(0, 100),
      devotionalMood: String(submission.devotionalMood || '').slice(0, 100),
      era: String(submission.era || '').slice(0, 100),
      composer: String(submission.composer || '').slice(0, 200),
      scriptureReference: String(submission.scriptureReference || '').slice(0, 300),
      churchDebir: String(submission.churchDebir || '').slice(0, 200),
      externalUrl: this._sanitizeCloudUrlForFirestore(submission.externalUrl, ''),
      tags: Array.isArray(submission.tags) ? submission.tags.filter(Boolean).slice(0, 30) : [],
      trackNumber: submission.trackNumber ? Number(submission.trackNumber) : null,
      year: String(submission.year || new Date().getFullYear().toString()).slice(0, 20),
      cover: safeCover,
      lrc: String(submission.lrc || '').slice(0, 60000),
      lrcEn: String(submission.lrcEn || '').slice(0, 60000),
      audioUrl: this._sanitizeCloudUrlForFirestore(submission.audioUrl, ''),
      audioFileName: String(submission.audioFileName || '').slice(0, 300),
      localSourceTrackId: submission.localSourceTrackId || null,
      contributorNote: String(submission.contributorNote || '').slice(0, 2000),
      submittedByEmail: user.email || user.uid,
      submittedByName: String(user.displayName || 'Contributor').slice(0, 200),
      submittedAt: serverTimestamp(),
      status: 'pending' // pending | approved | rejected
    };

    const docRef = await addDoc(colRef, payload);
    return { id: docRef.id, ...payload };
  },

  async getSubmissions() {
    if (!db) return [];
    try {
      const colRef = collection(db, 'submissions');
      const q = query(colRef, orderBy('submittedAt', 'desc'));
      const snapshot = await getDocs(q);
      const items = [];
      snapshot.forEach(docSnap => {
        items.push({ id: docSnap.id, ...docSnap.data() });
      });
      return items;
    } catch (e) {
      console.warn('Submissions query failed, trying without order:', e);
      const colRef = collection(db, 'submissions');
      const snapshot = await getDocs(colRef);
      const items = [];
      snapshot.forEach(docSnap => items.push({ id: docSnap.id, ...docSnap.data() }));
      return items;
    }
  },

  async approveSubmission(submission, customAudioUrl = null) {
    if (!db) throw new Error('Firestore not initialized');

    // Promote any pending/ R2 files to permanent tracks/ or covers/ storage on approval
    const pendingToPromote = [];
    if (!customAudioUrl && this.isR2Url(submission.audioUrl) && submission.audioUrl.includes('pending/')) {
      pendingToPromote.push(submission.audioUrl);
    }
    if (this.isR2Url(submission.cover) && submission.cover.includes('pending/')) {
      pendingToPromote.push(submission.cover);
    }
    let promotedMap = {};
    if (pendingToPromote.length > 0) {
      promotedMap = await this.promotePendingMediaToR2(pendingToPromote);
    }
    const resolvedCover = promotedMap[submission.cover] || submission.cover || 'brand/elm-default-cover.svg';
    const resolvedAudioUrl = customAudioUrl || promotedMap[submission.audioUrl] || submission.audioUrl || '';

    // If Admin replaced a user-uploaded R2 audio file with a custom URL, delete the unused R2 upload
    if (customAudioUrl && submission.audioUrl && customAudioUrl !== submission.audioUrl && this.isR2Url(submission.audioUrl)) {
      await this.deleteMediaFromR2([submission.audioUrl]).catch((e) => {
        console.warn('Could not clean up replaced pending R2 audio:', e);
      });
    }

    if (submission.type === 'artist_edit') {
      const updated = await this.updateArtistCatalog(
        {
          id: submission.targetArtistId || submission.targetTrackId,
          name: submission.originalArtist || submission.originalTitle || '',
          cover: submission.originalCover || ''
        },
        {
          name: submission.artist || submission.title,
          nameEn: submission.artistEn || submission.titleEn || submission.artist || submission.title,
          bio: submission.bio || '',
          cover: resolvedCover,
          genres: Array.isArray(submission.genres) ? submission.genres : []
        }
      );
      await deleteDoc(doc(db, 'submissions', submission.id));
      return updated;
    }

    if (submission.type === 'album_edit') {
      const updated = await this.updateAlbumCatalog(
        {
          id: submission.targetAlbumId || submission.targetTrackId,
          title: submission.originalTitle || '',
          artistId: submission.originalArtistId || '',
          artistName: submission.originalArtist || '',
          cover: submission.originalCover || ''
        },
        {
          title: submission.album || submission.title,
          artistId: submission.artistId || '',
          artistName: submission.artist || '',
          artistEn: submission.artistEn || submission.artist || '',
          year: submission.year || '',
          genre: submission.hymnCategory || submission.genre || '',
          cover: resolvedCover
        }
      );
      await deleteDoc(doc(db, 'submissions', submission.id));
      return updated;
    }

    // If this submission is an edit of an existing catalog track, update that track directly!
    const targetId = submission.targetTrackId || submission.originalTrackId;
    if (submission.type === 'metadata_edit' && targetId) {
      const isExplicitReset = submission.cover === 'brand/elm-default-cover.svg' ||
        (Boolean(submission.originalCover) && submission.originalCover !== 'brand/elm-default-cover.svg' && !submission.cover);
      const updated = await this.updatePublicTrackMetadata(targetId, {
        ...submission,
        resetCover: isExplicitReset,
        cover: isExplicitReset
          ? 'brand/elm-default-cover.svg'
          : ((resolvedCover && resolvedCover !== 'brand/elm-default-cover.svg') ? resolvedCover : ''),
        discCenter: isExplicitReset
          ? 'brand/elm-default-cover.svg'
          : ((resolvedCover && resolvedCover !== 'brand/elm-default-cover.svg') ? resolvedCover : ''),
        audioUrl: customAudioUrl || (resolvedAudioUrl !== submission.audioUrl ? resolvedAudioUrl : '')
      });
      await deleteDoc(doc(db, 'submissions', submission.id));
      return updated;
    }

    // Otherwise, publish as a new public catalog track
    const trackPayload = {
      title: submission.title,
      titleEn: submission.titleEn || submission.title,
      artist: submission.artist,
      artistEn: submission.artistEn || submission.artist,
      artistId: submission.artistId || '',
      album: submission.album || 'Single',
      albumId: submission.albumId || '',
      genre: submission.genre || submission.hymnCategory || '',
      hymnCategory: submission.hymnCategory || submission.genre || '',
      liturgicalSeason: submission.liturgicalSeason || '',
      feastOrDedication: submission.feastOrDedication || '',
      zemaMode: submission.zemaMode || '',
      vocalStyle: submission.vocalStyle || '',
      language: submission.language || '',
      devotionalMood: submission.devotionalMood || '',
      era: submission.era || '',
      composer: submission.composer || '',
      scriptureReference: submission.scriptureReference || '',
      churchDebir: submission.churchDebir || '',
      externalUrl: submission.externalUrl || '',
      tags: Array.isArray(submission.tags) ? submission.tags : [],
      trackNumber: submission.trackNumber || null,
      year: submission.year || '2024',
      cover: resolvedCover,
      discCenter: (submission.discCenter && !submission.discCenter.includes('pending/')) ? submission.discCenter : resolvedCover,
      duration: submission.duration || 180,
      lrc: submission.lrc || '',
      lrcEn: submission.lrcEn || '',
      audioUrl: resolvedAudioUrl,
      localSourceTrackId: submission.localSourceTrackId || null,
      publishedBy: `Approved from ${submission.submittedByEmail || 'Community'}`
    };

    const published = await this.publishTrack(trackPayload);
    // Delete from submissions queue
    await deleteDoc(doc(db, 'submissions', submission.id));
    return published;
  },

  async rejectSubmission(submissionOrId) {
    if (!db) throw new Error('Firestore not initialized');
    const submissionId = typeof submissionOrId === 'string' ? submissionOrId : submissionOrId?.id;
    let subObj = typeof submissionOrId === 'object' && submissionOrId !== null ? submissionOrId : null;

    if (!subObj && submissionId) {
      const snap = await getDoc(doc(db, 'submissions', submissionId));
      if (snap.exists()) subObj = snap.data();
    }

    if (subObj) {
      const isEditSubmission = ['metadata_edit', 'artist_edit', 'album_edit'].includes(subObj.type);
      const toDelete = [];
      if (this.isR2Url(subObj.audioUrl) && (!isEditSubmission || subObj.audioUrl.includes('pending/'))) {
        toDelete.push(subObj.audioUrl);
      }
      const coverIsNewUpload = !isEditSubmission ||
        (subObj.cover && subObj.cover.includes('pending/')) ||
        (subObj.originalCover && subObj.cover && subObj.cover !== subObj.originalCover);
      if (coverIsNewUpload && this.isR2Url(subObj.cover) && !subObj.cover.includes('weleta_cover')) {
        toDelete.push(subObj.cover);
      }
      if (toDelete.length > 0) {
        // Strictly ensure rejected R2 media is deleted before removing the submission record
        await this.deleteMediaFromR2(toDelete);
      }
    }

    if (submissionId) {
      await deleteDoc(doc(db, 'submissions', submissionId));
    }
    return true;
  },

  async deleteSubmissionDoc(submissionId) {
    if (!db || !submissionId) return false;
    await deleteDoc(doc(db, 'submissions', submissionId));
    return true;
  },

  // -------------------------------------------------------------
  // Cross-Device User Sync (Favorites, History, Playlists & State)
  // -------------------------------------------------------------
  async getUserSync(userId) {
    if (!db || !userId) return null;
    try {
      const docRef = doc(db, 'user_sync', userId);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        return snap.data();
      }
      return null;
    } catch (e) {
      console.warn('Failed to fetch user sync data:', e);
      return null;
    }
  },

  async saveUserSync(userId, syncData) {
    if (!db || !userId) return { ok: false, error: new Error('Firestore not initialized') };
    const docRef = doc(db, 'user_sync', userId);
    try {
      await setDoc(docRef, {
        ...syncData,
        lyricsBullet: deleteField(),
        lyricsShowTs: deleteField(),
        stageBackdrop: deleteField(),
        stageScrim: deleteField(),
        lyricsTwoTone: deleteField(),
        updatedAt: serverTimestamp()
      }, { merge: true });
      return { ok: true, usedFallback: false };
    } catch (e) {
      const isPermDenied = e?.code === 'permission-denied' ||
        String(e?.message || '').toLowerCase().includes('permission');
      if (isPermDenied) {
        // Fallback for older deployed firestore.rules before rules deploy completes:
        // keep core theme, library, and display fields syncing cleanly.
        try {
          const {
            lyricsFontStyle,
            lyricsUnderline,
            eqPreset,
            liveAudioFx,
            ...baseSyncData
          } = syncData || {};
          await setDoc(docRef, {
            ...baseSyncData,
            lyricsBullet: deleteField(),
            lyricsShowTs: deleteField(),
            updatedAt: serverTimestamp()
          }, { merge: true });
          return { ok: true, usedFallback: true };
        } catch (fallbackErr) {
          console.warn('Failed to save user sync data (fallback):', fallbackErr);
          return { ok: false, error: fallbackErr };
        }
      }
      console.warn('Failed to save user sync data:', e);
      return { ok: false, error: e };
    }
  },

  subscribeUserSync(userId, callback) {
    if (!db || !userId) return () => { };
    try {
      const docRef = doc(db, 'user_sync', userId);
      return onSnapshot(docRef, (docSnap) => {
        if (docSnap.exists()) {
          callback(docSnap.data(), {
            fromCache: Boolean(docSnap.metadata?.fromCache),
            hasPendingWrites: Boolean(docSnap.metadata?.hasPendingWrites)
          });
        }
      }, (err) => {
        console.warn('User sync subscription error:', err);
      });
    } catch (e) {
      console.warn('subscribeUserSync error:', e);
      return () => { };
    }
  },

  // -------------------------------------------------------------
  // Universal NTP/Server Time Calibration for Zero-Drift Listen Together
  // -------------------------------------------------------------
  async calibrateServerTime({ samples = 5, forceHttp = false } = {}) {
    if (!forceHttp && db) {
      try {
        let clientId = sessionStorage.getItem('ethio_clock_client_id');
        if (!clientId) {
          clientId = 'clk_' + Math.random().toString(36).slice(2, 11);
          try { sessionStorage.setItem('ethio_clock_client_id', clientId); } catch (e) { }
        }
        const ref = doc(db, 'clock_sync', clientId);
        const results = [];
        for (let i = 0; i < samples; i++) {
          const t0 = Date.now();
          const p0 = performance.now();
          await setDoc(ref, { t: serverTimestamp(), clientId }, { merge: false });
          const rtt = performance.now() - p0;
          const snap = await getDoc(ref);
          const serverMs = snap.data()?.t?.toMillis?.();
          if (serverMs) {
            // NTP offset: serverTime - (localStartTime + rtt/2)
            results.push({ rtt, offset: serverMs - (t0 + (rtt / 2)) });
          }
        }
        if (results.length > 0) {
          // Sort by lowest round-trip time (NTP best practice)
          results.sort((a, b) => a.rtt - b.rtt);
          const best = results[0];
          serverTimeOffsetMs = Math.round(best.offset);
          lastCalibrationMeta = { offset: serverTimeOffsetMs, rtt: Math.round(best.rtt), method: 'firestore', timestamp: Date.now() };
          console.log(`[Listen Together] High-precision Firestore clock offset: ${serverTimeOffsetMs}ms (best RTT: ${Math.round(best.rtt)}ms)`);
          return serverTimeOffsetMs;
        }
      } catch (err) {
        console.warn('Firestore server time calibration error, falling back to HTTP Date header:', err);
      }
    }
    return this._httpDateFallback();
  },

  async _httpDateFallback() {
    try {
      const samples = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const res = await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' });
        const t1 = performance.now();
        const serverDateHeader = res.headers.get('date');
        if (serverDateHeader) {
          const rtt = Math.max(1, t1 - t0);
          const serverEpoch = new Date(serverDateHeader).getTime() + (rtt / 2);
          samples.push({ rtt, offset: serverEpoch - Date.now() });
        }
      }
      if (samples.length > 0) {
        samples.sort((a, b) => a.rtt - b.rtt);
        serverTimeOffsetMs = Math.round(samples[0].offset);
        lastCalibrationMeta = { offset: serverTimeOffsetMs, rtt: Math.round(samples[0].rtt), method: 'http', timestamp: Date.now() };
        console.log(`[Listen Together] HTTP Date clock offset: ${serverTimeOffsetMs}ms (RTT: ${Math.round(samples[0].rtt)}ms)`);
      } else {
        lastCalibrationMeta = { offset: 0, rtt: 0, method: 'local', timestamp: Date.now() };
      }
    } catch (e) {
      console.warn('Server time calibration fallback error:', e);
      lastCalibrationMeta = { offset: 0, rtt: 0, method: 'local', timestamp: Date.now() };
    }
    return serverTimeOffsetMs;
  },

  getCalibrationMeta() {
    return { ...lastCalibrationMeta };
  },

  getClockOffset() {
    return serverTimeOffsetMs;
  },

  getBestRtt() {
    return lastCalibrationMeta?.rtt || 0;
  },

  getServerNow() {
    return Date.now() + serverTimeOffsetMs;
  },

  getServerTimeOffset() {
    return serverTimeOffsetMs;
  },

  // -------------------------------------------------------------
  // Listen Together (Party Room & Synced Playback Engine v2)
  // -------------------------------------------------------------
  generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `ETHIO-${code}`;
  },

  async createListenRoom(hostInfo, trackData, playbackState = 'paused', positionSec = 0, initialRate = 1.0) {
    if (!db) throw new Error('Firestore not initialized');
    const roomCode = this.generateRoomCode();
    const docRef = doc(db, 'listen_rooms', roomCode);

    const roomPayload = {
      schemaVersion: 2,
      roomCode: roomCode,
      hostId: hostInfo.id,
      hostName: hostInfo.name || 'Party Host',
      hostAvatar: hostInfo.avatar || '',
      isActive: true,
      currentTrack: trackData ? {
        id: trackData.id || ('track_' + Date.now()),
        title: trackData.title || 'Untitled',
        artist: trackData.artist || 'Unknown Artist',
        album: trackData.album || 'Single',
        year: trackData.year || '2024',
        cover: trackData.cover || 'brand/elm-default-cover.svg',
        audioUrl: trackData.audioUrl || '',
        lrc: trackData.lrc || ''
      } : null,
      playback: {
        trackId: trackData ? trackData.id : null,
        state: playbackState,
        positionSec: Number(positionSec) || 0,
        anchorServerMs: this.getServerNow(),
        rate: Number(initialRate) || 1.0,
        epoch: 1
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    await setDoc(docRef, roomPayload);

    // Register host into participants subcollection
    try {
      const hostPRef = doc(db, 'listen_rooms', roomCode, 'participants', hostInfo.id);
      await setDoc(hostPRef, {
        id: hostInfo.id,
        name: hostInfo.name || 'Party Host',
        avatar: hostInfo.avatar || '',
        isHost: true,
        joinedAt: Date.now(),
        lastSeen: serverTimestamp(),
        driftMs: 0
      });
    } catch (e) {
      console.warn('Register host participant subcollection error:', e);
    }

    return roomPayload;
  },

  async getListenRoom(roomCode) {
    if (!db || !roomCode) return null;
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const docRef = doc(db, 'listen_rooms', cleanCode);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        const data = snap.data();
        if (data.isActive !== false) return data;
      }
      return null;
    } catch (e) {
      console.warn('getListenRoom error:', e);
      return null;
    }
  },

  async joinListenRoom(roomCode, participant) {
    if (!db || !roomCode) throw new Error('Invalid room code');
    const cleanCode = roomCode.trim().toUpperCase();
    const docRef = doc(db, 'listen_rooms', cleanCode);
    const snap = await getDoc(docRef);
    if (!snap.exists() || snap.data().isActive === false) {
      throw new Error(`Room ${cleanCode} does not exist or has ended.`);
    }

    const currentData = snap.data();
    if (currentData.schemaVersion && currentData.schemaVersion < 2) {
      throw new Error(`Room ${cleanCode} was created with an older version. Ask the host to refresh.`);
    }

    // Register into participants subcollection
    const pRef = doc(db, 'listen_rooms', cleanCode, 'participants', participant.id);
    await setDoc(pRef, {
      id: participant.id,
      name: participant.name || 'Friend',
      avatar: participant.avatar || '',
      isHost: false,
      joinedAt: Date.now(),
      lastSeen: serverTimestamp(),
      driftMs: 0
    }, { merge: true });

    return currentData;
  },

  async publishPlaybackAnchor(roomCode, anchorPayload, extraDocUpdates = {}) {
    if (!db || !roomCode) return;
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const docRef = doc(db, 'listen_rooms', cleanCode);
      await updateDoc(docRef, {
        playback: {
          trackId: anchorPayload.trackId || null,
          state: anchorPayload.state || 'paused',
          positionSec: Number(anchorPayload.positionSec) || 0,
          anchorServerMs: Number(anchorPayload.anchorServerMs) || this.getServerNow(),
          rate: Number(anchorPayload.rate) || 1.0,
          epoch: Number(anchorPayload.epoch) || 1
        },
        ...extraDocUpdates,
        updatedAt: serverTimestamp()
      });
    } catch (e) {
      console.warn('publishPlaybackAnchor error:', e);
    }
  },

  async heartbeatPresence(roomCode, participantId, driftMs = 0) {
    if (!db || !roomCode || !participantId) return;
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const pRef = doc(db, 'listen_rooms', cleanCode, 'participants', participantId);
      await setDoc(pRef, {
        lastSeen: serverTimestamp(),
        driftMs: Math.round(Number(driftMs) || 0)
      }, { merge: true });
    } catch (e) {
      console.warn('heartbeatPresence error:', e);
    }
  },

  subscribeParticipants(roomCode, callback) {
    if (!db || !roomCode) return () => { };
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const colRef = collection(db, 'listen_rooms', cleanCode, 'participants');
      return onSnapshot(colRef, (snap) => {
        const list = [];
        snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
        callback(list);
      }, (err) => {
        console.warn('subscribeParticipants error:', err);
      });
    } catch (e) {
      console.warn('subscribeParticipants setup error:', e);
      return () => { };
    }
  },

  async claimHost(roomCode, newHostParticipant, expectedOldHostId = null) {
    if (!db || !roomCode || !newHostParticipant) return false;
    const cleanCode = roomCode.trim().toUpperCase();
    const roomRef = doc(db, 'listen_rooms', cleanCode);
    try {
      return await runTransaction(db, async (txn) => {
        const roomSnap = await txn.get(roomRef);
        if (!roomSnap.exists()) return false;
        const data = roomSnap.data();
        if (data.isActive === false) return false;
        if (expectedOldHostId && data.hostId !== expectedOldHostId && data.hostId !== newHostParticipant.id) {
          return false;
        }
        const curPb = data.playback || {};
        const newEpoch = (curPb.epoch || 1) + 1;
        txn.update(roomRef, {
          hostId: newHostParticipant.id,
          hostName: newHostParticipant.name || 'Party Host',
          hostAvatar: newHostParticipant.avatar || '',
          'playback.epoch': newEpoch,
          updatedAt: serverTimestamp()
        });
        const newHPRef = doc(db, 'listen_rooms', cleanCode, 'participants', newHostParticipant.id);
        txn.set(newHPRef, { isHost: true, lastSeen: serverTimestamp() }, { merge: true });
        return true;
      });
    } catch (err) {
      console.warn('claimHost transaction error:', err);
      return false;
    }
  },

  async endListenRoom(roomCode) {
    if (!db || !roomCode) return;
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const docRef = doc(db, 'listen_rooms', cleanCode);
      await updateDoc(docRef, {
        isActive: false,
        updatedAt: serverTimestamp()
      });
    } catch (e) {
      console.warn('endListenRoom error:', e);
    }
  },

  async leaveListenRoom(roomCode, participantId) {
    if (!db || !roomCode || !participantId) return;
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const pRef = doc(db, 'listen_rooms', cleanCode, 'participants', participantId);
      await deleteDoc(pRef).catch(() => { });

      const roomRef = doc(db, 'listen_rooms', cleanCode);
      const roomSnap = await getDoc(roomRef);
      if (!roomSnap.exists()) return;
      const room = roomSnap.data();

      if (room.hostId === participantId) {
        // Host leaving: pick next oldest participant
        const pCol = collection(db, 'listen_rooms', cleanCode, 'participants');
        const pSnap = await getDocs(pCol);
        const remaining = [];
        pSnap.forEach((d) => remaining.push({ id: d.id, ...d.data() }));
        if (remaining.length === 0) {
          await updateDoc(roomRef, { isActive: false, updatedAt: serverTimestamp() });
        } else {
          remaining.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
          const next = remaining[0];
          await this.claimHost(cleanCode, next, participantId);
        }
      }
    } catch (e) {
      console.warn('leaveListenRoom error:', e);
    }
  },

  async sendRoomReaction(roomCode, reaction) {
    if (!db || !roomCode) return;
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const colRef = collection(db, 'listen_rooms', cleanCode, 'reactions');
      const now = Date.now();
      await addDoc(colRef, {
        type: reaction.type,
        from: reaction.from || 'Friend',
        fromId: reaction.fromId || '',
        ts: now,
        expireAt: now + 3600000 // 1 hr TTL for optional Firestore TTL policy
      });
    } catch (e) {
      console.warn('sendRoomReaction error:', e);
    }
  },

  subscribeReactions(roomCode, joinTimestamp, callback) {
    if (!db || !roomCode) return () => { };
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const colRef = collection(db, 'listen_rooms', cleanCode, 'reactions');
      const startTs = Number(joinTimestamp) || Date.now() - 3000;
      const q = query(colRef, where('ts', '>=', startTs), orderBy('ts', 'asc'), limit(50));
      return onSnapshot(q, (snap) => {
        snap.docChanges().forEach((change) => {
          if (change.type === 'added') {
            callback({ id: change.doc.id, ...change.doc.data() });
          }
        });
      }, (err) => {
        console.warn('subscribeReactions error:', err);
      });
    } catch (e) {
      console.warn('subscribeReactions setup error:', e);
      return () => { };
    }
  },

  subscribeListenRoom(roomCode, callback) {
    if (!db || !roomCode) return () => { };
    try {
      const cleanCode = roomCode.trim().toUpperCase();
      const docRef = doc(db, 'listen_rooms', cleanCode);
      return onSnapshot(docRef, (docSnap) => {
        if (docSnap.exists()) {
          callback(docSnap.data());
        } else {
          callback(null);
        }
      }, (err) => {
        console.warn('Listen room subscription error:', err);
      });
    } catch (e) {
      console.warn('subscribeListenRoom error:', e);
      return () => { };
    }
  },

  // -------------------------------------------------------------
  // Site Runtime Config & Admin Dashboard Services
  // -------------------------------------------------------------
  async getSiteConfig() {
    if (!db) return null;
    try {
      const snap = await getDoc(doc(db, 'app_config', 'site'));
      return snap.exists() ? snap.data() : null;
    } catch {
      return null;
    }
  },

  subscribeSiteConfig(callback) {
    if (!db || typeof callback !== 'function') return () => { };
    try {
      return onSnapshot(doc(db, 'app_config', 'site'), (snap) => {
        callback(snap.exists() ? snap.data() : null);
      }, () => { });
    } catch {
      return () => { };
    }
  },

  async saveSiteConfig(config = {}) {
    if (!db) throw new Error('Firestore not initialized');
    const user = this.getCurrentUser();
    if (!this.isAdmin(user)) throw new Error('Admin privileges required.');
    const allowedTypes = new Set(['info', 'gold', 'warning']);
    const clampWeight = (val, fallback = 1) => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.max(0, Math.min(3, Math.round(n * 10) / 10)) : fallback;
    };
    const cleanIdList = (list, maxLen) => (Array.isArray(list) ? list : [])
      .map(id => String(id || '').trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, maxLen);
    const cleanSnapshot = (Array.isArray(config.trendingSnapshot) ? config.trendingSnapshot : [])
      .map(item => ({
        id: String(item?.id || '').trim().slice(0, 200),
        plays: Math.max(0, Math.floor(Number(item?.plays) || 0))
      }))
      .filter(item => item.id)
      .slice(0, 20);

    const payload = {
      announcementEnabled: Boolean(config.announcementEnabled),
      announcementText: String(config.announcementText || '').trim().slice(0, 500),
      announcementType: allowedTypes.has(config.announcementType) ? config.announcementType : 'gold',
      announcementLink: String(config.announcementLink || '').trim().slice(0, 500),
      maintenanceMode: Boolean(config.maintenanceMode),
      maintenanceMessage: String(config.maintenanceMessage || '').trim().slice(0, 500),
      enableSubmissions: config.enableSubmissions !== false,
      enablePartyMode: config.enablePartyMode !== false,
      enableStemSeparation: config.enableStemSeparation !== false,
      featuredTrackId: config.featuredTrackId ? String(config.featuredTrackId).trim().slice(0, 200) : null,
      heroCustomBadge: String(config.heroCustomBadge || '').trim().slice(0, 120),
      saintOverride: String(config.saintOverride || '').trim().slice(0, 120),
      liturgicalSeasonOverride: String(config.liturgicalSeasonOverride || '').trim().slice(0, 120),
      trendingCollection: String(config.trendingCollection || '').trim().slice(0, 120),
      boostedTrackIds: cleanIdList(config.boostedTrackIds, 15),
      pinnedSeasonalTrackIds: cleanIdList(config.pinnedSeasonalTrackIds, 10),
      trendingSnapshot: cleanSnapshot,
      seasonalWeight: clampWeight(config.seasonalWeight, 1),
      trendingWeight: clampWeight(config.trendingWeight, 1),
      personalWeight: clampWeight(config.personalWeight, 1),
      diversityEnabled: config.diversityEnabled !== false,
      showHeroSpotlight: config.showHeroSpotlight !== false,
      showSeasonalShelf: config.showSeasonalShelf !== false,
      showTrendingShelf: config.showTrendingShelf !== false,
      showContinueListening: config.showContinueListening !== false,
      showChosenForYou: config.showChosenForYou !== false,
      showZemariyanRow: config.showZemariyanRow !== false,
      showRecentlyAdded: config.showRecentlyAdded !== false,
      updatedBy: String(user?.email || ADMIN_EMAIL).slice(0, 200),
      updatedAt: serverTimestamp()
    };
    await setDoc(doc(db, 'app_config', 'site'), payload, { merge: true });
    return payload;
  },

  async getDailyAnalytics(days = 30) {
    if (!db) return [];
    const safeDays = Math.max(1, Math.min(90, Number(days) || 30));
    try {
      const q = query(collection(db, 'analytics_daily'), orderBy('date', 'desc'), limit(safeDays));
      const snap = await getDocs(q);
      const rows = [];
      snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
      return rows.sort((a, b) => String(a.date || a.id).localeCompare(String(b.date || b.id)));
    } catch (err) {
      console.warn('getDailyAnalytics fallback:', err);
      return [];
    }
  },

  async getTopTrackAnalytics(maxRows = 25) {
    if (!db) return [];
    try {
      const q = query(collection(db, 'analytics_tracks'), orderBy('plays', 'desc'), limit(maxRows));
      const snap = await getDocs(q);
      const rows = [];
      snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
      return rows;
    } catch (err) {
      console.warn('getTopTrackAnalytics error:', err);
      return [];
    }
  },

  async getUserSyncOverview() {
    if (!db) return { totalUsers: 0, totalFavorites: 0, totalPlaylists: 0, themeCounts: {}, recentUsers: [] };
    const snap = await getDocs(collection(db, 'user_sync'));
    let totalUsers = 0;
    let totalFavorites = 0;
    let totalPlaylists = 0;
    const themeCounts = {};
    const recentUsers = [];
    snap.forEach((d) => {
      totalUsers++;
      const data = d.data() || {};
      const favCount = Array.isArray(data.favorites) ? data.favorites.length : 0;
      const plCount = Array.isArray(data.playlists) ? data.playlists.length : 0;
      totalFavorites += favCount;
      totalPlaylists += plCount;
      const theme = data.preferredTheme || 'theme-dynamic-ambient';
      themeCounts[theme] = (themeCounts[theme] || 0) + 1;
      recentUsers.push({
        uid: d.id,
        favoritesCount: favCount,
        playlistsCount: plCount,
        preferredTheme: theme,
        eqPreset: data.eqPreset || 'flat',
        updatedAtMs: data.updatedAt?.toMillis ? data.updatedAt.toMillis() : 0
      });
    });
    recentUsers.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return { totalUsers, totalFavorites, totalPlaylists, themeCounts, recentUsers: recentUsers.slice(0, 20) };
  },

  async getTelemetryLogs(maxRows = 80) {
    if (!db) return [];
    try {
      const q = query(collection(db, 'telemetry_logs'), orderBy('createdAt', 'desc'), limit(maxRows));
      const snap = await getDocs(q);
      const rows = [];
      snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));
      return rows;
    } catch (err) {
      console.warn('getTelemetryLogs error:', err);
      return [];
    }
  },

  async resolveTelemetryLog(logId, resolved = true) {
    if (!db || !logId) return;
    await updateDoc(doc(db, 'telemetry_logs', logId), { resolved: Boolean(resolved) });
  },

  async deleteTelemetryLog(logId) {
    if (!db || !logId) return;
    await deleteDoc(doc(db, 'telemetry_logs', logId));
  },

  async listListenRooms(maxRows = 40) {
    if (!db) return [];
    const q = query(collection(db, 'listen_rooms'), orderBy('updatedAt', 'desc'), limit(maxRows));
    const snap = await getDocs(q);
    const rooms = [];
    snap.forEach((d) => rooms.push({ id: d.id, ...d.data() }));
    const activeRooms = rooms.filter((r) => r.isActive !== false);
    await Promise.all(activeRooms.map(async (room) => {
      try {
        const pSnap = await getDocs(collection(db, 'listen_rooms', room.roomCode || room.id, 'participants'));
        room.participantCount = pSnap.size;
      } catch {
        room.participantCount = 0;
      }
    }));
    return rooms;
  },

  async adminEndOrDeleteListenRoom(roomCode, { remove = false } = {}) {
    if (!db || !roomCode) return;
    const cleanCode = roomCode.trim().toUpperCase();
    const ref = doc(db, 'listen_rooms', cleanCode);
    if (remove) {
      await deleteDoc(ref);
    } else {
      await updateDoc(ref, { isActive: false, updatedAt: serverTimestamp() });
    }
  },

  _getApiBasePrefix() {
    try {
      const host = typeof window !== 'undefined' ? (window.location?.hostname || '').toLowerCase() : '';
      if (host.endsWith('.web.app') || host.endsWith('.firebaseapp.com')) {
        return 'https://ethio-lyrics-player.pages.dev';
      }
    } catch { }
    return '';
  },

  async getAdminHealthStatus() {
    const user = this.getCurrentUser();
    if (!user) throw new Error('Must be signed in as Admin.');
    const token = await user.getIdToken();
    const res = await fetch(`${this._getApiBasePrefix()}/api/admin/health`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Health check failed (${res.status})`);
    return data;
  }
};
