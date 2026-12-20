/**
 * ============================================================================
 * SISTEM POSYANDU TERPADU — FRONTEND PWA v3.3.0 (Zero-CDN / Offline-Ready)
 * ============================================================================
 */
(function () {
  'use strict';

  const CFG = window.POSYANDU_CONFIG || {};
  const API_URL = String(CFG.API_URL || '').trim();
  const IS_API_CONFIGURED = API_URL && API_URL.startsWith('https://') && !API_URL.includes('TEMPEL_URL');

  const STORAGE_KEYS = {
    theme: 'psy_v33_theme',
    posyandu: 'psy_v33_posyandu',
    petugasNN: 'psy_v33_petugas_nn',
    petugasNK: 'psy_v33_petugas_nk',
    adminToken: 'psy_v33_admin_token',
    cachePrefix: 'psy_v33_cache_',
    voiceEnabled: 'psy_v33_voice'
  };

  const state = {
    activeTab: 'pengawas',
    activeAdmTab: 'posyandu',
    posyanduId: localStorage.getItem(STORAGE_KEYS.posyandu) || CFG.DEFAULT_POSYANDU_ID || 'PSY-01',
    tanggal: getLocalToday(),
    posyanduList: [],
    kunjungan: [],
    kpi: { total: 0, menunggu_non_nakes: 0, menunggu_nakes: 0, selesai: 0, batal: 0, rujukan: 0 },
    totalPeserta: 0,
    latestCall: null,
    lastSig: '',
    lastCallTokenSpoken: '',
    voiceEnabled: false,
    speechQueue: [],
    speaking: false,
    pollTimer: null,
    inFlightSync: false,
    selectedNNId: '',
    selectedNKId: '',
    reportData: null,
    adminToken: sessionStorage.getItem(STORAGE_KEYS.adminToken) || '',
    adminPosyandu: [],
    adminKunjungan: [],
    deferredInstallPrompt: null,
    swRegistration: null
  };

  // -------------------- UTILITIES --------------------
  function $(id) { return document.getElementById(id); }

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getLocalToday() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function calcAgeYears(tglLahir) {
    if (!tglLahir) return null;
    const p = String(tglLahir).split('-');
    if (p.length !== 3) return null;
    const b = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    if (isNaN(b.getTime())) return null;
    const now = new Date();
    let age = now.getFullYear() - b.getFullYear();
    const md = now.getMonth() - b.getMonth();
    if (md < 0 || (md === 0 && now.getDate() < b.getDate())) age--;
    return age;
  }

  function parseOptionalInput(rawStr) {
    const s = String(rawStr === null || rawStr === undefined ? '' : rawStr).trim();
    if (s === '') return '';
    const norm = s.replace(',', '.');
    if (!/^-?\d+(\.\d+)?$/.test(norm)) {
      throw new Error('Nilai "' + s + '" bukan angka yang valid.');
    }
    return Number(norm);
  }

  function fmtVal(v, suffix) {
    if (v === '' || v === null || v === undefined) return '-';
    return String(v) + (suffix ? ' ' + suffix : '');
  }

  function statusBadge(status) {
    if (status === 'MENUNGGU_NON_NAKES') return '<span class="badge badge-non-nakes">Tunggu Non-Nakes</span>';
    if (status === 'MENUNGGU_NAKES') return '<span class="badge badge-nakes">Tunggu Nakes</span>';
    if (status === 'SELESAI') return '<span class="badge badge-selesai">Selesai</span>';
    if (status === 'BATAL') return '<span class="badge badge-batal">Batal</span>';
    return '<span class="badge badge-neutral">' + escapeHtml(status) + '</span>';
  }

  function toast(msg, type) {
    const container = $('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }

  function setSyncChip(mode, text) {
    const chip = $('sync-chip');
    if (!chip) return;
    chip.className = 'sync-chip ' + mode;
    $('sync-text').textContent = text;
  }

  // -------------------- API CLIENT --------------------
  async function apiCall(action, payload, options) {
    if (!IS_API_CONFIGURED) {
      throw new Error('API_URL belum diatur di file config.js.');
    }
    const opts = options || {};
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CFG.REQUEST_TIMEOUT_MS || 20000);

    try {
      const body = Object.assign({ action: action }, payload || {});
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const data = await res.json();
      if (!data || data.ok === false) {
        if (data && data.code === 'UNAUTHORIZED') {
          handleAdminSessionExpired();
        }
        const err = new Error((data && data.error) || 'Permintaan gagal diproses server.');
        err.code = data && data.code;
        throw err;
      }
      return data;
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('Koneksi ke server habis waktu (timeout). Coba lagi.');
      }
      if (!opts.silent) {
        throw err;
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // -------------------- CACHE LOKAL (OFFLINE RESILIENCE) --------------------
  function saveLocalCache() {
    try {
      const key = STORAGE_KEYS.cachePrefix + state.posyanduId + '_' + state.tanggal;
      localStorage.setItem(key, JSON.stringify({
        savedAt: new Date().toISOString(),
        posyanduList: state.posyanduList,
        kunjungan: state.kunjungan,
        kpi: state.kpi,
        totalPeserta: state.totalPeserta,
        latestCall: state.latestCall
      }));
    } catch (e) {}
  }

  function loadLocalCache() {
    try {
      const key = STORAGE_KEYS.cachePrefix + state.posyanduId + '_' + state.tanggal;
      const raw = localStorage.getItem(key);
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (data.posyanduList && data.posyanduList.length) state.posyanduList = data.posyanduList;
      state.kunjungan = data.kunjungan || [];
      state.kpi = data.kpi || state.kpi;
      state.totalPeserta = data.totalPeserta || 0;
      state.latestCall = data.latestCall || null;
      return true;
    } catch (e) {
      return false;
    }
  }

  // -------------------- VOICE QUEUE ENGINE (id-ID) --------------------
  function playChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const freqs = [587.33, 880]; // D5 -> A5 soft chime
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.001, now + idx * 0.22);
        gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.22 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.22 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.22);
        osc.stop(now + idx * 0.22 + 0.5);
      });
    } catch (e) {}
  }

  function enqueueSpeech(text) {
    if (!state.voiceEnabled) return;
    if (!('speechSynthesis' in window)) {
      toast('Browser tidak mendukung suara otomatis.', 'warn');
      return;
    }
    state.speechQueue.push(text);
    processSpeechQueue();
  }

  function processSpeechQueue() {
    if (state.speaking || state.speechQueue.length === 0) return;
    state.speaking = true;
    const text = state.speechQueue.shift();
    playChime();

    setTimeout(() => {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = CFG.VOICE_LANG || 'id-ID';
        utter.rate = CFG.VOICE_RATE || 0.94;
        utter.pitch = CFG.VOICE_PITCH || 1.0;

        const voices = window.speechSynthesis.getVoices();
        const idVoice = voices.find(v => /id[-_]ID/i.test(v.lang)) || voices.find(v => /indonesia/i.test(v.name));
        if (idVoice) utter.voice = idVoice;

        utter.onend = () => { state.speaking = false; setTimeout(processSpeechQueue, 300); };
        utter.onerror = () => { state.speaking = false; setTimeout(processSpeechQueue, 300); };
        window.speechSynthesis.speak(utter);
      } catch (e) {
        state.speaking = false;
      }
    }, 520);
  }

  function buildCallAnnouncement(call) {
    return 'Nomor antrean ' + call.nomor_antrean + ', atas nama ' + call.nama + ', silakan menuju ' + call.meja_label + '.';
  }

  function toggleVoice() {
    state.voiceEnabled = !state.voiceEnabled;
    const btn = $('btn-voice-toggle');
    if (state.voiceEnabled) {
      btn.textContent = '🔊 Suara Aktif';
      btn.classList.add('btn-emerald');
      btn.classList.remove('btn-primary');
      playChime();
      toast('Suara panggilan antrean Bahasa Indonesia aktif.', 'success');
    } else {
      btn.textContent = '🔇 Aktifkan Suara';
      btn.classList.remove('btn-emerald');
      btn.classList.add('btn-primary');
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
      state.speechQueue = [];
      state.speaking = false;
    }
  }

  // -------------------- THEME & NAVIGATION --------------------
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme) || CFG.DEFAULT_THEME || 'dark';
    applyTheme(saved);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    const btn = $('btn-theme');
    if (btn) btn.textContent = theme === 'dark' ? '☀' : '☾';
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-panel').forEach(sec => sec.classList.add('hidden'));
    const target = $('tab-' + tabName);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-btn, .bottom-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });

    if (tabName === 'admin' && state.adminToken) {
      showAdminWorkspace();
      loadAdminData();
    } else if (tabName === 'laporan' && !$('rep-start').value) {
      $('rep-start').value = state.tanggal;
      $('rep-end').value = state.tanggal;
    } else if (tabName === 'pendaftaran') {
      renderTodayRegisteredList();
    }

    schedulePolling();
  }

  function switchAdmTab(name) {
    state.activeAdmTab = name;
    document.querySelectorAll('.subtab').forEach(b => b.classList.toggle('active', b.dataset.admtab === name));
    document.querySelectorAll('.adm-pane').forEach(p => p.classList.add('hidden'));
    const pane = $('adm-' + name);
    if (pane) pane.classList.remove('hidden');
    if (name === 'upgrade') loadAuditLogsAndSchema();
  }

  // -------------------- RENDERING --------------------
  function populatePosyanduSelects() {
    const ctxSel = $('ctx-posyandu');
    const repSel = $('rep-posyandu');
    const prevCtx = state.posyanduId;
    const prevRep = repSel ? repSel.value : 'ALL';

    if (state.posyanduList.length === 0) {
      ctxSel.innerHTML = '<option value="PSY-01">PSY-01</option>';
      return;
    }

    ctxSel.innerHTML = state.posyanduList.map(p =>
      '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.nama) +
      (p.rw ? ' (RW ' + escapeHtml(p.rw) + ')' : '') +
      (p.status_aktif === 'NONAKTIF' ? ' [NONAKTIF]' : '') +
      '</option>'
    ).join('');

    if (state.posyanduList.some(p => p.id === prevCtx)) {
      ctxSel.value = prevCtx;
    } else {
      const firstActive = state.posyanduList.find(p => p.status_aktif !== 'NONAKTIF') || state.posyanduList[0];
      state.posyanduId = firstActive.id;
      ctxSel.value = firstActive.id;
      localStorage.setItem(STORAGE_KEYS.posyandu, state.posyanduId);
    }

    if (repSel) {
      repSel.innerHTML = '<option value="ALL">Semua Posyandu</option>' +
        state.posyanduList.map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.nama) + '</option>').join('');
      repSel.value = prevRep || 'ALL';
    }

    const activePos = state.posyanduList.find(p => p.id === state.posyanduId);
    const titleEl = $('display-pos-title');
    if (titleEl) {
      titleEl.textContent = 'Layar Antrean — ' + (activePos ? activePos.nama : state.posyanduId) + ' (' + state.tanggal + ')';
    }
  }

  function renderAll() {
    populatePosyanduSelects();
    renderPengawas();
    renderTodayRegisteredList();
    renderNonNakes();
    renderNakes();
    renderDisplay();
  }

  function renderPengawas() {
    $('kpi-total').textContent = state.kpi.total || 0;
    $('kpi-wait-non').textContent = state.kpi.menunggu_non_nakes || 0;
    $('kpi-wait-nakes').textContent = state.kpi.menunggu_nakes || 0;
    $('kpi-selesai').textContent = state.kpi.selesai || 0;
    $('kpi-batal').textContent = state.kpi.batal || 0;
    $('kpi-rujukan').textContent = state.kpi.rujukan || 0;
    $('pengawas-peserta-total').textContent = (state.totalPeserta || 0) + ' peserta terdaftar';

    const activePos = state.posyanduList.find(p => p.id === state.posyanduId);
    $('pengawas-sub').textContent = 'Posyandu: ' + (activePos ? activePos.nama : state.posyanduId) + ' · Tanggal: ' + state.tanggal;

    const filter = $('pengawas-status-filter').value;
    const rows = state.kunjungan.filter(k => filter === 'ALL' || k.status === filter);
    const tbody = $('pengawas-tbody');

    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-muted" style="text-align:center;padding:20px;">Tidak ada kunjungan sesuai filter.</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map(k => {
      const p = k.peserta || {};
      const nn = [
        k.berat_badan_kg !== '' ? 'BB ' + k.berat_badan_kg + 'kg' : '',
        k.tinggi_badan_cm !== '' ? 'TB ' + k.tinggi_badan_cm + 'cm' : '',
        k.lingkar_lengan_cm !== '' ? 'LiLA ' + k.lingkar_lengan_cm : ''
      ].filter(Boolean).join(', ') || '-';
      const nk = [
        (k.sistolik_mmhg !== '' || k.diastolik_mmhg !== '') ? 'TD ' + (k.sistolik_mmhg === '' ? '-' : k.sistolik_mmhg) + '/' + (k.diastolik_mmhg === '' ? '-' : k.diastolik_mmhg) : '',
        k.gula_darah !== '' ? 'GD ' + k.gula_darah : '',
        k.rujukan ? 'Rujuk: ' + k.rujukan : ''
      ].filter(Boolean).join(', ') || '-';

      const movedTag = k.posyandu_sebelumnya_nama
        ? ' <span class="badge badge-moved" title="Dipindahkan dari ' + escapeHtml(k.posyandu_sebelumnya_nama) + '">Pindahan</span>'
        : '';

      const actions = [];
      if (p.id) {
        actions.push('<button type="button" class="btn btn-sm" data-riwayat="' + escapeHtml(p.id) + '">Riwayat</button>');
      }
      if (k.status === 'BATAL') {
        actions.push('<button type="button" class="btn btn-sm btn-sky" data-reopen="' + escapeHtml(k.id) + '">Aktifkan</button>');
      }

      return '<tr>' +
        '<td><strong>' + escapeHtml(k.nomor_antrean) + '</strong></td>' +
        '<td><strong>' + escapeHtml(p.nama || '-') + '</strong>' + movedTag + '<br><span class="text-sm text-muted">' + escapeHtml(p.nomor_peserta || '') + ' · ' + escapeHtml(p.kategori || '') + '</span></td>' +
        '<td>' + statusBadge(k.status) + '</td>' +
        '<td class="mono text-sm">' + escapeHtml(k.waktu_daftar || '-') + '</td>' +
        '<td class="text-sm">' + escapeHtml(nn) + '</td>' +
        '<td class="text-sm">' + escapeHtml(nk) + '</td>' +
        '<td><div class="btn-row">' + actions.join('') + '</div></td>' +
      '</tr>';
    }).join('');
  }

  function renderTodayRegisteredList() {
    const el = $('daftar-today-list');
    if (!el) return;
    if (state.kunjungan.length === 0) {
      el.innerHTML = '<div class="empty-state">Belum ada antrean terdaftar hari ini.</div>';
      return;
    }
    el.innerHTML = state.kunjungan.map(k => {
      const p = k.peserta || {};
      return '<div class="queue-item">' +
        '<div class="queue-main">' +
          '<div class="queue-num">' + escapeHtml(k.nomor_antrean) + '</div>' +
          '<div class="queue-info">' +
            '<div class="queue-name">' + escapeHtml(p.nama || '-') + '</div>' +
            '<div class="queue-meta">' +
              '<span>' + escapeHtml(p.nomor_peserta || '') + '</span>' +
              '<span>• ' + escapeHtml(p.kategori || '-') + '</span>' +
              '<span>• Daftar ' + escapeHtml(k.waktu_daftar || '-') + '</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="btn-row">' +
          statusBadge(k.status) +
          (p.id ? '<button type="button" class="btn btn-sm" data-riwayat="' + escapeHtml(p.id) + '">Riwayat</button>' : '') +
          (k.status === 'MENUNGGU_NON_NAKES' || k.status === 'MENUNGGU_NAKES'
            ? '<button type="button" class="btn btn-sm btn-rose" data-cancel="' + escapeHtml(k.id) + '">Batal</button>'
            : '') +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderNonNakes() {
    const waiting = state.kunjungan.filter(k => k.status === 'MENUNGGU_NON_NAKES');
    $('badge-count-non').textContent = waiting.length + ' menunggu';
    const el = $('list-non-nakes');

    if (waiting.length === 0) {
      el.innerHTML = '<div class="empty-state">Tidak ada peserta menunggu pengukuran Non-Nakes.</div>';
      return;
    }

    el.innerHTML = waiting.map(k => {
      const p = k.peserta || {};
      const sel = k.id === state.selectedNNId ? ' selected' : '';
      return '<div class="queue-item' + sel + '">' +
        '<div class="queue-main">' +
          '<div class="queue-num">' + escapeHtml(k.nomor_antrean) + '</div>' +
          '<div class="queue-info">' +
            '<div class="queue-name">' + escapeHtml(p.nama || '-') + '</div>' +
            '<div class="queue-meta"><span>' + escapeHtml(p.kategori || '-') + '</span><span>• ' + escapeHtml(p.jenis_kelamin || '-') + '</span><span>• ' + escapeHtml(k.waktu_daftar || '') + '</span></div>' +
          '</div>' +
        '</div>' +
        '<div class="btn-row">' +
          '<button type="button" class="btn btn-sm btn-amber" data-call="' + escapeHtml(k.id) + '">🔊</button>' +
          '<button type="button" class="btn btn-sm btn-primary" data-pick-nn="' + escapeHtml(k.id) + '">Pilih</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function pickNonNakes(id) {
    const k = state.kunjungan.find(x => x.id === id);
    if (!k) return;
    state.selectedNNId = id;
    const p = k.peserta || {};
    $('nn-id').value = k.id;
    $('nn-selected-label').textContent = 'Antrean #' + k.nomor_antrean + ' — ' + (p.nama || '-') + ' (' + (p.kategori || '-') + ')';
    $('nn-bb').value = k.berat_badan_kg === '' ? '' : k.berat_badan_kg;
    $('nn-tb').value = k.tinggi_badan_cm === '' ? '' : k.tinggi_badan_cm;
    $('nn-lk').value = k.lingkar_kepala_cm === '' ? '' : k.lingkar_kepala_cm;
    $('nn-lila').value = k.lingkar_lengan_cm === '' ? '' : k.lingkar_lengan_cm;
    $('nn-lp').value = k.lingkar_perut_cm === '' ? '' : k.lingkar_perut_cm;
    $('nn-catatan').value = k.catatan_non_nakes || '';
    $('nn-petugas').value = k.petugas_non_nakes || localStorage.getItem(STORAGE_KEYS.petugasNN) || '';
    $('btn-save-nn').disabled = false;
    $('btn-call-nn').disabled = false;
    $('btn-cancel-nn').disabled = false;
    updateImtPreview();
    renderNonNakes();
  }

  function resetNonNakesForm() {
    state.selectedNNId = '';
    $('form-non-nakes').reset();
    $('nn-id').value = '';
    $('nn-petugas').value = localStorage.getItem(STORAGE_KEYS.petugasNN) || '';
    $('nn-selected-label').textContent = 'Pilih peserta dari daftar antrean di samping.';
    $('nn-imt-preview').classList.add('hidden');
    $('btn-save-nn').disabled = true;
    $('btn-call-nn').disabled = true;
    $('btn-cancel-nn').disabled = true;
    renderNonNakes();
  }

  function updateImtPreview() {
    const box = $('nn-imt-preview');
    const k = state.kunjungan.find(x => x.id === state.selectedNNId);
    try {
      const bb = parseOptionalInput($('nn-bb').value);
      const tb = parseOptionalInput($('nn-tb').value);
      if (bb === '' || tb === '' || bb <= 0 || tb <= 0) {
        box.classList.add('hidden');
        return;
      }
      const m = tb / 100;
      const imt = bb / (m * m);
      const age = k && k.peserta ? calcAgeYears(k.peserta.tanggal_lahir) : null;
      let label = 'Gunakan kurva KMS/Z-score KIA (usia < 18 th)';
      if (age !== null && age >= 18) {
        if (imt < 18.5) label = 'Kurang (Kemenkes Dewasa)';
        else if (imt < 25.1) label = 'Normal (Kemenkes Dewasa)';
        else if (imt <= 27) label = 'Gemuk / Overweight';
        else label = 'Obesitas';
      } else if (age === null) {
        label = 'Isi tgl lahir untuk interpretasi dewasa/anak';
      }
      box.innerHTML = '<span><strong>IMT Bantu:</strong> ' + imt.toFixed(2) + ' kg/m²</span><span class="text-muted">' + escapeHtml(label) + '</span>';
      box.classList.remove('hidden');
    } catch (e) {
      box.classList.add('hidden');
    }
  }

  function renderNakes() {
    const waiting = state.kunjungan.filter(k => k.status === 'MENUNGGU_NAKES');
    $('badge-count-nakes').textContent = waiting.length + ' menunggu';
    const el = $('list-nakes');

    if (waiting.length === 0) {
      el.innerHTML = '<div class="empty-state">Tidak ada peserta menunggu pemeriksaan Nakes.</div>';
      return;
    }

    el.innerHTML = waiting.map(k => {
      const p = k.peserta || {};
      const sel = k.id === state.selectedNKId ? ' selected' : '';
      const bbTb = (k.berat_badan_kg !== '' || k.tinggi_badan_cm !== '')
        ? 'BB ' + fmtVal(k.berat_badan_kg, 'kg') + ' · TB ' + fmtVal(k.tinggi_badan_cm, 'cm')
        : 'Belum ada BB/TB';
      return '<div class="queue-item' + sel + '">' +
        '<div class="queue-main">' +
          '<div class="queue-num">' + escapeHtml(k.nomor_antrean) + '</div>' +
          '<div class="queue-info">' +
            '<div class="queue-name">' + escapeHtml(p.nama || '-') + '</div>' +
            '<div class="queue-meta"><span>' + escapeHtml(p.kategori || '-') + '</span><span>• ' + escapeHtml(bbTb) + '</span></div>' +
          '</div>' +
        '</div>' +
        '<div class="btn-row">' +
          '<button type="button" class="btn btn-sm btn-sky" data-call="' + escapeHtml(k.id) + '">🔊</button>' +
          '<button type="button" class="btn btn-sm btn-primary" data-pick-nk="' + escapeHtml(k.id) + '">Periksa</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function pickNakes(id) {
    const k = state.kunjungan.find(x => x.id === id);
    if (!k) return;
    state.selectedNKId = id;
    const p = k.peserta || {};
    $('nk-id').value = k.id;
    $('nk-selected-label').textContent = 'Antrean #' + k.nomor_antrean + ' — ' + (p.nama || '-') + ' (' + (p.kategori || '-') + ')';

    const sumBox = $('nk-non-nakes-summary');
    sumBox.innerHTML =
      '<div class="mini-stat"><div class="lbl">Berat Badan</div><div class="val">' + escapeHtml(fmtVal(k.berat_badan_kg, 'kg')) + '</div></div>' +
      '<div class="mini-stat"><div class="lbl">Tinggi Badan</div><div class="val">' + escapeHtml(fmtVal(k.tinggi_badan_cm, 'cm')) + '</div></div>' +
      '<div class="mini-stat"><div class="lbl">Lingkar Kepala</div><div class="val">' + escapeHtml(fmtVal(k.lingkar_kepala_cm, 'cm')) + '</div></div>' +
      '<div class="mini-stat"><div class="lbl">LiLA</div><div class="val">' + escapeHtml(fmtVal(k.lingkar_lengan_cm, 'cm')) + '</div></div>' +
      '<div class="mini-stat"><div class="lbl">Lingkar Perut</div><div class="val">' + escapeHtml(fmtVal(k.lingkar_perut_cm, 'cm')) + '</div></div>' +
      '<div class="mini-stat"><div class="lbl">Catatan Non-Nk</div><div class="val" style="font-size:12px;">' + escapeHtml(k.catatan_non_nakes || '-') + '</div></div>';
    sumBox.classList.remove('hidden');

    $('nk-sistolik').value = k.sistolik_mmhg === '' ? '' : k.sistolik_mmhg;
    $('nk-diastolik').value = k.diastolik_mmhg === '' ? '' : k.diastolik_mmhg;
    $('nk-gula').value = k.gula_darah === '' ? '' : k.gula_darah;
    $('nk-jenis-gula').value = k.jenis_gula_darah || '';
    $('nk-satuan-gula').value = k.satuan_gula_darah || 'mg/dL';
    $('nk-keluhan').value = k.keluhan || '';
    $('nk-tindakan').value = k.tindakan || '';
    $('nk-rujukan').value = k.rujukan || '';
    $('nk-catatan').value = k.catatan_nakes || '';
    $('nk-petugas').value = k.petugas_nakes || localStorage.getItem(STORAGE_KEYS.petugasNK) || '';

    $('btn-save-nk').disabled = false;
    $('btn-call-nk').disabled = false;
    $('btn-cancel-nk').disabled = false;
    renderNakes();
  }

  function resetNakesForm() {
    state.selectedNKId = '';
    $('form-nakes').reset();
    $('nk-id').value = '';
    $('nk-satuan-gula').value = 'mg/dL';
    $('nk-petugas').value = localStorage.getItem(STORAGE_KEYS.petugasNK) || '';
    $('nk-selected-label').textContent = 'Pilih peserta dari daftar antrean di samping.';
    $('nk-non-nakes-summary').classList.add('hidden');
    $('btn-save-nk').disabled = true;
    $('btn-call-nk').disabled = true;
    $('btn-cancel-nk').disabled = true;
    renderNakes();
  }

  function renderDisplay() {
    const nonList = state.kunjungan.filter(k => k.status === 'MENUNGGU_NON_NAKES');
    const nkList = state.kunjungan.filter(k => k.status === 'MENUNGGU_NAKES');
    $('disp-count-non').textContent = nonList.length;
    $('disp-count-nakes').textContent = nkList.length;

    const renderRows = (arr) => arr.length === 0
      ? '<div class="empty-state">Tidak ada antrean.</div>'
      : arr.map(k =>
          '<div class="display-row">' +
            '<span class="num">' + escapeHtml(k.nomor_antrean) + '</span>' +
            '<span class="nm">' + escapeHtml((k.peserta && k.peserta.nama) || '-') + '</span>' +
            '<span class="badge badge-neutral">' + escapeHtml((k.peserta && k.peserta.kategori) || '') + '</span>' +
          '</div>'
        ).join('');

    $('disp-list-non').innerHTML = renderRows(nonList);
    $('disp-list-nakes').innerHTML = renderRows(nkList);

    const c = state.latestCall;
    if (c) {
      $('hero-label').textContent = 'SEDANG DIPANGGIL';
      $('hero-num').textContent = c.nomor_antrean;
      $('hero-name').textContent = c.nama;
      $('hero-meja').textContent = c.meja_label;
      $('hero-meja').classList.remove('hidden');

      const token = c.kunjungan_id + '|' + c.waktu_panggil + '|' + c.jumlah_panggil;
      if (state.lastCallTokenSpoken && state.lastCallTokenSpoken !== token && state.voiceEnabled) {
        enqueueSpeech(buildCallAnnouncement(c));
      }
      state.lastCallTokenSpoken = token;
    } else {
      $('hero-label').textContent = 'MENUNGGU PANGGILAN BERIKUTNYA';
      $('hero-num').textContent = '—';
      $('hero-name').textContent = 'Belum ada panggilan';
      $('hero-meja').classList.add('hidden');
    }
  }

  // -------------------- SYNC & POLLING --------------------
  async function bootstrap() {
    if (!IS_API_CONFIGURED) {
      $('banner-unconfigured').classList.remove('hidden');
      setSyncChip('unconfigured', 'Belum diatur');
      loadLocalCache();
      renderAll();
      return;
    }

    try {
      setSyncChip('syncing', 'Memuat…');
      const res = await apiCall('bootstrap', {});
      state.posyanduList = res.posyandu || [];
      state.totalPeserta = res.pesertaCount || 0;
      if (res.serverDate) {
        state.tanggal = res.serverDate;
        $('ctx-tanggal').value = state.tanggal;
      }
      $('banner-default-pin').classList.toggle('hidden', !res.isDefaultPin);
      populatePosyanduSelects();
      await syncNow(true);
    } catch (err) {
      setSyncChip('offline', 'Offline (Cache)');
      loadLocalCache();
      renderAll();
      toast('Gagal terhubung ke server: ' + err.message, 'warn');
    }
  }

  async function syncNow(forceFull) {
    if (!IS_API_CONFIGURED || state.inFlightSync) return;
    state.inFlightSync = true;
    setSyncChip('syncing', 'Sinkron…');
    try {
      const res = await apiCall('sync', {
        posyandu_id: state.posyanduId,
        tanggal: state.tanggal,
        sig: forceFull ? '' : state.lastSig
      }, { silent: true });

      $('banner-default-pin').classList.toggle('hidden', !res.isDefaultPin);
      const t = new Date().toLocaleTimeString('id-ID', { hour12: false });
      $('ctx-last-sync').textContent = 'Sinkron: ' + t;
      setSyncChip('online', 'Online');

      if (!res.unchanged) {
        state.lastSig = res.sig || '';
        state.posyanduList = res.posyandu || state.posyanduList;
        state.kunjungan = res.kunjungan || [];
        state.kpi = res.kpi || state.kpi;
        state.totalPeserta = res.totalPeserta !== undefined ? res.totalPeserta : state.totalPeserta;
        state.latestCall = res.latestCall || null;
        saveLocalCache();
        renderAll();
      }
    } catch (err) {
      setSyncChip('offline', 'Offline');
    } finally {
      state.inFlightSync = false;
    }
  }

  function schedulePolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    if (!IS_API_CONFIGURED) return;
    const ms = state.activeTab === 'layar'
      ? (CFG.DISPLAY_POLL_INTERVAL_MS || 3500)
      : (CFG.POLL_INTERVAL_MS || 5000);
    state.pollTimer = setInterval(() => {
      if (!document.hidden) syncNow(false);
    }, ms);
  }

  // -------------------- ACTIONS --------------------
  async function searchPeserta(q) {
    const box = $('search-peserta-results');
    box.innerHTML = '<div class="empty-state">Mencari peserta…</div>';
    try {
      const res = await apiCall('searchPeserta', { q: q, limit: 40 });
      if (!res.peserta || res.peserta.length === 0) {
        box.innerHTML = '<div class="empty-state">Peserta tidak ditemukan. Silakan daftarkan di form Peserta Baru.</div>';
        return;
      }
      box.innerHTML = res.peserta.map(p =>
        '<div class="queue-item">' +
          '<div class="queue-info" style="flex:1;min-width:180px;">' +
            '<div class="queue-name">' + escapeHtml(p.nama) + ' <span class="badge badge-neutral">' + escapeHtml(p.nomor_peserta) + '</span></div>' +
            '<div class="queue-meta">' +
              '<span>' + escapeHtml(p.kategori || '-') + '</span>' +
              '<span>• ' + escapeHtml(p.jenis_kelamin || '-') + '</span>' +
              (p.nama_ibu ? '<span>• Ibu: ' + escapeHtml(p.nama_ibu) + '</span>' : '') +
              (p.nik ? '<span>• NIK: ' + escapeHtml(p.nik) + '</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="btn-row">' +
            '<button type="button" class="btn btn-sm" data-riwayat="' + escapeHtml(p.id) + '">Riwayat</button>' +
            '<button type="button" class="btn btn-sm btn-primary" data-enqueue="' + escapeHtml(p.id) + '">+ Antrean</button>' +
          '</div>' +
        '</div>'
      ).join('');
    } catch (err) {
      box.innerHTML = '<div class="empty-state">' + escapeHtml(err.message) + '</div>';
    }
  }

  async function enqueuePeserta(pesertaId) {
    try {
      const res = await apiCall('createKunjungan', {
        posyandu_id: state.posyanduId,
        peserta_id: pesertaId,
        tanggal_kunjungan: state.tanggal
      });
      toast('Antrean #' + res.kunjungan.nomor_antrean + ' berhasil dibuat untuk ' + res.kunjungan.peserta.nama + '.', 'success');
      await syncNow(true);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function callAntrean(id) {
    try {
      const res = await apiCall('callAntrean', { id: id });
      toast('Memanggil antrean #' + res.nomor_antrean + ' (panggilan ke-' + res.jumlah_panggil + ').', 'success');
      const k = state.kunjungan.find(x => x.id === id);
      if (state.voiceEnabled && k) {
        enqueueSpeech(buildCallAnnouncement({
          nomor_antrean: res.nomor_antrean,
          nama: (k.peserta && k.peserta.nama) || 'peserta',
          meja_label: res.status === 'MENUNGGU_NON_NAKES' ? 'Meja Pengukuran Non-Nakes' : 'Meja Pemeriksaan Nakes'
        }));
      }
      await syncNow(true);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function cancelKunjungan(id) {
    const alasan = window.prompt('Alasan pembatalan antrean (opsional):', '');
    if (alasan === null) return;
    try {
      await apiCall('cancelKunjungan', { id: id, alasan: alasan });
      toast('Antrean dibatalkan.', 'warn');
      if (state.selectedNNId === id) resetNonNakesForm();
      if (state.selectedNKId === id) resetNakesForm();
      await syncNow(true);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function reopenKunjungan(id) {
    try {
      await apiCall('reopenKunjungan', { id: id });
      toast('Kunjungan diaktifkan kembali.', 'success');
      await syncNow(true);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function openRiwayatModal(pesertaId) {
    $('modal-riwayat').classList.remove('hidden');
    $('modal-riwayat-title').textContent = 'Memuat riwayat…';
    $('modal-riwayat-sub').textContent = '';
    $('modal-riwayat-body').innerHTML = '<div class="empty-state">Mengambil data…</div>';
    try {
      const res = await apiCall('getRiwayatPeserta', { peserta_id: pesertaId });
      const p = res.peserta;
      $('modal-riwayat-title').textContent = p.nama + ' (' + p.nomor_peserta + ')';
      $('modal-riwayat-sub').textContent = [p.kategori, p.jenis_kelamin === 'L' ? 'Laki-laki' : 'Perempuan', p.tanggal_lahir, p.nama_ibu ? 'Ibu: ' + p.nama_ibu : ''].filter(Boolean).join(' · ');

      if (!res.riwayat || res.riwayat.length === 0) {
        $('modal-riwayat-body').innerHTML = '<div class="empty-state">Belum ada riwayat kunjungan tercatat.</div>';
        return;
      }

      $('modal-riwayat-body').innerHTML = '<div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Posyandu</th><th>BB / TB</th><th>TD / GD</th><th>Keluhan / Tindakan</th><th>Status</th></tr></thead><tbody>' +
        res.riwayat.map(r => '<tr>' +
          '<td>' + escapeHtml(r.tanggal_kunjungan) + '</td>' +
          '<td>' + escapeHtml(r.posyandu_nama) + '</td>' +
          '<td>' + escapeHtml(fmtVal(r.berat_badan_kg, 'kg')) + ' / ' + escapeHtml(fmtVal(r.tinggi_badan_cm, 'cm')) + '</td>' +
          '<td>' + escapeHtml((r.sistolik_mmhg !== '' || r.diastolik_mmhg !== '') ? (r.sistolik_mmhg === '' ? '-' : r.sistolik_mmhg) + '/' + (r.diastolik_mmhg === '' ? '-' : r.diastolik_mmhg) : '-') + ' / ' + escapeHtml(fmtVal(r.gula_darah, r.satuan_gula_darah)) + '</td>' +
          '<td class="text-sm">' + escapeHtml([r.keluhan, r.tindakan, r.rujukan ? 'Rujuk: ' + r.rujukan : ''].filter(Boolean).join(' | ') || '-') + '</td>' +
          '<td>' + statusBadge(r.status) + '</td>' +
        '</tr>').join('') +
        '</tbody></table></div>';
    } catch (err) {
      $('modal-riwayat-body').innerHTML = '<div class="empty-state">' + escapeHtml(err.message) + '</div>';
    }
  }

  // -------------------- LAPORAN TERPADU --------------------
  async function loadReport(e) {
    if (e) e.preventDefault();
    const btn = $('btn-load-report');
    btn.disabled = true;
    btn.textContent = 'Memuat…';
    try {
      const data = await apiCall('getReportData', {
        start_date: $('rep-start').value,
        end_date: $('rep-end').value,
        posyandu_id: $('rep-posyandu').value,
        status: $('rep-status').value,
        kategori: $('rep-kategori').value
      });
      state.reportData = data;
      renderReport(data);
      $('btn-export-xlsx').disabled = false;
      $('btn-export-csv').disabled = false;
      $('btn-export-pdf').disabled = false;
      toast('Laporan siap (' + data.rows.length + ' baris).', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Muat Data Laporan';
    }
  }

  function renderReport(data) {
    const kpi = (data.summary && data.summary.kpi) || {};
    const sumBox = $('report-summary-box');
    sumBox.innerHTML =
      '<div class="kpi-card accent"><span class="kpi-label">Total</span><span class="kpi-value">' + (kpi.total || 0) + '</span></div>' +
      '<div class="kpi-card emerald"><span class="kpi-label">Selesai</span><span class="kpi-value">' + (kpi.selesai || 0) + '</span></div>' +
      '<div class="kpi-card sky"><span class="kpi-label">Tunggu Nakes</span><span class="kpi-value">' + (kpi.menunggu_nakes || 0) + '</span></div>' +
      '<div class="kpi-card amber"><span class="kpi-label">Tunggu Non-Nk</span><span class="kpi-value">' + (kpi.menunggu_non_nakes || 0) + '</span></div>' +
      '<div class="kpi-card rose"><span class="kpi-label">Batal</span><span class="kpi-value">' + (kpi.batal || 0) + '</span></div>' +
      '<div class="kpi-card"><span class="kpi-label">Rujukan</span><span class="kpi-value">' + ((data.summary && data.summary.rujukanCount) || 0) + '</span></div>';
    sumBox.classList.remove('hidden');

    $('report-row-count').textContent = data.rows.length + ' baris';
    const tbody = $('report-tbody');
    if (data.rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="10" class="text-muted" style="text-align:center;padding:20px;">Tidak ada data sesuai filter.</td></tr>';
      return;
    }

    tbody.innerHTML = data.rows.map((r, i) => {
      const p = r.peserta || {};
      const tensi = (r.sistolik_mmhg !== '' || r.diastolik_mmhg !== '')
        ? (r.sistolik_mmhg === '' ? '-' : r.sistolik_mmhg) + '/' + (r.diastolik_mmhg === '' ? '-' : r.diastolik_mmhg)
        : '-';
      return '<tr>' +
        '<td>' + (i + 1) + '</td>' +
        '<td>' + escapeHtml(r.tanggal_kunjungan) + '</td>' +
        '<td>' + escapeHtml(r.posyandu_nama) + '</td>' +
        '<td>' + escapeHtml(r.nomor_antrean) + '</td>' +
        '<td><strong>' + escapeHtml(p.nama || '-') + '</strong><br><span class="text-sm text-muted">' + escapeHtml(p.kategori || '') + '</span></td>' +
        '<td>' + escapeHtml(fmtVal(r.berat_badan_kg, 'kg')) + ' / ' + escapeHtml(fmtVal(r.tinggi_badan_cm, 'cm')) + '</td>' +
        '<td>' + escapeHtml(tensi) + '</td>' +
        '<td>' + escapeHtml(fmtVal(r.gula_darah, r.satuan_gula_darah)) + '</td>' +
        '<td>' + escapeHtml(r.rujukan || '-') + '</td>' +
        '<td>' + statusBadge(r.status) + '</td>' +
      '</tr>';
    }).join('');
  }

  // -------------------- ADMIN --------------------
  function showAdminWorkspace() {
    $('admin-login-card').classList.add('hidden');
    $('admin-panel').classList.remove('hidden');
    $('info-fe-ver').textContent = CFG.APP_VERSION || '3.3.0';
    $('info-api-url').textContent = API_URL || '(belum diatur)';
  }

  function handleAdminSessionExpired() {
    state.adminToken = '';
    sessionStorage.removeItem(STORAGE_KEYS.adminToken);
    $('admin-panel').classList.add('hidden');
    $('admin-login-card').classList.remove('hidden');
  }

  async function loadAdminData() {
    if (!state.adminToken) return;
    try {
      const posFilter = $('adm-k-filter-pos').value || 'ALL';
      const res = await apiCall('adminListKunjunganAll', {
        admin_token: state.adminToken,
        posyandu_id: posFilter
      });
      state.adminPosyandu = res.posyandu || [];
      state.adminKunjungan = res.kunjungan || [];
      state.posyanduList = state.adminPosyandu;
      populatePosyanduSelects();
      renderAdminPosyandu();
      renderAdminKunjungan();
      if (state.activeAdmTab === 'upgrade') {
        loadAuditLogsAndSchema();
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderAdminPosyandu() {
    const tbody = $('adm-posyandu-tbody');
    tbody.innerHTML = state.adminPosyandu.map(p => {
      const cnt = Number(p.kunjungan_count || 0);
      return '<tr>' +
        '<td><strong>' + escapeHtml(p.nama) + '</strong><br><span class="text-sm mono text-muted">' + escapeHtml(p.id) + ' · RW ' + escapeHtml(p.rw || '-') + '</span></td>' +
        '<td>' + cnt + '</td>' +
        '<td>' + (p.status_aktif === 'NONAKTIF' ? '<span class="badge badge-batal">NONAKTIF</span>' : '<span class="badge badge-selesai">AKTIF</span>') + '</td>' +
        '<td><div class="btn-row">' +
          '<button type="button" class="btn btn-sm" data-adm-edit-pos="' + escapeHtml(p.id) + '">Edit</button>' +
          '<button type="button" class="btn btn-sm btn-rose" data-adm-del-pos="' + escapeHtml(p.id) + '"' + (cnt > 0 ? ' title="Tidak bisa dihapus karena masih ada ' + cnt + ' kunjungan"' : '') + '>Hapus</button>' +
        '</div></td>' +
      '</tr>';
    }).join('');

    const opts = state.adminPosyandu.map(p => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.nama) + ' (' + escapeHtml(p.id) + ')</option>').join('');
    $('bm-from').innerHTML = opts;
    $('bm-to').innerHTML = opts;
    if (state.adminPosyandu.length > 1) {
      $('bm-to').selectedIndex = 1;
    }

    const prevF = $('adm-k-filter-pos').value || 'ALL';
    $('adm-k-filter-pos').innerHTML = '<option value="ALL">Semua Posyandu</option>' + opts;
    $('adm-k-filter-pos').value = prevF;
  }

  function renderAdminKunjungan() {
    const tbody = $('adm-kunjungan-tbody');
    if (state.adminKunjungan.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-muted" style="text-align:center;padding:16px;">Belum ada data kunjungan.</td></tr>';
      return;
    }
    tbody.innerHTML = state.adminKunjungan.map(k => {
      const p = k.peserta || {};
      const otherOptions = state.adminPosyandu
        .filter(pos => pos.id !== k.posyandu_id)
        .map(pos => '<option value="' + escapeHtml(pos.id) + '">' + escapeHtml(pos.nama) + '</option>')
        .join('');
      return '<tr>' +
        '<td class="text-sm">' + escapeHtml(k.tanggal_kunjungan) + '</td>' +
        '<td class="text-sm"><strong>' + escapeHtml(k.posyandu_nama) + '</strong>' + (k.posyandu_sebelumnya_nama ? '<br><span class="text-muted">← ' + escapeHtml(k.posyandu_sebelumnya_nama) + '</span>' : '') + '</td>' +
        '<td>' + escapeHtml(k.nomor_antrean) + '</td>' +
        '<td><strong>' + escapeHtml(p.nama || '-') + '</strong></td>' +
        '<td>' + statusBadge(k.status) + '</td>' +
        '<td>' + (otherOptions
          ? '<div class="btn-row"><select id="mv-' + escapeHtml(k.id) + '" style="min-height:32px;padding:2px 6px;border-radius:7px;border:1px solid var(--border);background:var(--bg-input);font-size:12px;">' + otherOptions + '</select>' +
            '<button type="button" class="btn btn-sm btn-amber" data-adm-move="' + escapeHtml(k.id) + '">Pindah</button></div>'
          : '<span class="text-sm text-muted">Tambah posyandu lain</span>') + '</td>' +
      '</tr>';
    }).join('');
  }

  async function loadAuditLogsAndSchema() {
    try {
      const [pingRes, logRes] = await Promise.all([
        apiCall('ping', {}),
        apiCall('adminGetAuditLog', { admin_token: state.adminToken, limit: 80 })
      ]);
      $('adm-schema-info').innerHTML =
        '<div><strong>Versi Backend:</strong> <span class="mono">' + escapeHtml(pingRes.version) + '</span></div>' +
        '<div><strong>Versi Skema DB:</strong> <span class="mono">' + escapeHtml(pingRes.schemaVersion) + '</span></div>' +
        '<div><strong>Terakhir Upgrade:</strong> <span class="mono">' + escapeHtml(pingRes.lastUpgradeAt || '-') + '</span></div>';

      const tbody = $('adm-log-tbody');
      if (!logRes.logs || logRes.logs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-muted" style="text-align:center;padding:16px;">Belum ada log aktivitas.</td></tr>';
        return;
      }
      tbody.innerHTML = logRes.logs.map(l => '<tr>' +
        '<td class="mono text-sm">' + escapeHtml(l.waktu) + '</td>' +
        '<td><span class="badge badge-neutral">' + escapeHtml(l.aksi) + '</span></td>' +
        '<td class="text-sm">' + escapeHtml(l.modul) + '</td>' +
        '<td class="text-sm">' + escapeHtml(l.detail) + '</td>' +
        '<td class="text-sm">' + escapeHtml((l.posyandu_asal || l.posyandu_tujuan) ? (l.posyandu_asal || '-') + ' → ' + (l.posyandu_tujuan || '-') : '-') + '</td>' +
        '<td class="text-sm">' + escapeHtml(l.operator || '-') + '</td>' +
      '</tr>').join('');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // -------------------- SERVICE WORKER & PWA INSTALL --------------------
  function initPWA() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('btn-install-pwa').classList.remove('hidden');
    });

    $('btn-install-pwa').addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      $('btn-install-pwa').classList.add('hidden');
    });

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        state.swRegistration = reg;
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              $('banner-sw-update').classList.remove('hidden');
            }
          });
        });
      }).catch(() => {});

      $('btn-sw-reload').addEventListener('click', () => {
        if (state.swRegistration && state.swRegistration.waiting) {
          state.swRegistration.waiting.postMessage('SKIP_WAITING');
        }
        window.location.reload();
      });
    }
  }

  // -------------------- EVENT BINDING --------------------
  function bindEvents() {
    // Header branding from config.js
    if (CFG.APP_NAME) $('app-title').textContent = CFG.APP_NAME;
    if (CFG.APP_SUBTITLE) $('app-subtitle').textContent = CFG.APP_SUBTITLE;
    if (CFG.APP_VERSION) $('version-pill').textContent = 'v' + CFG.APP_VERSION;
    $('ctx-tanggal').value = state.tanggal;

    // Theme
    $('btn-theme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme');
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });

    // Manual sync
    $('btn-refresh').addEventListener('click', () => syncNow(true));

    // Context switches
    $('ctx-posyandu').addEventListener('change', (e) => {
      state.posyanduId = e.target.value;
      localStorage.setItem(STORAGE_KEYS.posyandu, state.posyanduId);
      state.lastSig = '';
      resetNonNakesForm();
      resetNakesForm();
      syncNow(true);
    });
    $('ctx-tanggal').addEventListener('change', (e) => {
      if (!e.target.value) return;
      state.tanggal = e.target.value;
      state.lastSig = '';
      resetNonNakesForm();
      resetNakesForm();
      syncNow(true);
    });

    // Tab navigation
    document.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll('[data-goto]').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.goto));
    });
    document.querySelectorAll('.subtab').forEach(btn => {
      btn.addEventListener('click', () => switchAdmTab(btn.dataset.admtab));
    });

    // Pengawas filter
    $('pengawas-status-filter').addEventListener('change', renderPengawas);

    // Search peserta
    $('form-search-peserta').addEventListener('submit', (e) => {
      e.preventDefault();
      searchPeserta($('input-search-peserta').value.trim());
    });

    // Register peserta
    $('form-register-peserta').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('btn-submit-reg');
      btn.disabled = true;
      btn.textContent = 'Menyimpan…';
      try {
        const res = await apiCall('registerPeserta', {
          nama: $('reg-nama').value.trim(),
          jenis_kelamin: $('reg-jk').value,
          tanggal_lahir: $('reg-tgl-lahir').value,
          kategori: $('reg-kategori').value,
          nik: $('reg-nik').value.trim(),
          no_hp: $('reg-hp').value.trim(),
          nama_ibu: $('reg-ibu').value.trim(),
          alamat: $('reg-alamat').value.trim(),
          posyandu_id: state.posyanduId,
          posyandu_asal_id: state.posyanduId,
          tanggal_kunjungan: state.tanggal,
          daftarkan_kunjungan: $('reg-auto-antrean').checked
        });
        toast(
          'Peserta ' + res.peserta.nama + ' (' + res.peserta.nomor_peserta + ') tersimpan' +
          (res.kunjungan ? ' & masuk Antrean #' + res.kunjungan.nomor_antrean : '') + '.',
          'success'
        );
        $('form-register-peserta').reset();
        $('reg-auto-antrean').checked = true;
        await syncNow(true);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Simpan Peserta';
      }
    });

    // Non-Nakes IMT preview
    $('nn-bb').addEventListener('input', updateImtPreview);
    $('nn-tb').addEventListener('input', updateImtPreview);

    // Save Non-Nakes
    $('form-non-nakes').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedNNId) return;
      const btn = $('btn-save-nn');
      btn.disabled = true;
      try {
        const petugas = $('nn-petugas').value.trim();
        if (petugas) localStorage.setItem(STORAGE_KEYS.petugasNN, petugas);
        await apiCall('saveNonNakes', {
          id: state.selectedNNId,
          posyandu_id: state.posyanduId,
          berat_badan_kg: parseOptionalInput($('nn-bb').value),
          tinggi_badan_cm: parseOptionalInput($('nn-tb').value),
          lingkar_kepala_cm: parseOptionalInput($('nn-lk').value),
          lingkar_lengan_cm: parseOptionalInput($('nn-lila').value),
          lingkar_perut_cm: parseOptionalInput($('nn-lp').value),
          catatan_non_nakes: $('nn-catatan').value.trim(),
          petugas_non_nakes: petugas
        });
        toast('Data Non-Nakes tersimpan & antrean diteruskan ke Nakes.', 'success');
        resetNonNakesForm();
        await syncNow(true);
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
    $('btn-call-nn').addEventListener('click', () => { if (state.selectedNNId) callAntrean(state.selectedNNId); });
    $('btn-cancel-nn').addEventListener('click', () => { if (state.selectedNNId) cancelKunjungan(state.selectedNNId); });

    // Save Nakes
    $('form-nakes').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedNKId) return;
      const btn = $('btn-save-nk');
      btn.disabled = true;
      try {
        const petugas = $('nk-petugas').value.trim();
        if (petugas) localStorage.setItem(STORAGE_KEYS.petugasNK, petugas);
        await apiCall('saveNakes', {
          id: state.selectedNKId,
          posyandu_id: state.posyanduId,
          sistolik_mmhg: parseOptionalInput($('nk-sistolik').value),
          diastolik_mmhg: parseOptionalInput($('nk-diastolik').value),
          gula_darah: parseOptionalInput($('nk-gula').value),
          jenis_gula_darah: $('nk-jenis-gula').value,
          satuan_gula_darah: $('nk-satuan-gula').value,
          keluhan: $('nk-keluhan').value.trim(),
          tindakan: $('nk-tindakan').value.trim(),
          rujukan: $('nk-rujukan').value.trim(),
          catatan_nakes: $('nk-catatan').value.trim(),
          petugas_nakes: petugas,
          mark_complete: true
        });
        toast('Pemeriksaan Nakes tersimpan & kunjungan SELESAI.', 'success');
        resetNakesForm();
        await syncNow(true);
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
    $('btn-call-nk').addEventListener('click', () => { if (state.selectedNKId) callAntrean(state.selectedNKId); });
    $('btn-cancel-nk').addEventListener('click', () => { if (state.selectedNKId) cancelKunjungan(state.selectedNKId); });

    // Voice & Display controls
    $('btn-voice-toggle').addEventListener('click', toggleVoice);
    $('btn-voice-test').addEventListener('click', () => {
      const was = state.voiceEnabled;
      if (!was) state.voiceEnabled = true;
      enqueueSpeech('Tes suara panggilan antrean Sistem Posyandu Terpadu. Nomor antrean 1, silakan menuju Meja Pemeriksaan.');
      if (!was) {
        const btn = $('btn-voice-toggle');
        btn.textContent = '🔊 Suara Aktif';
        btn.classList.add('btn-emerald');
        btn.classList.remove('btn-primary');
      }
    });
    $('btn-fullscreen').addEventListener('click', () => {
      document.body.classList.toggle('fullscreen-active');
      if (document.body.classList.contains('fullscreen-active')) {
        if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
        $('btn-fullscreen').textContent = '✕ Keluar Penuh';
      } else {
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
        $('btn-fullscreen').textContent = '⛶ Layar Penuh';
      }
    });

    // Live clock on Display tab
    setInterval(() => {
      const clk = $('display-clock');
      if (clk) clk.textContent = new Date().toLocaleTimeString('id-ID', { hour12: false }) + ' WIB';
    }, 1000);

    // Report & Exports
    $('form-report-filter').addEventListener('submit', loadReport);
    $('btn-export-xlsx').addEventListener('click', () => {
      if (!state.reportData) return;
      const fn = 'Laporan_Posyandu_' + ($('rep-start').value || 'semua') + '_' + ($('rep-end').value || 'semua') + '.xlsx';
      window.PosyanduExport.exportToXLSX(state.reportData, fn, CFG.INSTANSI_LABEL || CFG.APP_NAME);
      toast('File Excel (.xlsx) berhasil diunduh.', 'success');
    });
    $('btn-export-csv').addEventListener('click', () => {
      if (!state.reportData) return;
      const fn = 'Laporan_Posyandu_' + ($('rep-start').value || 'semua') + '_' + ($('rep-end').value || 'semua') + '.csv';
      window.PosyanduExport.exportToCSV(state.reportData, fn);
      toast('File CSV berhasil diunduh.', 'success');
    });
    $('btn-export-pdf').addEventListener('click', () => {
      if (!state.reportData) return;
      try {
        window.PosyanduExport.printReportPDF(state.reportData, CFG.INSTANSI_LABEL || CFG.APP_NAME);
      } catch (err) {
        toast(err.message, 'warn');
      }
    });

    // Admin Login / Logout
    $('form-admin-login').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('btn-admin-login');
      btn.disabled = true;
      try {
        const res = await apiCall('adminVerifyPin', { pin: $('admin-pin-input').value.trim() });
        state.adminToken = res.token;
        sessionStorage.setItem(STORAGE_KEYS.adminToken, res.token);
        $('admin-pin-input').value = '';
        showAdminWorkspace();
        if (res.isDefaultPin) {
          toast('PIN masih default! Segera ganti di tab Keamanan PIN.', 'warn');
          switchAdmTab('pin');
        } else {
          toast('Login Admin berhasil.', 'success');
        }
        await loadAdminData();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('btn-admin-logout').addEventListener('click', async () => {
      try { await apiCall('adminLogout', { admin_token: state.adminToken }, { silent: true }); } catch (e) {}
      handleAdminSessionExpired();
      toast('Sesi Admin ditutup.');
    });

    // Admin Save Posyandu
    $('form-adm-posyandu').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiCall('adminSavePosyandu', {
          admin_token: state.adminToken,
          id: $('pos-id').value.trim(),
          nama: $('pos-nama').value.trim(),
          rw: $('pos-rw').value.trim(),
          status_aktif: $('pos-status').value,
          kelurahan: $('pos-kelurahan').value.trim(),
          kecamatan: $('pos-kecamatan').value.trim(),
          alamat: $('pos-alamat').value.trim()
        });
        toast('Data Posyandu berhasil disimpan.', 'success');
        $('form-adm-posyandu').reset();
        $('pos-id').value = '';
        await loadAdminData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('btn-reset-pos').addEventListener('click', () => {
      $('form-adm-posyandu').reset();
      $('pos-id').value = '';
    });

    // Admin Bulk Move
    $('form-bulk-move').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fromId = $('bm-from').value;
      const toId = $('bm-to').value;
      const tgl = $('bm-tanggal').value;
      if (!window.confirm('Pindahkan seluruh kunjungan dari ' + fromId + ' ke ' + toId + (tgl ? ' tanggal ' + tgl : ' (SEMUA tanggal)') + '?')) return;
      try {
        const res = await apiCall('adminBulkMoveKunjungan', {
          admin_token: state.adminToken,
          from_posyandu_id: fromId,
          to_posyandu_id: toId,
          tanggal: tgl,
          resequence: $('bm-reseq').checked
        });
        toast('Berhasil memindahkan ' + res.movedCount + ' data kunjungan.', 'success');
        await loadAdminData();
        await syncNow(true);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('btn-adm-reload-k').addEventListener('click', loadAdminData);
    $('adm-k-filter-pos').addEventListener('change', loadAdminData);

    // Admin Change PIN
    $('form-change-pin').addEventListener('submit', async (e) => {
      e.preventDefault();
      const oldPin = $('pin-old').value.trim();
      const newPin = $('pin-new').value.trim();
      const confirmPin = $('pin-confirm').value.trim();
      if (newPin !== confirmPin) {
        toast('Konfirmasi PIN baru tidak cocok.', 'error');
        return;
      }
      try {
        const res = await apiCall('adminChangePin', {
          admin_token: state.adminToken,
          old_pin: oldPin,
          new_pin: newPin
        });
        state.adminToken = res.token;
        sessionStorage.setItem(STORAGE_KEYS.adminToken, res.token);
        $('form-change-pin').reset();
        $('banner-default-pin').classList.add('hidden');
        toast(res.message, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Admin Run Upgrade
    $('btn-run-upgrade').addEventListener('click', async () => {
      if (!window.confirm('Jalankan upgradeDatabase() sekarang? Sistem akan membuat tab backup tersembunyi sebelum menambah kolom baru.')) return;
      const btn = $('btn-run-upgrade');
      btn.disabled = true;
      try {
        const res = await apiCall('adminRunUpgrade', { admin_token: state.adminToken });
        toast('Upgrade selesai ke skema v' + res.schemaVersion + '. Backup: ' + (res.backups.length) + ' tab.', 'success');
        await loadAuditLogsAndSchema();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // Close modal
    $('btn-close-riwayat').addEventListener('click', () => $('modal-riwayat').classList.add('hidden'));
    $('modal-riwayat').addEventListener('click', (e) => {
      if (e.target.id === 'modal-riwayat') $('modal-riwayat').classList.add('hidden');
    });

    // Delegated clicks for dynamic rows
    document.body.addEventListener('click', async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.enqueue) {
        btn.disabled = true;
        await enqueuePeserta(btn.dataset.enqueue);
        btn.disabled = false;
      } else if (btn.dataset.pickNn) {
        pickNonNakes(btn.dataset.pickNn);
      } else if (btn.dataset.pickNk) {
        pickNakes(btn.dataset.pickNk);
      } else if (btn.dataset.call) {
        callAntrean(btn.dataset.call);
      } else if (btn.dataset.cancel) {
        cancelKunjungan(btn.dataset.cancel);
      } else if (btn.dataset.reopen) {
        reopenKunjungan(btn.dataset.reopen);
      } else if (btn.dataset.riwayat) {
        openRiwayatModal(btn.dataset.riwayat);
      } else if (btn.dataset.admEditPos) {
        const p = state.adminPosyandu.find(x => x.id === btn.dataset.admEditPos);
        if (p) {
          $('pos-id').value = p.id;
          $('pos-nama').value = p.nama;
          $('pos-rw').value = p.rw;
          $('pos-status').value = p.status_aktif;
          $('pos-kelurahan').value = p.kelurahan || '';
          $('pos-kecamatan').value = p.kecamatan || '';
          $('pos-alamat').value = p.alamat || '';
        }
      } else if (btn.dataset.admDelPos) {
        const p = state.adminPosyandu.find(x => x.id === btn.dataset.admDelPos);
        if (!p) return;
        if (!window.confirm('Hapus Posyandu "' + p.nama + '"? Hanya diperbolehkan jika 0 kunjungan terkait.')) return;
        try {
          await apiCall('adminDeletePosyandu', { admin_token: state.adminToken, id: p.id });
          toast('Posyandu "' + p.nama + '" berhasil dihapus.', 'success');
          await loadAdminData();
          await syncNow(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      } else if (btn.dataset.admMove) {
        const kId = btn.dataset.admMove;
        const sel = $('mv-' + kId);
        if (!sel || !sel.value) return;
        try {
          const res = await apiCall('adminMoveKunjungan', {
            admin_token: state.adminToken,
            kunjungan_id: kId,
            target_posyandu_id: sel.value,
            resequence: true
          });
          toast('Kunjungan dipindah ke ' + res.to + ' (Antrean #' + res.newQueueNumber + ').', 'success');
          await loadAdminData();
          await syncNow(true);
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    // Pause/resume polling saat tab browser disembunyikan/dibuka
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && IS_API_CONFIGURED) syncNow(false);
    });
  }

  // -------------------- INIT --------------------
  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    bindEvents();
    initPWA();
    bootstrap();
    schedulePolling();
  });
})();
