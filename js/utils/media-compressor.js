/**
 * Client-Side Media Compressor (Audio -> 96-128 kbps MP3, Cover -> <=800px WebP/JPEG)
 * Reduces Cloudflare R2 storage & bandwidth usage before uploading.
 */

const LOSSLESS_EXT_RE = /\.(wav|flac|aiff|aif|alac|pcm)$/i;
const LOSSLESS_MIME_RE = /audio\/(wav|x-wav|wave|flac|x-flac|aiff|x-aiff|pcm)/i;

export function formatBytesCompact(bytes = 0) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function chooseTargetBitrateKbps(durationSec = 0) {
  const dur = Number(durationSec) || 0;
  return dur > 420 ? 96 : 128;
}

export function shouldCompressAudio({ bytes = 0, durationSec = 0, mimeType = '', fileName = '' } = {}) {
  const size = Number(bytes) || 0;
  const dur = Number(durationSec) || 0;
  const isLossless = LOSSLESS_MIME_RE.test(mimeType || '') || LOSSLESS_EXT_RE.test(fileName || '');

  if (size <= 0) return { compress: false, reason: 'empty', isLossless };
  if (isLossless) return { compress: true, reason: 'lossless', isLossless: true };
  if (size > 10 * 1024 * 1024) return { compress: true, reason: 'large_file', isLossless: false };
  if (dur > 0) {
    const kbps = (size * 8) / (dur * 1000);
    if (kbps > 145) {
      return { compress: true, reason: 'high_bitrate', estimatedKbps: Math.round(kbps), isLossless: false };
    }
    return { compress: false, reason: 'already_compact', estimatedKbps: Math.round(kbps), isLossless: false };
  }
  if (size > 4 * 1024 * 1024) {
    return { compress: true, reason: 'unknown_bitrate_large', isLossless: false };
  }
  return { compress: false, reason: 'small_lossy', isLossless: false };
}

function floatToInt16PCM(floatChannel) {
  const len = floatChannel.length;
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, floatChannel[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

function replaceFileExt(name, newExt) {
  const base = String(name || 'track').replace(/\.[^/.]+$/, '');
  return `${base || 'track'}.${newExt}`;
}

async function normalizeTo44100(audioBuffer) {
  const targetRate = 44100;
  const targetChannels = audioBuffer.numberOfChannels >= 2 ? 2 : 1;
  if (audioBuffer.sampleRate === targetRate && audioBuffer.numberOfChannels <= 2) {
    return audioBuffer;
  }
  const OfflineCtx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!OfflineCtx) return audioBuffer;

  const length = Math.max(1, Math.ceil(audioBuffer.duration * targetRate));
  const offline = new OfflineCtx(targetChannels, length, targetRate);
  const src = offline.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offline.destination);
  src.start(0);
  return await offline.startRendering();
}

/**
 * Compresses large or lossless audio files to 96-128 kbps MP3 in the browser.
 * Safely falls back to the original file if already compact or unsupported.
 */
