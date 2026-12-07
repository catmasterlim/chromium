// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Runs at document start in the page's ordinary world. The embedder supplies
// a private native callback restricted to official skip controls. No extension
// APIs, remote scripts, cookies, or external filter downloads are used.
(() => {
  'use strict';
  const host = location.hostname;
  if (location.protocol !== 'https:' ||
      !['youtube.com', 'youtube-nocookie.com'].some(
          domain => host === domain || host.endsWith('.' + domain))) return;
  const key = Symbol.for('simpbrowser.youtube.v1');
  if (window[key]) return;
  const moduleVersion = 10;

  const storageKey = 'simpbrowser.youtube.settings.v1';
  const qualities = [
    ['auto', '자동', 0], ['tiny', '144p', 144],
    ['small', '240p', 240], ['medium', '360p', 360],
    ['large', '480p', 480], ['hd720', '720p', 720],
    ['hd1080', '1080p', 1080], ['hd1440', '1440p', 1440],
    ['hd2160', '2160p (4K)', 2160], ['hd2880', '2880p', 2880],
    ['highres', '최고 화질', 4320],
  ];
  const heights = new Map(qualities.map(([id, , height]) => [id, height]));
  let settings = { quality: 'hd1080', ads: false, autoSkip: true, muteAds: false,
    forceSeek: false, hidePopups: true, captureVideo: false, mergeAV: true, adOptionsVersion: 1,
    showControls: false, diagnostics: true, savePanel: 'closed' };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && heights.has(saved.quality)) settings.quality = saved.quality;
    // Older profiles bundled blocking, seeking and muting under one switch.
    // Keep their quality/UI preferences, but require opting into those actions.
    if (saved?.adOptionsVersion === 1) {
      for (const name of ['ads', 'autoSkip', 'muteAds', 'forceSeek', 'hidePopups', 'captureVideo', 'mergeAV']) {
        if (typeof saved[name] === 'boolean') settings[name] = saved[name];
      }
    }
    if (saved && typeof saved.showControls === 'boolean') {
      settings.showControls = saved.showControls;
    }
    if (saved && typeof saved.diagnostics === 'boolean') settings.diagnostics = saved.diagnostics;
    if (['open', 'mini', 'closed'].includes(saved?.savePanel)) settings.savePanel = saved.savePanel;
  } catch {}  // Storage can be unavailable in third-party/private frames.
  const stats = { blockedRequests: 0, nativeBlockedRequests: 0,
    cleanedResponses: 0, skippedAds: 0, observedAdResources: 0,
    playbackErrors: 0, responseParseErrors: 0 };
  const diagnosticKey = 'simpbrowser.youtube.diagnostics.v1';
  const eventTypes = new Set(['request_blocked', 'native_blocked', 'response_cleaned',
    'response_parse_error', 'ad_started', 'ad_ended', 'ad_still_active',
    'ad_skipped', 'media_error', 'media_stalled', 'ad_resource_observed', 'ad_image_hidden']);
  const transports = new Set(['fetch', 'xhr', 'beacon', 'img', 'script', 'iframe',
    'link', 'css', 'other', 'button', 'seek']);
  const events = [];
  const lastEvents = new Map();
  let flushPending = false;
  let lastNativeCount = 0;
  let wasAd = false;
  let adStartedAt = 0;
  function persistDiagnostics() {
    if (!settings.diagnostics) return;
    try { sessionStorage.setItem(diagnosticKey, JSON.stringify({ events })); } catch {}
  }
  // Only fixed event names and bounded numbers survive a reload. No URLs,
  // request bodies, video IDs, page titles, cookies, or response text are stored.
  try {
    if (settings.diagnostics) {
      const saved = JSON.parse(sessionStorage.getItem(diagnosticKey));
      for (const event of (Array.isArray(saved?.events) ? saved.events : []).slice(-128)) {
        if (!eventTypes.has(event?.type) || !Number.isFinite(event.at)) continue;
        events.push({ type: event.type, at: event.at,
          count: Math.max(0, Math.min(1000000, Number(event.count) || 0)),
          code: Math.max(0, Math.min(4, Number(event.code) || 0)),
          transport: transports.has(event.transport) ? event.transport : 'other' });
      }
    } else { sessionStorage.removeItem(diagnosticKey); }
  } catch {}
  function record(type, count = 1, transport = 'other', code = 0) {
    if (!settings.diagnostics || !eventTypes.has(type)) return;
    const at = Date.now();
    if (!Number.isFinite(at)) return;
    const eventKey = type + ':' + transport;
    const interval = type === 'ad_still_active' ? 10000 : 1000;
    if (at - (lastEvents.get(eventKey) || 0) < interval) return;
    lastEvents.set(eventKey, at);
    events.push({ type, at, count: Math.min(1000000, Math.max(0, count)),
      transport: transports.has(transport) ? transport : 'other',
      code: Math.max(0, Math.min(4, Number(code) || 0)) });
    if (events.length > 128) events.shift();
    if (!flushPending) {
      flushPending = true;
      setTimeout(() => {
        flushPending = false;
        persistDiagnostics();
      }, 1000);
    }
  }
  function diagnostics() {
    return { version: 1, scope: 'youtube-ad-diagnostics', enabled: settings.diagnostics,
      moduleVersion,
      settings: { ads: settings.ads, autoSkip: settings.autoSkip, muteAds: settings.muteAds,
        forceSeek: settings.forceSeek, hidePopups: settings.hidePopups,
        captureVideo: settings.captureVideo, mergeAV: settings.mergeAV,
        quality: settings.quality },
      counters: { ...stats }, events: events.map(event => ({ ...event })) };
  }
  function clearDiagnostics() {
    events.length = 0;
    lastEvents.clear();
    try { sessionStorage.removeItem(diagnosticKey); } catch {}
  }
  function syncPolicy() {
    const root = document.documentElement;
    if (!root) return;
    const skipPolicy = settings.autoSkip ? 'on' : 'off';
    if (root.getAttribute('data-simpbrowser-auto-skip') !== skipPolicy) {
      root.setAttribute('data-simpbrowser-auto-skip', skipPolicy);
    }
    const policy = settings.ads ? 'on' : 'off';
    if (root.getAttribute('data-simpbrowser-ad-policy') !== policy) {
      root.setAttribute('data-simpbrowser-ad-policy', policy);
    }
    const count = Math.min(1000000, Math.max(0,
        Number(root.getAttribute('data-simpbrowser-native-blocks')) || 0));
    if (count > lastNativeCount) {
      stats.nativeBlockedRequests += count - lastNativeCount;
      record('native_blocked', count - lastNativeCount);
    }
    lastNativeCount = count;
  }
  let selectedQuality = '';
  let currentQuality = '';
  let playerReference;
  let lastQualityAttempt = -Infinity;
  let lastAdAction = 0;
  let adPlayback;
  let pendingSkip;
  let clickedSkipButton;
  let lastServerCheck = -Infinity;
  let serverAd = false;
  let scheduled = false;
  let ui;
  let sheet;
  let popupSheet;
  // Video saving: when explicitly enabled (reload required), copies the exact
  // segments the page appends to MediaSource buffers. Nothing is downloaded
  // beyond what the player already fetched, and nothing leaves the browser
  // until the user presses a save button. Segments are grouped by their
  // initialization segment so quality/format switches do not corrupt a file.
  const capture = { tracks: [], bytes: 0, limit: 2 * 1024 ** 3, full: false,
    protected: false, videoId: '', lastAppendAt: -Infinity };
  const captureEntries = new WeakMap();
  function currentVideoId() {
    try {
      const url = new URL(location.href);
      return url.searchParams.get('v') ||
          url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1] || url.pathname;
    } catch { return ''; }
  }
  function resetCapture() {
    for (const entry of capture.tracks) {
      entry.groups.length = 0;
      entry.current = null;
      entry.ranges.length = 0;
    }
    capture.bytes = 0;
    capture.full = false;
    capture.protected = false;
    capture.videoId = currentVideoId();
  }
  function isInitSegment(bytes) {
    if (bytes.length < 8) return false;
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
    return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  }
  // Length of the initialization part of an appended chunk: everything before
  // the first WebM Cluster or MP4 moof. Players may append init and media together.
  function initLength(bytes) {
    if (bytes[0] === 0x1a) {
      for (let i = 4; i <= bytes.length - 4; i++) {
        if (bytes[i] === 0x1f && bytes[i + 1] === 0x43 && bytes[i + 2] === 0xb6 && bytes[i + 3] === 0x75) return i;
      }
      return bytes.length;
    }
    let pos = 0;
    while (pos + 8 <= bytes.length) {
      const size = bytes[pos] * 0x1000000 + (bytes[pos + 1] << 16) + (bytes[pos + 2] << 8) + bytes[pos + 3];
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      if (type === 'moof' || size < 8) return pos;
      pos += size;
    }
    return Math.min(pos, bytes.length);
  }
  function sameBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function mergeRanges(ranges, start, end) {
    if (!(end > start)) return;
    ranges.push([start, end]);
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1] + 0.05) last[1] = Math.max(last[1], range[1]);
      else merged.push([...range]);
    }
    ranges.splice(0, ranges.length, ...merged);
  }
  function captureAppend(entry, data) {
    if (capture.full || wasAd) return;
    if (capture.videoId !== currentVideoId()) resetCapture();
    const view = data instanceof ArrayBuffer ? new Uint8Array(data) :
        ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
    if (!view || !view.byteLength) return;
    if (capture.bytes + view.byteLength > capture.limit) { capture.full = true; return; }
    const copy = view.slice();
    if (isInitSegment(copy)) {
      const init = copy.subarray(0, initLength(copy));
      entry.current = entry.groups.find(group => sameBytes(group.init, init)) || null;
      if (!entry.current) {
        entry.current = { mime: entry.mime, init, chunks: [init], bytes: init.byteLength };
        entry.groups.push(entry.current);
        capture.bytes += init.byteLength;
      }
      if (init.byteLength === copy.byteLength) return;
      const media = copy.subarray(init.byteLength);
      entry.current.chunks.push(media);
      entry.current.bytes += media.byteLength;
      capture.bytes += media.byteLength;
      capture.lastAppendAt = performance.now();
      return;
    }
    if (!entry.current) {
      entry.current = { mime: entry.mime, init: null, chunks: [], bytes: 0 };
      entry.groups.push(entry.current);
    }
    entry.current.chunks.push(copy);
    entry.current.bytes += copy.byteLength;
    capture.bytes += copy.byteLength;
    capture.lastAppendAt = performance.now();
  }
  if (settings.captureVideo) {
    const sourceProto = window.MediaSource?.prototype;
    const nativeAdd = sourceProto?.addSourceBuffer;
    const nativeAppend = window.SourceBuffer?.prototype.appendBuffer;
    if (typeof nativeAdd === 'function' && typeof nativeAppend === 'function') {
      capture.videoId = currentVideoId();
      sourceProto.addSourceBuffer = function addSourceBuffer(type) {
        const buffer = Reflect.apply(nativeAdd, this, arguments);
        try {
          const mime = String(type).split(';')[0].trim().toLowerCase();
          const kind = mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : '';
          if (kind) {
            const entry = { kind, mime, groups: [], current: null, ranges: [] };
            captureEntries.set(buffer, entry);
            capture.tracks.push(entry);
            buffer.addEventListener('updateend', () => {
              if (!entry.groups.length) return;
              try {
                for (let i = 0; i < buffer.buffered.length; i++) {
                  mergeRanges(entry.ranges, buffer.buffered.start(i), buffer.buffered.end(i));
                }
              } catch {}
            });
          }
        } catch {}
        return buffer;
      };
      SourceBuffer.prototype.appendBuffer = function appendBuffer(data) {
        const entry = captureEntries.get(this);
        if (entry) { try { captureAppend(entry, data); } catch {} }
        return Reflect.apply(nativeAppend, this, arguments);
      };
      document.addEventListener('encrypted', () => { capture.protected = true; }, true);
    }
  }
  // ---- Lossless audio/video merging (no re-encoding) ----
  // Supports WebM+WebM -> WebM, MP4+MP4 -> MP4 and MP4 video + WebM Opus
  // audio -> MP4 (Opus in ISO BMFF). Every function returns null when the
  // input does not have the expected structure, so callers can fall back to
  // separate files instead of writing a corrupt merge.
  const ebml = { header: 0x1a45dfa3, segment: 0x18538067, info: 0x1549a966,
    tracks: 0x1654ae6b, cluster: 0x1f43b675, trackEntry: 0xae, trackNumber: 0xd7,
    codecId: 0x86, codecPrivate: 0x63a2, timecode: 0xe7, simpleBlock: 0xa3,
    blockGroup: 0xa0, block: 0xa1, timecodeScale: 0x2ad7b1, position: 0xa7, prevSize: 0xab };
  function concatBytes(chunks, total) {
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
    return out;
  }
  function partsLength(parts) { return parts.reduce((sum, part) => sum + part.byteLength, 0); }
  function readVint(bytes, pos, keepMarker) {
    const first = bytes[pos];
    if (first === undefined || first === 0) return null;
    let length = 1;
    let mask = 0x80;
    while (!(first & mask)) { length++; mask >>= 1; }
    if (pos + length > bytes.length) return null;
    let value = keepMarker ? first : first & (mask - 1);
    let unknown = (first & (mask - 1)) === mask - 1;
    for (let i = 1; i < length; i++) {
      value = value * 256 + bytes[pos + i];
      if (bytes[pos + i] !== 0xff) unknown = false;
    }
    return { value, length, unknown };
  }
  function readElement(bytes, pos) {
    const id = readVint(bytes, pos, true);
    if (!id || id.length > 4) return null;
    const size = readVint(bytes, pos + id.length, false);
    if (!size) return null;
    const start = pos + id.length + size.length;
    return { id: id.value, headerStart: pos, start, end: size.unknown ? -1 : start + size.value };
  }
  function ebmlChildren(bytes, start, end) {
    const list = [];
    let pos = start;
    while (pos < end) {
      const element = readElement(bytes, pos);
      if (!element || element.end < 0 || element.end > end) break;
      list.push(element);
      pos = element.end;
    }
    return list;
  }
  function readUint(bytes, element) {
    let value = 0;
    for (let i = element.start; i < element.end; i++) value = value * 256 + bytes[i];
    return value;
  }
  function findPattern(bytes, pattern, from) {
    outer: for (let i = from; i <= bytes.length - pattern.length; i++) {
      for (let j = 0; j < pattern.length; j++) if (bytes[i + j] !== pattern[j]) continue outer;
      return i;
    }
    return -1;
  }
  const clusterId = [0x1f, 0x43, 0xb6, 0x75];
  function encodeId(id) {
    const out = [];
    for (let value = id; value > 0; value = Math.floor(value / 256)) out.unshift(value % 256);
    return new Uint8Array(out);
  }
  function encodeSize(value) {
    const out = new Uint8Array(8);
    let rest = value;
    for (let i = 7; i > 0; i--) { out[i] = rest % 256; rest = Math.floor(rest / 256); }
    out[0] = 0x01;
    return out;
  }
  function uintBytes(value) {
    const out = [];
    let rest = value;
    do { out.unshift(rest % 256); rest = Math.floor(rest / 256); } while (rest > 0);
    return new Uint8Array(out);
  }
  function ebmlElement(id, parts) { return [encodeId(id), encodeSize(partsLength(parts)), ...parts]; }
  function parseWebm(bytes) {
    const header = readElement(bytes, 0);
    if (!header || header.id !== ebml.header || header.end < 0) return null;
    const segment = readElement(bytes, header.end);
    if (!segment || segment.id !== ebml.segment) return null;
    const result = { bytes, header: bytes.subarray(0, header.end), info: null, tracks: null,
      scale: 1000000, clusters: [] };
    const seen = new Set();
    let pos = segment.start;
    while (pos < bytes.length) {
      const element = readElement(bytes, pos);
      if (!element) break;
      let end = element.end;
      if (end < 0 || end > bytes.length) {
        if (element.id !== ebml.cluster) break;
        const next = findPattern(bytes, clusterId, element.start);
        end = next < 0 ? bytes.length : next;
      }
      if (element.id === ebml.info) {
        result.info = bytes.subarray(element.headerStart, end);
        for (const child of ebmlChildren(bytes, element.start, end)) {
          if (child.id === ebml.timecodeScale) result.scale = readUint(bytes, child);
        }
      } else if (element.id === ebml.tracks) {
        result.tracks = { start: element.start, end };
      } else if (element.id === ebml.cluster) {
        const time = ebmlChildren(bytes, element.start, end).find(child => child.id === ebml.timecode);
        const value = time ? readUint(bytes, time) : null;
        if (value !== null && !seen.has(value)) {
          seen.add(value);
          result.clusters.push({ time: value, start: element.start, end });
        }
      }
      pos = end;
    }
    result.clusters.sort((a, b) => a.time - b.time);
    return result;
  }
  function webmTrack(parsed) {
    if (!parsed?.tracks) return null;
    const entry = ebmlChildren(parsed.bytes, parsed.tracks.start, parsed.tracks.end)
        .find(child => child.id === ebml.trackEntry);
    if (!entry) return null;
    const fields = ebmlChildren(parsed.bytes, entry.start, entry.end);
    const number = fields.find(field => field.id === ebml.trackNumber);
    return { fields, number: number ? readUint(parsed.bytes, number) : 1 };
  }
  function patchBlock(bytes, element, source, target) {
    const track = readVint(bytes, element.start, false);
    if (!track || track.value !== source || source === target) {
      return bytes.subarray(element.headerStart, element.end);
    }
    const copy = bytes.slice(element.headerStart, element.end);
    const offset = element.start - element.headerStart;
    copy.fill(0, offset, offset + track.length);
    copy[offset + track.length - 1] = target;
    copy[offset] |= 0x80 >> (track.length - 1);
    return copy;
  }
  function clusterParts(bytes, cluster, source, target) {
    const parts = [];
    for (const child of ebmlChildren(bytes, cluster.start, cluster.end)) {
      if (child.id === ebml.position || child.id === ebml.prevSize) continue;
      if (child.id === ebml.simpleBlock) parts.push(patchBlock(bytes, child, source, target));
      else if (child.id === ebml.blockGroup) {
        parts.push(...ebmlElement(ebml.blockGroup, ebmlChildren(bytes, child.start, child.end)
            .map(item => item.id === ebml.block ? patchBlock(bytes, item, source, target) :
                bytes.subarray(item.headerStart, item.end))));
      } else parts.push(bytes.subarray(child.headerStart, child.end));
    }
    return ebmlElement(ebml.cluster, parts);
  }
  function mergeWebm(videoBytes, audioBytes) {
    const video = parseWebm(videoBytes);
    const audio = parseWebm(audioBytes);
    const videoTrack = webmTrack(video);
    const audioTrack = webmTrack(audio);
    if (!videoTrack || !audioTrack || !video.clusters.length || !audio.clusters.length ||
        video.scale !== audio.scale) return null;
    const entry = (parsed, track, number) => ebmlElement(ebml.trackEntry, track.fields.flatMap(field =>
        field.id === ebml.trackNumber ? ebmlElement(ebml.trackNumber, [uintBytes(number)]) :
            [parsed.bytes.subarray(field.headerStart, field.end)]));
    const parts = [video.header,
      new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])];
    if (video.info) parts.push(video.info);
    parts.push(...ebmlElement(ebml.tracks, [...entry(video, videoTrack, 1), ...entry(audio, audioTrack, 2)]));
    const clusters = [
      ...video.clusters.map(cluster => ({ cluster, parsed: video, source: videoTrack.number, target: 1 })),
      ...audio.clusters.map(cluster => ({ cluster, parsed: audio, source: audioTrack.number, target: 2 })),
    ].sort((a, b) => a.cluster.time - b.cluster.time || a.target - b.target);
    for (const item of clusters) {
      parts.push(...clusterParts(item.parsed.bytes, item.cluster, item.source, item.target));
    }
    return { parts, type: 'video/webm', extension: 'webm' };
  }

  const u32 = (bytes, pos) => bytes[pos] * 0x1000000 + (bytes[pos + 1] << 16) +
      (bytes[pos + 2] << 8) + bytes[pos + 3];
  function setU32(bytes, pos, value) {
    bytes[pos] = value >>> 24; bytes[pos + 1] = (value >>> 16) & 255;
    bytes[pos + 2] = (value >>> 8) & 255; bytes[pos + 3] = value & 255;
  }
  function readBoxes(bytes, start, end) {
    const list = [];
    let pos = start;
    while (pos + 8 <= end) {
      let size = u32(bytes, pos);
      let header = 8;
      if (size === 1) {
        if (pos + 16 > end) break;
        size = u32(bytes, pos + 8) * 2 ** 32 + u32(bytes, pos + 12);
        header = 16;
      } else if (size === 0) size = end - pos;
      if (size < header || pos + size > end) break;
      list.push({ type: String.fromCharCode(...bytes.subarray(pos + 4, pos + 8)),
        start: pos, content: pos + header, end: pos + size });
      pos += size;
    }
    return list;
  }
  const childBox = (bytes, box, type) => box && readBoxes(bytes, box.content, box.end).find(item => item.type === type);
  function mp4Box(type, parts) {
    const head = new Uint8Array(8);
    setU32(head, 0, 8 + partsLength(parts));
    for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i);
    return [head, ...parts];
  }
  function fullBox(type, version, flags, payload) {
    const head = new Uint8Array(4);
    setU32(head, 0, flags);
    head[0] = version;
    return mp4Box(type, [head, ...payload]);
  }
  function words(...values) {
    const out = new Uint8Array(values.length * 4);
    values.forEach((value, index) => setU32(out, index * 4, value >>> 0));
    return out;
  }
  const flat = parts => concatBytes(parts, partsLength(parts));
  function trackIdOffset(trak) {
    const tkhd = childBox(trak, { content: 8, end: trak.length }, 'tkhd');
    return tkhd ? tkhd.content + (trak[tkhd.content] === 1 ? 20 : 12) : -1;
  }
  function withoutChild(box, type) {
    const kids = readBoxes(box, 8, box.length).filter(item => item.type !== type);
    return flat(mp4Box(String.fromCharCode(...box.subarray(4, 8)),
        kids.map(item => box.subarray(item.start, item.end))));
  }
  function mp4Track(bytes) {
    const top = readBoxes(bytes, 0, bytes.length);
    const ftyp = top.find(item => item.type === 'ftyp');
    const moov = top.find(item => item.type === 'moov');
    if (!moov) return null;
    const kids = readBoxes(bytes, moov.content, moov.end);
    const mvhd = kids.find(item => item.type === 'mvhd');
    const traks = kids.filter(item => item.type === 'trak');
    const trex = childBox(bytes, kids.find(item => item.type === 'mvex'), 'trex');
    const mdhd = childBox(bytes, childBox(bytes, traks[0], 'mdia'), 'mdhd');
    if (!mvhd || traks.length !== 1 || !trex || !mdhd) return null;
    const timescale = u32(bytes, mdhd.content + (bytes[mdhd.content] === 1 ? 20 : 12));
    if (!timescale) return null;
    const fragments = [];
    const seen = new Set();
    for (let i = 0; i < top.length - 1; i++) {
      if (top[i].type !== 'moof' || top[i + 1].type !== 'mdat') continue;
      const moof = top[i];
      const moofKids = readBoxes(bytes, moof.content, moof.end);
      const mfhd = moofKids.find(item => item.type === 'mfhd');
      const trafs = moofKids.filter(item => item.type === 'traf');
      const tfhd = childBox(bytes, trafs[0], 'tfhd');
      const tfdt = childBox(bytes, trafs[0], 'tfdt');
      if (!mfhd || trafs.length !== 1 || !tfhd || !tfdt) return null;
      if (bytes[tfhd.content + 3] & 1) return null;  // Absolute offsets cannot be moved.
      const decode = bytes[tfdt.content] === 1 ?
          u32(bytes, tfdt.content + 4) * 2 ** 32 + u32(bytes, tfdt.content + 8) : u32(bytes, tfdt.content + 4);
      if (seen.has(decode)) continue;
      seen.add(decode);
      fragments.push({ seconds: decode / timescale, moof: bytes.slice(moof.start, moof.end),
        sequenceOffset: mfhd.content + 4 - moof.start, trackOffset: tfhd.content + 4 - moof.start,
        mdat: [bytes.subarray(top[i + 1].start, top[i + 1].end)] });
    }
    if (!fragments.length) return null;
    return { ftyp: ftyp && bytes.subarray(ftyp.start, ftyp.end), mvhd: bytes.slice(mvhd.start, mvhd.end),
      trak: bytes.slice(traks[0].start, traks[0].end), trex: bytes.slice(trex.start, trex.end),
      movieTimescale: u32(bytes, mvhd.content + (bytes[mvhd.content] === 1 ? 20 : 12)), fragments };
  }
  function opusDuration(frame) {
    if (!frame.length) return 960;
    const config = frame[0] >> 3;
    const size = config < 12 ? [480, 960, 1920, 2880][config & 3] :
        config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
    const code = frame[0] & 3;
    return size * (code === 0 ? 1 : code < 3 ? 2 : (frame[1] & 0x3f) || 1);
  }
  // Converts a WebM Opus track into an ISO BMFF track (Opus Sample Entry + dOps).
  function opusTrack(parsed) {
    const track = webmTrack(parsed);
    if (!track) return null;
    const field = id => track.fields.find(item => item.id === id);
    const codec = field(ebml.codecId);
    const privateData = field(ebml.codecPrivate);
    if (!codec || !privateData ||
        String.fromCharCode(...parsed.bytes.subarray(codec.start, codec.end)) !== 'A_OPUS') return null;
    const head = parsed.bytes.subarray(privateData.start, privateData.end);
    if (head.length < 19 || String.fromCharCode(...head.subarray(0, 8)) !== 'OpusHead') return null;
    const channels = head[9];
    const preSkip = head[10] | head[11] << 8;
    const rate = (head[12] | head[13] << 8 | head[14] << 16 | head[15] << 24) >>> 0;
    const dOps = new Uint8Array([0, channels, preSkip >> 8, preSkip & 255, rate >>> 24,
      (rate >>> 16) & 255, (rate >>> 8) & 255, rate & 255, head[17], head[16], head[18],
      ...(head[18] ? head.subarray(19) : [])]);
    const sampleEntry = mp4Box('Opus', [new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0,
      0, channels, 0, 16, 0, 0, 0, 0, 0xbb, 0x80, 0, 0]), ...mp4Box('dOps', [dOps])]);
    const matrix = words(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
    const trak = flat(mp4Box('trak', [
      ...fullBox('tkhd', 0, 3, [words(0, 0, 2, 0, 0, 0, 0, 0), new Uint8Array([1, 0, 0, 0]), matrix, words(0, 0)]),
      ...mp4Box('mdia', [
        ...fullBox('mdhd', 0, 0, [words(0, 0, 48000, 0), new Uint8Array([0x55, 0xc4, 0, 0])]),
        ...fullBox('hdlr', 0, 0, [words(0), new Uint8Array([0x73, 0x6f, 0x75, 0x6e]), words(0, 0, 0),
          new TextEncoder().encode('SoundHandler\0')]),
        ...mp4Box('minf', [
          ...fullBox('smhd', 0, 0, [words(0)]),
          ...mp4Box('dinf', [...fullBox('dref', 0, 0, [words(1), ...fullBox('url ', 0, 1, [])])]),
          ...mp4Box('stbl', [
            ...fullBox('stsd', 0, 0, [words(1), ...sampleEntry]),
            ...fullBox('stts', 0, 0, [words(0)]), ...fullBox('stsc', 0, 0, [words(0)]),
            ...fullBox('stsz', 0, 0, [words(0, 0)]), ...fullBox('stco', 0, 0, [words(0)]),
          ]),
        ]),
      ]),
    ]));
    const trex = flat(fullBox('trex', 0, 0, [words(2, 1, 0, 0, 0)]));
    const fragments = [];
    const bytes = parsed.bytes;
    for (const cluster of parsed.clusters) {
      const blocks = [];
      for (const child of ebmlChildren(bytes, cluster.start, cluster.end)) {
        if (child.id === ebml.simpleBlock) blocks.push(child);
        else if (child.id === ebml.blockGroup) {
          blocks.push(...ebmlChildren(bytes, child.start, child.end).filter(item => item.id === ebml.block));
        }
      }
      const frames = [];
      let first = null;
      for (const block of blocks) {
        const number = readVint(bytes, block.start, false);
        if (!number || number.value !== track.number) continue;
        const headerEnd = block.start + number.length + 3;
        if ((bytes[headerEnd - 1] >> 1) & 3) return null;  // Laced Opus blocks are not used by players.
        const relative = ((bytes[block.start + number.length] << 8) | bytes[block.start + number.length + 1]) << 16 >> 16;
        if (first === null) first = cluster.time + relative;
        frames.push(bytes.subarray(headerEnd, block.end));
      }
      if (!frames.length) continue;
      const decode = Math.max(0, Math.round(first * parsed.scale * 48 / 1e6));
      const samples = frames.flatMap(frame => [opusDuration(frame), frame.byteLength]);
      const moof = flat(mp4Box('moof', [
        ...fullBox('mfhd', 0, 0, [words(0)]),
        ...mp4Box('traf', [
          ...fullBox('tfhd', 0, 0x20000, [words(2)]),
          ...fullBox('tfdt', 1, 0, [words(Math.floor(decode / 2 ** 32), decode % 2 ** 32)]),
          ...fullBox('trun', 0, 0x301, [words(frames.length, 0, ...samples)]),
        ]),
      ]));
      setU32(moof, 84, moof.length + 8);
      fragments.push({ seconds: decode / 48000, moof, sequenceOffset: 20, trackOffset: 44,
        mdat: mp4Box('mdat', frames) });
    }
    if (!fragments.length) return null;
    return { ftyp: null, mvhd: null, trak, trex, movieTimescale: 0, fragments };
  }
  function mergeMp4(video, audio) {
    if (!video || !audio) return null;
    const videoTrak = video.trak.slice();
    let audioTrak = audio.movieTimescale === video.movieTimescale ? audio.trak.slice() :
        withoutChild(audio.trak, 'edts');
    const videoOffset = trackIdOffset(videoTrak);
    const audioOffset = trackIdOffset(audioTrak);
    if (videoOffset < 0 || audioOffset < 0) return null;
    setU32(videoTrak, videoOffset, 1);
    setU32(audioTrak, audioOffset, 2);
    const videoTrex = video.trex.slice();
    const audioTrex = audio.trex.slice();
    setU32(videoTrex, 12, 1);
    setU32(audioTrex, 12, 2);
    const mvhd = video.mvhd.slice();
    setU32(mvhd, mvhd.length - 4, 3);
    const parts = [video.ftyp || flat(mp4Box('ftyp', [new TextEncoder().encode('isom'), words(512),
      new TextEncoder().encode('isomiso6mp41')])),
    ...mp4Box('moov', [mvhd, videoTrak, audioTrak, ...mp4Box('mvex', [videoTrex, audioTrex])])];
    const fragments = [
      ...video.fragments.map(fragment => ({ fragment, track: 1 })),
      ...audio.fragments.map(fragment => ({ fragment, track: 2 })),
    ].sort((a, b) => a.fragment.seconds - b.fragment.seconds || a.track - b.track);
    let sequence = 1;
    for (const { fragment, track } of fragments) {
      const moof = fragment.moof.slice();
      setU32(moof, fragment.sequenceOffset, sequence++);
      setU32(moof, fragment.trackOffset, track);
      parts.push(moof, ...fragment.mdat);
    }
    return { parts, type: 'video/mp4', extension: 'mp4' };
  }
  function mergeCapture(videoGroup, audioGroup) {
    if (!videoGroup?.init || !audioGroup?.init) return { error: '초기화 데이터가 없어 합칠 수 없습니다' };
    const video = concatBytes(videoGroup.chunks, videoGroup.bytes);
    const audio = concatBytes(audioGroup.chunks, audioGroup.bytes);
    const videoWebm = videoGroup.mime.endsWith('/webm');
    const audioWebm = audioGroup.mime.endsWith('/webm');
    let merged = null;
    try {
      if (videoWebm && audioWebm) merged = mergeWebm(video, audio);
      else if (!videoWebm) merged = mergeMp4(mp4Track(video), audioWebm ? opusTrack(parseWebm(audio)) : mp4Track(audio));
      else return { error: 'WebM 영상과 MP4 오디오 조합은 자동으로 합칠 수 없습니다' };
    } catch { merged = null; }
    return merged || { error: '데이터 구조를 해석하지 못했습니다' };
  }
  function bestCaptureGroup(kind) {
    let best = null;
    for (const entry of capture.tracks) {
      if (entry.kind !== kind) continue;
      for (const group of entry.groups) if (!best || group.bytes > best.bytes) best = group;
    }
    return best;
  }
  function captureCoverage(kind, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    const ranges = [];
    for (const entry of capture.tracks) {
      if (entry.kind === kind) for (const [start, end] of entry.ranges) mergeRanges(ranges, start, end);
    }
    const covered = ranges.reduce((sum, [start, end]) =>
        sum + Math.max(0, Math.min(end, duration) - Math.max(start, 0)), 0);
    return Math.max(0, Math.min(1, covered / duration));
  }
  function captureFileName(kind, mime, extension) {
    const title = document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube\s*$/i, '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) ||
        'youtube-video';
    if (extension) return `${title}.${extension}`;
    const suffix = mime === 'audio/mp4' ? 'm4a' : mime.endsWith('/mp4') ? 'mp4' : 'webm';
    return `${title}.${kind}.${suffix}`;
  }
  function saveCapture(kind) {
    const video = document.querySelector('#movie_player video, video');
    if (capture.protected || video?.mediaKeys) return '보호된(DRM) 영상은 저장할 수 없습니다.';
    const group = bestCaptureGroup(kind);
    if (!group?.bytes) return kind === 'video' ? '수집된 영상 데이터가 없습니다.' : '수집된 오디오 데이터가 없습니다.';
    const download = (parts, type, name) => {
      const url = URL.createObjectURL(new Blob(parts, { type }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return name;
    };
    let reason = '';
    if (kind === 'video' && settings.mergeAV) {
      const audio = bestCaptureGroup('audio');
      const merged = audio?.bytes ? mergeCapture(group, audio) : { error: '수집된 오디오가 없습니다' };
      if (merged.parts) {
        return `${download(merged.parts, merged.type, captureFileName('', '', merged.extension))} (영상+오디오) 저장을 시작했습니다.`;
      }
      reason = `합치지 못했습니다(${merged.error}). 영상만 저장합니다. 오디오는 '오디오 저장'으로 받으세요. `;
    }
    return reason + `${download(group.chunks, group.mime, captureFileName(kind, group.mime))} 저장을 시작했습니다.`;
  }
  const status = () => ({ version: moduleVersion, nativeSkip: typeof simpbrowserNativeClick === 'function',
    ...settings, selectedQuality,
    currentQuality, ...stats, captureBytes: capture.bytes,
    captureVideoBytes: bestCaptureGroup('video')?.bytes || 0,
    captureAudioBytes: bestCaptureGroup('audio')?.bytes || 0 });
  Object.defineProperty(window, key, {
    value: Object.freeze({ getStatus: status, getDiagnostics: diagnostics }), configurable: false,
  });
  syncPolicy();

  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch {}
  }
  function asUrl(value) {
    try { return new URL(value instanceof Request ? value.url : value, location.href); }
    catch { return null; }
  }
  function isPlayerUrl(value) {
    const url = asUrl(value);
    return url && url.protocol === 'https:' &&
        (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com') ||
         url.hostname === 'youtube-nocookie.com' ||
         url.hostname.endsWith('.youtube-nocookie.com')) &&
        /^\/youtubei\/v1\/(?:player|next|get_watch|navigation\/resolve_url)\/?$/.test(url.pathname);
  }
  function isAdUrl(value) {
    const url = asUrl(value);
    if (!url || !/^https?:$/.test(url.protocol)) return false;
    if (['doubleclick.net', 'googlesyndication.com', 'googleadservices.com'].some(
        domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) {
      return true;
    }
    return (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com')) &&
        /^\/(?:pagead\/|api\/stats\/ads(?:\/|$))/.test(url.pathname);
  }
  function cleanPlayer(value, depth = 0) {
    if (!settings.ads || !value || typeof value !== 'object') return value;
    let removed = false;
    for (const name of ['adPlacements', 'playerAds', 'adSlots']) {
      if (Object.hasOwn(value, name)) {
        try { removed = delete value[name] || removed; } catch {}
      }
    }
    if (removed) {
      stats.cleanedResponses++;
      record('response_cleaned');
    }
    // Sanitize known player-response envelopes, not arbitrary similarly named
    // fields in unrelated application data. Bound depth and avoid cycles.
    if (depth < 2) {
      if (Array.isArray(value)) {
        for (const entry of value.slice(0, 100)) {
          if (entry && typeof entry === 'object') cleanPlayer(entry, depth + 1);
        }
      }
      for (const name of ['playerResponse', 'player_response']) {
        if (value[name] && value[name] !== value && typeof value[name] === 'object') {
          cleanPlayer(value[name], depth + 1);
        }
      }
      const prefetched = value.endpoint?.watchEndpoint?.unserializedPrefetchData?.playerResponse;
      if (prefetched && typeof prefetched === 'object' && prefetched !== value) {
        cleanPlayer(prefetched, depth + 1);
      }
    }
    return value;
  }
  function cleanText(text) {
    if (typeof text !== 'string') return text;
    const prefix = text.startsWith(")]}'") ? text.slice(0, text.indexOf('\n') + 1) : '';
    try {
      const value = JSON.parse(text.slice(prefix.length));
      const before = stats.cleanedResponses;
      cleanPlayer(value);
      return before === stats.cleanedResponses ? text : prefix + JSON.stringify(value);
    } catch {
      stats.responseParseErrors++;
      record('response_parse_error');
      return text;
    }
  }

  // Leave networking and bootstrap APIs untouched in automatic-click mode.
  if (settings.ads) {
    // The initial player response is assigned by YouTube's inline bootstrap.
    const initialName = 'ytInitialPlayerResponse';
    try {
      let initial = cleanPlayer(window[initialName]);
      const descriptor = Object.getOwnPropertyDescriptor(window, initialName);
      if (!descriptor || (descriptor.configurable && !descriptor.get && !descriptor.set)) {
        Object.defineProperty(window, initialName, {
          configurable: true, enumerable: true,
          get: () => initial,
          set: value => { initial = cleanPlayer(value); },
        });
      }
    } catch {}

    // Legacy bootstrap configurations can carry a separate encoded response.
    function cleanConfig(value) {
      const args = value?.config?.args;
      if (settings.ads && args && typeof args === 'object') {
        if (typeof args.player_response === 'string') args.player_response = cleanText(args.player_response);
        cleanPlayer(args.raw_player_response);
      }
      return value;
    }
    try {
      let config = cleanConfig(window.ytplayer);
      const descriptor = Object.getOwnPropertyDescriptor(window, 'ytplayer');
      if (!descriptor || (descriptor.configurable && !descriptor.get && !descriptor.set)) {
        Object.defineProperty(window, 'ytplayer', { configurable: true, enumerable: true,
          get: () => config, set: value => { config = cleanConfig(value); } });
      }
    } catch {}

    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
      window.fetch = async function(input, init) {
        if (!settings.ads) return Reflect.apply(nativeFetch, this, arguments);
        if (isAdUrl(input)) {
          const signal = init?.signal || (input instanceof Request ? input.signal : null);
          if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
          stats.blockedRequests++;
          record('request_blocked', 1, 'fetch');
          return new Response(null, { status: 204, statusText: 'No Content' });
        }
        const response = await Reflect.apply(nativeFetch, this, arguments);
        if (!isPlayerUrl(input) || !response.ok) return response;
        try {
          const original = await response.clone().text();
          const cleaned = cleanText(original);
          if (cleaned === original) return response;
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          headers.delete('content-encoding');
          const result = new Response(cleaned, {
            status: response.status, statusText: response.statusText, headers,
          });
          for (const name of ['url', 'redirected', 'type']) {
            Object.defineProperty(result, name, { value: response[name] });
          }
          return result;
        } catch { return response; }
      };
    }

    // Preserve native XHR events and synchronous/asynchronous behavior. Blocked
    // advertising requests resolve locally to {} instead of contacting a server.
    const xhr = XMLHttpRequest.prototype;
    const nativeOpen = xhr.open;
    xhr.open = function(method, url, ...rest) {
      if (settings.ads && isAdUrl(url)) {
        stats.blockedRequests++;
        record('request_blocked', 1, 'xhr');
        return nativeOpen.call(this, 'GET', 'data:application/json,%7B%7D',
            rest.length ? rest[0] : true);
      }
      return nativeOpen.call(this, method, url, ...rest);
    };
    const nativeBeacon = navigator.sendBeacon;
    if (typeof nativeBeacon === 'function') {
      navigator.sendBeacon = function(url, data) {
        if (settings.ads && isAdUrl(url)) {
          stats.blockedRequests++;
          record('request_blocked', 1, 'beacon');
          return true;
        }
        return Reflect.apply(nativeBeacon, this, arguments);
      };
    }
    for (const name of ['response', 'responseText']) {
      const descriptor = Object.getOwnPropertyDescriptor(xhr, name);
      if (!descriptor?.get || !descriptor.configurable) continue;
      Object.defineProperty(xhr, name, {
        ...descriptor,
        get() {
          const value = descriptor.get.call(this);
          if (!settings.ads || this.readyState !== 4 || !isPlayerUrl(this.responseURL)) {
            return value;
          }
          return typeof value === 'string' ? cleanText(value) : cleanPlayer(value);
        },
      });
    }
  }

  const adCss = `
    ytd-ad-slot-renderer, ytd-display-ad-renderer,
    ytd-promoted-sparkles-web-renderer, ytd-in-feed-ad-layout-renderer,
    ytd-action-companion-ad-renderer, ytd-player-legacy-desktop-watch-ads-renderer,
    #masthead-ad, #player-ads, .ytp-ad-overlay-container,
    .ytp-ad-text-overlay, .ytp-ad-image-overlay { display: none !important; }
  `;
  function installStyle() {
    if (!settings.ads || sheet) return;
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(adCss);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch { sheet = null; }
  }
  // Small promotional popups: in-player overlay banners, companion cards,
  // product/sponsor badges and Premium/promo mealbars. Hiding is purely
  // cosmetic: no requests, player data or playback state are changed.
  const popupCss = `
    .ytp-ad-overlay-container, .ytp-ad-overlay-slot, .ytp-ad-overlay-image,
    .ytp-ad-text-overlay, .ytp-ad-image-overlay, .ytp-ad-overlay-ad-info-dialog-container,
    .ytp-suggested-action, .ytp-featured-product, .ytp-paid-content-overlay,
    ytd-companion-slot-renderer, ytd-action-companion-ad-renderer,
    ytd-player-legacy-desktop-watch-ads-renderer, #player-ads,
    ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
    ytd-mealbar-promo-renderer, yt-mealbar-promo-renderer,
    tp-yt-paper-dialog:has(> ytd-mealbar-promo-renderer),
    ytd-popup-container tp-yt-paper-dialog:has(ytd-mealbar-promo-renderer),
    ytd-banner-promo-renderer, ytd-statement-banner-renderer,
    ytd-primetime-promo-renderer, ytd-brand-video-singleton-renderer,
    ytm-companion-ad-renderer, ytm-promoted-sparkles-web-renderer,
    ytm-mealbar-promo-renderer, ytm-paid-content-overlay-renderer
      { display: none !important; }
  `;
  function syncPopupStyle() {
    if (!popupSheet) {
      if (!settings.hidePopups) return;
      try {
        popupSheet = new CSSStyleSheet();
        popupSheet.replaceSync(popupCss);
      } catch { popupSheet = null; return; }
    }
    const adopted = document.adoptedStyleSheets;
    const present = adopted.includes(popupSheet);
    if (settings.hidePopups && !present) {
      document.adoptedStyleSheets = [...adopted, popupSheet];
    } else if (!settings.hidePopups && present) {
      document.adoptedStyleSheets = adopted.filter(item => item !== popupSheet);
    }
  }
  function desiredQuality(levels) {
    const available = levels.filter(id => heights.has(id) && id !== 'auto')
        .sort((a, b) => heights.get(b) - heights.get(a));
    if (!available.length) return '';
    return available.find(id => heights.get(id) <= heights.get(settings.quality)) ||
        available[available.length - 1];
  }
  function enforceQuality(player) {
    if (playerReference !== player) {
      playerReference = player;
      lastQualityAttempt = -Infinity;
    }
    try { currentQuality = player?.getPlaybackQuality?.() || ''; } catch {}
    if (settings.quality === 'auto') { selectedQuality = 'auto'; return; }
    if (typeof player?.getAvailableQualityLevels !== 'function') return;
    try {
      const levels = player.getAvailableQualityLevels();
      if (!Array.isArray(levels)) return;
      selectedQuality = desiredQuality(levels);
      if (!selectedQuality || currentQuality === selectedQuality ||
          performance.now() - lastQualityAttempt < 3000) return;
      lastQualityAttempt = performance.now();
      player.setPlaybackQualityRange?.(selectedQuality, selectedQuality);
      player.setPlaybackQuality?.(selectedQuality);
    } catch {}  // Player APIs are site internals and can change independently.
  }
  function readServerAd(player) {
    try { return player?.getStatsForNerds?.()?.debug_info?.startsWith('SSAP, AD') === true; }
    catch { return false; }
  }
  function availableSkipButton(player) {
    const selectors = [
      '.ytp-skip-ad-button', '.ytp-skip-ad-button-modern',
      '.ytp-ad-skip-button', '.ytp-ad-skip-button-modern',
      '.ytp-ad-skip-button-slot button', '.ytp-ad-skip-button-container button',
    ].join(',');
    const candidates = [...player.querySelectorAll(selectors)].map(node =>
      node.matches('button, [role="button"]') ? node :
          node.querySelector('button, [role="button"]') || node);
    // Limit label fallback to the player's advertising UI, never ordinary controls.
    for (const node of player.querySelectorAll('.ytp-ad-module button, .ytp-ad-module [role="button"]')) {
      const label = (node.getAttribute('aria-label') || node.textContent || '').trim();
      if (/^(?:skip(?:\s+ads?)?|(?:광고\s*)?건너뛰기)$/i.test(label)) candidates.push(node);
    }
    return candidates.find(button => !button.disabled &&
        !button.closest('[aria-disabled="true"], [aria-hidden="true"], [hidden], [inert]') &&
        button.getClientRects().length && getComputedStyle(button).visibility === 'visible' &&
        (typeof button.checkVisibility !== 'function' ||
         button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
  }
  function adActive(player) {
    if (!player) return false;
    if (availableSkipButton(player)) return true;
    if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) return true;
    if (performance.now() - lastServerCheck >= 1000) {
      lastServerCheck = performance.now();
      serverAd = readServerAd(player);
    }
    return serverAd;
  }
  function restoreAdPlayback() {
    if (!adPlayback) return;
    if (adPlayback.video.muted) adPlayback.video.muted = adPlayback.muted;
    adPlayback = null;
  }
  function cancelPendingSkip() {
    if (pendingSkip) clearTimeout(pendingSkip.timer);
    pendingSkip = null;
  }
  function queueSkip(player, button) {
    if (clickedSkipButton === button || pendingSkip?.button === button) return;
    cancelPendingSkip();
    const delay = Math.floor(Math.random() * 1301);
    const job = { player, button, timer: 0 };
    pendingSkip = job;
    job.timer = setTimeout(() => {
      if (pendingSkip !== job) return;
      pendingSkip = null;
      const current = document.querySelector('#movie_player, #player-container .html5-video-player');
      if (!settings.autoSkip || current !== player || !button.isConnected ||
          availableSkipButton(player) !== button) return;
      if (typeof simpbrowserNativeClick !== 'function' || !simpbrowserNativeClick(button)) return;
      clickedSkipButton = button;
      lastAdAction = performance.now();
      stats.skippedAds++;
      record('ad_skipped', 1, 'button');
      if (!adActive(player)) restoreAdPlayback();
      tick();
    }, delay);
  }
  function skipAd(player, active) {
    const available = player && active ? availableSkipButton(player) : null;
    if (!settings.autoSkip || !available || pendingSkip?.player !== player ||
        pendingSkip?.button !== available) cancelPendingSkip();
    if (!available) clickedSkipButton = null;
    if ((!settings.autoSkip && !settings.forceSeek && !settings.muteAds) || !player || !active) {
      restoreAdPlayback(); return;
    }
    const classAd = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
    const skip = availableSkipButton(player);
    // Revalidate the server marker immediately before acting: a cached marker
    // must never cause the following content segment to be skipped.
    if (!classAd && !skip && !readServerAd(player)) {
      serverAd = false;
      restoreAdPlayback();
      return;
    }
    const video = player.querySelector('video');
    if (adPlayback && (adPlayback.video !== video || !settings.muteAds)) restoreAdPlayback();
    if (settings.muteAds && video && !adPlayback) {
      adPlayback = { video, muted: video.muted };
      video.muted = true;
    }
    if (settings.autoSkip && skip) {
      queueSkip(player, skip);
      return;
    }
    if (!settings.forceSeek || performance.now() - lastAdAction < 350) return;
    if (!classAd) {
      try {
        const progress = player.getProgressState?.();
        if (Number.isFinite(progress?.duration) && progress.duration > 0 &&
            progress.current < progress.duration - 0.1 && typeof player.seekTo === 'function') {
          lastAdAction = performance.now();
          player.seekTo(progress.duration, true);
          stats.skippedAds++;
          record('ad_skipped', 1, 'other');
        }
      } catch {}
      return;
    }
    const badge = [...player.querySelectorAll('.ytp-ad-simple-ad-badge, .ytp-ad-duration-remaining, .ytp-ad-preview-container')]
        .some(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
    // Only seek a finite, positively identified ad, never an ordinary/live video.
    if (video && !video.seeking && Number.isFinite(video.duration) &&
        video.duration > 0 && (video.duration < 600 || badge) &&
        video.currentTime < video.duration - 0.1) {
      try {
        lastAdAction = performance.now();
        video.currentTime = video.duration;
        stats.skippedAds++;
        record('ad_skipped', 1, 'seek');
      } catch {}
    }
  }

  function mountUi() {
    if (!document.body || window !== window.top) return;
    if (ui) {
      if (!ui.host.isConnected) document.body.append(ui.host);
      return;
    }
    const host = document.createElement('div');
    host.id = 'simpbrowser-youtube-settings';
    host.hidden = !settings.showControls;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host([hidden]) { display:none !important; }
      :host { position:fixed; right:18px; bottom:88px; z-index:2147483646;
        font:13px/1.5 system-ui,sans-serif; color:#f1f5f9; color-scheme:dark; }
      button,select,input { font:inherit; } button,select { cursor:pointer; }
      button { padding:8px 12px; background:#172432; color:inherit;
        border:1px solid #426579; border-radius:10px; }
      section { width:344px; max-width:calc(100vw - 36px);
        max-height:calc(100vh - 180px); overflow-y:auto;
        box-sizing:border-box; padding:16px; margin-bottom:8px; background:#14202c;
        border:1px solid #426579; border-radius:14px; box-shadow:0 8px 30px #0007; }
      [hidden] { display:none; } h2 { font-size:16px; margin:0 0 14px; }
      label { display:block; margin:12px 0; } select { width:100%; margin-top:6px;
        padding:7px; background:#24384a; color:inherit; border:1px solid #527288;
        border-radius:6px; } p { color:#bccbd6; margin:10px 0 0; font-size:12px; }
      input { accent-color:#74d3c8; } :focus-visible { outline:2px solid #74d3c8; }
      summary { cursor:pointer; font-weight:600; padding:8px 0; }
      dl { display:grid; grid-template-columns:1fr auto; gap:6px 14px; margin:10px 0; }
      dt { color:#bccbd6; } dd { margin:0; font-variant-numeric:tabular-nums;
        color:#8fe3d8; font-weight:600; }
      ol { padding-left:18px; font-size:12px; color:#bccbd6; overflow-wrap:anywhere; }
      li { margin:7px 0; } .actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; }
    `;
    const section = document.createElement('section');
    section.hidden = true;
    section.id = 'preferences';
    section.setAttribute('aria-label', 'SimpBrowser 유튜브 설정');
    const heading = document.createElement('h2');
    heading.textContent = 'SimpBrowser · 유튜브';
    heading.tabIndex = -1;
    const statistics = document.createElement('details');
    statistics.open = true;
    statistics.id = 'statistics';
    const summary = document.createElement('summary');
    summary.textContent = '광고 차단 · 진단 통계';
    const statisticsNote = document.createElement('p');
    statisticsNote.textContent = '새로고침 전까지 누적한 수치입니다. 진단 기록은 이 탭의 최근 128건입니다.';
    const values = document.createElement('dl');
    const statisticNodes = new Map();
    for (const [id, text] of [
      ['total', '차단한 요청 합계'], ['blockedRequests', '페이지 요청 차단'],
      ['nativeBlockedRequests', '렌더러 요청 차단'],
      ['cleanedResponses', '광고 데이터 처리'], ['skippedAds', '광고 건너뛰기 시도'],
      ['observedAdResources', '광고 리소스 관찰'], ['playbackErrors', '영상 재생 오류'],
      ['responseParseErrors', '응답 해석 오류'], ['records', '진단 기록'],
    ]) {
      const term = document.createElement('dt');
      term.textContent = text;
      if (id === 'observedAdResources') {
        term.title = '관찰 건수는 광고 노출이나 차단 실패 건수가 아닙니다.';
      }
      const value = document.createElement('dd');
      value.dataset.stat = id;
      values.append(term, value);
      statisticNodes.set(id, value);
    }
    const resetStatistics = document.createElement('button');
    resetStatistics.id = 'reset-statistics';
    resetStatistics.type = 'button';
    resetStatistics.textContent = '페이지 수치 초기화';
    resetStatistics.addEventListener('click', () => {
      for (const name of Object.keys(stats)) stats[name] = 0;
      lastNativeCount = 0;
      document.documentElement?.setAttribute('data-simpbrowser-native-blocks', '0');
      tick();
    });
    statistics.append(summary, statisticsNote, values, resetStatistics);
    const label = document.createElement('label');
    label.textContent = '고정 화질';
    const select = document.createElement('select');
    select.setAttribute('aria-label', '고정 화질');
    for (const [id, text] of qualities) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = text;
      select.append(option);
    }
    select.value = settings.quality;
    select.addEventListener('change', () => {
      if (!heights.has(select.value)) return;
      settings.quality = select.value;
      selectedQuality = '';
      lastQualityAttempt = -Infinity;
      save();
      // Release a previously fixed range when the user selects automatic mode.
      if (settings.quality === 'auto') {
        try { playerReference?.setPlaybackQualityRange?.('auto', 'auto');
          playerReference?.setPlaybackQuality?.('auto'); } catch {}
      }
      tick();
    });
    label.append(select);
    const adsLabel = document.createElement('label');
    const ads = document.createElement('input');
    ads.type = 'checkbox';
    ads.checked = settings.ads;
    ads.setAttribute('aria-label', '광고 요청·데이터 차단');
    adsLabel.append(ads, document.createTextNode(' 광고 요청·데이터 차단 (변경 시 새로고침)'));
    ads.addEventListener('change', () => {
      settings.ads = ads.checked;
      save();
      syncPolicy();
      location.reload();
    });
    const playbackOptions = [];
    for (const [name, text] of [
      ['autoSkip', '공식 건너뛰기 버튼 자동 클릭'],
      ['muteAds', '광고 재생 중 음소거'],
      ['forceSeek', '광고 끝으로 강제 이동'],
      ['hidePopups', '작은 팝업 광고 숨김'],
    ]) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = settings[name];
      input.setAttribute('aria-label', text);
      input.dataset.option = name;
      input.addEventListener('change', () => {
        settings[name] = input.checked;
        save();
        if (name === 'muteAds' && !settings.muteAds) restoreAdPlayback();
        tick();
      });
      label.append(input, document.createTextNode(' ' + text));
      playbackOptions.push(label);
    }
    const note = document.createElement('p');
    note.textContent = '자동 클릭은 활성화된 건너뛰기 버튼을 0~1.3초 무작위 대기 후 누릅니다. 버튼이 없는 광고는 재생됩니다. 강제 이동은 재생에 영향을 줄 수 있습니다. 팝업 숨김은 영상 위 배너·스폰서 카드·프로모션 팝업을 화면에서만 숨깁니다. 설정은 이 사이트에 저장됩니다.';
    const state = document.createElement('p');
    state.setAttribute('aria-live', 'polite');
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'preferences');
    button.addEventListener('click', () => {
      section.hidden = !section.hidden;
      button.setAttribute('aria-expanded', String(!section.hidden));
      if (!section.hidden) {
        section.scrollTop = 0;
        heading.focus({ preventScroll: true });
        tick();
      }
    });
    shadow.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        section.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        button.focus();
      }
    });
    const diagnosticLabel = document.createElement('label');
    const diagnosticToggle = document.createElement('input');
    diagnosticToggle.type = 'checkbox';
    diagnosticToggle.setAttribute('aria-label', '로컬 진단 기록');
    diagnosticToggle.checked = settings.diagnostics;
    diagnosticLabel.append(diagnosticToggle, document.createTextNode(' 로컬 진단 기록'));
    diagnosticToggle.addEventListener('change', () => {
      settings.diagnostics = diagnosticToggle.checked;
      save();
      if (!settings.diagnostics) {
        clearDiagnostics();
      }
      tick();
    });
    const exportButton = document.createElement('button');
    exportButton.type = 'button';
    exportButton.textContent = '진단 JSON 저장';
    exportButton.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(diagnostics(), null, 2)],
          { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'simpbrowser-youtube-diagnostics.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    const diagnosticNote = document.createElement('p');
    diagnosticNote.textContent = `차단 모듈 v${moduleVersion} · 현재 탭에 최대 128건만 저장합니다. 주소·검색어·쿠키를 기록하거나 외부로 전송하지 않습니다.`;
    const recent = document.createElement('details');
    const recentSummary = document.createElement('summary');
    recentSummary.textContent = '최근 진단 이벤트';
    const recentList = document.createElement('ol');
    recentList.id = 'diagnostic-events';
    const recentEmpty = document.createElement('p');
    recent.append(recentSummary, recentEmpty, recentList);
    const clearRecords = document.createElement('button');
    clearRecords.id = 'clear-diagnostics';
    clearRecords.type = 'button';
    clearRecords.textContent = '진단 기록 삭제';
    clearRecords.addEventListener('click', () => { clearDiagnostics(); tick(); });
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(exportButton, clearRecords);
    const openSave = document.createElement('button');
    openSave.type = 'button';
    openSave.id = 'open-save-panel';
    openSave.textContent = '동영상 저장 창 열기 (Alt+Shift+S)';
    openSave.addEventListener('click', () => setSavePanel('open'));
    const saveActions = document.createElement('div');
    saveActions.className = 'actions';
    saveActions.append(openSave);
    section.append(heading, label, adsLabel, ...playbackOptions, note, saveActions, statistics, state,
        diagnosticLabel, recent, actions, diagnosticNote);
    shadow.append(style, section, button);
    document.body.append(host);
    ui = { host, button, section, state, statisticNodes, recentList, recentEmpty,
      recentSignature: '' };
  }
  // ---- Separate video-save popup with live status ----
  let savePanel;
  function setSavePanel(mode) {
    settings.savePanel = mode;
    save();
    mountSavePanel();
    if (!savePanel) return;
    savePanel.host.hidden = mode === 'closed';
    savePanel.body.hidden = mode !== 'open';
    savePanel.summary.hidden = mode !== 'mini';
    savePanel.minimize.textContent = mode === 'mini' ? '▢' : '–';
    savePanel.minimize.setAttribute('aria-label', mode === 'mini' ? '펼치기' : '최소화');
    savePanel.minimize.title = savePanel.minimize.getAttribute('aria-label');
    if (mode !== 'closed') renderSavePanel();
  }
  function mountSavePanel() {
    if (!document.body || window !== window.top) return;
    if (savePanel) {
      if (!savePanel.host.isConnected) document.body.append(savePanel.host);
      return;
    }
    const host = document.createElement('div');
    host.id = 'simpbrowser-video-save';
    host.hidden = settings.savePanel === 'closed';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host([hidden]) { display:none !important; }
      :host { position:fixed; left:18px; bottom:88px; z-index:2147483646;
        font:13px/1.5 system-ui,sans-serif; color:#f1f5f9; color-scheme:dark; }
      [hidden] { display:none !important; }
      .panel { width:330px; max-width:calc(100vw - 36px); max-height:calc(100vh - 120px);
        overflow-y:auto; box-sizing:border-box; background:#14202c; border:1px solid #426579;
        border-radius:14px; box-shadow:0 8px 30px #0007; }
      header { display:flex; align-items:center; gap:8px; padding:10px 10px 10px 14px; }
      h2 { flex:1; font-size:15px; margin:0; }
      .icon { width:28px; height:28px; padding:0; border-radius:8px; font-size:15px; line-height:1; }
      button,input { font:inherit; } button { cursor:pointer; padding:7px 11px; background:#172432;
        color:inherit; border:1px solid #426579; border-radius:10px; }
      button:disabled { opacity:.45; cursor:default; }
      button.primary { background:#1d5f58; border-color:#3fa497; }
      :focus-visible { outline:2px solid #74d3c8; } input { accent-color:#74d3c8; }
      .body { padding:0 14px 14px; } .summary { padding:0 14px 12px; color:#bccbd6; }
      .state { display:flex; align-items:center; gap:8px; font-weight:600; margin:2px 0 10px; }
      .dot { width:9px; height:9px; border-radius:50%; background:#7b8b97; flex:none; }
      .dot[data-tone="ok"] { background:#4ade80; box-shadow:0 0 0 3px #4ade8033; }
      .dot[data-tone="idle"] { background:#60a5fa; } .dot[data-tone="warn"] { background:#fbbf24; }
      .dot[data-tone="error"] { background:#f87171; }
      .bar { height:8px; border-radius:4px; background:#24384a; overflow:hidden; }
      .bar > div { height:100%; width:0; background:linear-gradient(90deg,#3fa497,#74d3c8);
        transition:width .4s; }
      .progress { display:flex; justify-content:space-between; font-size:12px; color:#bccbd6;
        margin:5px 0 10px; font-variant-numeric:tabular-nums; }
      dl { display:grid; grid-template-columns:auto 1fr; gap:4px 12px; margin:0 0 10px; }
      dt { color:#bccbd6; } dd { margin:0; text-align:right; font-variant-numeric:tabular-nums;
        color:#8fe3d8; font-weight:600; overflow-wrap:anywhere; }
      label { display:block; margin:8px 0; }
      .actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:10px; }
      .message { min-height:1.5em; margin:10px 0 0; color:#e2e8f0; }
      .note { color:#93a5b3; margin:10px 0 0; font-size:11.5px; }
    `;
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.setAttribute('aria-label', 'SimpBrowser 동영상 저장');
    const header = document.createElement('header');
    const headerDot = document.createElement('span');
    headerDot.className = 'dot';
    const title = document.createElement('h2');
    title.textContent = '동영상 저장';
    const minimize = document.createElement('button');
    minimize.type = 'button';
    minimize.className = 'icon';
    minimize.id = 'save-minimize';
    minimize.addEventListener('click', () => setSavePanel(settings.savePanel === 'mini' ? 'open' : 'mini'));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'icon';
    close.id = 'save-close';
    close.textContent = '×';
    close.title = '닫기 (Alt+Shift+S)';
    close.setAttribute('aria-label', '닫기');
    close.addEventListener('click', () => setSavePanel('closed'));
    header.append(headerDot, title, minimize, close);
    const summary = document.createElement('div');
    summary.className = 'summary';
    summary.id = 'save-summary';
    summary.setAttribute('aria-live', 'polite');
    const body = document.createElement('div');
    body.className = 'body';
    const state = document.createElement('div');
    state.className = 'state';
    const stateDot = document.createElement('span');
    stateDot.className = 'dot';
    const stateText = document.createElement('span');
    stateText.id = 'save-state';
    stateText.setAttribute('aria-live', 'polite');
    state.append(stateDot, stateText);
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', '확보 구간');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    const fill = document.createElement('div');
    bar.append(fill);
    const progress = document.createElement('div');
    progress.className = 'progress';
    const progressPercent = document.createElement('span');
    progressPercent.id = 'save-coverage';
    const progressTime = document.createElement('span');
    progress.append(progressPercent, progressTime);
    const values = document.createElement('dl');
    const valueNodes = {};
    for (const [id, text] of [['video', '영상'], ['audio', '오디오'], ['output', '저장 형식']]) {
      const term = document.createElement('dt');
      term.textContent = text;
      const value = document.createElement('dd');
      value.id = `save-${id}-info`;
      values.append(term, value);
      valueNodes[id] = value;
    }
    const option = (name, text, onChange) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = settings[name];
      input.dataset.option = name;
      input.setAttribute('aria-label', text);
      input.addEventListener('change', () => { settings[name] = input.checked; save(); onChange(); });
      label.append(input, document.createTextNode(' ' + text));
      return label;
    };
    const message = document.createElement('p');
    message.className = 'message';
    message.id = 'save-message';
    message.setAttribute('aria-live', 'polite');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const buttons = {};
    for (const [kind, text] of [['video', '영상 저장'], ['audio', '오디오 저장']]) {
      const saveButton = document.createElement('button');
      saveButton.type = 'button';
      saveButton.id = `save-${kind}`;
      saveButton.textContent = text;
      if (kind === 'video') saveButton.className = 'primary';
      saveButton.addEventListener('click', () => {
        const merging = kind === 'video' && settings.mergeAV;
        message.textContent = merging ? '영상과 오디오를 합치는 중…' : '파일을 준비하는 중…';
        busy = true;
        renderSavePanel();
        // Let the status paint before a potentially long synchronous merge.
        setTimeout(() => {
          try { message.textContent = saveCapture(kind); }
          finally { busy = false; renderSavePanel(); }
        }, 30);
      });
      actions.append(saveButton);
      buttons[kind] = saveButton;
    }
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.id = 'reset-capture';
    reset.textContent = '수집 초기화';
    reset.addEventListener('click', () => {
      resetCapture();
      message.textContent = '수집한 데이터를 지웠습니다.';
      renderSavePanel();
    });
    actions.append(reset);
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '플레이어가 받은 원본 데이터를 그대로 저장합니다(재인코딩 없음). 전체를 저장하려면 끝까지 재생하세요. 광고·DRM 보호 영상은 저장하지 않으며 최대 2GB까지 메모리에 보관합니다. 저장 권한이 있는 영상만 저장하세요.';
    let busy = false;
    body.append(state, bar, progress, values,
        option('captureVideo', '재생 데이터 수집 (변경 시 새로고침)', () => location.reload()),
        option('mergeAV', '저장 시 영상·오디오 자동 합치기', () => renderSavePanel()),
        actions, message, note);
    panel.append(header, summary, body);
    shadow.append(style, panel);
    shadow.addEventListener('keydown', event => {
      if (event.key === 'Escape') setSavePanel('mini');
    });
    document.body.append(host);
    savePanel = { host, body, summary, minimize, headerDot, stateDot, stateText, fill, bar,
      progressPercent, progressTime, valueNodes, buttons, isBusy: () => busy };
    setSavePanel(settings.savePanel);
  }
  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    const rest = String(total % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
  }
  function captureState() {
    const video = bestCaptureGroup('video');
    const audio = bestCaptureGroup('audio');
    const media = document.querySelector('#movie_player video');
    if (!settings.captureVideo) return ['off', '수집 꺼짐 · 아래에서 켜면 새로고침 후 수집합니다'];
    if (capture.protected || media?.mediaKeys) return ['error', 'DRM 보호 영상 · 저장할 수 없습니다'];
    if (savePanel?.isBusy()) return ['warn', '파일 준비 중…'];
    if (capture.full) return ['warn', '2GB 한도 도달 · 수집을 멈췄습니다'];
    if (wasAd) return ['warn', '광고 재생 중 · 수집 일시 중지'];
    if (!video?.bytes && !audio?.bytes) return ['idle', '재생을 기다리는 중'];
    if (performance.now() - capture.lastAppendAt < 2500) return ['ok', '수집 중'];
    if (media && !media.paused && !media.ended) return ['idle', '재생 중 · 버퍼 대기'];
    return ['idle', media?.ended ? '재생 완료 · 저장할 수 있습니다' : '일시 정지 · 저장할 수 있습니다'];
  }
  function outputFormat(video, audio) {
    if (!video?.bytes) return '데이터 없음';
    if (!settings.mergeAV) return '영상·오디오 별도 파일';
    if (!audio?.bytes) return '영상만 (오디오 없음)';
    const videoWebm = video.mime.endsWith('/webm');
    const audioWebm = audio.mime.endsWith('/webm');
    if (videoWebm && audioWebm) return '한 파일 · WebM';
    if (!videoWebm) return '한 파일 · MP4';
    return '별도 파일 (WebM+MP4 조합)';
  }
  function renderSavePanel() {
    if (!savePanel) return;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const megabytes = bytes => bytes >= 1073741824 ? (bytes / 1073741824).toFixed(2) + 'GB' :
        bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + 'MB' : Math.ceil(bytes / 1024) + 'KB';
    const video = bestCaptureGroup('video');
    const audio = bestCaptureGroup('audio');
    const media = document.querySelector('#movie_player video');
    const duration = media?.duration;
    const coverage = Math.round(captureCoverage('video', duration) * 100);
    const [tone, text] = captureState();
    savePanel.headerDot.dataset.tone = tone;
    savePanel.stateDot.dataset.tone = tone;
    set(savePanel.stateText, text);
    savePanel.fill.style.width = `${coverage}%`;
    savePanel.bar.setAttribute('aria-valuenow', String(coverage));
    set(savePanel.progressPercent, `확보 구간 ${coverage}%`);
    set(savePanel.progressTime, `${formatTime(media?.currentTime)} / ${formatTime(duration)}`);
    const describe = group => group?.bytes ? `${megabytes(group.bytes)} · ${group.mime.split('/')[1].toUpperCase()}` : '없음';
    set(savePanel.valueNodes.video, describe(video));
    set(savePanel.valueNodes.audio, describe(audio));
    set(savePanel.valueNodes.output, outputFormat(video, audio));
    set(savePanel.buttons.video, settings.mergeAV ? '동영상 저장 (영상+오디오)' : '영상 저장');
    const busy = savePanel.isBusy();
    savePanel.buttons.video.disabled = busy;
    savePanel.buttons.audio.disabled = busy;
    set(savePanel.summary, settings.captureVideo ?
        `${text} · ${coverage}% · ${megabytes(capture.bytes)}` : text);
  }
  function renderStatistics() {
    for (const [id, node] of ui.statisticNodes) {
      const text = id === 'total' ? String(stats.blockedRequests + stats.nativeBlockedRequests) :
          id === 'records' ? `${settings.diagnostics ? '기록 중' : '꺼짐'} · ${events.length} / 128` :
          String(stats[id]);
      if (node.textContent !== text) node.textContent = text;
    }
    const signature = settings.diagnostics + ':' + JSON.stringify(events.slice(-6));
    if (signature === ui.recentSignature) return;
    ui.recentSignature = signature;
    ui.recentList.replaceChildren();
    ui.recentEmpty.textContent = !settings.diagnostics ? '진단 기록이 꺼져 있습니다.' :
        events.length ? '최근 6건 · 전체 기록은 JSON으로 저장할 수 있습니다.' : '기록된 이벤트가 없습니다.';
    const labels = {
      request_blocked: '페이지 광고 요청 차단', native_blocked: '렌더러 광고 요청 차단',
      response_cleaned: '광고 데이터 처리', response_parse_error: '플레이어 응답 해석 오류',
      ad_started: '광고 재생 감지', ad_ended: '광고 상태 종료', ad_still_active: '광고 상태 지속',
      ad_skipped: '광고 건너뛰기 시도', media_error: '영상 재생 오류',
      media_stalled: '영상 데이터 대기', ad_resource_observed: '광고 리소스 관찰',
      ad_image_hidden: '광고 이미지 표시 제거',
    };
    for (const event of events.slice(-6).reverse()) {
      const item = document.createElement('li');
      const time = new Date(event.at).toLocaleTimeString('ko-KR', { hour12: false });
      item.textContent = `${time} · ${labels[event.type] || '진단 이벤트'}` +
          (event.transport !== 'other' ? ` · ${event.transport}` : '') +
          (event.code ? ` · 오류 코드 ${event.code}` : '');
      ui.recentList.append(item);
    }
  }
  function tick() {
    scheduled = false;
    syncPolicy();
    installStyle();
    syncPopupStyle();
    mountUi();
    mountSavePanel();
    const player = document.querySelector('#movie_player, #player-container .html5-video-player');
    if (player) {
      const ad = adActive(player);
      if (ad !== wasAd) {
        wasAd = ad;
        adStartedAt = ad ? Date.now() : 0;
        record(ad ? 'ad_started' : 'ad_ended');
      }
      if (ad && Date.now() - adStartedAt > 10000) record('ad_still_active');
      skipAd(player, ad);
      if (!ad) enforceQuality(player);
    } else { cancelPendingSkip(); clickedSkipButton = null; restoreAdPlayback(); }
    if (ui) {
      const label = qualities.find(([id]) => id === settings.quality)?.[1] || '1080p';
      const text = 'SimpBrowser · ' + label;
      if (ui.button.textContent !== text) ui.button.textContent = text;
      if (!ui.host.hidden && !ui.section.hidden) {
        renderStatistics();
        const active = qualities.find(([id]) => id === currentQuality)?.[1] || '플레이어 대기 중';
        const text = `현재 ${active} · 광고 요청 차단 ${stats.blockedRequests + stats.nativeBlockedRequests}건`;
        if (ui.state.textContent !== text) ui.state.textContent = text;
      }
    }
    if (savePanel) renderSavePanel();
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(tick, 100);
  }
  new MutationObserver(schedule).observe(document, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'disabled', 'aria-disabled', 'aria-hidden', 'hidden', 'inert', 'style'],
  });
  window.addEventListener('yt-navigate-start', cancelPendingSkip, true);
  window.addEventListener('yt-navigate-finish', () => {
    if (settings.captureVideo && capture.videoId !== currentVideoId()) resetCapture();
    cancelPendingSkip();
    clickedSkipButton = null;
    lastQualityAttempt = -Infinity;
    selectedQuality = '';
    schedule();
  }, true);
  document.addEventListener('loadedmetadata', schedule, true);
  document.addEventListener('timeupdate', event => {
    if ((settings.autoSkip || settings.muteAds || settings.forceSeek) &&
        event.target instanceof HTMLVideoElement &&
        event.target.closest('.ad-showing, .ad-interrupting')) schedule();
  }, true);
  window.addEventListener('pagehide', () => { cancelPendingSkip(); persistDiagnostics(); });
  document.addEventListener('error', event => {
    if (settings.ads && event.target instanceof HTMLImageElement &&
        (isAdUrl(event.target.currentSrc) || isAdUrl(event.target.src))) {
      event.target.hidden = true;
      event.target.style.setProperty('display', 'none', 'important');
      record('ad_image_hidden', 1, 'img');
    }
    if (event.target instanceof HTMLMediaElement) {
      stats.playbackErrors++;
      record('media_error', 1, 'other', event.target.error?.code || 0);
    }
  }, true);
  document.addEventListener('stalled', event => {
    if (event.target instanceof HTMLMediaElement) record('media_stalled');
  }, true);
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (isAdUrl(entry.name)) {
          stats.observedAdResources++;
          record('ad_resource_observed', 1, entry.initiatorType);
        }
      }
    }).observe({ type: 'resource', buffered: true });
  } catch {}
  document.addEventListener('keydown', event => {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey &&
        event.code === 'KeyY' && !event.repeat) {
      settings.showControls = !settings.showControls;
      save();
      mountUi();
      if (ui) ui.host.hidden = !settings.showControls;
      event.preventDefault();
    }
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey &&
        event.code === 'KeyS' && !event.repeat && window === window.top) {
      setSavePanel(settings.savePanel === 'closed' ? 'open' : 'closed');
      event.preventDefault();
    }
  });
  document.addEventListener('visibilitychange', schedule);
  document.addEventListener('DOMContentLoaded', schedule, { once: true });
  setInterval(tick, 1000);
  schedule();
})();
