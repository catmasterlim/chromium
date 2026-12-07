// Copyright 2026 The SimpBrowser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Site-wide video saving. Runs at document start in the page's ordinary world
// of every HTTP(S) frame but stays inert until the user opens the save panel
// (Alt+Shift+S) or enables capture for the site: no DOM is added and no page
// API is wrapped before that. The embedder supplies a private callback that
// hands a media element's own declared source URL to the download manager.
(() => {
  'use strict';
  if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
  const key = Symbol.for('simpbrowser.videosave.v1');
  if (window[key]) return;
  const moduleVersion = 1;
  const host = location.hostname;
  const isYouTube = ['youtube.com', 'youtube-nocookie.com'].some(
      domain => host === domain || host.endsWith('.' + domain));
  const storageKey = 'simpbrowser.video-save.v1';
  const settings = { captureVideo: false, mergeAV: true, savePanel: 'closed', panelPosition: null };
  function loadSettings(saved) {
    if (!saved || typeof saved !== 'object') return;
    for (const name of ['captureVideo', 'mergeAV']) {
      if (typeof saved[name] === 'boolean') settings[name] = saved[name];
    }
    if (['open', 'mini', 'closed'].includes(saved.savePanel)) settings.savePanel = saved.savePanel;
  }
  try {
    const own = localStorage.getItem(storageKey);
    if (own) loadSettings(JSON.parse(own));
    // YouTube module v8-v10 kept these options in its own settings object.
    else if (isYouTube) loadSettings(JSON.parse(localStorage.getItem('simpbrowser.youtube.settings.v1')));
  } catch {}  // Storage can be unavailable in third-party/private frames.
  function save() {
    const { panelPosition, ...siteSettings } = settings;
    try { localStorage.setItem(storageKey, JSON.stringify(siteSettings)); } catch {}
  }
  // The panel position is browser-wide (kept in the profile by the browser),
  // not per site. Without the embedder callback it falls back to this site.
  const positionKey = 'simpbrowser.video-save.position';
  function validPosition(value) {
    return value && Number.isFinite(value.left) && Number.isFinite(value.top) ?
        { left: Math.max(0, Math.round(value.left)), top: Math.max(0, Math.round(value.top)) } : null;
  }
  function readGlobalPosition() {
    if (typeof simpbrowserPanelPosition === 'function') {
      try { return validPosition(simpbrowserPanelPosition()); } catch { return null; }
    }
    try { return validPosition(JSON.parse(localStorage.getItem(positionKey))); } catch { return null; }
  }
  function writeGlobalPosition(position) {
    if (typeof simpbrowserPanelPosition === 'function') {
      try {
        if (position) simpbrowserPanelPosition(position.left, position.top);
        else simpbrowserPanelPosition(null);
      } catch {}
      return;
    }
    try {
      if (position) localStorage.setItem(positionKey, JSON.stringify(position));
      else localStorage.removeItem(positionKey);
    } catch {}
  }
  // The YouTube module marks ad playback so ad segments are not captured.
  const adPlaying = () =>
      document.documentElement?.getAttribute('data-simpbrowser-ad-playing') === 'on';
  function mainMedia() {
    const youtube = isYouTube && document.querySelector('#movie_player video');
    if (youtube) return youtube;
    let best = null;
    let bestScore = -1;
    for (const media of document.querySelectorAll('video')) {
      const rect = media.getBoundingClientRect();
      const score = rect.width * rect.height + (media.paused ? 0 : 1e9) +
          (media.readyState > 0 ? 1e6 : 0);
      if (score > bestScore) { bestScore = score; best = media; }
    }
    return best || document.querySelector('audio');
  }
  function directSource(media) {
    const value = media?.currentSrc || media?.getAttribute?.('src') || '';
    if (!value) return '';
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch { return ''; }
  }
  function directName(url) {
    try {
      const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      return name.slice(0, 80) || '(이름 없음)';
    } catch { return '(이름 없음)'; }
  }
  function saveDirect() {
    const media = mainMedia();
    const url = directSource(media);
    if (!url) return '이 영상은 원본 파일 주소가 없는 스트리밍 방식입니다. 재생 데이터 수집을 사용하세요.';
    if (typeof simpbrowserNativeDownload === 'function' && simpbrowserNativeDownload(media, url)) {
      return `원본 파일(${directName(url)}) 다운로드를 시작했습니다.`;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = '';
    link.click();
    return '원본 파일 저장을 요청했습니다. 다른 사이트 주소면 새 화면에서 열릴 수 있습니다.';
  }
  function hasMedia() {
    return !!document.querySelector('video, audio') || capture.bytes > 0;
  }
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
      if (!isYouTube) return url.origin + url.pathname + url.search;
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
    if (capture.full || adPlaying()) return;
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
    const video = mainMedia();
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
    if (kind === 'video' && initTrackCount(group) > 1) {
      const extension = group.mime.endsWith('/webm') ? 'webm' : 'mp4';
      return `${download(group.chunks, group.mime, captureFileName('', '', extension))} (영상+오디오가 이미 한 파일) 저장을 시작했습니다.`;
    }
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
  // ---- Separate video-save popup with live status ----
  let savePanel;
  // Positions the panel (null = default corner), clamped to the viewport.
  // Returns the applied position so a drag end can persist it.
  function placePanel(position) {
    const host = savePanel?.host || document.querySelector('#simpbrowser-video-save');
    if (!host) return position;
    if (!position) {
      for (const name of ['left', 'top', 'right', 'bottom']) host.style.removeProperty(name);
      return null;
    }
    if (position !== settings.panelPosition) settings.panelPosition = position;
    const rect = host.getBoundingClientRect();
    const width = rect.width || 330;
    const height = rect.height || 48;
    const left = Math.round(Math.min(Math.max(0, position.left), Math.max(0, innerWidth - width)));
    const top = Math.round(Math.min(Math.max(0, position.top), Math.max(0, innerHeight - Math.min(height, 48))));
    host.style.setProperty('left', `${left}px`, 'important');
    host.style.setProperty('top', `${top}px`, 'important');
    host.style.setProperty('bottom', 'auto', 'important');
    host.style.setProperty('right', 'auto', 'important');
    return { left, top };
  }
  window.addEventListener('resize', () => {
    if (savePanel && settings.panelPosition) placePanel(settings.panelPosition);
  });
  function panelVisible() {
    return settings.savePanel !== 'closed' && (hasMedia() || window === window.top);
  }
  function setSavePanel(mode) {
    // Opening picks up a position moved meanwhile in another tab or site.
    if (savePanel && settings.savePanel === 'closed' && mode !== 'closed') {
      settings.panelPosition = readGlobalPosition();
      placePanel(settings.panelPosition);
    }
    settings.savePanel = mode;
    save();
    mountSavePanel();
    if (!savePanel) return;
    savePanel.host.hidden = !panelVisible();
    savePanel.body.hidden = mode !== 'open';
    savePanel.summary.hidden = mode !== 'mini';
    savePanel.minimize.textContent = mode === 'mini' ? '▢' : '–';
    savePanel.minimize.setAttribute('aria-label', mode === 'mini' ? '펼치기' : '최소화');
    savePanel.minimize.title = savePanel.minimize.getAttribute('aria-label');
    if (mode !== 'closed') renderSavePanel();
  }
  function mountSavePanel() {
    // Each frame shows its own panel: an embedded player's media lives there.
    if (!document.body) return;
    if (savePanel) {
      if (!savePanel.host.isConnected) document.body.append(savePanel.host);
      return;
    }
    const host = document.createElement('div');
    host.id = 'simpbrowser-video-save';
    host.hidden = !panelVisible();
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
      header { display:flex; align-items:center; gap:8px; padding:10px 10px 10px 14px;
        cursor:move; touch-action:none; user-select:none; }
      header.dragging { cursor:grabbing; } header button { cursor:pointer; }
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
    header.title = '끌어서 이동 · 두 번 클릭하면 원래 위치';
    // Drag the panel by its header. Pointer capture keeps the drag alive when
    // the pointer crosses the page's video or iframes.
    let drag = null;
    header.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest?.('button')) return;
      const rect = host.getBoundingClientRect();
      drag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      header.setPointerCapture(event.pointerId);
      header.classList.add('dragging');
      event.preventDefault();
    });
    header.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      placePanel({ left: event.clientX - drag.dx, top: event.clientY - drag.dy });
    });
    const endDrag = event => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = null;
      header.classList.remove('dragging');
      settings.panelPosition = placePanel(settings.panelPosition);
      writeGlobalPosition(settings.panelPosition);
    };
    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);
    header.addEventListener('dblclick', event => {
      if (event.target.closest?.('button')) return;
      settings.panelPosition = null;
      placePanel(null);
      writeGlobalPosition(null);
    });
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
    for (const [id, text] of [['video', '영상'], ['audio', '오디오'], ['output', '저장 형식'], ['direct', '원본 파일']]) {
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
    const direct = document.createElement('button');
    direct.type = 'button';
    direct.id = 'save-direct';
    direct.textContent = '원본 파일 저장';
    direct.addEventListener('click', () => { message.textContent = saveDirect(); });
    actions.append(direct);
    buttons.direct = direct;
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
    note.textContent = '원본 파일 주소가 있는 영상은 바로 저장하고, 스트리밍 영상은 플레이어가 받은 데이터를 그대로 모아 저장합니다(재인코딩 없음). 전체를 저장하려면 끝까지 재생하세요. 광고·DRM 보호 영상은 저장하지 않으며 최대 2GB까지 메모리에 보관합니다. 저장 권한이 있는 영상만 저장하세요.';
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
    settings.panelPosition = readGlobalPosition();
    placePanel(settings.panelPosition);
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
    const media = mainMedia();
    if (!media && !capture.bytes) return ['off', '이 화면(프레임)에서 영상을 찾지 못했습니다'];
    if (!settings.captureVideo) {
      return directSource(media) ? ['idle', '원본 파일 저장 가능 · 스트리밍 수집은 꺼짐'] :
          ['off', '수집 꺼짐 · 아래에서 켜면 새로고침 후 수집합니다'];
    }
    if (capture.protected || media?.mediaKeys) return ['error', 'DRM 보호 영상 · 저장할 수 없습니다'];
    if (savePanel?.isBusy()) return ['warn', '파일 준비 중…'];
    if (capture.full) return ['warn', '2GB 한도 도달 · 수집을 멈췄습니다'];
    if (adPlaying()) return ['warn', '광고 재생 중 · 수집 일시 중지'];
    if (!video?.bytes && !audio?.bytes) return ['idle', '재생을 기다리는 중'];
    if (performance.now() - capture.lastAppendAt < 2500) return ['ok', '수집 중'];
    if (media && !media.paused && !media.ended) return ['idle', '재생 중 · 버퍼 대기'];
    return ['idle', media?.ended ? '재생 완료 · 저장할 수 있습니다' : '일시 정지 · 저장할 수 있습니다'];
  }
  function outputFormat(video, audio) {
    if (!video?.bytes) return '데이터 없음';
    if (initTrackCount(video) > 1) return '한 파일 · 이미 합쳐짐';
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
    const media = mainMedia();
    const duration = media?.duration;
    const visible = panelVisible();
    if (savePanel.host.hidden === visible) savePanel.host.hidden = !visible;
    const direct = directSource(media);
    set(savePanel.valueNodes.direct, direct ? directName(direct) : '없음 (스트리밍)');
    savePanel.buttons.direct.hidden = !direct;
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
    savePanel.buttons.video.hidden = !settings.captureVideo && !video?.bytes;
    savePanel.buttons.audio.hidden = !settings.captureVideo && !audio?.bytes;
    set(savePanel.summary, settings.captureVideo ?
        `${text} · ${coverage}% · ${megabytes(capture.bytes)}` : text);
  }
  // Number of tracks declared by an initialization segment. Players that feed
  // an already multiplexed stream use one SourceBuffer with two tracks.
  function initTrackCount(group) {
    if (!group?.init) return 0;
    try {
      if (group.mime.endsWith('/webm')) {
        const parsed = parseWebm(group.init);
        return parsed?.tracks ? ebmlChildren(parsed.bytes, parsed.tracks.start, parsed.tracks.end)
            .filter(child => child.id === ebml.trackEntry).length : 0;
      }
      const moov = readBoxes(group.init, 0, group.init.length).find(item => item.type === 'moov');
      return moov ? readBoxes(group.init, moov.content, moov.end).filter(item => item.type === 'trak').length : 0;
    } catch { return 0; }
  }
  function toggleFromShortcut() {
    const frames = [...document.querySelectorAll('iframe, frame')];
    if (!hasMedia() && frames.length) {
      // The video lives in a child frame: let that frame show its own panel.
      for (const frame of frames) {
        try { frame.contentWindow?.postMessage({ simpbrowserVideoSave: 'toggle' }, '*'); } catch {}
      }
      return;
    }
    setSavePanel(settings.savePanel === 'closed' ? 'open' : 'closed');
  }
  document.addEventListener('keydown', event => {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey &&
        event.code === 'KeyS' && !event.repeat) {
      toggleFromShortcut();
      event.preventDefault();
    }
  }, true);
  window.addEventListener('message', event => {
    if (event.source === window.parent && window !== window.top &&
        event.data?.simpbrowserVideoSave === 'toggle') toggleFromShortcut();
  });
  window.addEventListener('simpbrowser-open-save-panel', () => setSavePanel('open'));
  const status = () => ({ version: moduleVersion, ...settings,
    globalPosition: typeof simpbrowserPanelPosition === 'function',
    panelRect: savePanel ? (({ left, top, width, height }) => ({ left, top, width, height }))(
        savePanel.host.getBoundingClientRect()) : null,
    nativeDownload: typeof simpbrowserNativeDownload === 'function',
    panelMounted: !!savePanel, captureBytes: capture.bytes,
    captureVideoBytes: bestCaptureGroup('video')?.bytes || 0,
    captureAudioBytes: bestCaptureGroup('audio')?.bytes || 0,
    directSource: directSource(mainMedia()) });
  Object.defineProperty(window, key, {
    value: Object.freeze({ getStatus: status }), configurable: false,
  });
  setInterval(() => {
    if (settings.captureVideo && capture.videoId !== currentVideoId()) resetCapture();
    if (settings.savePanel !== 'closed') mountSavePanel();
    if (savePanel) renderSavePanel();
  }, 1000);
  if (settings.savePanel !== 'closed') {
    document.addEventListener('DOMContentLoaded', () => mountSavePanel(), { once: true });
  }
})();
