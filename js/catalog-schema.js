/**
 * Normalized Mezmur Catalog Schema & Grouping Utilities
 *
 * Classifies and groups Mezmurs into structured Zemari/Choir and Collection/Album entities,
 * supporting both explicit Firestore entity records and derived metadata
 * from legacy/local Mezmurs (including Amharic/Ge'ez Ethiopic Fidel & English names),
 * plus rich liturgical & devotional attributes for discovery and recommendations.
 */

export const HYMN_CATEGORIES = [
  'Misgana (Praise & Thanksgiving)',
  'Tselot & Limena (Prayer & Supplication)',
  'Nisiha (Repentance & Mercy)',
  "Be'alat (Feast & Holiday)",
  'Medhane Alem & Meskel',
  'Mariam (Kidist Dingil)',
  'Qiddusan & Melaekt (Saints & Angels)',
  'Wedding / Serg (የሠርግ)',
  'Sunday School / Kids (የሕጻናት)',
  'Instrumental / Begena',
  'Werib & Mahlet (Liturgical Chant)',
  'Kidassie & Zema (Liturgy)',
  'Other'
];

// Backwards-compatible alias for any callers referencing GENRE_CATEGORIES
export const GENRE_CATEGORIES = HYMN_CATEGORIES;

export const LITURGICAL_SEASONS = [
  'Year-Round (ዘወትር)',
  'Enkutatash (ዘመን መለወጫ)',
  'Meskel (መስቀል)',
  'Zemene Tsige (ዘመነ ጽጌ)',
  'Gena / Lideta (ገና)',
  'Timket (ጥምቀት)',
  'Tsome Nebiyat (Advent)',
  'Abiy Tsom / Great Lent (ዐቢይ ጾም)',
  'Himamat / Holy Week (ሕማማት)',
  'Tinsae / Easter (ትንሣኤ)',
  'Kiremt (ክረምት)',
  'Filseta (ፍልሰታ)'
];

export const FEAST_DEDICATIONS = [
  'Kidist Silassie (ቅድስት ሥላሴ)',
  'Medhane Alem (መድኃኔ ዓለም)',
  'Eyesus Kirstos (ኢየሱስ ክርስቶስ)',
  'Kidane Mihret (ኪዳነ ምሕረት)',
  'Dingel Mariam (ድንግል ማርያም)',
  'Kidus Michael (ቅዱስ ሚካኤል)',
  'Kidus Gabriel (ቅዱስ ገብርኤል)',
  'Kidus Rufael (ቅዱስ ሩፋኤል)',
  'Kidus Urael (ቅዱስ ዑራኤል)',
  'Kidus Yohannes metmiq (ቅዱስ ዮሐንስ መጥምቅ)',
  'Abune Tekle Haymanot (አቡነ ተክለ ሃይማኖት)',
  'Kidus Giorgis (ቅዱስ ጊዮርጊስ)',
  'Kidist Arsema (ቅድስት አርሴማ)',
  'Debre Tabor / Buhe (ደብረ ታቦር)',
  'Hosaena (ሆሣዕና)',
  'Siklet / Good Friday (ስቅለት)',
  'Tinsae / Easter (ትንሣኤ)',
  'Meskel (መስቀል)',
  'Timket (ጥምቀት)',
  'Gena / Lideta (ገና)'
];

export const ZEMA_MODES = [
  "Ge'ez (ግዕዝ)",
  'Ezel (ዕዝል)',
  'Araray (አራራይ)',
  'Begena / Traditional',
  'Tizita',
  'Bati',
  'Ambassel',
  'Anchihoye',
  'Modern Choir / Studio'
];

export const VOCAL_STYLES = [
  'Solo Zemari (ነጠላ ዘማሪ)',
  'Choir / Zemariyan (መዘምራን)',
  'Duet / Group',
  'Male Vocal',
  'Female Vocal',
  'Congregational / A Cappella'
];

export const MEZMUR_LANGUAGES = [
  'Amharic (አማርኛ)',
  "Ge'ez (ግዕዝ)",
  "Amharic & Ge'ez",
  'Afaan Oromo',
  'Tigrigna (ትግርኛ)',
  'Other Ethiopian Regional',
  'Multilingual / English'
];

