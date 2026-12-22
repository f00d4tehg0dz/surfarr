/* global mpegts, SurfGuide */
'use strict';

// SurfArr Player: the window. Finds a tuner (through the Rust side), loads
// its channels and guide, and plays a channel. The thinking that can be
// tested without a window lives in lib/guide.js.

(() => {
  const G = SurfGuide;
  const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);
  const el = {
    video: $('video'), banner: $('banner'), number: $('banner-number'), name: $('banner-name'), now: $('banner-now'),
    progress: $('banner-progress'), next: $('banner-next'), entry: $('entry'), status: $('status'), list: $('list'),
    items: $('list-items'), listTitle: $('list-title'), controls: $('controls'), setup: $('setup'), found: $('setup-found'),
    message: $('setup-message'), error: $('setup-error'), address: $('setup-address'), volume: $('volume'), mute: $('btn-mute'),
  };
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem(`surfarr.${key}`); return v === null ? fallback : v; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(`surfarr.${key}`, String(value)); } catch { /* private mode */ } },
  };

  const state = { relay: '', base: '', name: 'SurfArr', channels: [], guide: new Map(), current: -1, pick: -1, player: null, attempts: 0, tunedAt: 0, lastTime: 0, lastMoved: 0, typed: '', timers: {} };
  // "No server": the public SurfArr channels, played by the watch page in app mode
  const API_WATCH_URL = 'https://www.surfarr.tv/watch.html?app=windows';
  const FIRST_PICTURE_MS = 60000; // a channel may wait for its video or its next keyframe
  const STALL_MS = 15000;
  const MAX_ATTEMPTS = 4;

  // --- finding and connecting ---------------------------------------------------------

  const getJson = async (path) => {
    const res = await fetch(`${state.relay}${path}`, { cache: 'no-store' });
    if (!res.ok) throw new Error((await res.text()).slice(0, 200) || `The server answered ${res.status}`);
    return res.json();
  };

  async function search() {
    el.message.textContent = 'Looking for SurfArr on your network…';
    el.found.replaceChildren();
    let tuners = [];
    try { tuners = await invoke('discover'); } catch { /* shown as none found */ }
    el.message.textContent = tuners.length ? 'Pick your server:' : 'No server answered. Type its address below (it is the address you open the SurfArr dashboard at).';
    for (const t of tuners) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = t.baseUrl.replace(/^http:\/\//, '');
      const small = document.createElement('small');
      small.textContent = `Tuner ${t.deviceId}, ${t.tunerCount} ${t.tunerCount === 1 ? 'stream' : 'streams'} at a time`;
      button.appendChild(small);
      button.addEventListener('click', () => connect(t.baseUrl));
      li.appendChild(button);
      el.found.appendChild(li);
    }
    return tuners;
  }

  // --- no server: the public channels -------------------------------------------------

  function apiMode() { return !$('api-view').hidden; }

  function watchWithoutServer() {
    stop();
    clearInterval(state.timers.guide);
    store.set('mode', 'api');
    for (const part of [el.setup, el.banner, el.controls, el.list, el.status, el.entry]) part.hidden = true;
    const view = $('api-view');
    view.hidden = false;
    if (!view.src.startsWith(API_WATCH_URL)) view.src = API_WATCH_URL;
    // Keys (channel up/down, numbers, Enter for the list) go to the page
    view.addEventListener('load', () => { try { view.focus(); } catch { /* still clickable */ } }, { once: true });
    view.focus();
    document.title = 'SurfArr Player';
    showApiBar();
  }

  function leaveApiMode() {
    const view = $('api-view');
    view.hidden = true;
    view.removeAttribute('src');
    $('api-bar').hidden = true;
    store.set('mode', 'server');
  }

  function showApiBar() {
    const bar = $('api-bar');
    bar.hidden = false;
    clearTimeout(state.timers.apiBar);
    state.timers.apiBar = setTimeout(() => { bar.hidden = true; $('api-view').focus(); }, 4000);
  }

  function showSetup(error) {
    stop();
    if (apiMode()) leaveApiMode();
    el.setup.hidden = false;
    el.error.hidden = !error;
    el.error.textContent = error || '';
    el.address.value = store.get('tuner', '');
    for (const part of [el.banner, el.controls, el.list, el.status]) part.hidden = true;
  }

  async function connect(address) {
    el.error.hidden = true;
    try {
      const link = await invoke('connect', { address });
      state.relay = link.relayUrl;
      state.base = link.baseUrl;
      const [info, lineup] = await Promise.all([getJson('/discover.json').catch(() => ({})), getJson('/lineup.json')]);
      state.name = String(info.FriendlyName || 'SurfArr').slice(0, 60);
      state.channels = G.parseLineup(lineup, state.relay);
      if (!state.channels.length) throw new Error('That server has no channels switched on yet.');
      store.set('tuner', state.base);
      document.title = `${state.name} · SurfArr Player`;
      el.listTitle.textContent = `${state.name} · ${state.channels.length} channels`;
      el.setup.hidden = true;
      loadGuide();
      clearInterval(state.timers.guide);
      state.timers.guide = setInterval(loadGuide, 10 * 60000);
      const last = G.findByNumber(state.channels, store.get('channel', ''));
      tune(last === -1 ? 0 : last);
    } catch (err) {
      showSetup(`Could not connect to ${address}: ${String((err && err.message) || err)}`);
    }
  }

  async function loadGuide() {
    try {
      const res = await fetch(`${state.relay}/epg.xml`, { cache: 'no-store' });
      if (!res.ok) return;
      state.guide = G.matchGuide(state.channels, G.parseXmltv(await res.text()));
      paintBanner();
      if (!el.list.hidden) paintList();
    } catch { /* the channels still play without a guide */ }
  }

  // --- playing --------------------------------------------------------------------------

  function stop() {
    clearTimeout(state.timers.retry);
    if (state.player) {
      try { state.player.pause(); state.player.unload(); state.player.detachMediaElement(); state.player.destroy(); } catch { /* already gone */ }
      state.player = null;
    }
    el.video.removeAttribute('src');
  }

  function say(title, detail, action) {
    el.status.replaceChildren();
    if (!title) { el.status.hidden = true; return; }
    const strong = document.createElement('strong');
    strong.textContent = title;
    el.status.append(strong);
    if (detail) el.status.append(detail);
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      button.addEventListener('click', action.run);
      el.status.append(button);
    }
    el.status.hidden = false;
  }

  function tune(index, keepAttempts) {
    if (index < 0 || index >= state.channels.length) return;
    stop();
    const ch = state.channels[index];
    state.current = index;
    state.pick = index;
    if (!keepAttempts) state.attempts = 0;
    state.tunedAt = Date.now();
    state.lastTime = 0;
    state.lastMoved = Date.now();
    store.set('channel', ch.number);
    paintBanner();
    wake();
    if (!el.list.hidden) paintList();
    if (typeof mpegts === 'undefined' || !mpegts.isSupported()) {
      say('This computer can\'t play the stream', 'The Windows web view on it is missing what it needs for video. Updating Windows usually fixes that.');
      return;
    }
    say('Tuning…', `${ch.number} ${ch.name}`);
    const player = mpegts.createPlayer(
      { type: 'mpegts', isLive: true, url: ch.url },
      { enableWorker: false, enableStashBuffer: false, liveBufferLatencyChasing: false, lazyLoad: false, autoCleanupSourceBuffer: true }
    );
    state.player = player;
    player.attachMediaElement(el.video);
    player.on(mpegts.Events.ERROR, (type, detail) => { if (state.player === player) retry(`${type}: ${detail}`); });
    player.load();
    const playing = el.video.play();
    if (playing && playing.catch) playing.catch(() => {});
  }

  function retry(why) {
    if (state.current === -1) return;
    stop();
    state.attempts++;
    const ch = state.channels[state.current];
    if (state.attempts > MAX_ATTEMPTS) {
      say('This channel isn\'t answering', `${ch.number} ${ch.name}. ${why || ''}`.trim(), { label: 'Try again', run: () => tune(state.current) });
      return;
    }
    say('Tuning…', `${ch.number} ${ch.name}`);
    state.timers.retry = setTimeout(() => tune(state.current, true), 1500 * state.attempts);
  }

  // Is the picture moving? If not for a while, tune again: on a channel
  // that follows a schedule that lands back where the guide is.
  setInterval(() => {
    if (!state.player) return;
    const now = Date.now();
    if (el.video.currentTime > state.lastTime + 0.2) {
      state.lastTime = el.video.currentTime;
      state.lastMoved = now;
      state.attempts = 0;
      if (!el.status.hidden) say('');
      return;
    }
    if (el.video.paused && state.lastTime > 0) { el.video.play().catch(() => {}); }
    const waited = now - state.lastMoved;
    if (state.lastTime === 0 ? now - state.tunedAt > FIRST_PICTURE_MS : waited > STALL_MS) retry('The stream stopped.');
  }, 2000);

  // --- what is on -------------------------------------------------------------------------

  function paintBanner() {
    const ch = state.channels[state.current];
    if (!ch) return;
    const { now, next, progress } = G.nowNext(state.guide.get(ch.number), Date.now());
    el.number.textContent = ch.number;
    el.name.textContent = ch.name;
    el.now.textContent = now ? now.title : ch.name;
    el.progress.style.width = `${Math.round(progress * 100)}%`;
    el.next.textContent = now ? `${G.clock(now.start)} to ${G.clock(now.stop)}${next ? ` · Next: ${next.title}` : ''}` : next ? `Next at ${G.clock(next.start)}: ${next.title}` : '';
  }
  setInterval(paintBanner, 20000);

  function paintList() {
    const time = Date.now();
    el.items.replaceChildren(...state.channels.map((ch, i) => {
      const li = document.createElement('li');
      li.className = `${i === state.current ? 'on' : ''} ${i === state.pick ? 'pick' : ''}`.trim();
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = ch.number;
      const c = document.createElement('span');
      c.className = 'c';
      const b = document.createElement('b');
      b.textContent = ch.name;
      const s = document.createElement('span');
      const { now } = G.nowNext(state.guide.get(ch.number), time);
      s.textContent = now ? now.title : '';
      c.append(b, s);
      li.append(n, c);
      li.addEventListener('click', () => { tune(i); toggleList(false); });
      return li;
    }));
    const picked = el.items.children[state.pick];
    if (picked) picked.scrollIntoView({ block: 'nearest' });
  }

  function toggleList(show) {
    const open = show === undefined ? el.list.hidden : show;
    el.list.hidden = !open;
    el.banner.hidden = open; // the list covers that corner
    if (open) { state.pick = state.current; paintList(); } else wake();
  }

  // --- controls ---------------------------------------------------------------------------

  // The banner and the buttons show on any movement and go away again
  function wake() {
    if (!el.setup.hidden) return;
    document.body.classList.remove('idle');
    el.banner.hidden = !el.list.hidden;
    el.controls.hidden = false;
    clearTimeout(state.timers.idle);
    state.timers.idle = setTimeout(() => {
      if (!el.list.hidden) return;
      el.banner.hidden = true;
      el.controls.hidden = true;
      document.body.classList.add('idle');
    }, 4500);
  }

  const change = (delta) => tune(G.step(state.channels.length, state.current, delta));

  async function fullscreen() {
    try { await invoke('set_fullscreen', { on: !(await invoke('is_fullscreen')) }); } catch { /* stays as it is */ }
  }

  function setVolume(value, muted) {
    el.video.volume = Math.min(1, Math.max(0, value));
    el.video.muted = !!muted;
    el.volume.value = String(Math.round(el.video.volume * 100));
    el.mute.textContent = el.video.muted ? 'Unmute' : 'Mute';
    store.set('volume', el.video.volume);
    store.set('muted', el.video.muted ? '1' : '0');
  }

  function typeDigit(d) {
    state.typed = (state.typed + d).slice(0, 5);
    el.entry.textContent = state.typed;
    el.entry.hidden = false;
    clearTimeout(state.timers.typed);
    state.timers.typed = setTimeout(commitTyped, 1600);
  }
  function commitTyped() {
    clearTimeout(state.timers.typed);
    const index = G.findByNumber(state.channels, state.typed);
    state.typed = '';
    el.entry.hidden = true;
    if (index !== -1) tune(index);
  }

  document.addEventListener('mousemove', () => { if (apiMode()) showApiBar(); else wake(); });
  document.addEventListener('keydown', (e) => {
    if (apiMode()) { if (e.key === 'F11') { e.preventDefault(); fullscreen(); } return; }
    if (!el.setup.hidden || e.ctrlKey || e.altKey || e.metaKey) return;
    wake();
    const listOpen = !el.list.hidden;
    if (/^[0-9]$/.test(e.key)) { typeDigit(e.key); return; }
    switch (e.key) {
      case 'ArrowUp': case 'PageUp':
        if (listOpen) { state.pick = G.step(state.channels.length, state.pick, -1); paintList(); } else change(1);
        break;
      case 'ArrowDown': case 'PageDown':
        if (listOpen) { state.pick = G.step(state.channels.length, state.pick, 1); paintList(); } else change(-1);
        break;
      case 'Enter':
        if (state.typed) commitTyped();
        else if (listOpen) { tune(state.pick); toggleList(false); } else toggleList(true);
        break;
      case 'Escape': case 'Backspace':
        if (state.typed) { state.typed = ''; el.entry.hidden = true; clearTimeout(state.timers.typed); } else if (listOpen) toggleList(false);
        else invoke('set_fullscreen', { on: false }).catch(() => {});
        break;
      case 'f': case 'F': case 'F11': fullscreen(); break;
      case 'm': case 'M': setVolume(el.video.volume, !el.video.muted); break;
      case 'g': case 'G': case 'c': case 'C': toggleList(); break;
      case '+': case '=': setVolume(el.video.volume + 0.05, false); break;
      case '-': case '_': setVolume(el.video.volume - 0.05, el.video.muted); break;
      default: return;
    }
    e.preventDefault();
  });
  el.video.addEventListener('dblclick', fullscreen);
  el.video.addEventListener('click', () => { if (!el.list.hidden) toggleList(false); });
  $('btn-list').addEventListener('click', () => toggleList());
  $('list-close').addEventListener('click', () => toggleList(false));
  $('btn-up').addEventListener('click', () => change(1));
  $('btn-down').addEventListener('click', () => change(-1));
  $('btn-full').addEventListener('click', fullscreen);
  $('btn-tuner').addEventListener('click', () => { showSetup(''); search(); });
  el.mute.addEventListener('click', () => setVolume(el.video.volume, !el.video.muted));
  el.volume.addEventListener('input', () => setVolume(Number(el.volume.value) / 100, false));
  $('setup-form').addEventListener('submit', (e) => { e.preventDefault(); if (el.address.value.trim()) connect(el.address.value.trim()); });
  $('setup-again').addEventListener('click', search);
  $('setup-api').addEventListener('click', watchWithoutServer);
  // The page in the frame says when its own controls come up, and passes on F11 and Esc
  window.addEventListener('message', (e) => {
    if (!apiMode() || e.origin !== new URL(API_WATCH_URL).origin || !e.data || e.data.type !== 'surfarr-app') return;
    if (e.data.event === 'fullscreen') fullscreen();
    showApiBar();
  });
  $('api-full').addEventListener('click', () => { fullscreen(); showApiBar(); });
  $('api-server').addEventListener('click', () => { showSetup(''); search(); });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // --- start ------------------------------------------------------------------------------

  setVolume(Number(store.get('volume', '1')), store.get('muted', '0') === '1');
  const saved = store.get('tuner', '');
  if (store.get('mode', '') === 'api') watchWithoutServer();
  else if (saved) connect(saved);
  else {
    showSetup('');
    search().then((tuners) => { if (tuners.length === 1 && !el.setup.hidden) connect(tuners[0].baseUrl); });
  }
})();
