/**
 * IndexedDB Persistent Storage for Songs, Audio Blobs, and LRC Lyrics
 */
const DB_NAME = 'EthioLyricsDB';
const DB_VERSION = 2;
const STORE_NAME = 'tracks';
const CATALOG_CACHE_STORE = 'catalog_cache';

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(CATALOG_CACHE_STORE)) {
        db.createObjectStore(CATALOG_CACHE_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => { _dbPromise = null; };
      db.onversionchange = () => {
        try { db.close(); } catch (e) {}
        _dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      _dbPromise = null;
      reject(request.error);
    };
  });
  return _dbPromise;
}

export const Storage = {
  async getAllTracks() {
    try {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('IndexedDB getAllTracks error:', e);
      return [];
    }
  },

  async getTrack(id) {
    try {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('IndexedDB getTrack error:', e);
      return null;
    }
  },

  async saveTrack(track) {
    try {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        // Ensure object is clean for IndexedDB
        const item = {
          id: track.id,
          title: track.title || 'Untitled Track',
          titleEn: track.titleEn || track.title || 'Untitled Track',
          artist: track.artist || 'Unknown Artist',
          artistEn: track.artistEn || track.artist || 'Unknown Artist',
          artistId: track.artistId || '',
          album: track.album || 'My Album',
          albumId: track.albumId || '',
          genre: track.genre || '',
          trackNumber: track.trackNumber || null,
          year: track.year || new Date().getFullYear().toString(),
          cover: track.cover || 'brand/elm-default-cover.svg',
          discCenter: track.discCenter || track.cover || 'brand/elm-default-cover.svg',
          artistCover: track.artistCover || '',
          artistBio: track.artistBio || '',
          albumCover: track.albumCover || '',
          hymnCategory: track.hymnCategory || track.genre || '',
          duration: (track.duration && track.duration !== 180) ? track.duration : 0,
          lrc: track.lrc || '',
          audioBlob: track.audioBlob || null,
          audioUrl: track.audioUrl || '',
          isDownloaded: Boolean(track.isDownloaded),
          downloadedAt: track.downloadedAt || null,
          publicAudioUrl: track.publicAudioUrl || '',
          submissionStatus: track.submissionStatus || null,
          updatedAt: Date.now()
        };
        const req = store.put(item);
        req.onsuccess = () => resolve(item);
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('IndexedDB saveTrack error:', e);
      return null;
    }
  },

  async updateTrackDuration(id, duration) {
    if (!id || !duration || duration <= 0) return;
    try {
      const track = await this.getTrack(id);
      if (track) {
        track.duration = Math.round(duration);
        await this.saveTrack(track);
      }
    } catch (e) {
      console.warn('Failed to update track duration:', e);
    }
  },

  async deleteTrack(id) {
    try {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(id);
        req.onsuccess = () => resolve(true);
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('IndexedDB deleteTrack error:', e);
      return false;
    }
  },

  async hasTrack(id) {
    const item = await this.getTrack(id);
    return !!item;
  },

  async getOfflineTrackIds() {
    try {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAllKeys();
        req.onsuccess = () => resolve(new Set(req.result || []));
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      console.warn('IndexedDB getOfflineTrackIds error:', e);
      return new Set();
    }
  },

  async downloadTrackForOffline(track, onProgress = null) {
    try {
      if (onProgress) onProgress('downloading_audio');
      let audioBlob = null;
      if (track.audioUrl) {
        const res = await fetch(track.audioUrl);
        if (!res.ok) throw new Error(`HTTP error ${res.status} fetching audio`);
        audioBlob = await res.blob();
      }

      if (onProgress) onProgress('downloading_cover');
      let cover = track.cover || 'brand/elm-default-cover.svg';
      let discCenter = track.discCenter || cover;

      // Convert remote cover to blob data if remote
      if (cover.startsWith('http')) {
        try {
          const cRes = await fetch(cover);
          const cBlob = await cRes.blob();
          cover = await new Promise((res) => {
            const reader = new FileReader();
            reader.onloadend = () => res(reader.result);
            reader.readAsDataURL(cBlob);
          });
          discCenter = cover;
        } catch (imgErr) {
          console.warn('Cover image fetch fallback:', imgErr);
        }
      }

      const offlineTrack = {
        ...track,
        audioBlob: audioBlob,
        cover: cover,
        discCenter: discCenter,
        isDownloaded: true,
        downloadedAt: Date.now()
      };

      await this.saveTrack(offlineTrack);
      if (onProgress) onProgress('complete');
      return offlineTrack;
    } catch (err) {
      console.error('downloadTrackForOffline error:', err);
      if (onProgress) onProgress('error');
      throw err;
    }
  },

  getLastTrackId() {
    try {
      return localStorage.getItem('ethio_lyrics_active_track_id') || null;
    } catch (e) {
      return null;
    }
  },

  setLastTrackId(id) {
    try {
      if (id) {
        localStorage.setItem('ethio_lyrics_active_track_id', id);
      } else {
        localStorage.removeItem('ethio_lyrics_active_track_id');
      }
    } catch (e) {}
  },

  getLastPositionSec() {
    try {
      const val = parseFloat(localStorage.getItem('ethio_lyrics_last_pos_sec') || '0');
      return Number.isFinite(val) && val > 0 ? val : 0;
    } catch {
      return 0;
    }
  },

  setLastPositionSec(sec) {
    try {
      const clean = Math.max(0, Math.floor(Number(sec) || 0));
      localStorage.setItem('ethio_lyrics_last_pos_sec', String(clean));
    } catch {}
  },

  getTrackProgressMap() {
    try {
      const raw = localStorage.getItem('elm_track_progress_v1');
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  },

  saveTrackProgress(trackId, positionSec, durationSec = 0) {
    if (!trackId) return;
    try {
      const pos = Math.max(0, Number(positionSec) || 0);
      const dur = Math.max(0, Number(durationSec) || 0);
      const map = this.getTrackProgressMap();

      if (dur > 0 && pos >= dur - 3) {
        delete map[trackId];
      } else if (pos >= 2) {
        map[trackId] = {
          pos: Math.floor(pos),
          dur: Math.floor(dur),
          updatedAt: Date.now()
        };
      }

      const entries = Object.entries(map)
        .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
        .slice(0, 40);
      localStorage.setItem('elm_track_progress_v1', JSON.stringify(Object.fromEntries(entries)));
    } catch {}
  },

  getTrackProgressRatio(trackId) {
    if (!trackId) return 0;
    const entry = this.getTrackProgressMap()[trackId];
    if (!entry || !entry.dur || entry.dur <= 0 || !entry.pos) return 0;
    const ratio = entry.pos / entry.dur;
    if (!Number.isFinite(ratio) || ratio <= 0.01) return 0;
    return Math.min(0.98, ratio);
  },

  getLastQueueIds() {
    try {
      const raw = localStorage.getItem('ethio_lyrics_last_queue_ids');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id) : [];
    } catch {
      return [];
    }
  },

  setLastQueueIds(ids) {
    try {
      const clean = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id).slice(0, 120) : [];
      localStorage.setItem('ethio_lyrics_last_queue_ids', JSON.stringify(clean));
    } catch {}
  },

  async clearDownloadedCache() {
    const all = await this.getAllTracks();
    const downloaded = all.filter((t) => t && t.isDownloaded);
    let deleted = 0;
    for (const item of downloaded) {
      if (await this.deleteTrack(item.id)) deleted += 1;
    }
    return deleted;
  },

  // Favorites Storage
  getFavorites() {
    try {
      const data = localStorage.getItem('ethio_lyrics_favorites');
      return data ? JSON.parse(data) : [];
    } catch (e) {
      return [];
    }
  },

  setFavorites(favoritesList) {
    try {
      localStorage.setItem('ethio_lyrics_favorites', JSON.stringify(favoritesList || []));
    } catch (e) {}
  },

  isFavorite(trackId) {
    if (!trackId) return false;
    const favs = this.getFavorites();
    return favs.includes(trackId);
  },

  toggleFavorite(trackId) {
    if (!trackId) return false;
    let favs = this.getFavorites();
    const index = favs.indexOf(trackId);
    let isNowFav = false;
    if (index > -1) {
      favs.splice(index, 1);
      isNowFav = false;
    } else {
      favs.unshift(trackId);
      isNowFav = true;
    }
    this.setFavorites(favs);
    return isNowFav;
  },

  // Recently Played Storage
  getRecentlyPlayed() {
    try {
      const data = localStorage.getItem('ethio_lyrics_recent');
      return data ? JSON.parse(data) : [];
    } catch (e) {
      return [];
    }
  },

  setRecentlyPlayed(recentList) {
    try {
      localStorage.setItem('ethio_lyrics_recent', JSON.stringify(recentList || []));
    } catch (e) {}
  },

  addRecentlyPlayed(trackId) {
    if (!trackId) return;
    let recent = this.getRecentlyPlayed();
    recent = recent.filter(id => id !== trackId);
    recent.unshift(trackId);
    if (recent.length > 30) recent = recent.slice(0, 30);
    this.setRecentlyPlayed(recent);
  },

  // Playlists Storage & Management
  getPlaylists() {
    try {
      const data = localStorage.getItem('ethio_lyrics_playlists');
      if (data) {
        return JSON.parse(data);
      }
      return [];
    } catch (e) {
      return [];
    }
  },

  setPlaylists(playlists) {
    try {
      localStorage.setItem('ethio_lyrics_playlists', JSON.stringify(playlists || []));
    } catch (e) {}
  },

  getPlaylist(playlistId) {
    if (!playlistId) return null;
    const all = this.getPlaylists();
    return all.find(p => p.id === playlistId) || null;
  },

  createPlaylist(titleOrOpts, description = '', cover = null) {
    const opts = (titleOrOpts && typeof titleOrOpts === 'object')
      ? titleOrOpts
      : { title: titleOrOpts, description, cover };
    const playlists = this.getPlaylists();
    const gradients = [
      'linear-gradient(135deg, #ec4899, #8b5cf6, #3b82f6)',
      'linear-gradient(135deg, #e5b95a, #d97706, #b45309)',
      'linear-gradient(135deg, #10b981, #059669, #047857)',
      'linear-gradient(135deg, #6366f1, #a855f7, #ec4899)',
      'linear-gradient(135deg, #f43f5e, #fb923c, #facc15)'
    ];
    const randomGrad = gradients[Math.floor(Math.random() * gradients.length)];
    const newPlaylist = {
      id: 'playlist_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
      title: String(opts.title || 'New Playlist').trim(),
      description: String(opts.description || '').trim(),
      cover: opts.cover || '',
      gradient: randomGrad,
      trackIds: Array.isArray(opts.trackIds) ? [...opts.trackIds] : [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    playlists.unshift(newPlaylist);
    this.setPlaylists(playlists);
    return newPlaylist;
  },

  updatePlaylist(playlistId, updates = {}) {
    const playlists = this.getPlaylists();
    const idx = playlists.findIndex(p => p.id === playlistId);
    if (idx === -1) return null;
    playlists[idx] = {
      ...playlists[idx],
      ...updates,
      updatedAt: Date.now()
    };
    this.setPlaylists(playlists);
    return playlists[idx];
  },

  deletePlaylist(playlistId) {
    let playlists = this.getPlaylists();
    playlists = playlists.filter(p => p.id !== playlistId);
    this.setPlaylists(playlists);
    return true;
  },

  addTrackToPlaylist(playlistId, trackId) {
    if (!playlistId || !trackId) return false;
    const playlists = this.getPlaylists();
    const playlist = playlists.find(p => p.id === playlistId);
    if (!playlist) return false;
    if (!playlist.trackIds) playlist.trackIds = [];
    if (!playlist.trackIds.includes(trackId)) {
      playlist.trackIds.push(trackId);
      playlist.updatedAt = Date.now();
      this.setPlaylists(playlists);
      return true;
    }
    return false; // Already present
  },

  removeTrackFromPlaylist(playlistId, trackId) {
    if (!playlistId || !trackId) return false;
    const playlists = this.getPlaylists();
    const playlist = playlists.find(p => p.id === playlistId);
    if (!playlist || !playlist.trackIds) return false;
    playlist.trackIds = playlist.trackIds.filter(id => id !== trackId);
    playlist.updatedAt = Date.now();
    this.setPlaylists(playlists);
    return true;
  },

  isTrackInPlaylist(playlistId, trackId) {
    if (!playlistId || !trackId) return false;
    const playlist = this.getPlaylist(playlistId);
    return !!(playlist && playlist.trackIds && playlist.trackIds.includes(trackId));
  },

  reorderPlaylistTracks(playlistId, fromIndex, toIndex) {
    if (!playlistId) return false;
    const playlists = this.getPlaylists();
    const playlist = playlists.find((p) => p.id === playlistId);
    if (!playlist || !Array.isArray(playlist.trackIds)) return false;
    const len = playlist.trackIds.length;
    if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) {
      return false;
    }
    const [moved] = playlist.trackIds.splice(fromIndex, 1);
    playlist.trackIds.splice(toIndex, 0, moved);
    playlist.updatedAt = Date.now();
    this.setPlaylists(playlists);
    return true;
  },

  // Playback Mode Persistence
  getShuffleState() {
    try {
      return localStorage.getItem('ethio_lyrics_shuffle') === 'true';
    } catch (e) {
      return false;
    }
  },

  setShuffleState(val) {
    try {
      localStorage.setItem('ethio_lyrics_shuffle', val ? 'true' : 'false');
    } catch (e) {}
  },

  getRepeatState() {
    try {
      return localStorage.getItem('ethio_lyrics_repeat') || 'off'; // 'off' | 'all' | 'one'
    } catch (e) {
      return 'off';
    }
  },

  setRepeatState(val) {
    try {
      localStorage.setItem('ethio_lyrics_repeat', val || 'off');
    } catch (e) {}
  },

  // Participant Identity for Listen Together
  getParticipant(currentUser = null) {
    let tabSuffix = '';
    try {
      tabSuffix = sessionStorage.getItem('ethio_lyrics_tab_id');
      if (!tabSuffix) {
        tabSuffix = '_' + Math.random().toString(36).substr(2, 4);
        sessionStorage.setItem('ethio_lyrics_tab_id', tabSuffix);
      }
    } catch (e) {}

    if (currentUser) {
      return {
        id: currentUser.uid + tabSuffix,
        name: currentUser.displayName || currentUser.email || 'ELM Member',
        avatar: currentUser.photoURL || ''
      };
    }
    let pId = localStorage.getItem('ethio_lyrics_guest_id');
    if (!pId) {
      pId = 'guest_' + Math.random().toString(36).substr(2, 9);
      localStorage.setItem('ethio_lyrics_guest_id', pId);
    }
    let pName = localStorage.getItem('ethio_lyrics_guest_name');
    if (!pName) {
      pName = 'Music Lover ' + Math.floor(100 + Math.random() * 900);
      localStorage.setItem('ethio_lyrics_guest_name', pName);
    }
    return {
      id: pId + tabSuffix,
      name: pName,
      avatar: ''
    };
  },

  getAudioDelayMs() {
    try {
      const val = localStorage.getItem('ethio_lyrics_audio_delay_ms');
      return val ? parseInt(val, 10) || 0 : 0;
    } catch (e) {
      return 0;
    }
  },

  setAudioDelayMs(ms) {
    try {
      localStorage.setItem('ethio_lyrics_audio_delay_ms', String(Math.max(0, Math.min(500, parseInt(ms, 10) || 0))));
    } catch (e) {}
  },

  setParticipantName(name) {
    if (!name) return;
    try {
      localStorage.setItem('ethio_lyrics_guest_name', name.trim());
    } catch (e) {}
  },

  _serializeFirestoreRecord(item) {
    if (!item || typeof item !== 'object') return item;
    const out = { ...item };
    for (const field of ['createdAt', 'updatedAt', 'downloadedAt']) {
      const val = out[field];
      if (val && typeof val === 'object') {
        if (typeof val.toMillis === 'function') out[field] = val.toMillis();
        else if (typeof val.seconds === 'number') out[field] = val.seconds * 1000;
      }
    }
    return out;
  },

  async getCachedCatalog() {
    try {
      const db = await openDB();
      if (!db.objectStoreNames.contains(CATALOG_CACHE_STORE)) return null;
      return new Promise((resolve) => {
        const tx = db.transaction(CATALOG_CACHE_STORE, 'readonly');
        const store = tx.objectStore(CATALOG_CACHE_STORE);
        const req = store.get('public_catalog_v1');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch (e) {
      return null;
    }
  },

  async setCachedCatalog({ publicTracks = [], artists = [], albums = [] } = {}) {
    try {
      const db = await openDB();
      if (!db.objectStoreNames.contains(CATALOG_CACHE_STORE)) return false;
      const payload = {
        key: 'public_catalog_v1',
        publicTracks: (publicTracks || []).map((t) => this._serializeFirestoreRecord(t)),
        artists: (artists || []).map((a) => this._serializeFirestoreRecord(a)),
        albums: (albums || []).map((al) => this._serializeFirestoreRecord(al)),
        cachedAt: Date.now()
      };
      return new Promise((resolve) => {
        const tx = db.transaction(CATALOG_CACHE_STORE, 'readwrite');
        const store = tx.objectStore(CATALOG_CACHE_STORE);
        const req = store.put(payload);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    } catch (e) {
      return false;
    }
  }
};