export const DEVOTIONAL_MOODS = [
  'Reverent & Contemplative (ተመስጦ)',
  'Joyful & Festive (ደስታና ምስጋና)',
  'Sorrowful & Lenten (ሐዘንና ንስሐ)',
  'Comforting & Peaceful (መጽናናት)',
  'Solemn Intercession (ምልጃ)'
];

export const MEZMUR_ERAS = [
  'Classical / Traditional (ቀደምት)',
  'Contemporary (ዘመናዊ)'
];

export const DEFAULT_COVER = 'brand/elm-default-cover.svg';

/**
 * Normalize comma-separated or array tags into a clean deduplicated string array.
 */
export function normalizeTags(rawTags) {
  const parts = Array.isArray(rawTags)
    ? rawTags
    : String(rawTags || '').split(/[,;|]+/);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const clean = String(part || '').trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Normalize an external streaming/listening URL (HTTP/HTTPS only).
 */
export function normalizeExternalUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  return /^https?:\/\//i.test(clean) ? clean : '';
}

/**
 * Create a stable, URL-safe ID slug from Amharic or Latin text.
 * Preserves Ethiopic Unicode characters (\u1200-\u137F) or falls back to a short hash
 * so distinct Amharic names never collapse to the same empty slug.
 */
export function slugifyId(text, fallbackPrefix = 'item') {
  const raw = String(text || '').trim().toLowerCase();
  if (!raw) return `${fallbackPrefix}_unknown`;

  const cleaned = raw
    .normalize('NFKC')
    .replace(/['"`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

  if (cleaned) return cleaned;

  // Deterministic FNV-1a hash fallback
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${fallbackPrefix}_${(hash >>> 0).toString(36)}`;
}

export function makeArtistId(artistName, artistEn = '') {
  const base = (artistEn && artistEn.trim()) || (artistName && artistName.trim()) || '';
  const low = base.toLowerCase();
  if (!base || low === 'unknown artist' || low === 'unknown zemari') return 'art_unknown';
  return `art_${slugifyId(base, 'art')}`;
}

export function isSingleAlbumName(albumName) {
  const clean = String(albumName || '').trim().toLowerCase();
  return !clean || clean === 'single' || clean === 'singles' || clean === 'my album';
}

export function makeAlbumId(artistId, albumTitle) {
  const aId = artistId || 'art_unknown';
  if (isSingleAlbumName(albumTitle)) {
    return `alb_${aId}_single`;
  }
  return `alb_${aId}_${slugifyId(albumTitle, 'alb')}`;
}

export function isCustomCover(cover) {
  return !!(cover && cover !== DEFAULT_COVER && !String(cover).endsWith('/elm-default-cover.svg'));
}

function normalizeCoverKey(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    return decodeURI(trimmed);
  } catch {
    return trimmed;
  }
}

export class CatalogSchema {
  /**
   * Normalize a raw track object into a consistent schema shape without mutating the original.
   */
  static normalizeTrack(track) {
    if (!track) return null;
    const artist = (track.artist || 'Unknown Zemari').trim();
    const artistEn = (track.artistEn || artist).trim();
    const album = (track.album || 'Single').trim() || 'Single';
    const artistId = track.artistId || makeArtistId(artist, artistEn);
    const albumId = track.albumId || makeAlbumId(artistId, album);
    const trackNumber = Number.isFinite(Number(track.trackNumber)) && Number(track.trackNumber) > 0
      ? Number(track.trackNumber)
      : null;
    const hymnCategory = (track.hymnCategory || track.genre || '').trim();
    const genre = (track.genre || hymnCategory || '').trim();

    return {
      ...track,
      title: (track.title || 'Untitled').trim(),
      titleEn: (track.titleEn || track.title || 'Untitled').trim(),
      artist,
      artistEn,
      artistId,
      album,
      albumId,
      genre,
      hymnCategory,
      liturgicalSeason: (track.liturgicalSeason || '').trim(),
      lrcEn: typeof track.lrcEn === 'string' ? track.lrcEn.trim() : '',
      feastOrDedication: (track.feastOrDedication || '').trim(),
      zemaMode: (track.zemaMode || '').trim(),
      vocalStyle: (track.vocalStyle || '').trim(),
      language: (track.language || '').trim(),
      devotionalMood: (track.devotionalMood || '').trim(),
      era: (track.era || '').trim(),
      composer: (track.composer || '').trim(),
      scriptureReference: (track.scriptureReference || '').trim(),
      churchDebir: (track.churchDebir || '').trim(),
      externalUrl: normalizeExternalUrl(track.externalUrl),
      tags: normalizeTags(track.tags),
      trackNumber,
      year: track.year ? String(track.year).trim() : '',
      cover: track.cover || DEFAULT_COVER,
      albumCover: (track.albumCover || '').trim(),
      artistBio: (track.artistBio || '').trim(),
      artistCover: (track.artistCover || '').trim()
    };
  }

  /**
   * Resolve effective cover art for a Mezmur:
   * - Always use the Mezmur's own dedicated artwork if present (ignoring legacy
   *   copies of Zemari or Collection covers stored on `track.cover`).
   * - In 'player' mode (Lyrics page & Player): Zemari image -> Collection artwork -> ELM default.
   * - In 'card' mode (Home, Library, Search cards): ELM default (triggers Title ፊደላት typographic artwork).
   */
  static resolveTrackCover(track, catalogIndex = null, { mode = 'player' } = {}) {
    if (!track) return DEFAULT_COVER;

    const artist = (track.artist || 'Unknown Zemari').trim();
    const artistEn = (track.artistEn || artist).trim();
    const albumName = (track.album || 'Single').trim() || 'Single';
    const artistId = track.artistId || makeArtistId(artist, artistEn);
    const albumId = track.albumId || makeAlbumId(artistId, albumName);

    const artistObj = catalogIndex?.getArtist?.(artistId) || catalogIndex?.artistMap?.get?.(artistId) || null;
    const albumObj = catalogIndex?.getAlbum?.(albumId) || catalogIndex?.albumMap?.get?.(albumId) || null;

    const zemariCover = isCustomCover(track.artistCover)
      ? track.artistCover
      : (artistObj && isCustomCover(artistObj.explicitCover)
        ? artistObj.explicitCover
        : (artistObj && artistObj.hasExplicitCover && isCustomCover(artistObj.cover) ? artistObj.cover : ''));

    const collectionCover = isCustomCover(track.albumCover)
      ? track.albumCover
      : (albumObj && albumObj.hasExplicitCover && isCustomCover(albumObj.cover) && (!albumObj.isSingle || albumObj.hasExplicitCover)
        ? albumObj.cover
        : '');

    const rawCover = isCustomCover(track.cover) ? track.cover : '';
    const rawKey = normalizeCoverKey(rawCover);
    const zemariKey = normalizeCoverKey(zemariCover);
    const collectionKey = normalizeCoverKey(collectionCover);
    const isInheritedLegacyCover = rawKey && (
      (zemariKey && rawKey === zemariKey) ||
      (collectionKey && rawKey === collectionKey)
    );

    if (rawCover && !isInheritedLegacyCover) {
      return rawCover;
    }

    if (mode === 'card') return DEFAULT_COVER;

    // 'player' mode: 1. Zemari image, 2. Collection artwork, 3. ELM default
    if (zemariCover) return zemariCover;
    if (collectionCover) return collectionCover;
    return DEFAULT_COVER;
  }

  /**
   * Build a unified, relational index of Artists -> Albums -> Tracks
   * by merging optional Firestore artist/album records with all tracks.
   */
  static buildCatalogIndex(tracks = [], firestoreArtists = [], firestoreAlbums = []) {
    const artistMap = new Map();
    const albumMap = new Map();
    const explicitArtistCovers = new Map();
    const explicitAlbumCovers = new Set();

    // 1. Seed from explicit Firestore artist records
    for (const a of (firestoreArtists || [])) {
      if (!a || !a.id) continue;
      if (isCustomCover(a.cover)) explicitArtistCovers.set(a.id, a.cover);
      artistMap.set(a.id, {
        id: a.id,
        name: (a.name || a.nameEn || 'Unknown Zemari').trim(),
        nameEn: (a.nameEn || a.name || '').trim(),
        bio: (a.bio || '').trim(),
        cover: a.cover || DEFAULT_COVER,
        explicitCover: isCustomCover(a.cover) ? a.cover : '',
        hasExplicitCover: isCustomCover(a.cover),
        genres: new Set(Array.isArray(a.genres) ? a.genres.filter(Boolean) : []),
        prefixes: normalizeTags(a.prefixes),
        tracks: [],
        albumIds: new Set()
      });
    }

    // 2. Seed from explicit Firestore album records
    for (const alb of (firestoreAlbums || [])) {
      if (!alb || !alb.id) continue;
      const artistId = alb.artistId || makeArtistId(alb.artistName || alb.artist || '');
      const hasExp = isCustomCover(alb.cover);
      if (hasExp) explicitAlbumCovers.add(alb.id);
      albumMap.set(alb.id, {
        id: alb.id,
        title: (alb.title || 'Single').trim(),
        artistId,
        artistName: (alb.artistName || alb.artist || 'Unknown Zemari').trim(),
        year: alb.year ? String(alb.year).trim() : '',
        cover: alb.cover || DEFAULT_COVER,
        hasExplicitCover: hasExp,
        genre: (alb.genre || '').trim(),
        isSingle: Boolean(alb.isSingle) || isSingleAlbumName(alb.title),
        tracks: []
      });
    }

    // 3. Group all tracks into Artists and Albums
    const normalizedTracks = [];
    for (const raw of (tracks || [])) {
      const t = this.normalizeTrack(raw);
      if (!t) continue;
      normalizedTracks.push(t);

      // Ensure Artist entry exists (never inherit a Collection cover as the Zemari's image)
      const isSingle = isSingleAlbumName(t.album);
      const explicitAlb = albumMap.get(t.albumId);
      const rawTrackKey = normalizeCoverKey(t.cover);
      const isCollectionCoverOnTrack = !isSingle && Boolean(rawTrackKey) && (
        (t.albumCover && rawTrackKey === normalizeCoverKey(t.albumCover)) ||
        (explicitAlb && isCustomCover(explicitAlb.cover) && rawTrackKey === normalizeCoverKey(explicitAlb.cover))
      );
      let artist = artistMap.get(t.artistId);
      if (!artist) {
        const hasExpArtist = isCustomCover(t.artistCover);
        const initialCover = hasExpArtist
          ? t.artistCover
          : (isCollectionCoverOnTrack ? DEFAULT_COVER : t.cover);
        artist = {
          id: t.artistId,
          name: t.artist,
          nameEn: t.artistEn,
          bio: t.artistBio || '',
          cover: initialCover,
          explicitCover: hasExpArtist ? t.artistCover : '',
          hasExplicitCover: hasExpArtist,
          genres: new Set(),
          prefixes: normalizeTags(t.artistPrefixes),
          tracks: [],
          albumIds: new Set()
        };
        artistMap.set(t.artistId, artist);
      } else {
        if (!artist.bio && t.artistBio) {
          artist.bio = t.artistBio;
        }
        if (!explicitArtistCovers.has(artist.id) && isCustomCover(t.artistCover)) {
          artist.cover = t.artistCover;
          artist.explicitCover = t.artistCover;
          artist.hasExplicitCover = true;
        } else if (!isCustomCover(artist.cover) && isCustomCover(t.cover) && !isCollectionCoverOnTrack) {
          artist.cover = t.cover;
        }
        if ((!artist.nameEn || artist.nameEn === artist.name) && t.artistEn && t.artistEn !== t.artist) {
          artist.nameEn = t.artistEn;
        }
        if ((!artist.prefixes || artist.prefixes.length === 0) && Array.isArray(t.artistPrefixes) && t.artistPrefixes.length > 0) {
          artist.prefixes = normalizeTags(t.artistPrefixes);
        }
      }
      if (t.genre) artist.genres.add(t.genre);
      artist.tracks.push(t);
      artist.albumIds.add(t.albumId);

      // Ensure Album entry exists
      let album = albumMap.get(t.albumId);
      const trackAlbCover = isCustomCover(t.albumCover) ? t.albumCover : '';
      if (!album) {
        const initialAlbCover = trackAlbCover || (isSingle ? DEFAULT_COVER : t.cover);
        album = {
          id: t.albumId,
          title: t.album,
          artistId: t.artistId,
          artistName: artist.name,
          year: t.year || '',
          cover: initialAlbCover,
          hasExplicitCover: Boolean(trackAlbCover),
          genre: t.genre || '',
          isSingle,
          tracks: []
        };
        albumMap.set(t.albumId, album);
      } else {
        if (!album.hasExplicitCover && trackAlbCover) {
          album.cover = trackAlbCover;
          album.hasExplicitCover = true;
        } else if (!album.isSingle && !isCustomCover(album.cover) && isCustomCover(t.cover)) {
          album.cover = t.cover;
        }
        if (!album.year && t.year) album.year = t.year;
        if (!album.genre && t.genre) album.genre = t.genre;
      }
      album.tracks.push(t);
    }

    // 4. Finalize Artist & Album summaries and sort tracks inside albums
    const albums = Array.from(albumMap.values())
      .filter(alb => alb.tracks.length > 0)
      .map(alb => {
        alb.tracks.sort((a, b) => {
          const an = a.trackNumber ?? Number.MAX_SAFE_INTEGER;
          const bn = b.trackNumber ?? Number.MAX_SAFE_INTEGER;
          if (an !== bn) return an - bn;
          return (a.title || '').localeCompare(b.title || '');
        });
        const parentArtist = artistMap.get(alb.artistId);
        let resolvedAlbCover = alb.cover;
        if (!isCustomCover(resolvedAlbCover)) {
          if (alb.isSingle) {
            const firstCustom = alb.tracks.find(tr => isCustomCover(tr.cover));
            if (firstCustom) resolvedAlbCover = firstCustom.cover;
          }
          if (!isCustomCover(resolvedAlbCover) && parentArtist && isCustomCover(parentArtist.explicitCover || parentArtist.cover)) {
            resolvedAlbCover = parentArtist.explicitCover || parentArtist.cover;
          }
        }
        return {
          ...alb,
          cover: resolvedAlbCover || DEFAULT_COVER,
          trackCount: alb.tracks.length
        };
      })
      .sort((a, b) => {
        if (a.isSingle !== b.isSingle) return a.isSingle ? 1 : -1;
        return (a.title || '').localeCompare(b.title || '');
      });

    const artists = Array.from(artistMap.values())
      .filter(art => art.tracks.length > 0)
      .map(art => {
        const artistAlbums = albums.filter(alb => alb.artistId === art.id);
        return {
          id: art.id,
          name: art.name,
          nameEn: art.nameEn,
          bio: art.bio || '',
          cover: art.cover || DEFAULT_COVER,
          explicitCover: art.explicitCover || '',
          hasExplicitCover: Boolean(art.hasExplicitCover),
          genres: Array.from(art.genres),
          prefixes: normalizeTags(art.prefixes),
          tracks: art.tracks,
          trackCount: art.tracks.length,
          albums: artistAlbums,
          albumCount: artistAlbums.filter(a => !a.isSingle).length
        };
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    // Re-index finalized objects for O(1) lookup
    const finalArtistMap = new Map(artists.map(a => [a.id, a]));
    const finalAlbumMap = new Map(albums.map(a => [a.id, a]));

    return {
      artists,
      albums,
      tracks: normalizedTracks,
      artistMap: finalArtistMap,
      albumMap: finalAlbumMap,
      getArtist: (id) => finalArtistMap.get(id) || null,
      getAlbum: (id) => finalAlbumMap.get(id) || null,
      getAlbumsByArtist: (artistId) => albums.filter(a => a.artistId === artistId),
      getTracksByArtist: (artistId) => finalArtistMap.get(artistId)?.tracks || [],
      getTracksByAlbum: (albumId) => finalAlbumMap.get(albumId)?.tracks || []
    };
  }
}
