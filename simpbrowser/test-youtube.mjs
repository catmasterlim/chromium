import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const injected = process.argv.includes('--inject-script');
const live = process.argv.includes('--live');
const release = process.argv.includes('--release');
const build = process.argv.find(arg => arg.startsWith('--build-dir='))?.slice(12) ||
  (release ? (process.platform === 'win32' ? 'Release' : 'ReleaseLinux') : 'SimpBrowser');
const executable = process.platform === 'win32' ? 'chrome.exe' : 'chrome';
const liveUrl = process.argv.find(arg=>arg.startsWith('--video-url='))?.slice(12) || 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
const directory = path.join(root, 'simpbrowser/test-results', (injected ? 'youtube-injected' : 'youtube-native') + (release ? '-release' : ''));
const profile = path.join(directory, `profile-${Date.now()}`);
await mkdir(profile, { recursive: true });
const result = { startedAt: new Date().toISOString(), injected, checks: [] };
let socket;
let stderr = '';
const browser = spawn(path.join(root, `out/${build}/${executable}`), [
  '--headless', '--mute-audio', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'] });
let spawnError;
browser.on('error', error => { spawnError = error; });
browser.stderr.on('data', data => { stderr += data; });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixture = `<!doctype html><meta charset="utf-8"><title>YouTube feature fixture</title>
<script>
window.beforePage = !!window[Symbol.for('simpbrowser.youtube.v1')];
window.ytInitialPlayerResponse = {videoDetails:{videoId:'fixture'},
  streamingData:{formats:[{itag:22}]},playerAds:[{ad:1}],adSlots:[{ad:1}],adPlacements:[{ad:1}]};
window.levels=['hd2160','hd1440','hd1080','hd720','medium'];
window.actualQuality='hd720'; window.qualityCalls=[]; window.seekCalls=[]; window.skipClicks=0;
</script><ytd-ad-slot-renderer>Sponsored</ytd-ad-slot-renderer><div id="normal">Normal content</div>
<div id="movie_player" class="html5-video-player"><video></video></div>
<script>
const player=document.querySelector('#movie_player');
player.getAvailableQualityLevels=()=>window.levels;
player.getPlaybackQuality=()=>window.actualQuality;
player.setPlaybackQualityRange=(a,b)=>{window.qualityCalls.push([a,b]);window.actualQuality=a};
player.setPlaybackQuality=q=>{window.actualQuality=q};
const video=player.querySelector('video');
window.testDuration=120; window.testTime=10;
Object.defineProperty(video,'duration',{get:()=>window.testDuration});
Object.defineProperty(video,'seeking',{get:()=>false});
Object.defineProperty(video,'currentTime',{get:()=>window.testTime,set:t=>{window.testTime=t;window.seekCalls.push(t)}});
</script>`;
const playerResponse = { videoDetails: { videoId: 'fixture' },
  streamingData: { formats: [{ itag: 22 }] }, playerAds: [{ ad: 1 }],
  adPlacements: [{ ad: 1 }], adSlots: [{ ad: 1 }] };
try {
  let port;
  for (let i = 0; i < 120; i++) {
    if (spawnError) throw spawnError;
    if (browser.exitCode !== null) throw new Error(`Browser exited: ${browser.exitCode}`);
    try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; }
    catch { await sleep(500); }
  }
  assert.ok(port, 'Browser debugging endpoint did not start');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  let handleEvent = () => {};
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (!message.id) { handleEvent(message); return; }
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    clearTimeout(task.timeout);
    message.error ? task.reject(new Error(JSON.stringify(message.error))) : task.resolve(message.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 45000);
    pending.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const data = await call('Runtime.evaluate', { expression, returnByValue: true,
      awaitPromise: true, userGesture: false });
    if (data.exceptionDetails) throw new Error(JSON.stringify(data.exceptionDetails));
    return data.result.value;
  };
  const waitFor = async (expression, description, timeout = 12000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (await evaluate(expression)) return; } catch {}
      await sleep(200);
    }
    throw new Error(`Timed out: ${description}`);
  };
  const passed = (name, details) => { result.checks.push({ name, passed: true, details }); console.log(`PASS ${name}`); };
  let interceptedAds = 0;
  const networkErrors = [];
  const media = new Map();
  for (const name of ['vp9.webm', 'opus.webm', 'h264.mp4', 'aac.m4a', 'av1.mp4', 'muxed.mp4']) {
    media.set(name, await readFile(path.join(root, 'simpbrowser/test-media', name)));
  }
  const downloads = [];
  const genericPages = {
    '/__simpbrowser_generic': '<!doctype html><meta charset="utf-8"><title>Generic video fixture</title><video id="plain" muted controls src="/__simpbrowser_media/h264.mp4"></video>',
    '/__simpbrowser_generic_frame': '<!doctype html><meta charset="utf-8"><title>Generic frame fixture</title><p>Embedded player</p><iframe id="player" width="640" height="460" src="/__simpbrowser_generic"></iframe>',
    '/__simpbrowser_generic_mse': '<!doctype html><meta charset="utf-8"><title>Generic MSE fixture</title><p>Streaming player</p>',
  };
  handleEvent = message => {
    if (/^(Browser|Page)\.download/.test(message.method)) { downloads.push(message); return; }
    if (message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    const url = new URL(request.url);
    const mediaName = url.pathname.startsWith('/__simpbrowser_media/') && url.pathname.slice(21);
    if (mediaName && media.has(mediaName)) {
      call('Fetch.fulfillRequest', { requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: mediaName.endsWith('.webm') ? 'video/webm' :
          mediaName.endsWith('.m4a') ? 'audio/mp4' : 'video/mp4' }],
        body: media.get(mediaName).toString('base64') }).catch(error => networkErrors.push(String(error)));
      return;
    }
    if (!url.hostname.includes('youtube') && genericPages[url.pathname]) {
      call('Fetch.fulfillRequest', { requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(genericPages[url.pathname]).toString('base64') }).catch(error => networkErrors.push(String(error)));
      return;
    }
    const ad = /doubleclick|googlesyndication|googleadservices/.test(url.hostname);
    if (ad) interceptedAds++;
    const player = /^\/youtubei\/v1\/(player|next|get_watch|navigation\/resolve_url)$/.test(url.pathname);
    const data = url.searchParams.get('fixture') === 'wrapped' ?
      { playerResponse, unrelated: { adSlots: ['not-player-data'] } } : playerResponse;
    const response = url.pathname.endsWith('/resolve_url') ? {endpoint:{watchEndpoint:{unserializedPrefetchData:{playerResponse}}},unrelated:{adSlots:['keep']}} : data;
    const body = player ? JSON.stringify(response) : ad ? '{}' : fixture;
    call('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: player || ad ? 'application/json' : 'text/html; charset=utf-8' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
      ],
      body: Buffer.from(body).toString('base64'),
    }).catch(error => networkErrors.push(String(error)));
  };
  await call('Page.enable');
  if (injected) {
    const script = await readFile(path.join(root, 'chrome/renderer/resources/simpbrowser_youtube.js'), 'utf8');
    await call('Page.addScriptToEvaluateOnNewDocument', { source: script });
  }
  await call('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  const fixtureUrl = 'https://www.youtube.com/__simpbrowser_test';
  const navigate = async url => {
    await call('Page.navigate', { url });
    await waitFor(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete' && document.title === 'YouTube feature fixture'`, 'fixture navigation');
  };
  const status = `window[Symbol.for('simpbrowser.youtube.v1')]?.getStatus()`;
  const saveStatus = `window[Symbol.for('simpbrowser.videosave.v1')]?.getStatus()`;
  const setSaveOption = (name, value) => evaluate(`(()=>{const k='simpbrowser.video-save.v1';const s=JSON.parse(localStorage.getItem(k)||'{}');s[${JSON.stringify(name)}]=${JSON.stringify(value)};localStorage.setItem(k,JSON.stringify(s))})()`);
  await navigate(fixtureUrl);
  assert.equal(await evaluate('window.beforePage'), true);
  passed('installed-before-page-scripts');
  assert.equal((await evaluate(status)).version, 13);
  assert.equal((await evaluate(status)).nativeSkip, true);
  assert.equal(await evaluate(`typeof window.simpbrowserNativeClick`), 'undefined');
  passed('ad-module-version-12-installed-with-private-native-activation');
  const defaults = await evaluate(status);
  assert.equal(defaults.ads, false);
  assert.equal(defaults.autoSkip, true);
  assert.equal(defaults.muteAds, false);
  assert.equal(defaults.forceSeek, false);
  assert.equal(defaults.hidePopups, true);
  const saveDefaults = await evaluate(saveStatus);
  assert.equal(saveDefaults.version, 1);
  assert.equal(saveDefaults.captureVideo, false);
  assert.equal(saveDefaults.mergeAV, true);
  assert.equal(saveDefaults.nativeDownload, true);
  assert.equal(saveDefaults.panelMounted, false);
  assert.equal(await evaluate(`!!document.querySelector('#simpbrowser-video-save')`), false);
  assert.equal(await evaluate(`Function.prototype.toString.call(SourceBuffer.prototype.appendBuffer).includes('[native code]') && Function.prototype.toString.call(MediaSource.prototype.addSourceBuffer).includes('[native code]')`), true);
  assert.ok((await evaluate('window.ytInitialPlayerResponse')).playerAds);
  const allowed = await evaluate(`fetch('/youtubei/v1/player').then(r=>r.json())`);
  assert.ok(allowed.playerAds);
  await evaluate(`fetch('https://googleads.g.doubleclick.net/pagead/default-allowed')`);
  assert.equal(interceptedAds, 1);
  assert.equal(await evaluate(`['fetch'].every(name=>Function.prototype.toString.call(window[name]).includes('[native code]')) && Function.prototype.toString.call(XMLHttpRequest.prototype.open).includes('[native code]') && Function.prototype.toString.call(navigator.sendBeacon).includes('[native code]')`), true);
  passed('default-off-blocking-preserves-ad-data-and-native-network-apis');
  await waitFor(`!!document.querySelector('#simpbrowser-youtube-settings')`, 'option controls');
  const option = async (name, value) => {
    await waitFor(`!!document.querySelector('#simpbrowser-youtube-settings')?.shadowRoot.querySelector('[data-option="${name}"]')`, 'option controls');
    await evaluate(`(()=>{const input=document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelector('[data-option="${name}"]');input.checked=${value};input.dispatchEvent(new Event('change'))})()`);
    assert.equal((await evaluate(status))[name], value);
  };
  await evaluate(`(()=>{const p=document.querySelector('#movie_player'),b=document.createElement('button');b.id='optional-skip';b.className='ytp-ad-skip-button-modern';b.textContent='Skip ad';b.disabled=true;b.onclick=()=>{window.skipClicks++;p.classList.remove('ad-showing');b.remove()};p.append(b);p.classList.add('ad-showing')})()`);
  await sleep(700);
  assert.equal(await evaluate('window.skipClicks'), 0);
  assert.equal(await evaluate('window.testTime'), 10);
  assert.equal(await evaluate('document.querySelector("video").muted'), false);
  await evaluate(`const b=document.querySelector('#optional-skip');b.disabled=false;b.setAttribute('aria-disabled','true')`);
  await sleep(700);
  assert.equal(await evaluate('window.skipClicks'), 0);
  await option('autoSkip', false);
  await evaluate(`document.querySelector('#optional-skip').removeAttribute('aria-disabled')`);
  await sleep(700);
  assert.equal(await evaluate('window.skipClicks'), 0);
  await evaluate(`document.querySelector('#optional-skip').style.display='none'`);
  await option('autoSkip', true);
  await sleep(700);
  assert.equal(await evaluate('window.skipClicks'), 0);
  await evaluate(`document.querySelector('#optional-skip').style.display='inline-block'`);
  await waitFor('window.skipClicks === 1', 'enabled official skip clicked');
  assert.equal(await evaluate('window.testTime'), 10);
  passed('auto-skip-respects-disabled-button-and-option-without-muting-or-seeking');
  await evaluate(`(()=>{window.originalRandom=Math.random;window.randomValue=0.75;window.randomCalls=0;window.delayedClicks=0;window.delayStarted=performance.now();Math.random=()=>{window.randomCalls++;return window.randomValue};window.makeDelayButton=()=>{const b=document.createElement('button');b.id='delay-skip';b.className='ytp-ad-skip-button-modern';b.textContent='Skip';b.onclick=()=>{window.delayedClicks++;window.delayClicked=performance.now()};document.querySelector('#movie_player').append(b)};window.makeDelayButton()})()`);
  await waitFor('window.randomCalls === 1', 'one random delay selected');
  await sleep(450);
  assert.equal(await evaluate('window.delayedClicks'), 0);
  assert.equal(await evaluate('window.randomCalls'), 1);
  await waitFor('window.delayedClicks === 1', 'randomly delayed click');
  assert.ok(await evaluate('window.delayClicked-window.delayStarted >= 900'));
  await sleep(1400);
  assert.equal(await evaluate('window.delayedClicks'), 1);
  assert.equal(await evaluate('window.randomCalls'), 1);
  await evaluate(`document.querySelector('#delay-skip').remove();window.randomValue=0.25;window.makeDelayButton()`);
  await waitFor('window.randomCalls === 2', 'new delay selected for next button');
  await option('autoSkip', false);
  await sleep(1400);
  assert.equal(await evaluate('window.delayedClicks'), 1);
  await evaluate(`window.randomValue=0.75`);
  await option('autoSkip', true);
  await waitFor('window.randomCalls === 3', 'delay selected after re-enable');
  await evaluate(`document.querySelector('#delay-skip').disabled=true`);
  await sleep(1400);
  assert.equal(await evaluate('window.delayedClicks'), 1);
  await evaluate(`document.querySelector('#delay-skip').remove();Math.random=window.originalRandom`);
  passed('random-delay-sampled-once-and-canceled-on-option-or-button-disable');
  const variants = [
    '<button class="ytp-skip-ad-button-modern">Skip</button>',
    '<div class="ytp-ad-skip-button-slot"><button>Skip</button></div>',
    '<div class="ytp-ad-skip-button-modern"><button>Skip</button></div>',
    '<div class="ytp-ad-module"><button aria-label="광고 건너뛰기">건너뛰기</button></div>',
  ];
  for (const markup of variants) {
    await evaluate(`(()=>{window.variantClicks=0;const box=document.createElement('div');box.id='variant-box';box.innerHTML=${JSON.stringify(markup)};box.querySelector('button').onclick=()=>{window.variantClicks++;box.remove()};document.querySelector('#movie_player').append(box)})()`);
    await waitFor('window.variantClicks === 1', 'official skip button variant');
  }
  passed('modern-slot-wrapped-and-ad-scoped-label-buttons-clicked');
  await evaluate(`(()=>{window.variantClicks=0;const b=document.createElement('button');b.id='aria-skip';b.className='ytp-skip-ad-button-modern';b.textContent='Skip';b.setAttribute('aria-hidden','true');b.onclick=()=>{window.variantClicks++;b.remove()};document.querySelector('#movie_player').append(b)})()`);
  await sleep(1500);
  assert.equal(await evaluate('window.variantClicks'), 0);
  await evaluate(`document.querySelector('#aria-skip').removeAttribute('aria-hidden')`);
  await waitFor('window.variantClicks === 1', 'aria-hidden button becomes available');
  await evaluate(`(()=>{window.variantClicks=0;const b=document.createElement('button');b.id='ordinary-skip';b.textContent='Skip';b.onclick=()=>window.variantClicks++;document.querySelector('#movie_player').append(b)})()`);
  await sleep(1500);
  assert.equal(await evaluate('window.variantClicks'), 0);
  await evaluate(`document.querySelector('#ordinary-skip').remove()`);
  passed('hidden-ad-buttons-and-unrelated-skip-controls-not-clicked');
  await evaluate(`window.dispatchEvent(new Event('yt-navigate-start'));(()=>{window.variantClicks=0;const b=document.createElement('button');b.className='ytp-skip-ad-button-modern';b.textContent='Skip';b.onclick=()=>{window.variantClicks++;b.remove()};document.querySelector('#movie_player').append(b)})()`);
  await waitFor('window.variantClicks === 1', 'skip without navigation finish event');
  passed('missing-navigation-finish-does-not-disable-auto-skip');
  await evaluate(`(()=>{window.ignoredUntrusted=0;window.trustedResult=null;window.focusBefore=document.activeElement;const b=document.createElement('button');b.className='ytp-skip-ad-button';b.textContent='건너뛰기';b.addEventListener('click',e=>{if(!e.isTrusted){window.ignoredUntrusted++;return}window.trustedResult={trusted:e.isTrusted,active:navigator.userActivation.isActive,focusUnchanged:document.activeElement===window.focusBefore};b.remove()});document.querySelector('#movie_player').append(b);b.click()})()`);
  assert.equal(await evaluate('window.ignoredUntrusted'), 1);
  await waitFor('!!window.trustedResult', 'native activation accepted by trusted-only handler');
  assert.deepEqual(await evaluate('window.trustedResult'), {trusted:true,active:false,focusUnchanged:true});
  assert.equal(await evaluate('window.testTime'), 10);
  passed('trusted-only-skip-handler-accepts-native-click-without-user-activation-or-focus-change');



  await evaluate(`window.testTime=0;window.testDuration=30;document.querySelector('#movie_player').classList.add('ad-showing')`);
  await sleep(700);
  assert.equal(await evaluate('window.testTime'), 0);
  await option('muteAds', true);
  await waitFor('document.querySelector("video").muted', 'optional ad mute');
  assert.equal(await evaluate('window.testTime'), 0);
  await option('muteAds', false);
  assert.equal(await evaluate('document.querySelector("video").muted'), false);
  await evaluate(`document.querySelector('video').muted=true`);
  await option('muteAds', true);
  await option('muteAds', false);
  assert.equal(await evaluate('document.querySelector("video").muted'), true);
  await evaluate(`document.querySelector('video').muted=false`);
  await option('forceSeek', true);
  await waitFor('window.testTime === 30', 'force seek explicitly enabled');
  await option('forceSeek', false);
  await evaluate(`window.testTime=0`);
  await sleep(700);
  assert.equal(await evaluate('window.testTime'), 0);
  await evaluate(`document.querySelector('#movie_player').classList.remove('ad-showing')`);
  passed('non-skippable-ad-waits-unless-force-enabled-and-mute-option-independent');
  await evaluate(`(()=>{const p=document.querySelector('#movie_player');const o=document.createElement('div');o.className='ytp-ad-overlay-container';o.id='popup-overlay';o.textContent='Overlay ad';p.append(o);const m=document.createElement('ytd-mealbar-promo-renderer');m.id='popup-mealbar';m.textContent='Promo';document.body.append(m);const s=document.createElement('div');s.className='ytp-timely-shelf-overlay';s.id='popup-shelf';s.textContent='Shop item';p.append(s);const c=document.createElement('div');c.id='popup-control';c.className='ytp-chrome-bottom';c.textContent='controls';p.append(c)})()`);
  const popupHidden = `['#popup-overlay','#popup-mealbar','#popup-shelf'].every(s=>getComputedStyle(document.querySelector(s)).display==='none')`;
  await waitFor(popupHidden, 'small popup ads hidden by default');
  assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('#popup-control')).display`), 'none');
  await option('hidePopups', false);
  await waitFor(`['#popup-overlay','#popup-mealbar','#popup-shelf'].every(s=>getComputedStyle(document.querySelector(s)).display!=='none')`, 'popup hiding released');
  await option('hidePopups', true);
  await waitFor(popupHidden, 'popup hiding re-enabled without reload');
  await evaluate(`['#popup-overlay','#popup-mealbar','#popup-shelf','#popup-control'].forEach(s=>document.querySelector(s).remove())`);
  passed('small-popup-ads-hidden-by-option-without-network-changes');
  await setSaveOption('captureVideo', true);
  await setSaveOption('savePanel', 'open');
  await navigate(fixtureUrl+'?capture=1');
  assert.equal((await evaluate(saveStatus)).captureVideo, true);
  const appendTest = `(async(init,body,type)=>{const v=document.createElement('video');const ms=new MediaSource();v.src=URL.createObjectURL(ms);await new Promise(r=>ms.addEventListener('sourceopen',r,{once:true}));const sb=ms.addSourceBuffer(type);for(const bytes of [init,body,init,body]){try{sb.appendBuffer(new Uint8Array(bytes));await new Promise(r=>{sb.addEventListener('updateend',r,{once:true});sb.addEventListener('error',r,{once:true});setTimeout(r,500)})}catch{}}return true})`;
  await evaluate(`${appendTest}([0x1a,0x45,0xdf,0xa3,1,2,3,4],[9,9,9,9,9,9],'video/webm; codecs="vp9"')`);
  await evaluate(`${appendTest}([0,0,0,8,0x66,0x74,0x79,0x70],[7,7,7],'audio/mp4; codecs="mp4a.40.2"')`);
  const captured = await evaluate(saveStatus);
  // Repeated identical init segments reuse one group: init + two bodies.
  assert.equal(captured.captureVideoBytes, 8 + 6 + 6);
  assert.equal(captured.captureAudioBytes, 8 + 3 + 3);
  await waitFor(`!!document.querySelector('#simpbrowser-video-save')?.shadowRoot.querySelector('#save-video')`, 'capture controls');
  const saved = await evaluate(`(async()=>{const original=URL.createObjectURL;let blob;URL.createObjectURL=b=>{blob=b;return original.call(URL,b)};const names=[];const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){names.push(this.download)};document.title='(3) Test: clip/one - YouTube';const root=document.querySelector('#simpbrowser-video-save').shadowRoot;const wait=n=>new Promise(r=>{const t=setInterval(()=>{if(names.length>=n){clearInterval(t);r()}},20)});root.querySelector('#save-video').click();await wait(1);const videoBlob=blob;root.querySelector('#save-audio').click();await wait(2);URL.createObjectURL=original;HTMLAnchorElement.prototype.click=click;return {names,videoSize:videoBlob.size,videoType:videoBlob.type,audioSize:blob.size,head:[...new Uint8Array(await videoBlob.slice(0,4).arrayBuffer())]}})()`);
  assert.deepEqual(saved.names, ['Test clip one.video.webm', 'Test clip one.audio.m4a']);
  assert.equal(saved.videoSize, 20);
  assert.equal(saved.videoType, 'video/webm');
  assert.equal(saved.audioSize, 14);
  assert.deepEqual(saved.head, [0x1a, 0x45, 0xdf, 0xa3]);
  await evaluate(`document.querySelector('#simpbrowser-video-save').shadowRoot.querySelector('#reset-capture').click()`);
  assert.equal((await evaluate(saveStatus)).captureBytes, 0);
  passed('video-capture-opt-in-groups-segments-and-saves-separate-files');
  // Real VP9/Opus, H.264/AAC and AV1/Opus segments, appended in split chunks like a
  // streaming player, must merge losslessly into one file that plays with both tracks.
  const mergeCases = [
    ['vp9.webm', 'video/webm; codecs="vp9"', 'opus.webm', 'audio/webm; codecs="opus"', 'webm'],
    ['h264.mp4', 'video/mp4; codecs="avc1.640015"', 'aac.m4a', 'audio/mp4; codecs="mp4a.40.2"', 'mp4'],
    ['av1.mp4', 'video/mp4; codecs="av01.0.00M.08"', 'opus.webm', 'audio/webm; codecs="opus"', 'mp4'],
  ];
  const mergeResults = [];
  for (const [videoFile, videoType, audioFile, audioType, extension] of mergeCases) {
    const merged = await evaluate(`(async()=>{
      const root=document.querySelector('#simpbrowser-video-save').shadowRoot;
      root.querySelector('#reset-capture').click();
      const load=name=>fetch('/__simpbrowser_media/'+name).then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b));
      const [videoBytes,audioBytes]=await Promise.all([load(${JSON.stringify(videoFile)}),load(${JSON.stringify(audioFile)})]);
      const element=document.createElement('video');element.muted=true;
      const ms=new MediaSource();element.src=URL.createObjectURL(ms);
      await new Promise(r=>ms.addEventListener('sourceopen',r,{once:true}));
      const feed=async(sb,bytes)=>{const cut=Math.floor(bytes.length*0.37);
        for(const part of [bytes.subarray(0,cut),bytes.subarray(cut)]){sb.appendBuffer(part);
          await new Promise((r,j)=>{sb.addEventListener('updateend',r,{once:true});sb.addEventListener('error',()=>j(new Error('append failed')),{once:true})})}};
      const videoBuffer=ms.addSourceBuffer(${JSON.stringify(videoType)});const audioBuffer=ms.addSourceBuffer(${JSON.stringify(audioType)});await feed(videoBuffer,videoBytes);await feed(audioBuffer,audioBytes);
      const original=URL.createObjectURL;let blob;URL.createObjectURL=b=>{blob=b;return original.call(URL,b)};
      const click=HTMLAnchorElement.prototype.click;let name='';HTMLAnchorElement.prototype.click=function(){name=this.download};
      document.title='Merge test - YouTube';
      root.querySelector('#save-video').click();
      const message=root.querySelector('#save-message');
      const deadline=performance.now()+10000;
      while(!name&&performance.now()<deadline)await new Promise(r=>setTimeout(r,50));
      URL.createObjectURL=original;HTMLAnchorElement.prototype.click=click;
      const player=document.createElement('video');player.muted=true;player.src=original.call(URL,blob);
      document.body.append(player);
      await new Promise((r,j)=>{player.onloadedmetadata=r;player.onerror=()=>j(new Error('merged file error '+player.error?.code))});
      await player.play();
      await new Promise(r=>setTimeout(r,1500));
      const result={name,type:blob.type,size:blob.size,message:message.textContent,width:player.videoWidth,
        duration:player.duration,currentTime:player.currentTime,audioBytes:player.webkitAudioDecodedByteCount,
        videoBytes:player.webkitVideoDecodedByteCount,error:player.error?.code||0};
      player.remove();return result})()`);
    assert.equal(merged.name, `Merge test.${extension}`, merged.message);
    assert.equal(merged.width, 320);
    assert.ok(Math.abs(merged.duration - 4) < 0.2, `duration ${merged.duration}`);
    assert.ok(merged.currentTime > 0.5, `playback ${merged.currentTime}`);
    assert.ok(merged.audioBytes > 0 && merged.videoBytes > 0, JSON.stringify(merged));
    assert.equal(merged.error, 0);
    mergeResults.push(`${videoFile}+${audioFile}: ${merged.size}B ${merged.duration.toFixed(2)}s`);
  }
  passed('merged-av-files-play-with-both-tracks-for-webm-mp4-and-av1-opus', mergeResults.join('; '));
  const savePanel = `document.querySelector('#simpbrowser-video-save')`;
  const panelRoot = `${savePanel}.shadowRoot`;
  const shortcutS = `document.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyS',key:'S',altKey:true,shiftKey:true,bubbles:true}))`;
  await evaluate(shortcutS);
  assert.equal(await evaluate(`${savePanel}.hidden`), true);
  assert.equal((await evaluate(saveStatus)).savePanel, 'closed');
  await evaluate(shortcutS);
  await waitFor(`!${savePanel}.hidden && ${panelRoot}.querySelector('#save-video-info').textContent.match(/[KMG]B/)`, 'save popup opened by shortcut');
  const panelState = await evaluate(`(()=>{const r=${panelRoot};const t=id=>r.querySelector(id).textContent;return {state:t('#save-state'),coverage:t('#save-coverage'),video:t('#save-video-info'),audio:t('#save-audio-info'),output:t('#save-output-info'),button:t('#save-video'),settingsHasSave:!!document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelector('#save-video')}})()`);
  assert.ok(panelState.state.length > 0);
  assert.match(panelState.coverage, /^확보 구간 \d+%$/);
  assert.match(panelState.video, /[KMG]B · MP4$/);
  assert.match(panelState.audio, /[KMG]B · WEBM$/);
  assert.equal(panelState.output, '한 파일 · MP4');
  assert.equal(panelState.button, '동영상 저장 (영상+오디오)');
  assert.equal(panelState.settingsHasSave, false);
  await evaluate(`${panelRoot}.querySelector('#save-minimize').click()`);
  assert.equal(await evaluate(`${panelRoot}.querySelector('.body').hidden`), true);
  await waitFor(`/%/.test(${panelRoot}.querySelector('#save-summary').textContent) && !${panelRoot}.querySelector('#save-summary').hidden`, 'minimized status summary');
  assert.equal((await evaluate(saveStatus)).savePanel, 'mini');
  await evaluate(`${panelRoot}.querySelector('#save-minimize').click()`);
  await evaluate(`document.body.style.background='#0f0f0f'`);
  const panelShot = await call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(directory, 'save-panel.png'), Buffer.from(panelShot.data, 'base64'));
  await evaluate(`${panelRoot}.querySelector('#save-close').click()`);
  assert.equal(await evaluate(`${savePanel}.hidden`), true);
  assert.equal((await evaluate(saveStatus)).savePanel, 'closed');
  await evaluate(`document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelector('#open-save-panel').click()`);
  assert.equal(await evaluate(`${savePanel}.hidden`), false);
  passed('separate-save-popup-shows-live-status-and-minimize-close-persist', JSON.stringify(panelState));
  await setSaveOption('mergeAV', false);
  await navigate(fixtureUrl+'?merge-off=1');
  await waitFor(`document.querySelector('#simpbrowser-video-save')?.shadowRoot.querySelector('#save-video')?.textContent === '영상 저장'`, 'merge option off label');
  assert.equal((await evaluate(saveStatus)).mergeAV, false);
  assert.equal(await evaluate(`document.querySelector('#simpbrowser-video-save').hidden`), false);
  passed('merge-option-persists-and-updates-save-button');
  await setSaveOption('captureVideo', false);
  await navigate(fixtureUrl);
  assert.equal(await evaluate(`Function.prototype.toString.call(SourceBuffer.prototype.appendBuffer).includes('[native code]')`), true);
  passed('video-capture-disabled-restores-native-media-source-apis');
  await option('autoSkip', false);
  await navigate(fixtureUrl+'?options=1');
  assert.equal((await evaluate(status)).autoSkip, false);
  assert.equal((await evaluate(status)).ads, false);
  passed('independent-options-persist-after-reload');
  await evaluate(`localStorage.setItem('simpbrowser.youtube.settings.v1',JSON.stringify({ads:true,quality:'hd720',showControls:true}))`);
  await navigate(fixtureUrl+'?legacy=1');
  const migrated = await evaluate(status);
  assert.equal(migrated.ads, false);
  assert.equal(migrated.forceSeek, false);
  assert.equal(migrated.muteAds, false);
  assert.equal(migrated.autoSkip, true);
  assert.equal(migrated.hidePopups, true);
  assert.equal(migrated.quality, 'hd720');
  assert.equal(migrated.showControls, true);
  passed('legacy-settings-migrate-with-blocking-and-force-actions-off');
  await evaluate(`localStorage.removeItem('simpbrowser.video-save.v1');localStorage.setItem('simpbrowser.youtube.settings.v1',JSON.stringify({adOptionsVersion:1,quality:'hd1080',captureVideo:false,mergeAV:false,savePanel:'mini'}))`);
  await navigate(fixtureUrl+'?legacy-save=1');
  const migratedSave = await evaluate(saveStatus);
  assert.equal(migratedSave.mergeAV, false);
  assert.equal(migratedSave.savePanel, 'mini');
  await evaluate(`localStorage.removeItem('simpbrowser.video-save.v1')`);
  passed('legacy-youtube-save-options-carried-to-site-wide-module');
  await evaluate(`localStorage.setItem('simpbrowser.youtube.settings.v1',JSON.stringify({adOptionsVersion:1,ads:true,autoSkip:true,muteAds:true,forceSeek:true,quality:'hd1080'}))`);
  interceptedAds = 0;
  await navigate(fixtureUrl);
  await waitFor('window.actualQuality === "hd1080"', '1080p default');
  const initial = await evaluate('window.ytInitialPlayerResponse');
  assert.equal(initial.videoDetails.videoId, 'fixture');
  assert.ok(initial.streamingData.formats.length);
  for (const key of ['playerAds', 'adSlots', 'adPlacements']) assert.ok(!(key in initial));
  passed('initial-ad-data-removed-with-media-preserved');
  assert.equal(await evaluate('window.testTime'), 10);
  assert.equal(await evaluate('document.querySelector("video").playbackRate'), 1);
  assert.equal(await evaluate('getComputedStyle(document.querySelector("ytd-ad-slot-renderer")).display'), 'none');
  assert.notEqual(await evaluate('getComputedStyle(document.querySelector("#normal")).display'), 'none');
  passed('1080p-default-and-normal-video-unchanged');
  const fetched = await evaluate(`fetch('/youtubei/v1/player?fixture=fetch').then(r=>r.json())`);
  assert.equal(fetched.videoDetails.videoId, 'fixture');
  assert.ok(!('playerAds' in fetched) && !('adSlots' in fetched) && !('adPlacements' in fetched));
  passed('fetch-player-response-sanitized');
  const wrapped = await evaluate(`fetch('/youtubei/v1/player?fixture=wrapped').then(r=>r.json())`);
  assert.ok(!('playerAds' in wrapped.playerResponse));
  assert.deepEqual(wrapped.unrelated.adSlots, ['not-player-data']);
  passed('wrapped-player-response-cleaned-with-unrelated-data-preserved');
  for (const responseType of ['', 'json']) {
    const value = await evaluate(`new Promise((resolve,reject)=>{const x=new XMLHttpRequest();x.open('GET','/youtubei/v1/player?fixture=xhr');x.responseType=${JSON.stringify(responseType)};x.onload=()=>resolve(x.responseType==='json'?x.response:JSON.parse(x.responseText));x.onerror=()=>reject(Error('XHR failed'));x.send()})`);
    assert.equal(value.videoDetails.videoId, 'fixture');
    assert.ok(!('playerAds' in value) && !('adSlots' in value));
  }
  passed('xhr-text-and-json-player-responses-sanitized');
  for (const route of ['next', 'get_watch', 'navigation/resolve_url']) {
    const response = await evaluate(`fetch('/youtubei/v1/${route}').then(r=>r.json())`);
    const data = route.endsWith('resolve_url') ? response.endpoint.watchEndpoint.unserializedPrefetchData.playerResponse : response;
    assert.equal(data.videoDetails.videoId, 'fixture');
    for (const key of ['playerAds','adSlots','adPlacements']) assert.ok(!(key in data));
    if (response.unrelated) assert.deepEqual(response.unrelated.adSlots, ['keep']);
  }
  passed('navigation-prefetch-and-next-responses-sanitized');
  const legacy = await evaluate(`(()=>{window.ytplayer={config:{args:{player_response:JSON.stringify({videoDetails:{videoId:'legacy'},playerAds:[1]}),raw_player_response:{adSlots:[1],streamingData:{formats:[1]}}}}};return window.ytplayer.config.args})()`);
  assert.equal(JSON.parse(legacy.player_response).videoDetails.videoId, 'legacy');
  assert.ok(!('playerAds' in JSON.parse(legacy.player_response)));
  assert.ok(!('adSlots' in legacy.raw_player_response));
  passed('legacy-config-player-data-sanitized');

  assert.equal(await evaluate(`fetch('https://googleads.g.doubleclick.net/pagead/adview').then(r=>r.status)`), 204);
  await evaluate(`new Promise(resolve=>{const x=new XMLHttpRequest();x.open('POST','https://googleads.g.doubleclick.net/pagead/adview');x.onloadend=()=>resolve(x.status);x.send('ad')})`);
  assert.equal(interceptedAds, 0);
  passed('fetch-and-xhr-ad-requests-never-reach-network');
  assert.equal(await evaluate(`navigator.sendBeacon('https://googleads.g.doubleclick.net/pagead/adview?token=private-token', 'private-body')`), true);
  assert.equal(interceptedAds, 0);
  passed('ad-beacons-blocked-before-network');
  if (!injected) {
    await evaluate(`new Promise(resolve=>{const image=new Image();image.onload=image.onerror=()=>resolve();image.src='https://googleads.g.doubleclick.net/pagead/native-image';document.body.append(image)})`);
    await evaluate(`new Promise(resolve=>{const script=document.createElement('script');script.onload=script.onerror=()=>resolve();script.src='https://googleads.g.doubleclick.net/pagead/native-script';document.head.append(script)})`);
    assert.equal(interceptedAds, 0);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('img[src$="/native-image"]')).display`), 'none');
    await waitFor(`${status}.nativeBlockedRequests >= 2`, 'native request counters');
    passed('native-ad-image-and-script-requests-blocked');
  }
  assert.equal(await evaluate(`fetch('https://r1.googlevideo.com/videoplayback?fixture=1').then(r=>r.status)`), 200);
  assert.equal(await evaluate(`fetch('/api/stats/watchtime?fixture=1').then(r=>r.status)`), 200);
  passed('media-stream-and-non-ad-requests-are-not-blocked');
  await evaluate(`window.levels=['hd720','medium'];window.actualQuality='medium';document.dispatchEvent(new Event('yt-navigate-finish'))`);
  await waitFor('window.actualQuality === "hd720"', '720p fallback');
  passed('missing-1080p-falls-back-to-720p');
  await evaluate(`window.levels=['tiny'];window.actualQuality='auto';document.dispatchEvent(new Event('yt-navigate-finish'))`);
  await waitFor('window.actualQuality === "tiny"', '144p-only fallback');
  passed('144p-only-video-remains-playable');
  await evaluate(`window.levels=['hd2160','hd1440','hd1080','hd720'];window.actualQuality='hd720';document.dispatchEvent(new Event('yt-navigate-finish'))`);
  await waitFor('window.actualQuality === "hd1080"', 'SPA quality reapplication');
  passed('quality-reapplied-on-spa-navigation');
  await evaluate(`const p=document.querySelector('#movie_player');const b=document.createElement('button');b.className='ytp-ad-skip-button-modern';b.textContent='Skip ad';b.onclick=()=>{window.skipClicks++;p.classList.remove('ad-showing');b.remove()};p.append(b);p.classList.add('ad-showing')`);
  await waitFor('window.skipClicks === 1', 'ad skip button');
  assert.equal(await evaluate('window.testTime'), 10);
  passed('ad-skip-button-clicked-without-seeking-content');
  await evaluate(`window.testTime=0;window.testDuration=30;document.querySelector('#movie_player').classList.add('ad-showing')`);
  await waitFor('window.testTime === 30', 'finite ad skipped');
  await evaluate(`document.querySelector('#movie_player').classList.remove('ad-showing');window.testTime=5;window.testDuration=120`);
  await sleep(1200);
  assert.equal(await evaluate('window.testTime'), 5);
  assert.equal(await evaluate('document.querySelector("video").playbackRate'), 1);
  await evaluate(`window.testTime=0;window.testDuration=Infinity;document.querySelector('#movie_player').classList.add('ad-showing')`);
  await sleep(1200);
  assert.equal(await evaluate('window.testTime'), 0);
  await evaluate(`document.querySelector('#movie_player').classList.remove('ad-showing')`);
  passed('finite-ad-seek-only-no-live-or-normal-video-seek');
  await waitFor('!document.querySelector("video").muted', 'ad mute restored');
  // The real player re-applies its unmuted state when the next ad loads.
  await evaluate(`window.testTime=0;window.testDuration=Infinity;document.querySelector('#movie_player').classList.add('ad-showing')`);
  await waitFor('document.querySelector("video").muted', 'ad muted');
  await evaluate(`document.querySelector('video').muted=false`);
  await sleep(150);
  assert.equal(await evaluate('document.querySelector("video").muted'), true, 'player unmute during an ad is undone at once');
  await evaluate(`document.querySelector('video').dispatchEvent(new Event('loadstart'));document.querySelector('video').muted=false`);
  await waitFor('document.querySelector("video").muted', 'ad stays muted after the next ad loads');
  await evaluate(`document.querySelector('#movie_player').classList.remove('ad-showing')`);
  await waitFor('!document.querySelector("video").muted', 'mute restored after re-muted ad');
  await sleep(300);
  assert.equal(await evaluate('document.querySelector("video").muted'), false);
  passed('ad-mute-survives-player-unmuting');
  await evaluate(`window.testDuration=1800;window.testTime=15;document.querySelector('#movie_player').classList.add('ad-showing')`);
  await sleep(1200);
  assert.equal(await evaluate('window.testTime'), 15);
  await evaluate(`const badge=document.createElement('span');badge.className='ytp-ad-simple-ad-badge';badge.textContent='Ad';document.querySelector('#movie_player').append(badge)`);
  await waitFor('window.testTime === 1800', 'long ad with visible badge');
  await evaluate(`document.querySelector('#movie_player').classList.remove('ad-showing');document.querySelector('.ytp-ad-simple-ad-badge').remove();window.testTime=15`);
  await waitFor('!document.querySelector("video").muted', 'long ad mute restored');
  passed('long-video-seek-requires-ad-badge-and-restores-mute');
  await evaluate(`(()=>{const p=document.querySelector('#movie_player');window.serverMarker='SSAP, AD';window.serverSeeks=[];p.getStatsForNerds=()=>({debug_info:window.serverMarker});p.getProgressState=()=>({current:2,duration:25});p.seekTo=(time)=>{window.serverSeeks.push(time);window.serverMarker='CONTENT'}})()`);
  await waitFor('window.serverSeeks.length === 1', 'server ad segment seek');
  await sleep(1500);
  assert.deepEqual(await evaluate('window.serverSeeks'), [25]);
  assert.equal(await evaluate('window.testTime'), 15);
  await waitFor('!document.querySelector("video").muted', 'server ad mute restored');
  await evaluate(`window.serverMarker='SSAP, AD'`);
  await waitFor('window.serverSeeks.length === 2', 'second server ad segment seek');
  await sleep(1200);
  assert.deepEqual(await evaluate('window.serverSeeks'), [25,25]);
  assert.equal(await evaluate('window.testTime'), 15);
  passed('server-preroll-and-midroll-seek-segment-only-with-fresh-marker');

  await waitFor('!!document.querySelector("#simpbrowser-youtube-settings")', 'settings UI');
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{altKey:true,shiftKey:true,code:'KeyY'}))`);
  await evaluate(`const s=document.querySelector('#simpbrowser-youtube-settings').shadowRoot;s.querySelector('button[aria-controls="preferences"]').click();const q=s.querySelector('select');q.value='hd720';q.dispatchEvent(new Event('change'))`);
  await waitFor('window.actualQuality === "hd720"', 'settings quality selection');
  assert.equal((await evaluate(`JSON.parse(localStorage.getItem('simpbrowser.youtube.settings.v1'))`)).quality, 'hd720');
  assert.equal(await evaluate(`document.querySelector('#simpbrowser-youtube-settings').hidden`), false);
  passed('settings-ui-quality-change-and-storage');
  const counts = await evaluate(status);
  const displayed = await evaluate(`Object.fromEntries([...document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelectorAll('[data-stat]')].map(node=>[node.dataset.stat,node.textContent]))`);
  assert.equal(Number(displayed.total), counts.blockedRequests + counts.nativeBlockedRequests);
  for (const key of ['blockedRequests','nativeBlockedRequests','cleanedResponses',
    'skippedAds','observedAdResources','playbackErrors','responseParseErrors']) {
    assert.equal(Number(displayed[key]), counts[key]);
  }
  assert.ok(displayed.records.includes('/ 128'));
  passed('statistics-ui-matches-real-counters');
  const screenshot = await call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(directory, 'settings.png'), Buffer.from(screenshot.data, 'base64'));
  const recordCountBeforeReset = await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics().events.length`);
  await evaluate(`document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelector('#reset-statistics').click()`);
  const resetCounts = await evaluate(status);
  assert.equal(resetCounts.blockedRequests + resetCounts.nativeBlockedRequests, 0);
  assert.equal(resetCounts.cleanedResponses + resetCounts.skippedAds, 0);
  assert.equal(await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics().events.length`), recordCountBeforeReset);
  passed('statistics-reset-preserves-diagnostic-records');
  await navigate(fixtureUrl + '?persist=1');
  await waitFor(`${status}?.quality === 'hd720' && document.querySelector('#simpbrowser-youtube-settings')?.shadowRoot.querySelector('select')?.value === 'hd720' && window.actualQuality === 'hd720'`, 'quality persisted after navigation');
  passed('quality-persists-after-reload');
  await evaluate(`const s=document.querySelector('#simpbrowser-youtube-settings').shadowRoot;const a=s.querySelector('input');a.checked=false;a.dispatchEvent(new Event('change'))`);
  await waitFor(`${status}?.ads === false && !!window.ytInitialPlayerResponse?.playerAds && document.readyState === 'complete' && !!document.querySelector('#simpbrowser-youtube-settings')?.shadowRoot`, 'disable ads after reload');
  assert.notEqual(await evaluate('getComputedStyle(document.querySelector("ytd-ad-slot-renderer")).display'), 'none');
  await evaluate(`fetch('https://googleads.g.doubleclick.net/pagead/adview').then(r=>r.text())`);
  assert.equal(interceptedAds, 1);
  passed('ad-removal-can-be-disabled-and-restored-on-reload');
  if (!injected) {
    await evaluate(`new Promise(resolve=>{const image=new Image();image.onload=image.onerror=()=>resolve();image.src='https://googleads.g.doubleclick.net/pagead/unblocked-image';document.body.append(image)})`);
    assert.equal(interceptedAds, 2);
    passed('native-request-filter-respects-disabled-setting');
  }
  await evaluate(`(()=>{const now=Date.now;let clock=now();Date.now=()=>clock+=1001;const v=document.querySelector('video');for(let i=0;i<140;i++)v.dispatchEvent(new Event('error'));Date.now=now;})()`);
  const diagnostic = await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics()`);
  assert.equal(diagnostic.events.length, 128);
  assert.ok(diagnostic.counters.playbackErrors >= 140);
  assert.ok(!JSON.stringify(diagnostic).includes('private-token'));
  assert.ok(!JSON.stringify(diagnostic).includes('private-body'));
  assert.ok(!JSON.stringify(diagnostic).includes('https://'));
  assert.ok(diagnostic.events.every(event => Object.keys(event).every(
      key => ['type','at','count','transport','code'].includes(key))));
  passed('diagnostics-bounded-and-contain-no-request-data');
  await evaluate(`document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelector('#clear-diagnostics').click()`);
  assert.equal(await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics().events.length`), 0);
  assert.equal(await evaluate(status + '.diagnostics'), true);
  assert.ok((await evaluate(status)).playbackErrors >= 140);
  passed('clear-records-preserves-counters-and-diagnostic-setting');
  await evaluate(`const input=document.querySelector('#simpbrowser-youtube-settings').shadowRoot.querySelector('input[aria-label="로컬 진단 기록"]');input.checked=false;input.dispatchEvent(new Event('change'));document.querySelector('video').dispatchEvent(new Event('error'))`);
  assert.equal(await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics().enabled`), false);
  assert.equal(await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics().events.length`), 0);
  assert.equal(await evaluate(`sessionStorage.getItem('simpbrowser.youtube.diagnostics.v1')`), null);
  passed('diagnostics-can-be-disabled-and-cleared');
  await evaluate(`localStorage.removeItem('simpbrowser.youtube.settings.v1');sessionStorage.removeItem('simpbrowser.youtube.diagnostics.v1')`);
  await navigate('https://youtube.com.evil.test/__simpbrowser_test');
  assert.equal(await evaluate('window.beforePage'), false);
  assert.equal(await evaluate(`typeof window[Symbol.for('simpbrowser.youtube.v1')]`), 'undefined');
  passed('no-injection-on-lookalike-or-unrelated-origins');
  if (!injected) {
    const before = interceptedAds;
    await evaluate(`document.documentElement.setAttribute('data-simpbrowser-ad-policy','on');new Promise(resolve=>{const image=new Image();image.onload=image.onerror=()=>resolve();image.src='https://googleads.g.doubleclick.net/pagead/other-site-image';document.body.append(image)})`);
    assert.equal(interceptedAds, before + 1);
    passed('native-filter-does-not-apply-to-unrelated-origins');
  }
  await navigate('https://www.youtube-nocookie.com/__simpbrowser_test');
  assert.equal(await evaluate('window.beforePage'), true);
  await waitFor('window.actualQuality === "hd1080"', 'privacy-enhanced embed quality');
  passed('privacy-enhanced-youtube-origin-supported');
  // ---- Site-wide video saving on other sites ----
  const navigateTo = async (url, title) => {
    await call('Page.navigate', { url });
    await waitFor(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete' && document.title === ${JSON.stringify(title)}`, title);
  };
  const waitUntil = async (check, description, timeout = 20000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) { if (check()) return; await sleep(200); }
    throw new Error(`Timed out: ${description}`);
  };
  const genericUrl = 'https://video.example.test/__simpbrowser_generic';
  await navigateTo(genericUrl, 'Generic video fixture');
  const genericDefaults = await evaluate(saveStatus);
  assert.equal(genericDefaults.version, 1);
  assert.equal(genericDefaults.nativeDownload, true);
  assert.equal(genericDefaults.captureVideo, false);
  assert.equal(genericDefaults.panelMounted, false);
  assert.equal(await evaluate(`typeof window[Symbol.for('simpbrowser.youtube.v1')]`), 'undefined');
  assert.equal(await evaluate(`!!document.querySelector('#simpbrowser-video-save')`), false);
  assert.equal(await evaluate(`Function.prototype.toString.call(SourceBuffer.prototype.appendBuffer).includes('[native code]')`), true);
  passed('save-module-installed-inert-on-other-sites');
  const genericRoot = `document.querySelector('#simpbrowser-video-save')?.shadowRoot`;
  await evaluate(shortcutS);
  await waitFor(`!document.querySelector('#simpbrowser-video-save').hidden && ${genericRoot}.querySelector('#save-direct-info').textContent === 'h264.mp4'`, 'direct source shown in save panel');
  const directPanel = await evaluate(`(()=>{const r=${genericRoot};return {state:r.querySelector('#save-state').textContent,direct:!r.querySelector('#save-direct').hidden,capture:!r.querySelector('#save-video').hidden}})()`);
  assert.ok(directPanel.state.includes('원본 파일 저장 가능'), directPanel.state);
  assert.equal(directPanel.direct, true);
  assert.equal(directPanel.capture, false);
  const mouse = (type, x, y, extra = {}) => call('Input.dispatchMouseEvent',
      { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra });
  const dragPanel = async (dx, dy) => {
    const head = await evaluate(`(()=>{const r=${genericRoot}.querySelector('header h2').getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2}})()`);
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: head.x, y: head.y });
    await mouse('mousePressed', head.x, head.y);
    for (let step = 1; step <= 8; step++) {
      await mouse('mouseMoved', head.x + dx * step / 8, head.y + dy * step / 8);
    }
    await mouse('mouseReleased', head.x + dx, head.y + dy);
  };
  const before = (await evaluate(saveStatus)).panelRect;
  await dragPanel(220, 100);
  const moved = await evaluate(saveStatus);
  assert.ok(Math.abs(moved.panelRect.left - (before.left + 220)) <= 2, JSON.stringify([before, moved.panelRect]));
  assert.ok(Math.abs(moved.panelRect.top - (before.top + 100)) <= 2, JSON.stringify([before, moved.panelRect]));
  assert.equal(moved.globalPosition, true);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('simpbrowser.video-save.v1')).panelPosition`), undefined);
  assert.deepEqual(moved.panelPosition, { left: Math.round(moved.panelRect.left), top: Math.round(moved.panelRect.top) });
  await dragPanel(5000, 5000);
  const clamped = await evaluate(`(()=>{const r=document.querySelector('#simpbrowser-video-save').getBoundingClientRect();return {right:Math.round(r.right),top:r.top,innerWidth,innerHeight}})()`);
  assert.equal(clamped.right, clamped.innerWidth);
  assert.ok(clamped.top <= clamped.innerHeight - 40, JSON.stringify(clamped));
  await dragPanel(-300, -300);
  const kept = (await evaluate(saveStatus)).panelPosition;
  // The position is browser-wide: a different site opens the panel at the same place.
  await navigateTo('https://other-videos.example.test/__simpbrowser_generic', 'Generic video fixture');
  assert.equal((await evaluate(saveStatus)).savePanel, 'closed');
  await evaluate(shortcutS);
  await waitFor(`!!${genericRoot}?.querySelector('#save-direct') && !document.querySelector('#simpbrowser-video-save').hidden`, 'panel on another site');
  const restored = await evaluate(saveStatus);
  assert.ok(Math.abs(restored.panelRect.left - kept.left) <= 1 && Math.abs(restored.panelRect.top - kept.top) <= 1, JSON.stringify([kept, restored.panelRect]));
  await navigateTo(genericUrl, 'Generic video fixture');
  await waitFor(`!!${genericRoot}?.querySelector('#save-direct')`, 'panel after returning');
  const titlePoint = await evaluate(`(()=>{const r=${genericRoot}.querySelector('header h2').getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2}})()`);
  await mouse('mousePressed', titlePoint.x, titlePoint.y, { clickCount: 1 });
  await mouse('mouseReleased', titlePoint.x, titlePoint.y, { clickCount: 1 });
  await mouse('mousePressed', titlePoint.x, titlePoint.y, { clickCount: 2 });
  await mouse('mouseReleased', titlePoint.x, titlePoint.y, { clickCount: 2 });
  const reset = await evaluate(saveStatus);
  assert.equal(reset.panelPosition, null);
  assert.equal(Math.round(reset.panelRect.left), 18);
  await navigateTo('https://other-videos.example.test/__simpbrowser_generic', 'Generic video fixture');
  await waitFor(`!!${genericRoot}?.querySelector('#save-direct')`, 'panel on another site after reset');
  assert.equal(Math.round((await evaluate(saveStatus)).panelRect.left), 18);
  await navigateTo(genericUrl, 'Generic video fixture');
  await waitFor(`!!${genericRoot}?.querySelector('#save-direct')`, 'panel after reset return');
  const buttonPoint = await evaluate(`(()=>{const r=${genericRoot}.querySelector('#save-minimize').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
  await mouse('mousePressed', buttonPoint.x, buttonPoint.y);
  await mouse('mouseMoved', buttonPoint.x + 80, buttonPoint.y);
  await mouse('mouseReleased', buttonPoint.x + 80, buttonPoint.y);
  assert.equal(Math.round((await evaluate(saveStatus)).panelRect.left), 18);
  passed('save-panel-drags-by-header-clamps-and-keeps-one-global-position', JSON.stringify({ moved: moved.panelPosition, kept }));
  const downloadDirectory = path.join(directory, 'downloads');
  await mkdir(downloadDirectory, { recursive: true });
  try {
    await call('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: downloadDirectory, eventsEnabled: true });
  } catch {
    await call('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDirectory });
  }
  downloads.length = 0;
  await evaluate(`${genericRoot}.querySelector('#save-direct').click()`);
  await waitUntil(() => downloads.some(event => event.method.endsWith('downloadWillBegin')), 'native download started');
  const begin = downloads.find(event => event.method.endsWith('downloadWillBegin')).params;
  assert.equal(begin.url, 'https://video.example.test/__simpbrowser_media/h264.mp4');
  await waitUntil(() => downloads.some(event => event.method.endsWith('downloadProgress') && event.params.state === 'completed'), 'native download completed');
  const savedFile = await readFile(path.join(downloadDirectory, begin.guid)).catch(() => readFile(path.join(downloadDirectory, begin.suggestedFilename)));
  assert.equal(savedFile.length, media.get('h264.mp4').length);
  assert.ok(/다운로드를 시작했습니다/.test(await evaluate(`${genericRoot}.querySelector('#save-message').textContent`)));
  passed('plain-video-source-saved-through-download-manager', `${begin.suggestedFilename} ${savedFile.length}B`);
  await setSaveOption('savePanel', 'closed');
  await navigateTo('https://video.example.test/__simpbrowser_generic_frame', 'Generic frame fixture');
  await waitFor(`document.querySelector('#player').contentDocument?.readyState === 'complete' && !!document.querySelector('#player').contentWindow[Symbol.for('simpbrowser.videosave.v1')]`, 'framed player ready');
  await evaluate(shortcutS);
  await waitFor(`(()=>{const h=document.querySelector('#player').contentDocument.querySelector('#simpbrowser-video-save');return !!h && !h.hidden})()`, 'panel opened inside the frame with the video');
  assert.equal(await evaluate(`!!document.querySelector('#simpbrowser-video-save')`), false);
  passed('shortcut-opens-panel-in-the-frame-that-has-the-video');
  await setSaveOption('captureVideo', true);
  await setSaveOption('mergeAV', true);
  await setSaveOption('savePanel', 'open');
  await navigateTo('https://video.example.test/__simpbrowser_generic_mse', 'Generic MSE fixture');
  await waitFor(`!!${genericRoot}?.querySelector('#save-video')`, 'generic capture panel');
  const streamSave = (buffers, trim = null) => evaluate(`(async()=>{
    const root=${genericRoot};
    root.querySelector('#reset-capture').click();
    const element=document.createElement('video');element.muted=true;document.body.append(element);
    const ms=new MediaSource();element.src=URL.createObjectURL(ms);
    await new Promise(r=>ms.addEventListener('sourceopen',r,{once:true}));
    const list=${JSON.stringify(buffers)};
    const loaded=await Promise.all(list.map(([name])=>fetch('/__simpbrowser_media/'+name).then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b))));
    const sources=list.map(([,type])=>ms.addSourceBuffer(type));
    for(let i=0;i<sources.length;i++){const bytes=loaded[i],cut=Math.floor(bytes.length*0.41);
      for(const part of [bytes.subarray(0,cut),bytes.subarray(cut)]){sources[i].appendBuffer(part);
        await new Promise((r,j)=>{sources[i].addEventListener('updateend',r,{once:true});sources[i].addEventListener('error',()=>j(new Error('append failed')),{once:true})})}}
    const trim=${JSON.stringify(trim)};
    const toggle=root.querySelector('#trim-enabled');
    if(!!trim!==toggle.checked)toggle.click();
    if(trim){
      element.currentTime=trim.now;await new Promise(r=>element.addEventListener('seeked',r,{once:true}));
      await new Promise(r=>setTimeout(r,50));
      root.querySelector('#trim-start-now').click();
      const end=root.querySelector('#trim-end');end.value=trim.end;end.dispatchEvent(new Event('input'));
    }
    const startValue=root.querySelector('#trim-start').value,info=root.querySelector('#trim-info').textContent;
    const original=URL.createObjectURL;let blob;URL.createObjectURL=b=>{blob=b;return original.call(URL,b)};
    const click=HTMLAnchorElement.prototype.click;let name='';HTMLAnchorElement.prototype.click=function(){name=this.download};
    root.querySelector('#save-video').click();
    const deadline=performance.now()+10000;
    while(!name&&performance.now()<deadline)await new Promise(r=>setTimeout(r,50));
    URL.createObjectURL=original;HTMLAnchorElement.prototype.click=click;
    const player=document.createElement('video');player.muted=true;player.src=original.call(URL,blob);document.body.append(player);
    await new Promise((r,j)=>{player.onloadedmetadata=r;player.onerror=()=>j(new Error('saved file error '+player.error?.code))});
    await player.play();await new Promise(r=>setTimeout(r,1500));
    const result={name,size:blob.size,startValue,info,message:root.querySelector('#save-message').textContent,width:player.videoWidth,duration:player.duration,
      audioBytes:player.webkitAudioDecodedByteCount,videoBytes:player.webkitVideoDecodedByteCount};
    player.remove();element.remove();return result})()`);
  const separate = await streamSave([['h264.mp4', 'video/mp4; codecs="avc1.640015"'], ['aac.m4a', 'audio/mp4; codecs="mp4a.40.2"']]);
  assert.equal(separate.name, 'Generic MSE fixture.mp4', separate.message);
  assert.ok(separate.width === 320 && Math.abs(separate.duration - 4) < 0.2 && separate.audioBytes > 0 && separate.videoBytes > 0, JSON.stringify(separate));
  const muxed = await streamSave([['muxed.mp4', 'video/mp4; codecs="avc1.640015,mp4a.40.2"']]);
  assert.equal(muxed.name, 'Generic MSE fixture.mp4', muxed.message);
  assert.ok(muxed.message.includes('이미 한 파일'), muxed.message);
  assert.ok(muxed.width === 320 && muxed.audioBytes > 0 && muxed.videoBytes > 0, JSON.stringify(muxed));
  passed('streaming-capture-and-merge-on-other-sites-including-premuxed-streams',
      `separate ${separate.size}B; premuxed ${muxed.size}B`);
  // Time range: "현재" fills the start from the playhead (1.4s), the cut snaps
  // to the keyframe at 1.0s and ends at 3.0s; WebM with an empty end runs to the end.
  const trimmedMp4 = await streamSave([['h264.mp4', 'video/mp4; codecs="avc1.640015"'], ['aac.m4a', 'audio/mp4; codecs="mp4a.40.2"']], { now: 1.4, end: '3' });
  assert.equal(trimmedMp4.startValue, '0:01.4');
  assert.ok(trimmedMp4.info.includes('요청 0:01.4~0:03'), trimmedMp4.info);
  assert.equal(trimmedMp4.name, 'Generic MSE fixture [0m01s-0m03s].mp4', trimmedMp4.message);
  assert.ok(trimmedMp4.message.includes('0:01~0:03 구간'), trimmedMp4.message);
  assert.ok(trimmedMp4.width === 320 && Math.abs(trimmedMp4.duration - 2) < 0.15 &&
      trimmedMp4.audioBytes > 0 && trimmedMp4.videoBytes > 0, JSON.stringify(trimmedMp4));
  const trimmedWebm = await streamSave([['vp9.webm', 'video/webm; codecs="vp9"'], ['opus.webm', 'audio/webm; codecs="opus"']], { now: 2.2, end: '' });
  assert.equal(trimmedWebm.name, 'Generic MSE fixture [0m02s-0m04s].webm', trimmedWebm.message);
  assert.ok(trimmedWebm.width === 320 && Math.abs(trimmedWebm.duration - 2) < 0.15 &&
      trimmedWebm.audioBytes > 0 && trimmedWebm.videoBytes > 0, JSON.stringify(trimmedWebm));
  await evaluate(`(()=>{const e=${genericRoot}.querySelector('#trim-end');e.value='0:00.5';e.dispatchEvent(new Event('input'))})()`);
  await waitFor(`${genericRoot}.querySelector('#trim-info').dataset.tone === 'error'`, 'invalid range reported');
  await evaluate(`${genericRoot}.querySelector('#save-video').click()`);
  await waitFor(`${genericRoot}.querySelector('#save-message').textContent.includes('끝 시간은 시작 시간보다 뒤여야')`, 'invalid range blocks saving');
  assert.equal((await evaluate(saveStatus)).trim.enabled, true);
  passed('time-range-trim-saves-only-the-selected-part',
      `mp4 ${trimmedMp4.duration.toFixed(2)}s ${trimmedMp4.size}B; webm ${trimmedWebm.duration.toFixed(2)}s ${trimmedWebm.size}B`);
  const genericShot = await call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(directory, 'save-panel-generic.png'), Buffer.from(genericShot.data, 'base64'));
  await evaluate(`localStorage.removeItem('simpbrowser.video-save.v1')`);
  assert.deepEqual(networkErrors, []);
  await call('Fetch.disable');
  if (!injected) {
    await call('Page.navigate', { url: 'chrome://version/' });
    await waitFor(`document.querySelector('tr .label')?.textContent.trim() === 'SimpBrowser'`, 'SimpBrowser product label on version page');
    passed('simpbrowser-brand', await evaluate(`document.querySelector('tr .label').textContent.trim()`));
  }
  if (live) {
    await call('Page.navigate', { url: liveUrl });
    await waitFor(`!!document.querySelector('video') && !!window[Symbol.for('simpbrowser.youtube.v1')]`, 'live YouTube player', 90000);
    await evaluate(`document.querySelector('video').muted=true; document.querySelector('video').play().catch(()=>{})`);
    await waitFor(`document.querySelector('video')?.currentTime > 2 && document.querySelector('video')?.videoHeight > 0 && !document.querySelector('#movie_player')?.classList.contains('ad-showing')`, 'live YouTube playback', 90000);
    const playbackStart = await evaluate(`document.querySelector('video').currentTime`);
    await sleep(10000);
    await waitFor(`(()=>{const height={tiny:144,small:240,medium:360,large:480,hd720:720,hd1080:1080,hd1440:1440,hd2160:2160}[${status}.selectedQuality];return !height || document.querySelector('video')?.videoHeight === height})()`, 'decoded resolution catches up with selected quality', 60000);
    result.live = await evaluate(`({status:${status},isLive:document.querySelector('#movie_player')?.getVideoData?.()?.isLive,liveNow:window.ytInitialPlayerResponse?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow,video:{time:document.querySelector('video').currentTime,width:document.querySelector('video').videoWidth,height:document.querySelector('video').videoHeight,paused:document.querySelector('video').paused},quality:document.querySelector('#movie_player')?.getPlaybackQuality?.(),levels:document.querySelector('#movie_player')?.getAvailableQualityLevels?.(),ad:document.querySelector('#movie_player')?.classList.contains('ad-showing')})`);
    result.diagnostics = await evaluate(`window[Symbol.for('simpbrowser.youtube.v1')].getDiagnostics()`);
    assert.equal(result.live.ad, false);
    assert.ok(result.live.video.time > 2);
    assert.equal(result.live.video.paused, false);
    assert.ok(result.live.video.time > playbackStart + 1, 'Playback must keep advancing');
    assert.ok(result.live.quality === result.live.status.selectedQuality, JSON.stringify(result.live));
    const expectedHeight = { tiny: 144, small: 240, medium: 360, large: 480,
      hd720: 720, hd1080: 1080, hd1440: 1440, hd2160: 2160 }[result.live.status.selectedQuality];
    if (expectedHeight) assert.equal(result.live.video.height, expectedHeight,
        'Decoded video resolution must match the selected quality');
    const shot = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(directory, 'youtube-live.png'), Buffer.from(shot.data, 'base64'));
    passed('live-youtube-playback-and-quality', result.live);
  }
  result.passed = true;
} catch (error) {
  result.passed = false;
  result.error = String(error.stack || error);
  process.exitCode = 1;
} finally {
  socket?.close();
  browser.stderr.destroy();
  browser.unref();
  if (browser.pid && process.platform !== 'win32') {
    try { process.kill(-browser.pid, 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') console.error(error.message); }
  }
  if (browser.pid && process.platform === 'win32') {
    const cleanup = spawn('taskkill', ['/PID', String(browser.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore' });
    cleanup.on('error', () => {});
    cleanup.unref();
  }
  result.finishedAt = new Date().toISOString();
  await writeFile(path.join(directory, 'results.json'), JSON.stringify(result, null, 2));
  await writeFile(path.join(directory, 'browser-stderr.log'), stderr);
  console.log(JSON.stringify(result, null, 2));
}
