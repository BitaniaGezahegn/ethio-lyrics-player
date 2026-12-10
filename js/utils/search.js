import { LyricsParser } from '../lyrics-parser.js';

const ETHIOPIC_HOMOPHONE_MAP = new Map([
  // ሀ / ሐ / ኀ family -> ሀ family (including 1st/4th order ሀ/ሃ)
  ['ሃ', 'ሀ'],
  ['ሐ', 'ሀ'], ['ሑ', 'ሁ'], ['ሒ', 'ሂ'], ['ሓ', 'ሀ'], ['ሔ', 'ሄ'], ['ሕ', 'ህ'], ['ሖ', 'ሆ'], ['ሗ', 'ኋ'],
  ['ኀ', 'ሀ'], ['ኁ', 'ሁ'], ['ኂ', 'ሂ'], ['ኃ', 'ሀ'], ['ኄ', 'ሄ'], ['ኅ', 'ህ'], ['ኾ', 'ሆ'],
  // ሰ / ሠ family -> ሰ family
  ['ሠ', 'ሰ'], ['ሡ', 'ሱ'], ['ሢ', 'ሲ'], ['ሣ', 'ሳ'], ['ሤ', 'ሴ'], ['ሥ', 'ስ'], ['ሦ', 'ሶ'], ['ሧ', 'ሷ'],
  // አ / ዐ family -> አ family (including 1st/4th order አ/ኣ/ዓ)
  ['ኣ', 'አ'],
  ['ዐ', 'አ'], ['ዑ', 'ኡ'], ['ዒ', 'ኢ'], ['ዓ', 'አ'], ['ዔ', 'ኤ'], ['ዕ', 'እ'], ['ዖ', 'ኦ'],
  // ጸ / ፀ family -> ጸ family
  ['ፀ', 'ጸ'], ['ፁ', 'ጹ'], ['ፂ', 'ጺ'], ['ፃ', 'ጻ'], ['ፄ', 'ጼ'], ['ፅ', 'ጽ'], ['ፆ', 'ጾ']
]);

function normalizeEthiopicHomophones(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    out += ETHIOPIC_HOMOPHONE_MAP.get(ch) || ch;
  }
  return out;
}

/**
 * Normalize text for case-insensitive bilingual (Amharic + Latin) matching,
 * folding Amharic/Ge'ez homophonous characters (ሞክሼ ፊደላት) into canonical forms.
 * @param {string} value
 * @returns {string}
 */