export async function compressAudioForUpload(fileOrBlob, { fileName = '', onProgress = null } = {}) {
  const originalBytes = fileOrBlob?.size || 0;
  const resolvedName = fileName || fileOrBlob?.name || 'track.mp3';
  const originalMime = fileOrBlob?.type || 'audio/mpeg';

  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!fileOrBlob || !AudioCtx || typeof fileOrBlob.arrayBuffer !== 'function') {
    return {
      blob: fileOrBlob,
      fileName: resolvedName,
      contentType: originalMime,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false,
      reason: 'no_audio_ctx'
    };
  }

  let audioCtx = null;
  try {
    const rawBuffer = await fileOrBlob.arrayBuffer();
    audioCtx = new AudioCtx();
    const decoded = await audioCtx.decodeAudioData(rawBuffer.slice(0));
    const decision = shouldCompressAudio({
      bytes: originalBytes,
      durationSec: decoded.duration,
      mimeType: originalMime,
      fileName: resolvedName
    });

    if (!decision.compress) {
      return {
        blob: fileOrBlob,
        fileName: resolvedName,
        contentType: originalMime,
        originalBytes,
        compressedBytes: originalBytes,
        compressed: false,
        durationSec: decoded.duration,
        reason: decision.reason
      };
    }

    if (typeof onProgress === 'function') onProgress(5);
    const normalized = await normalizeTo44100(decoded);
    const channels = normalized.numberOfChannels >= 2 ? 2 : 1;
    const sampleRate = normalized.sampleRate || 44100;
    const targetKbps = chooseTargetBitrateKbps(normalized.duration);

    const { Mp3Encoder } = await import('../libs/lamejs.esm.js');
    const encoder = new Mp3Encoder(channels, sampleRate, targetKbps);

    const leftPcm = floatToInt16PCM(normalized.getChannelData(0));
    const rightPcm = channels === 2 ? floatToInt16PCM(normalized.getChannelData(1)) : null;

    const blockSize = 1152;
    const totalSamples = leftPcm.length;
    const mp3Chunks = [];
    let frameCounter = 0;

    for (let i = 0; i < totalSamples; i += blockSize) {
      const leftChunk = leftPcm.subarray(i, i + blockSize);
      const encoded = rightPcm
        ? encoder.encodeBuffer(leftChunk, rightPcm.subarray(i, i + blockSize))
        : encoder.encodeBuffer(leftChunk);
      if (encoded && encoded.length > 0) {
        mp3Chunks.push(new Uint8Array(encoded));
      }
      frameCounter++;
      if (frameCounter % 24 === 0) {
        if (typeof onProgress === 'function') {
          const pct = Math.min(96, 10 + Math.round((i / totalSamples) * 86));
          onProgress(pct);
        }
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const tail = encoder.flush();
    if (tail && tail.length > 0) {
      mp3Chunks.push(new Uint8Array(tail));
    }

    const mp3Blob = new Blob(mp3Chunks, { type: 'audio/mpeg' });
    const shouldKeepCompressed = decision.isLossless
      ? mp3Blob.size < originalBytes
      : mp3Blob.size < originalBytes * 0.92;

    if (!shouldKeepCompressed || mp3Blob.size === 0) {
      return {
        blob: fileOrBlob,
        fileName: resolvedName,
        contentType: originalMime,
        originalBytes,
        compressedBytes: originalBytes,
        compressed: false,
        durationSec: decoded.duration,
        reason: 'not_smaller'
      };
    }

    if (typeof onProgress === 'function') onProgress(100);
    return {
      blob: mp3Blob,
      fileName: replaceFileExt(resolvedName, 'mp3'),
      contentType: 'audio/mpeg',
      originalBytes,
      compressedBytes: mp3Blob.size,
      compressed: true,
      bitrateKbps: targetKbps,
      durationSec: decoded.duration,
      reason: decision.reason
    };
  } catch (err) {
    console.warn('Audio compression skipped (using original file):', err?.message || err);
    return {
      blob: fileOrBlob,
      fileName: resolvedName,
      contentType: originalMime,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false,
      reason: 'decode_error'
    };
  } finally {
    if (audioCtx && typeof audioCtx.close === 'function') {
      audioCtx.close().catch(() => {});
    }
  }
}

/**
 * Resizes & compresses cover artwork to <=800px WebP/JPEG before R2 upload.
 */
export async function compressCoverImage(fileOrBlob, { fileName = '', maxSize = 800, quality = 0.82 } = {}) {
  const originalBytes = fileOrBlob?.size || 0;
  const resolvedName = fileName || fileOrBlob?.name || 'cover.jpg';
  const originalMime = fileOrBlob?.type || 'image/jpeg';

  if (!fileOrBlob || originalMime === 'image/svg+xml' || /\.svg$/i.test(resolvedName)) {
    return {
      blob: fileOrBlob,
      fileName: resolvedName,
      contentType: originalMime,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  }

  if (typeof document === 'undefined') {
    return {
      blob: fileOrBlob,
      fileName: resolvedName,
      contentType: originalMime,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  }

  let objectUrl = null;
  try {
    let source = null;
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === 'function') {
      source = await createImageBitmap(fileOrBlob);
      width = source.width;
      height = source.height;
    } else {
      objectUrl = URL.createObjectURL(fileOrBlob);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = objectUrl;
      });
      width = source.naturalWidth || source.width;
      height = source.naturalHeight || source.height;
    }

    if (!width || !height) {
      return {
        blob: fileOrBlob,
        fileName: resolvedName,
        contentType: originalMime,
        originalBytes,
        compressedBytes: originalBytes,
        compressed: false
      };
    }

    const scale = Math.min(1, maxSize / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0, targetW, targetH);

    if (typeof source.close === 'function') source.close();

    const encodeCanvas = (mime) => new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality);
    });

    let outBlob = await encodeCanvas('image/webp');
    let outExt = 'webp';
    if (!outBlob || outBlob.type !== 'image/webp') {
      outBlob = await encodeCanvas('image/jpeg');
      outExt = 'jpg';
    }

    if (outBlob && (outBlob.size < originalBytes * 0.92 || scale < 1)) {
      return {
        blob: outBlob,
        fileName: replaceFileExt(resolvedName, outExt),
        contentType: outBlob.type || `image/${outExt}`,
        originalBytes,
        compressedBytes: outBlob.size,
        compressed: true
      };
    }

    return {
      blob: fileOrBlob,
      fileName: resolvedName,
      contentType: originalMime,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  } catch (err) {
    console.warn('Cover compression skipped (using original image):', err?.message || err);
    return {
      blob: fileOrBlob,
      fileName: resolvedName,
      contentType: originalMime,
      originalBytes,
      compressedBytes: originalBytes,
      compressed: false
    };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
