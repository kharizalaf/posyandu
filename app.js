/* ============================================================================
   SISTEM POSYANDU v3.1 — Frontend Logic
   - Live Sync 5 perangkat (Pendaftar, Non-Nakes, Nakes, Monitor TV, Pengawas)
   - Suara Antrean Bahasa Indonesia (id-ID + Terbilang + Chime Web Audio)
   - Dukungan penuh angka 0 pada seluruh isian pengukuran & tanda vital
   ============================================================================ */

(function () {
  'use strict';

  const CFG = window.POSYANDU_CONFIG || {};
  const LS_KEYS = {
    theme: 'posyandu_v31_theme',
    role: 'posyandu_v31_role',
    posyanduId: 'posyandu_v31_psy',
    apiOverride: 'posyandu_v31_api_url',
    maskName: 'posyandu_v31_mask',
    speakMode: 'posyandu_v31_speak_mode',
    refreshMs: 'posyandu_v31_refresh_ms',
    adminPin: 'posyandu_v31_pin_session'
  };

  const ROLE_TO_TAB = {
    umum: 'daftar',
    daftar: 'daftar',
    nonnakes: 'nonnakes',
    nakes: 'nakes',
    monitor: 'monitor',
    pengawas: 'pengawas'
  };

  const STATUS_LABEL = {
    MENUNGGU_NON_NAKES: 'Menunggu Non-Nakes',
    MENUNGGU_NAKES: 'Menunggu Nakes',
    SELESAI: 'Selesai',
    BATAL: 'Batal'
  };

  // ==========================================================================
  // STATE
  // ==========================================================================
  const state = {
    activeTab: 'daftar',
    role: 'umum',
    posyanduId: '',
    tanggal: todayLocal(),
    posyanduList: [],
    pesertaList: [],
    queue: [],
    reportRows: [],
    events: [],
    seenEventIds: new Set(),
    freshIds: new Map(), // kunjungan_id -> timestamp expiry
    selectedNNId: '',
    selectedNKId: '',
    nnFilter: 'MENUNGGU_NON_NAKES',
    nkFilter: 'MENUNGGU_NAKES',
    pgwFilter: 'ALL',
    syncV: 0,
    masterV: 0,
    syncBootstrapped: false,
    isCheckingSync: false,
    isLoadingQueue: false,
    syncTimer: null,
    refreshMs: Number(localStorage.getItem(LS_KEYS.refreshMs) ?? CFG.SYNC_INTERVAL_MS ?? 3000),
    speakMode: localStorage.getItem(LS_KEYS.speakMode) || 'all',
    maskName: localStorage.getItem(LS_KEYS.maskName) === '1',
    audioUnlocked: false,
    audioCtx: null,
    idVoice: null,
    voicesLoaded: false,
    speechQueue: [],
    isSpeaking: false,
    spotlightTimer: null,
    wakeLock: null,
    adminPin: sessionStorage.getItem(LS_KEYS.adminPin) || '',
    broadcast: null,
    lastSyncClock: '',
    confirmCb: null
  };

  // ==========================================================================
  // DOM HELPERS & UTILITIES (ZERO-SAFE!)
  // ==========================================================================
  const $ = (id) => document.getElementById(id);

  function todayLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function nowClockStr() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((x) => String(x).padStart(2, '0')).join(':');
  }

  function pad2(n) {
    const x = parseInt(n, 10) || 0;
    return x < 10 ? '0' + x : String(x);
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // Zero-safe number parser: "" -> "", "0" -> 0, "12,5" -> 12.5
  function parseOptionalNum(val) {
    if (val === null || val === undefined || val === '') return '';
    if (typeof val === 'number') return Number.isFinite(val) ? val : '';
    const s = String(val).trim().replace(',', '.');
    if (s === '') return '';
    const n = Number(s);
    return Number.isFinite(n) ? n : '';
  }

  function hasNum(val) {
    return val !== '' && val !== null && val !== undefined && Number.isFinite(Number(val));
  }

  function fmtNum(val, unit = '') {
    if (!hasNum(val)) return '—';
    const n = Number(val);
    const txt = Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
    return unit ? `${txt} ${unit}` : txt;
  }

  function formatAge(dobStr) {
    if (!dobStr) return '';
    const dob = new Date(dobStr + 'T00:00:00');
    if (isNaN(dob.getTime())) return '';
    const now = new Date();
    let years = now.getFullYear() - dob.getFullYear();
    let months = now.getMonth() - dob.getMonth();
    let days = now.getDate() - dob.getDate();
    if (days < 0) months--;
    if (months < 0) { years--; months += 12; }
    if (years < 0) return 'Tanggal tidak valid';
    if (years === 0) return `${months} bln`;
    if (years < 5) return `${years} th ${months} bln`;
    return `${years} th`;
  }

  function timeToMinutes(tStr) {
    if (!tStr) return null;
    const m = String(tStr).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]) + (Number(m[3] || 0) / 60);
  }

  function waitMinutes(startTime, endTime = null) {
    const s = timeToMinutes(startTime);
    if (s === null) return null;
    let e;
    if (endTime) {
      e = timeToMinutes(endTime);
    } else {
      const now = new Date();
      e = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    }
    if (e === null) return null;
    const diff = e - s;
    return diff >= 0 ? diff : null;
  }

  function fmtDuration(mins) {
    if (mins === null || mins === undefined || !Number.isFinite(mins)) return '—';
    const r = Math.round(mins);
    if (r < 1) return '< 1 mnt';
    if (r < 60) return `${r} mnt`;
    const h = Math.floor(r / 60);
    const m = r % 60;
    return `${h} j ${m} mnt`;
  }

  function calcImt(bbVal, tbVal) {
    if (!hasNum(bbVal) || !hasNum(tbVal)) return { value: null, label: '—', cls: '' };
    const bb = Number(bbVal);
    const tb = Number(tbVal);
    if (bb === 0 || tb === 0) {
      return { value: null, label: '— (BB/TB diisi 0)', cls: 'warn' };
    }
    if (bb < 0 || tb < 0) return { value: null, label: 'Nilai tidak valid', cls: 'danger' };
    const m = tb / 100;
    const imt = bb / (m * m);
    let kat = 'Normal';
    let cls = 'ok';
    if (imt < 18.5) { kat = 'Kurus'; cls = 'warn'; }
    else if (imt >= 25 && imt < 30) { kat = 'Gemuk'; cls = 'warn'; }
    else if (imt >= 30) { kat = 'Obesitas'; cls = 'danger'; }
    return { value: imt, label: `${imt.toFixed(1)} (${kat})`, cls };
  }

  function evalVital(sisVal, diaVal, gulaVal) {
    const notes = [];
    let cls = '';
    const sisHas = hasNum(sisVal);
    const diaHas = hasNum(diaVal);
    const gulaHas = hasNum(gulaVal);

    if (sisHas && diaHas) {
      const s = Number(sisVal), d = Number(diaVal);
      if (s === 0 && d === 0) {
        notes.push('Tensi: 0 (dilewati)');
      } else if (s > 0 && d > 0) {
        if (s >= 140 || d >= 90) { notes.push('Tensi Tinggi'); cls = 'danger'; }
        else if (s >= 130 || d >= 85) { notes.push('Tensi Pra-Tinggi'); cls = cls || 'warn'; }
        else if (s < 90 || d < 60) { notes.push('Tensi Rendah'); cls = cls || 'warn'; }
        else { notes.push('Tensi Normal'); cls = cls || 'ok'; }
      }
    }
    if (gulaHas) {
      const g = Number(gulaVal);
      if (g === 0) {
        notes.push('GDS: 0 (dilewati)');
      } else if (g >= 200) {
        notes.push('GDS Tinggi');
        cls = 'danger';
      } else if (g < 70) {
        notes.push('GDS Rendah');
        cls = 'danger';
      } else {
        notes.push('GDS Normal');
        cls = cls || 'ok';
      }
    }
    if (!notes.length) return { label: 'Isi nilai > 0 untuk evaluasi', cls: '' };
    return { label: notes.join(' • '), cls };
  }

  function maskDisplayName(name) {
    const clean = String(name || '').trim();
    if (!clean) return '';
    if (!state.maskName) return clean;
    const parts = clean.split(/\s+/);
    return parts.map((p) => (p.length <= 2 ? p[0] + '*' : p.slice(0, 2) + '***')).join(' ');
  }

  // Konversi angka -> kata Bahasa Indonesia agar TTS tidak pernah membaca ala Inggris
  function angkaTerbilang(n) {
    const x = Math.floor(Math.abs(Number(n) || 0));
    const satuan = ['', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas'];
    if (x === 0) return 'nol';
    if (x < 12) return satuan[x];
    if (x < 20) return satuan[x - 10] + ' belas';
    if (x < 100) {
      const pul = Math.floor(x / 10);
      const sisa = x % 10;
      return satuan[pul] + ' puluh' + (sisa ? ' ' + angkaTerbilang(sisa) : '');
    }
    if (x < 200) return 'seratus' + (x - 100 ? ' ' + angkaTerbilang(x - 100) : '');
    if (x < 1000) {
      const rat = Math.floor(x / 100);
      const sisa = x % 100;
      return satuan[rat] + ' ratus' + (sisa ? ' ' + angkaTerbilang(sisa) : '');
    }
    if (x < 2000) return 'seribu' + (x - 1000 ? ' ' + angkaTerbilang(x - 1000) : '');
    if (x < 1000000) {
      const rib = Math.floor(x / 1000);
      const sisa = x % 1000;
      return angkaTerbilang(rib) + ' ribu' + (sisa ? ' ' + angkaTerbilang(sisa) : '');
    }
    return String(x);
  }

  function hasZeroMeasurement(k) {
    const fields = ['berat_badan_kg', 'tinggi_badan_cm', 'lingkar_kepala_cm', 'lingkar_lengan_cm', 'lingkar_perut_cm', 'sistolik_mmhg', 'diastolik_mmhg', 'gula_darah'];
    return fields.filter((f) => hasNum(k[f]) && Number(k[f]) === 0);
  }

  function getApiUrl() {
    const override = (localStorage.getItem(LS_KEYS.apiOverride) || '').trim();
    if (override) return override;
    return String(CFG.API_URL || '').trim();
  }

  function isConfigured() {
    const url = getApiUrl();
    return Boolean(url && /^https:\/\/script\.google\.com\//.test(url) && !url.includes('TEMPEL_URL'));
  }

  function toast(msg, type = 'ok', ms = 3600) {
    const wrap = $('toastContainer');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(16px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, ms);
  }

  function openModal(id) {
    const el = $(id);
    if (el) el.style.display = 'grid';
  }
  function closeModal(id) {
    const el = $(id);
    if (el) el.style.display = 'none';
  }

  function askConfirm(title, message, onYes) {
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    state.confirmCb = onYes;
    openModal('confirmModal');
  }

  function markFresh(id) {
    if (!id) return;
    state.freshIds.set(String(id), Date.now() + 6000);
  }
  function isFresh(id) {
    const exp = state.freshIds.get(String(id));
    if (!exp) return false;
    if (Date.now() > exp) { state.freshIds.delete(String(id)); return false; }
    return true;
  }

  // ==========================================================================
  // AUDIO CHIME + INDONESIAN VOICE ENGINE (Web Audio + Web Speech API)
  // ==========================================================================
  function ensureAudioCtx() {
    if (!state.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) state.audioCtx = new AC();
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function playChime(kind = 'call') {
    if (!state.audioUnlocked && kind === 'call') return;
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const notes = kind === 'soft'
        ? [{ f: 659.25, t: 0, d: 0.14, g: 0.08 }, { f: 880, t: 0.12, d: 0.18, g: 0.07 }]
        : [{ f: 659.25, t: 0, d: 0.25, g: 0.18 }, { f: 523.25, t: 0.24, d: 0.42, g: 0.18 }];
      notes.forEach((n) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.f, now + n.t);
        gain.gain.setValueAtTime(0.0001, now + n.t);
        gain.gain.exponentialRampToValueAtTime(n.g, now + n.t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + n.t + n.d);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + n.t);
        osc.stop(now + n.t + n.d + 0.05);
      });
    } catch (_) {}
  }

  function pickIndonesianVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length) state.voicesLoaded = true;

    const norm = (v) => String(v.lang || '').replace('_', '-').toLowerCase();
    const isGoogleId = (v) => norm(v) === 'id-id' && /google|indonesia/i.test(v.name || '');

    return (
      voices.find(isGoogleId) ||
      voices.find((v) => norm(v) === 'id-id' && v.localService) ||
      voices.find((v) => norm(v) === 'id-id') ||
      voices.find((v) => norm(v).startsWith('id')) ||
      voices.find((v) => /bahasa indonesia|indonesian/i.test(v.name || '')) ||
      null
    );
  }

  function updateVoiceStatusUI() {
    const pill = $('voiceStatusPill');
    const btn = $('btnMonSound');
    if (btn) {
      btn.textContent = state.audioUnlocked ? '🔊 Suara Indonesia: AKTIF' : '🔇 Aktifkan Suara Indonesia';
      btn.classList.toggle('primary', !state.audioUnlocked);
      btn.classList.toggle('ghost', state.audioUnlocked);
    }
    const hint = $('audioUnlockHint');
    if (hint) {
      hint.style.background = state.audioUnlocked ? 'var(--emerald-bg)' : '';
    }
    if (!pill) return;
    if (!('speechSynthesis' in window)) {
      pill.textContent = 'Browser tidak mendukung TTS';
      pill.className = 'voice-pill warn';
      return;
    }
    state.idVoice = pickIndonesianVoice();
    if (state.idVoice) {
      pill.textContent = `Voice ID: ${state.idVoice.name}`;
      pill.className = 'voice-pill ready';
    } else if (state.voicesLoaded) {
      pill.textContent = 'Voice id-ID tidak terdeteksi — pakai default ID';
      pill.className = 'voice-pill warn';
    } else {
      pill.textContent = 'Menunggu daftar suara perangkat...';
      pill.className = 'voice-pill';
    }
  }

  function initVoiceEngine() {
    if ('speechSynthesis' in window) {
      updateVoiceStatusUI();
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', updateVoiceStatusUI);
      }
      window.speechSynthesis.onvoiceschanged = updateVoiceStatusUI;
    } else {
      updateVoiceStatusUI();
    }
  }

  function unlockAudio() {
    state.audioUnlocked = true;
    ensureAudioCtx();
    playChime('soft');
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume();
        const warm = new SpeechSynthesisUtterance('');
        warm.lang = CFG.DEFAULT_VOICE_LANG || 'id-ID';
        warm.volume = 0;
        window.speechSynthesis.speak(warm);
      } catch (_) {}
      setTimeout(updateVoiceStatusUI, 250);
    }
    updateVoiceStatusUI();
    toast('Audio & suara Bahasa Indonesia diaktifkan di perangkat ini.');
  }

  function enqueueSpeech(text, withChime = true) {
    if (!text) return;
    state.speechQueue.push({ text, withChime });
    processSpeechQueue();
  }

  function processSpeechQueue() {
    if (state.isSpeaking || !state.speechQueue.length) return;
    if (!('speechSynthesis' in window)) {
      state.speechQueue = [];
      return;
    }
    const job = state.speechQueue.shift();
    state.isSpeaking = true;

    const startSpeak = () => {
      try {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
        const utter = new SpeechSynthesisUtterance(job.text);
        const voice = state.idVoice || pickIndonesianVoice();
        state.idVoice = voice;
        if (voice) utter.voice = voice;
        utter.lang = (CFG.DEFAULT_VOICE_LANG || 'id-ID');
        utter.rate = Number(CFG.DEFAULT_VOICE_RATE || 0.92);
        utter.pitch = Number(CFG.DEFAULT_VOICE_PITCH || 1.0);
        utter.volume = 1.0;

        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          clearTimeout(safety);
          state.isSpeaking = false;
          setTimeout(processSpeechQueue, 250);
        };
        const safety = setTimeout(done, 12000);
        utter.onend = done;
        utter.onerror = done;
        window.speechSynthesis.speak(utter);
      } catch (_) {
        state.isSpeaking = false;
        setTimeout(processSpeechQueue, 300);
      }
    };

    if (job.withChime) {
      playChime('call');
      setTimeout(startSpeak, 650);
    } else {
      startSpeak();
    }
  }

  function buildAnnouncementText(nomor, nama, targetStatus, kind = 'call') {
    const numWord = angkaTerbilang(nomor);
    const namePart = state.maskName || !nama ? '' : ` atas nama ${nama},`;
    if (targetStatus === 'MENUNGGU_NON_NAKES') {
      return kind === 'new'
        ? `Antrean baru. Nomor antrean ${numWord},${namePart} silakan menuju meja non nakes.`
        : `Panggilan. Nomor antrean ${numWord},${namePart} silakan menuju meja non nakes.`;
    }
    if (targetStatus === 'MENUNGGU_NAKES') {
      return `Nomor antrean ${numWord},${namePart} silakan menuju meja nakes.`;
    }
    if (targetStatus === 'SELESAI') {
      return `Nomor antrean ${numWord},${namePart} layanan telah selesai. Terima kasih.`;
    }
    return `Nomor antrean ${numWord},${namePart} silakan menuju meja petugas.`;
  }

  function showSpotlight(label, nomor, nama, dest) {
    const box = $('monSpotlight');
    if (!box) return;
    $('spotLabel').textContent = label;
    $('spotNumber').textContent = `#${pad2(nomor)}`;
    $('spotName').textContent = maskDisplayName(nama) || 'Peserta';
    $('spotDest').textContent = dest;
    box.style.display = 'block';
    clearTimeout(state.spotlightTimer);
    state.spotlightTimer = setTimeout(() => { box.style.display = 'none'; }, 10000);
  }

  function callPatient(k, forceSpeak = false, labelOverride = '') {
    if (!k) return;
    const status = k.status || 'MENUNGGU_NON_NAKES';
    const dest = status === 'MENUNGGU_NON_NAKES'
      ? 'Silakan menuju Meja Non-Nakes'
      : status === 'MENUNGGU_NAKES'
        ? 'Silakan menuju Meja Nakes'
        : 'Layanan telah selesai';
    showSpotlight(labelOverride || 'MEMANGGIL ANTREAN', k.nomor_antrean, k.nama, dest);

    if (forceSpeak) {
      if (!state.audioUnlocked) unlockAudio();
      const text = buildAnnouncementText(k.nomor_antrean, k.nama, status, labelOverride.includes('BARU') ? 'new' : 'call');
      enqueueSpeech(text, true);
    } else if (state.audioUnlocked && state.speakMode !== 'manual') {
      const text = buildAnnouncementText(k.nomor_antrean, k.nama, status, labelOverride.includes('BARU') ? 'new' : 'call');
      enqueueSpeech(text, true);
    }
  }

  // Wake Lock agar TV / HP Monitor tidak mati layar
  async function manageWakeLock() {
    const shouldLock = state.activeTab === 'monitor' || document.body.classList.contains('monitor-fs');
    if (!('wakeLock' in navigator)) return;
    try {
      if (shouldLock && !state.wakeLock && !document.hidden) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      } else if (!shouldLock && state.wakeLock) {
        await state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch (_) {}
  }

  // ==========================================================================
  // API CLIENT
  // ==========================================================================
  function setConnStatus(mode, text) {
    const dot = $('connDot');
    const txt = $('connText');
    const tm = $('connTime');
    if (dot) dot.className = `status-dot ${mode}`;
    if (txt) txt.textContent = text;
    if (tm && mode === 'ok') {
      state.lastSyncClock = nowClockStr();
      tm.textContent = `• ${state.lastSyncClock}`;
    }
    const pgwChip = $('pgwLiveChip');
    if (pgwChip) {
      const dotCls = mode === 'ok' ? 'ok' : (mode === 'syncing' ? 'syncing' : 'err');
      pgwChip.innerHTML = `<span class="status-dot ${dotCls}"></span> ${esc(text)}${state.lastSyncClock ? ' • ' + esc(state.lastSyncClock) : ''}`;
    }
  }

  async function apiGet(params) {
    const url = getApiUrl();
    if (!isConfigured()) throw new Error('URL API belum diatur di config.js.');
    const qs = new URLSearchParams(params).toString();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(CFG.REQUEST_TIMEOUT_MS || 15000));
    try {
      const res = await fetch(`${url}?${qs}`, { method: 'GET', cache: 'no-store', signal: ctrl.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function apiPost(payload) {
    const url = getApiUrl();
    if (!isConfigured()) throw new Error('URL API belum diatur di config.js.');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(CFG.REQUEST_TIMEOUT_MS || 15000));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.ok === false) throw new Error(data.error || 'Permintaan gagal di server.');
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  // ==========================================================================
  // LIVE SYNC ENGINE (5 PERANGKAT + BROADCAST CHANNEL)
  // ==========================================================================
  function initBroadcastChannel() {
    if (!CFG.ENABLE_BROADCAST_CHANNEL || !('BroadcastChannel' in window)) return;
    try {
      state.broadcast = new BroadcastChannel('posyandu_v31_sync');
      state.broadcast.onmessage = (e) => {
        const msg = e.data || {};
        if (msg.posyandu_id === state.posyanduId && msg.tanggal === state.tanggal) {
          checkSyncNow(true);
        }
      };
    } catch (_) {}
  }

  function broadcastLocalUpdate() {
    if (!state.broadcast) return;
    try {
      state.broadcast.postMessage({ posyandu_id: state.posyanduId, tanggal: state.tanggal, ts: Date.now() });
    } catch (_) {}
  }

  function restartSyncLoop() {
    if (state.syncTimer) clearTimeout(state.syncTimer);
    if (!state.refreshMs || state.refreshMs <= 0 || !isConfigured()) return;
    const delay = document.hidden ? Number(CFG.SYNC_IDLE_MS || 12000) : Number(state.refreshMs);
    state.syncTimer = setTimeout(async () => {
      await checkSyncNow(false);
      restartSyncLoop();
    }, delay);
  }

  async function bootstrapApp(showSpin = true) {
    if (!isConfigured()) {
      setConnStatus('err', 'API belum dikonfigurasi');
      const b = $('setupBanner');
      if (b) {
        b.style.display = 'flex';
        b.innerHTML = '<span>⚠️ <strong>URL Web App belum diisi.</strong> Tempel URL deployment <code>/exec</code> di file <code>config.js</code> atau isi melalui menu <strong>Admin → Override URL API</strong>.</span>';
      }
      renderAll();
      return;
    }
    const b = $('setupBanner');
    if (b) b.style.display = 'none';

    const syncBtn = $('btnSync');
    if (showSpin && syncBtn) syncBtn.classList.add('spinning');
    setConnStatus('syncing', 'Memuat data...');

    try {
      const data = await apiGet({
        action: 'bootstrap',
        posyandu_id: state.posyanduId || '',
        tanggal: state.tanggal
      });
      if (!data.ok) throw new Error(data.error || 'Gagal memuat data awal.');

      state.posyanduList = data.posyandu || [];
      if (!state.posyanduId && data.active_posyandu_id) {
        state.posyanduId = data.active_posyandu_id;
        localStorage.setItem(LS_KEYS.posyanduId, state.posyanduId);
      }
      // Fallback jika posyanduId tersimpan tidak ditemukan lagi
      if (state.posyanduList.length && !state.posyanduList.some((p) => p.id === state.posyanduId)) {
        const active = state.posyanduList.find((p) => String(p.status_aktif).toUpperCase() === 'AKTIF') || state.posyanduList[0];
        state.posyanduId = active.id;
        localStorage.setItem(LS_KEYS.posyanduId, state.posyanduId);
      }

      state.pesertaList = data.peserta || [];
      state.queue = data.queue || [];

      const sync = data.sync || {};
      state.syncV = Number(sync.v || 0);
      state.masterV = Number(sync.master_v || 0);
      state.events = (sync.events || []).slice().reverse();
      // Tandai event lama sebagai sudah dilihat agar tidak berbunyi massal saat baru buka halaman
      (sync.events || []).forEach((ev) => state.seenEventIds.add(ev.id));
      state.syncBootstrapped = true;

      renderPosyanduSelects();
      renderAll();
      setConnStatus('ok', `Live (${Math.round(state.refreshMs / 1000) || 0}s)`);
      restartSyncLoop();
    } catch (err) {
      setConnStatus('err', 'Gagal terhubung');
      toast('Gagal memuat data: ' + err.message, 'err', 5000);
    } finally {
      if (syncBtn) syncBtn.classList.remove('spinning');
    }
  }

  async function refreshQueueOnly(triggerEvents = []) {
    if (state.isLoadingQueue || !isConfigured()) return;
    state.isLoadingQueue = true;
    try {
      const data = await apiGet({
        action: 'getQueue',
        posyandu_id: state.posyanduId,
        tanggal: state.tanggal
      });
      if (!data.ok) return;
      state.queue = data.queue || [];
      if (data.sync) {
        state.syncV = Number(data.sync.v || state.syncV);
        state.masterV = Number(data.sync.master_v || state.masterV);
        state.events = (data.sync.events || []).slice().reverse();
      }

      // Highlight peserta baru/berubah
      triggerEvents.forEach((ev) => {
        if (ev.kunjungan_id) markFresh(ev.kunjungan_id);
      });

      renderAll();
      setConnStatus('ok', state.refreshMs > 0 ? `Live (${Math.round(state.refreshMs / 1000)}s)` : 'Terhubung');

      // Jalankan notifikasi / suara sesuai peran perangkat
      handleIncomingEvents(triggerEvents);
    } catch (err) {
      setConnStatus('err', 'Koneksi terganggu');
    } finally {
      state.isLoadingQueue = false;
    }
  }

  async function checkSyncNow(force = false) {
    if (state.isCheckingSync || !isConfigured()) return;
    if (!state.syncBootstrapped) {
      await bootstrapApp(false);
      return;
    }
    state.isCheckingSync = true;
    try {
      const ping = await apiGet({
        action: 'ping',
        posyandu_id: state.posyanduId,
        tanggal: state.tanggal,
        v: state.syncV,
        master_v: state.masterV
      });
      if (!ping.ok) return;

      const freshEvents = (ping.events || []).filter((ev) => !state.seenEventIds.has(ev.id));
      freshEvents.forEach((ev) => state.seenEventIds.add(ev.id));

      if (ping.master_changed || force) {
        const [pesRes, posRes] = await Promise.all([
          apiGet({ action: 'getPeserta' }),
          apiGet({ action: 'getPosyandu' })
        ]);
        if (pesRes.ok) state.pesertaList = pesRes.peserta || [];
        if (posRes.ok) { state.posyanduList = posRes.posyandu || []; renderPosyanduSelects(); }
        state.masterV = Number(ping.master_v || state.masterV);
      }

      if (ping.changed || freshEvents.length || force) {
        state.syncV = Number(ping.v || state.syncV);
        await refreshQueueOnly(freshEvents);
      } else {
        setConnStatus('ok', state.refreshMs > 0 ? `Live (${Math.round(state.refreshMs / 1000)}s)` : 'Terhubung');
      }
    } catch (_) {
      setConnStatus('err', 'Offline / retry');
    } finally {
      state.isCheckingSync = false;
    }
  }

  function handleIncomingEvents(events) {
    if (!events || !events.length) return;
    events.forEach((ev) => {
      if (ev.type === 'NEW_QUEUE') {
        const shouldAlertToast = (state.activeTab === 'nonnakes' || state.role === 'nonnakes' || state.activeTab === 'pengawas' || state.role === 'pengawas' || state.activeTab === 'monitor');
        if (shouldAlertToast) {
          toast(`Antrean baru #${pad2(ev.nomor_antrean)}: ${ev.nama}`, 'ok', 4200);
          if (state.role === 'nonnakes' || state.activeTab === 'nonnakes') playChime('soft');
        }
        if (state.activeTab === 'monitor' || state.role === 'monitor') {
          showSpotlight('ANTREAN BARU MASUK', ev.nomor_antrean, ev.nama, 'Silakan menuju Meja Non-Nakes');
          if (state.audioUnlocked && state.speakMode !== 'manual') {
            enqueueSpeech(buildAnnouncementText(ev.nomor_antrean, ev.nama, 'MENUNGGU_NON_NAKES', 'new'), true);
          }
        }
      } else if (ev.type === 'TO_NAKES') {
        if (state.activeTab === 'nakes' || state.role === 'nakes' || state.activeTab === 'pengawas') {
          toast(`Antrean #${pad2(ev.nomor_antrean)} (${ev.nama}) masuk ke Nakes`, 'warn', 4200);
          if (state.role === 'nakes' || state.activeTab === 'nakes') playChime('soft');
        }
        if (state.activeTab === 'monitor' || state.role === 'monitor') {
          showSpotlight('MENUNGGU MEJA NAKES', ev.nomor_antrean, ev.nama, 'Silakan menuju Meja Nakes');
          if (state.audioUnlocked && state.speakMode !== 'manual') {
            enqueueSpeech(buildAnnouncementText(ev.nomor_antrean, ev.nama, 'MENUNGGU_NAKES', 'call'), true);
          }
        }
      } else if (ev.type === 'DONE') {
        if (state.activeTab === 'pengawas' || state.role === 'pengawas') {
          toast(`Selesai: #${pad2(ev.nomor_antrean)} (${ev.nama})`, 'info', 3000);
        }
      } else if (ev.type === 'BATAL') {
        if (state.activeTab === 'pengawas' || state.activeTab === 'nonnakes' || state.activeTab === 'nakes') {
          toast(`Dibatalkan: #${pad2(ev.nomor_antrean)} (${ev.nama})`, 'warn', 3500);
        }
      }
    });
  }

  // ==========================================================================
  // RENDERING
  // ==========================================================================
  function renderPosyanduSelects() {
    const gSel = $('globalPosyandu');
    const rSel = $('repPosyandu');
    const activeList = state.posyanduList.filter((p) => String(p.status_aktif || 'AKTIF').toUpperCase() === 'AKTIF');
    const listToShow = activeList.length ? activeList : state.posyanduList;

    if (gSel) {
      gSel.innerHTML = listToShow.length
        ? listToShow.map((p) => `<option value="${esc(p.id)}" ${p.id === state.posyanduId ? 'selected' : ''}>${esc(p.nama)}${p.rw ? ' (RW ' + esc(p.rw) + ')' : ''}</option>`).join('')
        : '<option value="">Belum ada Posyandu</option>';
    }
    if (rSel) {
      const prev = rSel.value;
      rSel.innerHTML = `<option value="">Semua Posyandu</option>` +
        state.posyanduList.map((p) => `<option value="${esc(p.id)}" ${p.id === prev ? 'selected' : ''}>${esc(p.nama)}</option>`).join('');
    }
  }

  function renderAll() {
    renderKPIsAndBadges();
    renderSearchPeserta();
    renderDaftarQueue();
    renderNonNakesQueue();
    renderNonNakesForm();
    renderNakesQueue();
    renderNakesForm();
    renderMonitor();
    renderPengawas();
    if (state.adminPin) renderAdminPosyandu();
  }

  function currentPosyanduName() {
    const p = state.posyanduList.find((x) => x.id === state.posyanduId);
    return p ? `${p.nama}${p.rw ? ' RW ' + p.rw : ''}` : 'Posyandu';
  }

  function renderKPIsAndBadges() {
    const total = state.queue.length;
    const waitNN = state.queue.filter((k) => k.status === 'MENUNGGU_NON_NAKES').length;
    const waitNK = state.queue.filter((k) => k.status === 'MENUNGGU_NAKES').length;
    const done = state.queue.filter((k) => k.status === 'SELESAI').length;

    $('kpiTotal').textContent = total;
    $('kpiWaitNN').textContent = waitNN;
    $('kpiWaitNk').textContent = waitNK;
    $('kpiDone').textContent = done;

    const bNN = $('badgeNonNakes');
    bNN.textContent = waitNN;
    bNN.style.display = waitNN > 0 ? 'inline-flex' : 'none';

    const bNK = $('badgeNakes');
    bNK.textContent = waitNK;
    bNK.style.display = waitNK > 0 ? 'inline-flex' : 'none';

    $('daftarCountPill').textContent = total;
    $('daftarQueueSub').textContent = `${currentPosyanduName()} • ${state.tanggal}`;
  }

  function renderSearchPeserta() {
    const listEl = $('searchResultsList');
    const metaEl = $('searchMeta');
    const q = ($('searchPesertaInput').value || '').trim().toLowerCase();

    let matches = state.pesertaList;
    if (q) {
      matches = matches.filter((p) =>
        [p.nama, p.nik, p.nomor_peserta, p.no_hp, p.nama_ibu, p.alamat]
          .some((v) => String(v || '').toLowerCase().includes(q))
      );
    }
    metaEl.textContent = q
      ? `Menampilkan ${Math.min(matches.length, 30)} dari ${matches.length} hasil pencarian`
      : `Total ${state.pesertaList.length} peserta terdaftar — ketik untuk menyaring`;

    const slice = matches.slice(0, 30);
    if (!slice.length) {
      listEl.innerHTML = `<div class="empty-state"><p>${q ? 'Peserta tidak ditemukan. Klik tab "Peserta Baru" di atas.' : 'Belum ada data peserta.'}</p></div>`;
      return;
    }

    listEl.innerHTML = slice.map((p) => {
      const age = formatAge(p.tanggal_lahir);
      const activeQ = state.queue.find((k) => k.peserta_id === p.id && (k.status === 'MENUNGGU_NON_NAKES' || k.status === 'MENUNGGU_NAKES'));
      return `
        <div class="list-row">
          <div class="row-main">
            <div class="q-num" style="font-size:11px">${esc((p.nomor_peserta || '').replace('PST-', '#') || 'PST')}</div>
            <div class="row-info">
              <div class="row-title">${esc(p.nama)} <span class="chip" style="margin-left:4px;font-size:10px">${esc(p.kategori || '-')}</span></div>
              <div class="row-sub">${esc(p.jenis_kelamin || '-')} • ${esc(age || p.tanggal_lahir || '-')}${p.nama_ibu ? ' • Ibu: ' + esc(p.nama_ibu) : ''}${p.nik ? ' • NIK: ' + esc(p.nik) : ''}</div>
            </div>
          </div>
          <div class="row-actions">
            <button class="btn ghost sm" type="button" data-action="history" data-pid="${esc(p.id)}">Riwayat</button>
            ${activeQ
              ? `<span class="status-badge ${esc(activeQ.status)}">Antre #${pad2(activeQ.nomor_antrean)}</span>`
              : `<button class="btn primary sm" type="button" data-action="queue" data-pid="${esc(p.id)}">+ Antre</button>`}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderDaftarQueue() {
    const el = $('daftarQueueList');
    if (!state.queue.length) {
      el.innerHTML = `<div class="empty-state"><p>Belum ada antrean pada ${esc(state.tanggal)}.</p></div>`;
      return;
    }
    const sorted = state.queue.slice().sort((a, b) => b.nomor_antrean - a.nomor_antrean);
    el.innerHTML = sorted.map((k) => `
      <div class="list-row ${isFresh(k.id) ? 'fresh-highlight' : ''}">
        <div class="row-main">
          <div class="q-num">#${pad2(k.nomor_antrean)}</div>
          <div class="row-info">
            <div class="row-title">${esc(k.nama)}</div>
            <div class="row-sub">${esc(k.kategori || '-')} • Daftar ${esc(k.waktu_daftar || '-')}${k.nama_ibu ? ' • Ibu: ' + esc(k.nama_ibu) : ''}</div>
          </div>
        </div>
        <div class="row-actions">
          <button class="btn ghost sm" type="button" data-action="speak" data-kid="${esc(k.id)}" title="Panggil suara">🔊</button>
          <span class="status-badge ${esc(k.status)}">${esc(STATUS_LABEL[k.status] || k.status)}</span>
        </div>
      </div>
    `).join('');
  }

  function renderNonNakesQueue() {
    const el = $('nnQueueList');
    let list = state.queue.slice();
    if (state.nnFilter === 'MENUNGGU_NON_NAKES') list = list.filter((k) => k.status === 'MENUNGGU_NON_NAKES');
    else if (state.nnFilter === 'SUDAH') list = list.filter((k) => k.status === 'MENUNGGU_NAKES' || k.status === 'SELESAI');

    if (!list.length) {
      el.innerHTML = `<div class="empty-state"><p>Tidak ada peserta pada filter ini.</p></div>`;
      return;
    }
    el.innerHTML = list.map((k) => `
      <div class="list-row clickable ${state.selectedNNId === k.id ? 'selected' : ''} ${isFresh(k.id) ? 'fresh-highlight' : ''}" data-select-nn="${esc(k.id)}">
        <div class="row-main">
          <div class="q-num">#${pad2(k.nomor_antrean)}</div>
          <div class="row-info">
            <div class="row-title">${esc(k.nama)}</div>
            <div class="row-sub">${esc(k.kategori || '-')} • ${esc(formatAge(k.tanggal_lahir) || '-')} • BB: ${esc(fmtNum(k.berat_badan_kg, 'kg'))} / TB: ${esc(fmtNum(k.tinggi_badan_cm, 'cm'))}</div>
          </div>
        </div>
        <span class="status-badge ${esc(k.status)}">${esc(STATUS_LABEL[k.status] || k.status)}</span>
      </div>
    `).join('');
  }

  function renderNonNakesForm() {
    const k = state.queue.find((x) => x.id === state.selectedNNId);
    const empty = $('nnEmptyState');
    const form = $('formNonNakes');
    const acts = $('nnHeaderActions');
    if (!k) {
      empty.style.display = 'block';
      form.style.display = 'none';
      acts.style.display = 'none';
      $('nnFormSub').textContent = 'Pilih peserta dari daftar di samping';
      return;
    }
    empty.style.display = 'none';
    form.style.display = 'block';
    acts.style.display = 'flex';
    $('nnFormSub').textContent = `Antrean #${pad2(k.nomor_antrean)} • Daftar ${k.waktu_daftar || '-'}`;
    $('nnPatientCard').innerHTML = `
      <div>
        <div class="row-title">${esc(k.nama)} (${esc(k.jenis_kelamin || '-')})</div>
        <div class="row-sub">${esc(k.kategori || '-')} • Usia: ${esc(formatAge(k.tanggal_lahir) || '-')}${k.nama_ibu ? ' • Ibu: ' + esc(k.nama_ibu) : ''}</div>
      </div>
      <span class="status-badge ${esc(k.status)}">${esc(STATUS_LABEL[k.status] || k.status)}</span>
    `;
    // Populate only when switching patient or form is fresh (keep typing intact during auto-refresh!)
    if (form.dataset.loadedId !== k.id) {
      $('nnBB').value = hasNum(k.berat_badan_kg) ? k.berat_badan_kg : '';
      $('nnTB').value = hasNum(k.tinggi_badan_cm) ? k.tinggi_badan_cm : '';
      $('nnLK').value = hasNum(k.lingkar_kepala_cm) ? k.lingkar_kepala_cm : '';
      $('nnLiLA').value = hasNum(k.lingkar_lengan_cm) ? k.lingkar_lengan_cm : '';
      $('nnLP').value = hasNum(k.lingkar_perut_cm) ? k.lingkar_perut_cm : '';
      $('nnCatatan').value = k.catatan_non_nakes || '';
      form.dataset.loadedId = k.id;
      updateImtPreview();
    }
    $('btnSaveNN').textContent = k.status === 'SELESAI' ? 'Perbarui Pengukuran' : 'Simpan & Lanjut ke Nakes';
  }

  function updateImtPreview() {
    const bb = parseOptionalNum($('nnBB').value);
    const tb = parseOptionalNum($('nnTB').value);
    const imt = calcImt(bb, tb);
    const box = $('nnImtBox');
    box.textContent = imt.label;
    box.className = `calc-box ${imt.cls}`;
  }

  function renderNakesQueue() {
    const el = $('nkQueueList');
    let list = state.queue.slice();
    if (state.nkFilter === 'MENUNGGU_NAKES') list = list.filter((k) => k.status === 'MENUNGGU_NAKES');
    else if (state.nkFilter === 'SELESAI') list = list.filter((k) => k.status === 'SELESAI');

    if (!list.length) {
      el.innerHTML = `<div class="empty-state"><p>Tidak ada peserta pada filter ini.</p></div>`;
      return;
    }
    el.innerHTML = list.map((k) => `
      <div class="list-row clickable ${state.selectedNKId === k.id ? 'selected' : ''} ${isFresh(k.id) ? 'fresh-highlight' : ''}" data-select-nk="${esc(k.id)}">
        <div class="row-main">
          <div class="q-num">#${pad2(k.nomor_antrean)}</div>
          <div class="row-info">
            <div class="row-title">${esc(k.nama)}</div>
            <div class="row-sub">BB: ${esc(fmtNum(k.berat_badan_kg, 'kg'))} • TB: ${esc(fmtNum(k.tinggi_badan_cm, 'cm'))} • Tensi: ${hasNum(k.sistolik_mmhg) || hasNum(k.diastolik_mmhg) ? esc(fmtNum(k.sistolik_mmhg)) + '/' + esc(fmtNum(k.diastolik_mmhg)) : '—'}</div>
          </div>
        </div>
        <span class="status-badge ${esc(k.status)}">${esc(STATUS_LABEL[k.status] || k.status)}</span>
      </div>
    `).join('');
  }

  function renderNakesForm() {
    const k = state.queue.find((x) => x.id === state.selectedNKId);
    const empty = $('nkEmptyState');
    const form = $('formNakes');
    const acts = $('nkHeaderActions');
    if (!k) {
      empty.style.display = 'block';
      form.style.display = 'none';
      acts.style.display = 'none';
      $('nkFormSub').textContent = 'Pilih peserta dari antrean pemeriksaan';
      return;
    }
    empty.style.display = 'none';
    form.style.display = 'block';
    acts.style.display = 'flex';
    $('nkFormSub').textContent = `Antrean #${pad2(k.nomor_antrean)} • Diukur ${k.waktu_non_nakes || '-'}`;
    $('nkPatientCard').innerHTML = `
      <div>
        <div class="row-title">${esc(k.nama)} (${esc(k.jenis_kelamin || '-')})</div>
        <div class="row-sub">${esc(k.kategori || '-')} • Usia: ${esc(formatAge(k.tanggal_lahir) || '-')}${k.nama_ibu ? ' • Ibu: ' + esc(k.nama_ibu) : ''}</div>
      </div>
      <span class="status-badge ${esc(k.status)}">${esc(STATUS_LABEL[k.status] || k.status)}</span>
    `;
    const imt = calcImt(k.berat_badan_kg, k.tinggi_badan_cm);
    $('nkNonNakesSummary').innerHTML = `
      <span class="chip ${hasNum(k.berat_badan_kg) && Number(k.berat_badan_kg) === 0 ? 'zero-tag' : ''}">BB: <strong>${esc(fmtNum(k.berat_badan_kg, 'kg'))}</strong></span>
      <span class="chip ${hasNum(k.tinggi_badan_cm) && Number(k.tinggi_badan_cm) === 0 ? 'zero-tag' : ''}">TB: <strong>${esc(fmtNum(k.tinggi_badan_cm, 'cm'))}</strong></span>
      <span class="chip">LK: <strong>${esc(fmtNum(k.lingkar_kepala_cm, 'cm'))}</strong></span>
      <span class="chip">LiLA: <strong>${esc(fmtNum(k.lingkar_lengan_cm, 'cm'))}</strong></span>
      <span class="chip">LP: <strong>${esc(fmtNum(k.lingkar_perut_cm, 'cm'))}</strong></span>
      <span class="chip">IMT: <strong>${esc(imt.label)}</strong></span>
      ${k.catatan_non_nakes ? `<span class="chip">Catatan NN: ${esc(k.catatan_non_nakes)}</span>` : ''}
    `;

    if (form.dataset.loadedId !== k.id) {
      $('nkSis').value = hasNum(k.sistolik_mmhg) ? k.sistolik_mmhg : '';
      $('nkDia').value = hasNum(k.diastolik_mmhg) ? k.diastolik_mmhg : '';
      $('nkGula').value = hasNum(k.gula_darah) ? k.gula_darah : '';
      $('nkKeluhan').value = k.keluhan || '';
      $('nkTindakan').value = k.tindakan || '';
      $('nkRujukan').value = k.rujukan || '';
      $('nkCatatan').value = k.catatan_nakes || '';
      form.dataset.loadedId = k.id;
      updateVitalPreview();
    }
    $('btnSaveNK').textContent = k.status === 'SELESAI' ? 'Perbarui Pemeriksaan' : 'Simpan & Selesai Layanan';
  }

  function updateVitalPreview() {
    const res = evalVital(
      parseOptionalNum($('nkSis').value),
      parseOptionalNum($('nkDia').value),
      parseOptionalNum($('nkGula').value)
    );
    const box = $('nkVitalBadge');
    box.textContent = res.label;
    box.className = `calc-box ${res.cls}`;
  }

  function renderMonitor() {
    $('monPosyanduName').textContent = `Monitor Antrean — ${currentPosyanduName()}`;
    $('monSubMeta').textContent = `${state.tanggal} • Live ${state.refreshMs > 0 ? Math.round(state.refreshMs / 1000) + ' detik' : 'Manual'} • Total ${state.queue.length} antrean`;

    const nn = state.queue.filter((k) => k.status === 'MENUNGGU_NON_NAKES');
    const nk = state.queue.filter((k) => k.status === 'MENUNGGU_NAKES');
    const ok = state.queue.filter((k) => k.status === 'SELESAI').slice().sort((a, b) => b.nomor_antrean - a.nomor_antrean);

    $('monCountNN').textContent = nn.length;
    $('monCountNK').textContent = nk.length;
    $('monCountOK').textContent = ok.length;

    const renderList = (arr, emptyMsg) => {
      if (!arr.length) return `<div class="empty-state" style="padding:20px"><p>${emptyMsg}</p></div>`;
      return arr.map((k) => `
        <div class="mon-item ${isFresh(k.id) ? 'fresh-highlight' : ''}">
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            <div class="mon-num">#${pad2(k.nomor_antrean)}</div>
            <div style="min-width:0">
              <div class="mon-name">${esc(maskDisplayName(k.nama))}</div>
              <div class="mon-meta">${esc(k.kategori || '-')} • ${esc(k.status === 'MENUNGGU_NAKES' ? (k.waktu_non_nakes || k.waktu_daftar || '') : (k.status === 'SELESAI' ? (k.waktu_nakes || '') : (k.waktu_daftar || '')))}</div>
            </div>
          </div>
          <button class="btn ghost sm" type="button" data-action="speak" data-kid="${esc(k.id)}" title="Panggil dengan suara Bahasa Indonesia">🔊</button>
        </div>
      `).join('');
    };

    $('monListNN').innerHTML = renderList(nn, 'Belum ada antrean menunggu Non-Nakes');
    $('monListNK').innerHTML = renderList(nk, 'Belum ada antrean menunggu Nakes');
    $('monListOK').innerHTML = renderList(ok, 'Belum ada peserta selesai');
  }

  function renderPengawas() {
    const q = state.queue;
    const total = q.length;
    const waitNN = q.filter((k) => k.status === 'MENUNGGU_NON_NAKES');
    const waitNK = q.filter((k) => k.status === 'MENUNGGU_NAKES');
    const done = q.filter((k) => k.status === 'SELESAI');
    const batal = q.filter((k) => k.status === 'BATAL');
    const rujukan = q.filter((k) => String(k.rujukan || '').trim() !== '');

    $('pgwSubtitle').textContent = `${currentPosyanduName()} • ${state.tanggal} — Pantauan real-time semua perangkat (tanpa PIN)`;
    $('pgwTotal').textContent = total;
    $('pgwWaitNN').textContent = waitNN.length;
    $('pgwWaitNK').textContent = waitNK.length;
    $('pgwDone').textContent = done.length;
    $('pgwRujukan').textContent = rujukan.length;
    $('pgwBatal').textContent = batal.length;

    const validTotal = total - batal.length;
    const pct = validTotal > 0 ? Math.round((done.length / validTotal) * 100) : 0;
    $('pgwProgress').textContent = `${pct}%`;

    // Rata-rata waktu tunggu
    const nnWaits = q.map((k) => waitMinutes(k.waktu_daftar, k.waktu_non_nakes)).filter((x) => x !== null);
    const nkWaits = q.map((k) => waitMinutes(k.waktu_non_nakes, k.waktu_nakes)).filter((x) => x !== null);
    $('pgwAvgNN').textContent = nnWaits.length ? fmtDuration(nnWaits.reduce((a, b) => a + b, 0) / nnWaits.length) : '—';
    $('pgwAvgNK').textContent = nkWaits.length ? fmtDuration(nkWaits.reduce((a, b) => a + b, 0) / nkWaits.length) : '—';

    // Peringatan Lapangan
    const maxWait = Number(CFG.MAX_WAIT_ALERT_MINUTES || 15);
    const alerts = [];
    let zeroCount = 0;

    if (state.tanggal === todayLocal()) {
      waitNN.forEach((k) => {
        const w = waitMinutes(k.waktu_daftar);
        if (w !== null && w >= maxWait) {
          alerts.push({ cls: 'warn', text: `#${pad2(k.nomor_antrean)} ${k.nama} menunggu Non-Nakes ${Math.round(w)} mnt`, tag: 'Tunggu Lama' });
        }
      });
      waitNK.forEach((k) => {
        const w = waitMinutes(k.waktu_non_nakes || k.waktu_daftar);
        if (w !== null && w >= maxWait) {
          alerts.push({ cls: 'danger', text: `#${pad2(k.nomor_antrean)} ${k.nama} menunggu Nakes ${Math.round(w)} mnt`, tag: 'Tunggu Lama' });
        }
      });
    }
    rujukan.forEach((k) => {
      alerts.push({ cls: 'info', text: `#${pad2(k.nomor_antrean)} ${k.nama} — Rujukan: ${k.rujukan}`, tag: 'Rujukan' });
    });
    q.forEach((k) => {
      const z = hasZeroMeasurement(k);
      if (z.length) {
        zeroCount++;
        const lbl = z.map((f) => f.replace(/_(kg|cm|mmhg)$/g, '').replace(/_/g, ' ')).join(', ');
        alerts.push({ cls: '', text: `#${pad2(k.nomor_antrean)} ${k.nama} — diisi 0: ${lbl}`, tag: 'Nilai 0' });
      }
    });

    $('pgwZeroCount').textContent = zeroCount;
    $('pgwAlertCount').textContent = alerts.length;
    const badgeAlert = $('badgeAlert');
    const urgentCount = alerts.filter((a) => a.cls === 'warn' || a.cls === 'danger').length;
    badgeAlert.textContent = urgentCount;
    badgeAlert.style.display = urgentCount > 0 ? 'inline-flex' : 'none';

    $('pgwAlertsList').innerHTML = alerts.length
      ? alerts.map((a) => `<div class="alert-row ${a.cls}"><span>${esc(a.text)}</span><span class="chip">${esc(a.tag)}</span></div>`).join('')
      : `<div class="empty-state" style="padding:18px"><p>Semua operasional berjalan lancar tanpa peringatan.</p></div>`;

    // Feed Aktivitas
    $('pgwFeedCount').textContent = state.events.length;
    $('pgwFeedList').innerHTML = state.events.length
      ? state.events.map((ev) => `
          <div class="feed-item">
            <span class="feed-time">${esc(ev.ts || '--:--')}</span>
            <div class="feed-text">
              <div>${esc(ev.message || ev.type)}</div>
              <div class="feed-role">${esc(ev.role || 'Petugas')} • ${esc(ev.status ? (STATUS_LABEL[ev.status] || ev.status) : '')}</div>
            </div>
          </div>
        `).join('')
      : `<div class="empty-state" style="padding:18px"><p>Belum ada aktivitas tercatat hari ini.</p></div>`;

    // Tabel Semua Antrean
    let rows = q.slice();
    if (state.pgwFilter !== 'ALL') rows = rows.filter((k) => k.status === state.pgwFilter);
    $('pgwTableBody').innerHTML = rows.length
      ? rows.map((k) => {
          const tensi = (hasNum(k.sistolik_mmhg) || hasNum(k.diastolik_mmhg))
            ? `${fmtNum(k.sistolik_mmhg)}/${fmtNum(k.diastolik_mmhg)}`
            : '—';
          return `
            <tr>
              <td><strong>#${pad2(k.nomor_antrean)}</strong></td>
              <td>${esc(k.nama)}<div class="helper-text">${esc(k.kategori || '-')}</div></td>
              <td><span class="status-badge ${esc(k.status)}">${esc(STATUS_LABEL[k.status] || k.status)}</span></td>
              <td>D: ${esc(k.waktu_daftar || '-')}<div class="helper-text">NN: ${esc(k.waktu_non_nakes || '-')} | Nk: ${esc(k.waktu_nakes || '-')}</div></td>
              <td>${esc(fmtNum(k.berat_badan_kg, 'kg'))} / ${esc(fmtNum(k.tinggi_badan_cm, 'cm'))}</td>
              <td>${esc(tensi)} | GDS: ${esc(fmtNum(k.gula_darah))}</td>
              <td>${esc(k.rujukan || '—')}</td>
              <td><button class="btn ghost sm" type="button" data-action="speak" data-kid="${esc(k.id)}">🔊</button></td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:18px">Tidak ada data pada filter ini.</td></tr>`;
  }

  // ==========================================================================
  // FORM & BUTTON ACTIONS
  // ==========================================================================
  function switchTab(tabId) {
    state.activeTab = tabId;
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
    if (tabId === 'rekap') loadReportIfEmpty();
    if (tabId === 'monitor') updateVoiceStatusUI();
    manageWakeLock();
  }

  function applyRole(role) {
    state.role = role || 'umum';
    localStorage.setItem(LS_KEYS.role, state.role);
    const targetTab = ROLE_TO_TAB[state.role] || 'daftar';
    switchTab(targetTab);
  }

  async function handleSaveNewPeserta(e) {
    e.preventDefault();
    const nama = $('pNama').value.trim();
    const dob = $('pDOB').value;
    if (!nama || !dob) {
      toast('Nama lengkap dan tanggal lahir wajib diisi.', 'warn');
      return;
    }
    const btn = $('btnSavePeserta');
    btn.disabled = true;
    try {
      const res = await apiPost({
        action: 'createPeserta',
        nama,
        jenis_kelamin: $('pJK').value,
        tanggal_lahir: dob,
        kategori: $('pKategori').value,
        nik: $('pNIK').value.trim(),
        no_hp: $('pHP').value.trim(),
        nama_ibu: $('pIbu').value.trim(),
        alamat: $('pAlamat').value.trim(),
        create_visit: $('pAutoQueue').checked,
        posyandu_id: state.posyanduId,
        tanggal: state.tanggal,
        role: 'Pendaftar'
      });
      state.pesertaList.unshift(res.peserta);
      $('formNewPeserta').reset();
      $('pAgePreview').value = '';
      $('pAutoQueue').checked = true;
      if (res.kunjungan) {
        markFresh(res.kunjungan.id);
        toast(`Peserta disimpan & masuk antrean #${pad2(res.kunjungan.nomor_antrean)}!`, 'ok');
      } else {
        toast(`Peserta ${res.peserta.nama} (${res.peserta.nomor_peserta}) berhasil disimpan.`, 'ok');
      }
      broadcastLocalUpdate();
      await checkSyncNow(true);
    } catch (err) {
      toast('Gagal menyimpan peserta: ' + err.message, 'err', 4500);
    } finally {
      btn.disabled = false;
    }
  }

  async function handleAddToQueue(pesertaId) {
    if (!state.posyanduId) { toast('Pilih Posyandu terlebih dahulu.', 'warn'); return; }
    try {
      const res = await apiPost({
        action: 'createKunjungan',
        posyandu_id: state.posyanduId,
        peserta_id: pesertaId,
        tanggal: state.tanggal,
        role: 'Pendaftar'
      });
      markFresh(res.kunjungan.id);
      toast(`Antrean #${pad2(res.kunjungan.nomor_antrean)} (${res.kunjungan.nama}) ditambahkan!`, 'ok');
      broadcastLocalUpdate();
      await refreshQueueOnly();
    } catch (err) {
      toast(err.message, 'warn', 4500);
    }
  }

  async function handleSaveNonNakes(e) {
    e.preventDefault();
    if (!state.selectedNNId) return;
    const bb = parseOptionalNum($('nnBB').value);
    const tb = parseOptionalNum($('nnTB').value);
    const lk = parseOptionalNum($('nnLK').value);
    const lila = parseOptionalNum($('nnLiLA').value);
    const lp = parseOptionalNum($('nnLP').value);

    // Angka 0 VALID! Hanya tolak bila kosong atau negatif.
    if (bb === '') { toast('Berat Badan wajib diisi (boleh angka 0 jika tidak diukur).', 'warn'); $('nnBB').focus(); return; }
    if (tb === '') { toast('Tinggi Badan wajib diisi (boleh angka 0 jika tidak diukur).', 'warn'); $('nnTB').focus(); return; }
    if (bb < 0 || tb < 0 || (lk !== '' && lk < 0) || (lila !== '' && lila < 0) || (lp !== '' && lp < 0)) {
      toast('Nilai pengukuran tidak boleh negatif.', 'warn'); return;
    }

    const btn = $('btnSaveNN');
    btn.disabled = true;
    try {
      const res = await apiPost({
        action: 'saveNonNakes',
        kunjungan_id: state.selectedNNId,
        berat_badan_kg: bb,
        tinggi_badan_cm: tb,
        lingkar_kepala_cm: lk,
        lingkar_lengan_cm: lila,
        lingkar_perut_cm: lp,
        catatan_non_nakes: $('nnCatatan').value.trim(),
        role: 'Non-Nakes'
      });
      toast(`Pengukuran #${pad2(res.kunjungan.nomor_antrean)} tersimpan → diteruskan ke Nakes!`, 'ok');
      $('formNonNakes').dataset.loadedId = '';
      state.selectedNNId = '';
      broadcastLocalUpdate();
      await refreshQueueOnly();
    } catch (err) {
      toast('Gagal menyimpan pengukuran: ' + err.message, 'err', 4500);
    } finally {
      btn.disabled = false;
    }
  }

  async function handleSaveNakes(e) {
    e.preventDefault();
    if (!state.selectedNKId) return;
    const sis = parseOptionalNum($('nkSis').value);
    const dia = parseOptionalNum($('nkDia').value);
    const gula = parseOptionalNum($('nkGula').value);

    // Angka 0 VALID!
    if ((sis !== '' && sis < 0) || (dia !== '' && dia < 0) || (gula !== '' && gula < 0)) {
      toast('Nilai tanda vital tidak boleh negatif.', 'warn'); return;
    }

    const btn = $('btnSaveNK');
    btn.disabled = true;
    try {
      const res = await apiPost({
        action: 'saveNakes',
        kunjungan_id: state.selectedNKId,
        sistolik_mmhg: sis,
        diastolik_mmhg: dia,
        gula_darah: gula,
        keluhan: $('nkKeluhan').value.trim(),
        tindakan: $('nkTindakan').value.trim(),
        rujukan: $('nkRujukan').value.trim(),
        catatan_nakes: $('nkCatatan').value.trim(),
        role: 'Nakes'
      });
      toast(`Pemeriksaan #${pad2(res.kunjungan.nomor_antrean)} selesai disimpan!`, 'ok');
      $('formNakes').dataset.loadedId = '';
      state.selectedNKId = '';
      broadcastLocalUpdate();
      await refreshQueueOnly();
    } catch (err) {
      toast('Gagal menyimpan pemeriksaan: ' + err.message, 'err', 4500);
    } finally {
      btn.disabled = false;
    }
  }

  async function handleStatusChange(kId, status, label) {
    try {
      await apiPost({ action: 'updateStatus', kunjungan_id: kId, status, role: label });
      if (state.selectedNNId === kId) { state.selectedNNId = ''; $('formNonNakes').dataset.loadedId = ''; }
      if (state.selectedNKId === kId) { state.selectedNKId = ''; $('formNakes').dataset.loadedId = ''; }
      toast('Status antrean berhasil diperbarui.', 'ok');
      broadcastLocalUpdate();
      await refreshQueueOnly();
    } catch (err) {
      toast('Gagal mengubah status: ' + err.message, 'err');
    }
  }

  async function showHistoryModal(pesertaId) {
    const p = state.pesertaList.find((x) => x.id === pesertaId) || state.queue.find((x) => x.peserta_id === pesertaId);
    $('histTitle').textContent = `Riwayat — ${p ? p.nama : 'Peserta'}`;
    $('histSub').textContent = p ? `${p.kategori || '-'} • ${formatAge(p.tanggal_lahir) || p.tanggal_lahir || '-'}` : '';
    $('histBody').innerHTML = `<div class="empty-state"><p>Memuat riwayat...</p></div>`;
    openModal('historyModal');
    try {
      const data = await apiGet({ action: 'getHistory', peserta_id: pesertaId });
      const rows = data.history || [];
      if (!rows.length) {
        $('histBody').innerHTML = `<div class="empty-state"><p>Belum ada riwayat kunjungan.</p></div>`;
        return;
      }
      $('histBody').innerHTML = rows.map((h) => {
        const imt = calcImt(h.berat_badan_kg, h.tinggi_badan_cm);
        return `
          <div class="list-row" style="flex-direction:column;align-items:stretch;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <strong>${esc(h.tanggal_kunjungan)} • ${esc(h.posyandu_nama)} (#${pad2(h.nomor_antrean)})</strong>
              <span class="status-badge ${esc(h.status)}">${esc(STATUS_LABEL[h.status] || h.status)}</span>
            </div>
            <div class="summary-strip" style="margin-top:6px;margin-bottom:0">
              <span class="chip">BB: <strong>${esc(fmtNum(h.berat_badan_kg, 'kg'))}</strong></span>
              <span class="chip">TB: <strong>${esc(fmtNum(h.tinggi_badan_cm, 'cm'))}</strong></span>
              <span class="chip">LK: <strong>${esc(fmtNum(h.lingkar_kepala_cm))}</strong></span>
              <span class="chip">LiLA: <strong>${esc(fmtNum(h.lingkar_lengan_cm))}</strong></span>
              <span class="chip">LP: <strong>${esc(fmtNum(h.lingkar_perut_cm))}</strong></span>
              <span class="chip">IMT: <strong>${esc(imt.label)}</strong></span>
              <span class="chip">Tensi: <strong>${hasNum(h.sistolik_mmhg) || hasNum(h.diastolik_mmhg) ? esc(fmtNum(h.sistolik_mmhg)) + '/' + esc(fmtNum(h.diastolik_mmhg)) : '—'}</strong></span>
              <span class="chip">GDS: <strong>${esc(fmtNum(h.gula_darah))}</strong></span>
            </div>
            ${h.keluhan || h.tindakan || h.rujukan ? `<div class="helper-text" style="margin-top:6px">Keluhan: ${esc(h.keluhan || '-')} • Tindakan: ${esc(h.tindakan || '-')}${h.rujukan ? ' • Rujukan: ' + esc(h.rujukan) : ''}</div>` : ''}
          </div>
        `;
      }).join('');
    } catch (err) {
      $('histBody').innerHTML = `<div class="empty-state"><p>Gagal memuat riwayat: ${esc(err.message)}</p></div>`;
    }
  }

  // ==========================================================================
  // REKAP & CSV
  // ==========================================================================
  function loadReportIfEmpty() {
    if (!$('repStart').value) $('repStart').value = state.tanggal;
    if (!$('repEnd').value) $('repEnd').value = state.tanggal;
    if (!state.reportRows.length && isConfigured()) loadReport();
  }

  async function loadReport() {
    const start = $('repStart').value || state.tanggal;
    const end = $('repEnd').value || start;
    const posId = $('repPosyandu').value || '';
    try {
      const data = await apiGet({ action: 'getReport', start, end, posyandu_id: posId });
      state.reportRows = data.rows || [];
      renderReport();
      toast(`Rekap dimuat (${state.reportRows.length} kunjungan).`, 'ok', 2200);
    } catch (err) {
      toast('Gagal memuat rekap: ' + err.message, 'err');
    }
  }

  function renderReport() {
    const rows = state.reportRows;
    $('repTotal').textContent = rows.length;
    $('repDone').textContent = rows.filter((r) => r.status === 'SELESAI').length;
    $('repRujukan').textContent = rows.filter((r) => String(r.rujukan || '').trim() !== '').length;
    $('repCancel').textContent = rows.filter((r) => r.status === 'BATAL').length;

    $('repTableBody').innerHTML = rows.length
      ? rows.map((r) => `
          <tr>
            <td>${esc(r.tanggal_kunjungan)}</td>
            <td>#${pad2(r.nomor_antrean)}</td>
            <td>${esc(r.posyandu_nama)}</td>
            <td>${esc(r.nama)}</td>
            <td>${esc(r.kategori)}</td>
            <td><span class="status-badge ${esc(r.status)}">${esc(STATUS_LABEL[r.status] || r.status)}</span></td>
            <td>${esc(fmtNum(r.berat_badan_kg))}</td>
            <td>${esc(fmtNum(r.tinggi_badan_cm))}</td>
            <td>${esc(fmtNum(r.lingkar_kepala_cm))} / ${esc(fmtNum(r.lingkar_lengan_cm))} / ${esc(fmtNum(r.lingkar_perut_cm))}</td>
            <td>${hasNum(r.sistolik_mmhg) || hasNum(r.diastolik_mmhg) ? esc(fmtNum(r.sistolik_mmhg)) + '/' + esc(fmtNum(r.diastolik_mmhg)) : '—'}</td>
            <td>${esc(fmtNum(r.gula_darah))}</td>
            <td>${esc(r.rujukan || '—')}</td>
          </tr>
        `).join('')
      : `<tr><td colspan="12" style="text-align:center;color:var(--text-muted);padding:18px">Belum ada data pada rentang tanggal ini.</td></tr>`;
  }

  function exportReportCsv() {
    if (!state.reportRows.length) { toast('Tidak ada data untuk diekspor.', 'warn'); return; }
    const headers = [
      'tanggal_kunjungan', 'nomor_antrean', 'posyandu', 'nomor_peserta', 'nama', 'jenis_kelamin',
      'tanggal_lahir', 'kategori', 'nik', 'no_hp', 'nama_ibu', 'status', 'waktu_daftar',
      'berat_badan_kg', 'tinggi_badan_cm', 'lingkar_kepala_cm', 'lingkar_lengan_cm', 'lingkar_perut_cm',
      'catatan_non_nakes', 'waktu_non_nakes', 'sistolik_mmhg', 'diastolik_mmhg', 'gula_darah',
      'keluhan', 'tindakan', 'rujukan', 'catatan_nakes', 'waktu_nakes'
    ];
    const csvCell = (v) => {
      const s = (v === null || v === undefined) ? '' : String(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [headers.join(',')];
    state.reportRows.forEach((r) => {
      lines.push(headers.map((h) => csvCell(h === 'posyandu' ? r.posyandu_nama : r[h])).join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rekap-posyandu-${$('repStart').value || state.tanggal}-${$('repEnd').value || state.tanggal}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('File CSV berhasil diunduh.', 'ok');
  }

  // ==========================================================================
  // ADMIN
  // ==========================================================================
  async function handleAdminLogin() {
    const pin = $('adminPinInput').value.trim();
    if (!pin) { toast('Masukkan PIN admin.', 'warn'); return; }
    try {
      const res = await apiPost({ action: 'verifyPin', pin });
      if (!res.ok) throw new Error(res.error || 'PIN salah');
      state.adminPin = pin;
      sessionStorage.setItem(LS_KEYS.adminPin, pin);
      $('adminLockCard').style.display = 'none';
      $('adminPanel').style.display = 'block';
      $('adminApiOverride').value = localStorage.getItem(LS_KEYS.apiOverride) || '';
      await loadAdminStatus();
      renderAdminPosyandu();
    } catch (err) {
      toast(err.message || 'PIN tidak sesuai.', 'err');
    }
  }

  async function loadAdminStatus() {
    if (!state.adminPin) return;
    try {
      const data = await apiPost({ action: 'adminStatus', pin: state.adminPin });
      $('adminStatusBox').innerHTML = `
        <div class="stat-kv"><div class="k">Spreadsheet</div><div class="v">${esc(data.spreadsheet_name)}</div></div>
        <div class="stat-kv"><div class="k">Zona Waktu</div><div class="v">${esc(data.timezone)}</div></div>
        <div class="stat-kv"><div class="k">Posyandu</div><div class="v">${esc(data.counts.posyandu)} lokasi</div></div>
        <div class="stat-kv"><div class="k">Peserta</div><div class="v">${esc(data.counts.peserta)} orang</div></div>
        <div class="stat-kv"><div class="k">Total Kunjungan</div><div class="v">${esc(data.counts.kunjungan)} baris</div></div>
        <div class="stat-kv"><div class="k">Sync Global Version</div><div class="v">${esc(data.sync_global_v)}</div></div>
      `;
    } catch (err) {
      toast('Gagal cek status admin: ' + err.message, 'err');
    }
  }

  function renderAdminPosyandu() {
    const el = $('adminPosyanduList');
    if (!el) return;
    el.innerHTML = state.posyanduList.map((p) => `
      <div class="list-row">
        <div class="row-info">
          <div class="row-title">${esc(p.nama)} <span class="status-badge ${p.status_aktif === 'AKTIF' ? 'MENUNGGU_NON_NAKES' : 'BATAL'}">${esc(p.status_aktif)}</span></div>
          <div class="row-sub">${esc(p.id)} • RW ${esc(p.rw || '-')} • ${esc(p.alamat || '-')}</div>
        </div>
        <div class="row-actions">
          <button class="btn ghost sm" type="button" data-action="edit-psy" data-id="${esc(p.id)}">Edit</button>
        </div>
      </div>
    `).join('');
  }

  async function handleSavePosyandu(e) {
    e.preventDefault();
    const nama = $('psyNama').value.trim();
    if (!nama) { toast('Nama Posyandu wajib diisi.', 'warn'); return; }
    try {
      const res = await apiPost({
        action: 'savePosyandu',
        pin: state.adminPin,
        id: $('psyEditId').value,
        nama,
        rw: $('psyRW').value.trim(),
        alamat: $('psyAlamat').value.trim(),
        status_aktif: $('psyStatus').value
      });
      state.posyanduList = res.posyandu || state.posyanduList;
      renderPosyanduSelects();
      renderAdminPosyandu();
      closeModal('posyanduModal');
      toast('Data Posyandu berhasil disimpan.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  // ==========================================================================
  // BIND EVENTS & INIT
  // ==========================================================================
  function bindEvents() {
    // Theme
    const savedTheme = localStorage.getItem(LS_KEYS.theme) || 'dark';
    document.documentElement.setAttribute('data-theme', savedTheme);
    $('btnTheme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem(LS_KEYS.theme, next);
    });

    // Device role
    const savedRole = localStorage.getItem(LS_KEYS.role) || 'umum';
    state.role = savedRole;
    $('deviceRole').value = savedRole;
    $('deviceRole').addEventListener('change', (e) => {
      applyRole(e.target.value);
      toast(`Mode perangkat diset: ${e.target.options[e.target.selectedIndex].text}`, 'info', 2500);
    });

    // Global date & posyandu
    $('globalDate').value = state.tanggal;
    $('globalDate').addEventListener('change', (e) => {
      state.tanggal = e.target.value || todayLocal();
      state.syncBootstrapped = false;
      state.selectedNNId = '';
      state.selectedNKId = '';
      $('formNonNakes').dataset.loadedId = '';
      $('formNakes').dataset.loadedId = '';
      bootstrapApp(true);
    });

    state.posyanduId = localStorage.getItem(LS_KEYS.posyanduId) || '';
    $('globalPosyandu').addEventListener('change', (e) => {
      state.posyanduId = e.target.value;
      localStorage.setItem(LS_KEYS.posyanduId, state.posyanduId);
      state.syncBootstrapped = false;
      state.selectedNNId = '';
      state.selectedNKId = '';
      $('formNonNakes').dataset.loadedId = '';
      $('formNakes').dataset.loadedId = '';
      bootstrapApp(true);
    });

    $('btnSync').addEventListener('click', () => checkSyncNow(true));

    // Nav tabs
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Daftar mode toggle
    $('modeSearchBtn').addEventListener('click', () => {
      $('modeSearchBtn').classList.add('active');
      $('modeNewBtn').classList.remove('active');
      $('panelSearchPeserta').style.display = 'block';
      $('formNewPeserta').style.display = 'none';
    });
    $('modeNewBtn').addEventListener('click', () => {
      $('modeNewBtn').classList.add('active');
      $('modeSearchBtn').classList.remove('active');
      $('panelSearchPeserta').style.display = 'none';
      $('formNewPeserta').style.display = 'block';
    });

    $('searchPesertaInput').addEventListener('input', renderSearchPeserta);
    $('pDOB').addEventListener('change', (e) => { $('pAgePreview').value = formatAge(e.target.value); });
    $('formNewPeserta').addEventListener('submit', handleSaveNewPeserta);

    // Non-Nakes filters & form
    document.querySelectorAll('[data-nnfilter]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-nnfilter]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.nnFilter = b.dataset.nnfilter;
        renderNonNakesQueue();
      });
    });
    ['nnBB', 'nnTB'].forEach((id) => $(id).addEventListener('input', updateImtPreview));
    $('btnNnFillZero').addEventListener('click', () => {
      ['nnBB', 'nnTB', 'nnLK', 'nnLiLA', 'nnLP'].forEach((id) => {
        if ($(id).value.trim() === '') $(id).value = '0';
      });
      updateImtPreview();
      toast('Kolom kosong diisi 0.', 'info', 2000);
    });
    $('btnNnHistory').addEventListener('click', () => {
      const k = state.queue.find((x) => x.id === state.selectedNNId);
      if (k) showHistoryModal(k.peserta_id);
    });
    $('btnNnCancel').addEventListener('click', () => {
      const k = state.queue.find((x) => x.id === state.selectedNNId);
      if (!k) return;
      askConfirm('Batalkan Antrean', `Yakin membatalkan antrean #${pad2(k.nomor_antrean)} atas nama ${k.nama}?`, () => {
        handleStatusChange(k.id, 'BATAL', 'Non-Nakes');
      });
    });
    $('formNonNakes').addEventListener('submit', handleSaveNonNakes);

    // Nakes filters & form
    document.querySelectorAll('[data-nkfilter]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-nkfilter]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.nkFilter = b.dataset.nkfilter;
        renderNakesQueue();
      });
    });
    ['nkSis', 'nkDia', 'nkGula'].forEach((id) => $(id).addEventListener('input', updateVitalPreview));
    $('btnNkFillZero').addEventListener('click', () => {
      ['nkSis', 'nkDia', 'nkGula'].forEach((id) => {
        if ($(id).value.trim() === '') $(id).value = '0';
      });
      updateVitalPreview();
      toast('Tensi/GDS yang kosong diisi 0.', 'info', 2000);
    });
    $('btnNkHistory').addEventListener('click', () => {
      const k = state.queue.find((x) => x.id === state.selectedNKId);
      if (k) showHistoryModal(k.peserta_id);
    });
    $('btnNkBackNN').addEventListener('click', () => {
      const k = state.queue.find((x) => x.id === state.selectedNKId);
      if (!k) return;
      askConfirm('Kembalikan ke Non-Nakes', `Kembalikan antrean #${pad2(k.nomor_antrean)} (${k.nama}) ke meja Non-Nakes?`, () => {
        handleStatusChange(k.id, 'MENUNGGU_NON_NAKES', 'Nakes');
      });
    });
    $('formNakes').addEventListener('submit', handleSaveNakes);

    // Monitor controls
    $('btnMonSound').addEventListener('click', () => {
      if (state.audioUnlocked) {
        state.audioUnlocked = false;
        updateVoiceStatusUI();
        toast('Suara otomatis dimatikan sementara.', 'info', 2000);
      } else {
        unlockAudio();
      }
    });
    $('btnMonTest').addEventListener('click', () => {
      if (!state.audioUnlocked) unlockAudio();
      const sample = 'Tes suara antrean Bahasa Indonesia berhasil. Nomor antrean lima, silakan menuju meja non nakes.';
      enqueueSpeech(sample, true);
      showSpotlight('TES SUARA INDONESIA', 5, 'Contoh Peserta', 'Silakan menuju Meja Non-Nakes');
    });
    $('monSpeakMode').value = state.speakMode;
    $('monSpeakMode').addEventListener('change', (e) => {
      state.speakMode = e.target.value;
      localStorage.setItem(LS_KEYS.speakMode, state.speakMode);
    });
    $('monRefreshRate').value = String(state.refreshMs);
    $('monRefreshRate').addEventListener('change', (e) => {
      state.refreshMs = Number(e.target.value);
      localStorage.setItem(LS_KEYS.refreshMs, String(state.refreshMs));
      restartSyncLoop();
      renderMonitor();
      toast(state.refreshMs > 0 ? `Auto-refresh diatur tiap ${state.refreshMs / 1000} detik.` : 'Auto-refresh dimatikan (Manual).', 'info', 2200);
    });
    $('monMaskName').checked = state.maskName;
    $('monMaskName').addEventListener('change', (e) => {
      state.maskName = e.target.checked;
      localStorage.setItem(LS_KEYS.maskName, state.maskName ? '1' : '0');
      renderMonitor();
    });
    $('btnMonFullscreen').addEventListener('click', async () => {
      const entering = !document.body.classList.contains('monitor-fs');
      document.body.classList.toggle('monitor-fs', entering);
      $('btnMonFullscreen').textContent = entering ? '✕ Keluar Layar Penuh' : '⛶ Layar Penuh';
      if (entering && document.documentElement.requestFullscreen) {
        try { await document.documentElement.requestFullscreen(); } catch (_) {}
      } else if (!entering && document.fullscreenElement) {
        try { await document.exitFullscreen(); } catch (_) {}
      }
      manageWakeLock();
    });
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && document.body.classList.contains('monitor-fs')) {
        document.body.classList.remove('monitor-fs');
        $('btnMonFullscreen').textContent = '⛶ Layar Penuh';
      }
    });

    // Pengawas filter
    document.querySelectorAll('[data-pgwfilter]').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('[data-pgwfilter]').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        state.pgwFilter = b.dataset.pgwfilter;
        renderPengawas();
      });
    });

    // Rekap
    $('btnLoadReport').addEventListener('click', loadReport);
    $('btnExportCsv').addEventListener('click', exportReportCsv);

    // Admin
    $('btnAdminLogin').addEventListener('click', handleAdminLogin);
    $('adminPinInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') handleAdminLogin(); });
    $('btnAdminLogout').addEventListener('click', () => {
      state.adminPin = '';
      sessionStorage.removeItem(LS_KEYS.adminPin);
      $('adminPanel').style.display = 'none';
      $('adminLockCard').style.display = 'block';
      $('adminPinInput').value = '';
    });
    $('btnRefreshAdminStatus').addEventListener('click', loadAdminStatus);
    $('btnInitDb').addEventListener('click', async () => {
      try {
        const res = await apiPost({ action: 'initDb', pin: state.adminPin });
        toast(res.message || 'Database siap.', 'ok');
        await loadAdminStatus();
        await bootstrapApp(false);
      } catch (err) { toast(err.message, 'err'); }
    });
    $('btnSaveApiOverride').addEventListener('click', () => {
      const val = $('adminApiOverride').value.trim();
      if (val) localStorage.setItem(LS_KEYS.apiOverride, val);
      else localStorage.removeItem(LS_KEYS.apiOverride);
      toast('URL API perangkat disimpan. Memuat ulang...', 'ok');
      state.syncBootstrapped = false;
      bootstrapApp(true);
    });
    $('btnAddPosyandu').addEventListener('click', () => {
      $('psyModalTitle').textContent = 'Tambah Posyandu';
      $('psyEditId').value = '';
      $('formPosyandu').reset();
      $('psyStatus').value = 'AKTIF';
      openModal('posyanduModal');
    });
    $('formPosyandu').addEventListener('submit', handleSavePosyandu);

    // Delegated click events
    document.body.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) { closeModal(closeBtn.dataset.close); return; }

      const selNN = e.target.closest('[data-select-nn]');
      if (selNN) {
        state.selectedNNId = selNN.dataset.selectNn;
        $('formNonNakes').dataset.loadedId = '';
        renderNonNakesQueue();
        renderNonNakesForm();
        return;
      }

      const selNK = e.target.closest('[data-select-nk]');
      if (selNK) {
        state.selectedNKId = selNK.dataset.selectNk;
        $('formNakes').dataset.loadedId = '';
        renderNakesQueue();
        renderNakesForm();
        return;
      }

      const act = e.target.closest('[data-action]');
      if (!act) return;
      const type = act.dataset.action;
      if (type === 'queue') handleAddToQueue(act.dataset.pid);
      else if (type === 'history') showHistoryModal(act.dataset.pid);
      else if (type === 'speak') {
        const k = state.queue.find((x) => x.id === act.dataset.kid);
        if (k) callPatient(k, true, 'MEMANGGIL ANTREAN');
      } else if (type === 'edit-psy') {
        const p = state.posyanduList.find((x) => x.id === act.dataset.id);
        if (p) {
          $('psyModalTitle').textContent = 'Edit Posyandu';
          $('psyEditId').value = p.id;
          $('psyNama').value = p.nama || '';
          $('psyRW').value = p.rw || '';
          $('psyAlamat').value = p.alamat || '';
          $('psyStatus').value = p.status_aktif || 'AKTIF';
          openModal('posyanduModal');
        }
      }
    });

    // Confirm modal buttons
    $('confirmNo').addEventListener('click', () => { state.confirmCb = null; closeModal('confirmModal'); });
    $('confirmYes').addEventListener('click', () => {
      const cb = state.confirmCb;
      state.confirmCb = null;
      closeModal('confirmModal');
      if (typeof cb === 'function') cb();
    });

    // Live clock
    setInterval(() => {
      const c = $('monClock');
      if (c) c.textContent = nowClockStr();
    }, 1000);
    $('monClock').textContent = nowClockStr();

    // Auto-resume sync on screen wake / reconnect
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        checkSyncNow(false);
        manageWakeLock();
      }
      restartSyncLoop();
    });
    window.addEventListener('online', () => {
      toast('Koneksi pulih — menyinkronkan data...', 'info', 2500);
      checkSyncNow(true);
    });
  }

  function init() {
    bindEvents();
    initVoiceEngine();
    initBroadcastChannel();
    if (state.adminPin) {
      $('adminLockCard').style.display = 'none';
      $('adminPanel').style.display = 'block';
    }
    if (state.role && ROLE_TO_TAB[state.role]) {
      switchTab(ROLE_TO_TAB[state.role]);
    }
    bootstrapApp(true);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