export function normalizeSearchText(value) {
  if (!value || typeof value !== 'string') return '';
  return normalizeEthiopicHomophones(
    value
      .normalize('NFC')
      .toLowerCase()
  )
    .replace(/[\u2018\u2019\u201c\u201d'".,!?()[\]{}:;/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Search parsed lyrics (or raw plain text fallback) for a matching lyric line.
 * @param {object} track
 * @param {string} normalizedQuery
 * @returns {{ text: string, time: number, lineIndex: number } | null}
 */
export function findMatchingLyricSnippet(track, normalizedQuery) {
  const rawLyrics = (typeof track?.lrc === 'string' && track.lrc.trim())
    ? track.lrc
    : (typeof track?.lyrics === 'string' ? track.lyrics : '');
  if (!track || !normalizedQuery || !rawLyrics.trim()) {
    return null;
  }

  const parsed = LyricsParser.parse(rawLyrics);
  if (parsed.length > 0) {
    for (let i = 0; i < parsed.length; i++) {
      const line = parsed[i];
      if (!line.text) continue;
      if (normalizeSearchText(line.text).includes(normalizedQuery)) {
        return {
          text: line.text.trim(),
          time: Number.isFinite(line.time) ? line.time : 0,
          lineIndex: i
        };
      }
    }
    return null;
  }

  const rawLines = rawLyrics.split(/\r?\n/);
  for (let i = 0; i < rawLines.length; i++) {
    const clean = rawLines[i].replace(/\[[^\]]*\]/g, '').trim();
    if (!clean) continue;
    if (normalizeSearchText(clean).includes(normalizedQuery)) {
      return { text: clean, time: 0, lineIndex: i };
    }
  }

  // Fallback: search English transliteration lyrics (track.lrcEn)
  const rawLrcEn = typeof track?.lrcEn === 'string' ? track.lrcEn.trim() : '';
  if (rawLrcEn) {
    const parsedEn = LyricsParser.parse(rawLrcEn);
    if (parsedEn.length > 0) {
      for (let i = 0; i < parsedEn.length; i++) {
        const line = parsedEn[i];
        if (!line.text) continue;
        if (normalizeSearchText(line.text).includes(normalizedQuery)) {
          return {
            text: line.text.trim(),
            time: Number.isFinite(line.time) ? line.time : 0,
            lineIndex: i
          };
        }
      }
    } else {
      const enLines = rawLrcEn.split(/\r?\n/).map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).filter(Boolean);
      for (let i = 0; i < enLines.length; i++) {
        if (normalizeSearchText(enLines[i]).includes(normalizedQuery)) {
          const matchedTime = parsed[i] && Number.isFinite(parsed[i].time) ? parsed[i].time : 0;
          return { text: enLines[i], time: matchedTime, lineIndex: i };
        }
      }
    }
  }
  return null;
}

/**
 * Score and match Mezmurs across bilingual fields (title, titleEn, artist, artistEn, album,
 * hymnCategory, liturgicalSeason, feastOrDedication, zemaMode, language, scriptureReference, churchDebir, tags)
 * as well as full-text LRC/plain lyrics lines.
 *
 * @param {Array<object>} tracks
 * @param {string} query
 * @param {{ limit?: number }} [options]
 * @returns {{
 *   query: string,
 *   normalizedQuery: string,
 *   results: Array<{ track: object, score: number, matchType: string, matchedLyric: { text: string, time: number, lineIndex: number } | null }>,
 *   artists: Array<{ name: string, subtitle: string, count: number, cover: string }>,
 *   albums: Array<{ name: string, artist: string, count: number, cover: string }>
 * }}
 */
export function searchCatalog(tracks, query, options = {}) {
  const list = Array.isArray(tracks) ? tracks : [];
  const rawQuery = String(query || '').trim();
  const normalizedQuery = normalizeSearchText(rawQuery);
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : list.length;

  if (!normalizedQuery) {
    return { query: rawQuery, normalizedQuery: '', results: [], artists: [], albums: [] };
  }

  const terms = normalizedQuery.split(' ').filter(Boolean);
  const scored = [];
  const artistMap = new Map();
  const albumMap = new Map();

  for (const track of list) {
    if (!track) continue;

    const title = normalizeSearchText(track.title);
    const titleEn = normalizeSearchText(track.titleEn);
    const artist = normalizeSearchText(track.artist);
    const artistEn = normalizeSearchText(track.artistEn);
    const album = normalizeSearchText(track.album);
    const genre = normalizeSearchText(track.hymnCategory || track.genre);
    const tags = Array.isArray(track.tags) ? normalizeSearchText(track.tags.join(' ')) : normalizeSearchText(track.tags);
    const hymnMeta = normalizeSearchText([
      track.liturgicalSeason,
      track.feastOrDedication,
      track.zemaMode,
      track.vocalStyle,
      track.language,
      track.devotionalMood,
      track.era,
      track.composer,
      track.scriptureReference,
      track.churchDebir
    ].filter(Boolean).join(' '));

    let score = 0;
    let matchType = '';
    let matchedLyric = null;

    if (title === normalizedQuery || titleEn === normalizedQuery) {
      score = 120;
      matchType = 'title';
    } else if (title.startsWith(normalizedQuery) || titleEn.startsWith(normalizedQuery)) {
      score = 100;
      matchType = 'title';
    } else if (title.includes(normalizedQuery) || titleEn.includes(normalizedQuery)) {
      score = 84;
      matchType = 'title';
    } else if (artist === normalizedQuery || artistEn === normalizedQuery) {
      score = 80;
      matchType = 'artist';
    } else if (artist.includes(normalizedQuery) || artistEn.includes(normalizedQuery)) {
      score = 68;
      matchType = 'artist';
    } else if (album && album.includes(normalizedQuery)) {
      score = 56;
      matchType = 'album';
    } else if ((genre && genre.includes(normalizedQuery)) || (tags && tags.includes(normalizedQuery)) || (hymnMeta && hymnMeta.includes(normalizedQuery))) {
      score = 44;
      matchType = 'genre';
    } else if (terms.length > 1) {
      const combined = `${title} ${titleEn} ${artist} ${artistEn} ${album} ${genre} ${hymnMeta} ${tags}`;
      if (terms.every((t) => combined.includes(t))) {
        score = 52;
        matchType = 'title';
      }
    }

    if (score === 0) {
      matchedLyric = findMatchingLyricSnippet(track, normalizedQuery);
      if (matchedLyric) {
        score = 34;
        matchType = 'lyrics';
      }
    }

    if (score > 0) {
      scored.push({ track, score, matchType, matchedLyric });
    }

    if (artist.includes(normalizedQuery) || artistEn.includes(normalizedQuery)) {
      const key = (track.artistEn || track.artist || 'Unknown Zemari').trim().toLowerCase();
      if (!artistMap.has(key)) {
        artistMap.set(key, {
          name: track.artist || track.artistEn || 'Unknown Zemari',
          subtitle: track.artistEn && track.artistEn !== track.artist ? track.artistEn : '',
          count: 0,
          cover: track.cover || ''
        });
      }
      const entry = artistMap.get(key);
      entry.count += 1;
      if (!entry.cover && track.cover) entry.cover = track.cover;
    }

    if (album && album !== 'single' && album.includes(normalizedQuery)) {
      const key = `${(track.album || '').trim().toLowerCase()}__${(track.artist || '').trim().toLowerCase()}`;
      if (!albumMap.has(key)) {
        albumMap.set(key, {
          name: track.album,
          artist: track.artist || track.artistEn || '',
          count: 0,
          cover: track.cover || ''
        });
      }
      const entry = albumMap.get(key);
      entry.count += 1;
      if (!entry.cover && track.cover) entry.cover = track.cover;
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.track.title || '').localeCompare(b.track.title || '');
  });

  const artists = Array.from(artistMap.values()).sort((a, b) => b.count - a.count).slice(0, 6);
  const albums = Array.from(albumMap.values()).sort((a, b) => b.count - a.count).slice(0, 6);

  return {
    query: rawQuery,
    normalizedQuery,
    results: scored.slice(0, limit),
    artists,
    albums
  };
}
