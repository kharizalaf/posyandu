/* =====================================================================
 * Sistem Posyandu v3 (Simple Edition) — Frontend Application
 * Dikembangkan oleh Kharizal A — Tegal
 *
 * Prinsip v3:
 *   - Koneksi API hanya disetel programmer di config.js (API_URL).
 *   - User tidak pernah diminta mengisi URL API atau memindahkan mode.
 *   - PIN Admin dicek langsung ke konstanta ADMIN_PIN di Code.gs
 *     (tanpa override localStorage / Script Properties yang bikin bentrok).
 * ===================================================================== */
(function () {
  'use strict';

  const CFG = window.POSYANDU_CONFIG || {
    APP_NAME: 'Sistem Posyandu',
    APP_VERSION: '3.0.0',
    API_URL: '',
    REFRESH_SEC: 15,
  };

  const KEYS = {
    THEME: 'posyandu_v3_theme',
    POSYANDU: 'posyandu_v3_posyandu',
    CACHE: 'posyandu_v3_cache',
    PENDING: 'posyandu_v3_pending',
    MON_PRIVACY: 'posyandu_v3_mon_privacy',
    MON_SOUND: 'posyandu_v3_mon_sound',
    MON_INTERVAL: 'posyandu_v3_mon_interval',
    ADMIN_OK: 'posyandu_v3_admin_ok',
    ADMIN_PIN: 'posyandu_v3_admin_pin',
  };

  const state = {
    mode: 'unconfigured', // 'gas-native' | 'fetch-api' | 'unconfigured'
    apiUrl: '',
    activeTab: 'daftar',
    daftarMode: 'lama',
    nnFilter: 'MENUNGGU_NON_NAKES',
    nkFilter: 'MENUNGGU_NAKES',
    selectedPosyanduId: '',
    tanggal: getLocalToday(),
    spreadsheetTitle: '',
    dbCounts: { posyandu: 0, peserta: 0, kunjungan: 0 },
    posyandu: [],
    peserta: [],
    queue: [],
    summary: emptySummary(),
    selectedNnVisitId: '',
    selectedNkVisitId: '',
    reportItems: [],
    reportMeta: null,
    lastSync: '',
    monitorPrivacy: false,
    monitorSound: true,
    monitorIntervalSec: 15,
    monitorTimer: null,
    clockTimer: null,
    adminUnlocked: false,
    adminPin: '',
    isSyncing: false,
    isSaving: false,
  };

  function emptySummary() {
    return { total: 0, menunggu_non_nakes: 0, menunggu_nakes: 0, selesai: 0, batal: 0, rujukan: 0 };
  }

  /* ===========================
   * INITIALIZATION
   * =========================== */

  function init() {
    applyTheme(localStorage.getItem(KEYS.THEME) || 'dark');
    state.monitorPrivacy = localStorage.getItem(KEYS.MON_PRIVACY) === '1';
    state.monitorSound = localStorage.getItem(KEYS.MON_SOUND) !== '0';
    const savedInt = localStorage.getItem(KEYS.MON_INTERVAL);
    state.monitorIntervalSec = savedInt !== null ? Number(savedInt) : Number(CFG.REFRESH_SEC || 15);
    if (isNaN(state.monitorIntervalSec)) state.monitorIntervalSec = 15;

    detectMode();
    state.selectedPosyanduId = localStorage.getItem(KEYS.POSYANDU) || '';

    el('globalDate').value = state.tanggal;
    el('repStart').value = state.tanggal;
    el('repEnd').value = state.tanggal;
    el('monInterval').value = String(state.monitorIntervalSec);

    if (sessionStorage.getItem(KEYS.ADMIN_OK) === '1') {
      state.adminUnlocked = true;
      state.adminPin = sessionStorage.getItem(KEYS.ADMIN_PIN) || '';
    }

    if (state.mode !== 'unconfigured') {
      loadCache();
    }

    bindEvents();
    updateConnectionUi(state.mode === 'unconfigured' ? 'unconfigured' : 'connecting');
    updateMonitorButtons();
    updatePendingBanner();
    renderAll();

    if (state.mode !== 'unconfigured') {
      syncBootstrap(false);
    }

    startClock();
    restartMonitorTimer();
    registerServiceWorker();
  }

  function detectMode() {
    if (window.google && window.google.script && window.google.script.run) {
      state.mode = 'gas-native';
      state.apiUrl = '';
      return;
    }
    const url = String(CFG.API_URL || '').trim();
    if (isValidGasUrl(url)) {
      state.mode = 'fetch-api';
      state.apiUrl = url;
    } else {
      state.mode = 'unconfigured';
      state.apiUrl = '';
    }
  }

  function isValidGasUrl(url) {
    return /^https:\/\/script\.(google|googleusercontent)\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec/.test(String(url || '').trim());
  }

  function registerServiceWorker() {
    if (state.mode === 'gas-native') return;
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js?v=3.0.0').catch(() => {});
    }
  }

  /* ===========================
   * API ADAPTER
   * =========================== */

  async function apiCall(action, payload = {}, options = {}) {
    if (state.mode === 'unconfigured') {
      throw new Error('URL API belum diisi oleh programmer di file config.js.');
    }

    const body = Object.assign({ action }, payload);

    if (state.mode === 'gas-native') {
      return new Promise((resolve, reject) => {
        window.google.script.run
          .withSuccessHandler((res) => {
            if (!res || res.ok === false) reject(new Error((res && res.error) || 'Permintaan gagal di server.'));
            else resolve(res);
          })
          .withFailureHandler((err) => reject(new Error((err && err.message) || String(err))))
          .apiDispatch(body);
      });
    }

    const readOnly = ['ping', 'bootstrap', 'listPosyandu', 'listPeserta', 'queue', 'history', 'report'].includes(action);
    try {
      let res;
      if (readOnly && options.preferGet) {
        const qs = new URLSearchParams({ action, payload: JSON.stringify(payload) }).toString();
        res = await fetch(state.apiUrl + (state.apiUrl.includes('?') ? '&' : '?') + qs, {
          method: 'GET',
          redirect: 'follow',
        });
      } else {
        // text/plain mencegah CORS preflight OPTIONS di Google Apps Script
        res = await fetch(state.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(body),
          redirect: 'follow',
        });
      }
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error('Respon server bukan JSON. Pastikan deployment Web App diatur ke "Anyone" dan URL berakhiran /exec.');
      }
      if (!data || data.ok === false) {
        throw new Error((data && data.error) || 'Server mengembalikan kesalahan.');
      }
      return data;
    } catch (err) {
      if (readOnly && !options.preferGet) {
        return apiCall(action, payload, { preferGet: true });
      }
      throw err;
    }
  }

  /* ===========================
   * OFFLINE PENDING QUEUE
   * =========================== */

  function getPending() {
    try { return JSON.parse(localStorage.getItem(KEYS.PENDING) || '[]'); } catch { return []; }
  }
  function pushPending(action, payload, label) {
    const q = getPending();
    q.push({ id: Date.now() + '-' + Math.random().toString(36).slice(2, 6), action, payload, label, at: new Date().toISOString() });
    localStorage.setItem(KEYS.PENDING, JSON.stringify(q));
    updatePendingBanner();
  }
  function updatePendingBanner() {
    const q = getPending();
    const banner = el('pendingBanner');
    if (q.length > 0 && state.mode !== 'unconfigured') {
      el('pendingText').textContent = `${q.length} perubahan menunggu koneksi internet untuk dikirim ke Google Sheets.`;
      banner.style.display = 'flex';
    } else {
      banner.style.display = 'none';
    }
  }
  async function flushPending() {
    const q = getPending();
    if (!q.length) return;
    const btn = el('btnFlushPending');
    btn.disabled = true;
    btn.textContent = 'Mengirim...';
    const remaining = [];
    let sent = 0;
    for (const item of q) {
      try {
        await apiCall(item.action, item.payload);
        sent++;
      } catch (e) {
        remaining.push(item);
      }
    }
    localStorage.setItem(KEYS.PENDING, JSON.stringify(remaining));
    btn.disabled = false;
    btn.textContent = 'Kirim Ulang';
    updatePendingBanner();
    if (sent > 0) toast(`${sent} data berhasil dikirim ke Google Sheets.`, 'ok');
    if (remaining.length > 0) toast(`${remaining.length} data belum terkirim. Cek koneksi internet.`, 'warn');
    syncBootstrap(false);
  }

  /* ===========================
   * CACHE & SYNC
   * =========================== */

  function saveCache() {
    try {
      localStorage.setItem(KEYS.CACHE, JSON.stringify({
        apiUrl: state.apiUrl,
        spreadsheetTitle: state.spreadsheetTitle,
        dbCounts: state.dbCounts,
        posyandu: state.posyandu,
        peserta: state.peserta,
        queue: state.queue,
        summary: state.summary,
        lastSync: state.lastSync,
        tanggal: state.tanggal,
        posyanduId: state.selectedPosyanduId,
      }));
    } catch (e) {}
  }

  function loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(KEYS.CACHE) || 'null');
      if (!c || (state.mode === 'fetch-api' && c.apiUrl !== state.apiUrl)) return;
      state.spreadsheetTitle = c.spreadsheetTitle || '';
      state.dbCounts = c.dbCounts || state.dbCounts;
      state.posyandu = c.posyandu || [];
      state.peserta = c.peserta || [];
      if (c.tanggal === state.tanggal && (!state.selectedPosyanduId || c.posyanduId === state.selectedPosyanduId)) {
        state.queue = c.queue || [];
        state.summary = c.summary || emptySummary();
      }
      state.lastSync = c.lastSync || '';
    } catch (e) {}
  }

  async function syncBootstrap(showToast = false) {
    if (state.mode === 'unconfigured' || state.isSyncing) return;
    state.isSyncing = true;
    el('btnSync').classList.add('spinning');
    try {
      const res = await apiCall('bootstrap', {
        tanggal_kunjungan: state.tanggal,
        posyandu_id: state.selectedPosyanduId,
      });
      state.spreadsheetTitle = res.spreadsheetTitle || state.spreadsheetTitle;
      state.dbCounts = res.counts || state.dbCounts;
      state.posyandu = res.posyandu || [];
      state.peserta = res.peserta || [];
      state.queue = res.queue || [];
      state.summary = res.summary || computeSummary(state.queue);
      state.lastSync = getLocalTime();

      const activePos = state.posyandu.filter((p) => String(p.status_aktif || 'AKTIF').toUpperCase() !== 'NONAKTIF');
      if (activePos.length > 0 && !activePos.some((p) => p.id === state.selectedPosyanduId)) {
        state.selectedPosyanduId = activePos[0].id;
        localStorage.setItem(KEYS.POSYANDU, state.selectedPosyanduId);
        const qRes = await apiCall('queue', {
          tanggal_kunjungan: state.tanggal,
          posyandu_id: state.selectedPosyanduId,
        });
        state.queue = qRes.items || [];
        state.summary = qRes.summary || computeSummary(state.queue);
      }

      saveCache();
      updateConnectionUi('ok');
      renderAll();
      if (state.activeTab === 'rekap') loadReport(false);
      if (showToast) toast('Data berhasil dimuat.', 'ok');
    } catch (err) {
      updateConnectionUi('offline');
      if (showToast) toast('Gagal memuat data: ' + err.message, 'error');
    } finally {
      state.isSyncing = false;
      el('btnSync').classList.remove('spinning');
    }
  }

  async function syncQueueOnly() {
    if (state.mode === 'unconfigured' || state.isSyncing) return;
    try {
      const res = await apiCall('queue', {
        tanggal_kunjungan: state.tanggal,
        posyandu_id: state.selectedPosyanduId,
      });
      state.queue = res.items || [];
      state.summary = res.summary || computeSummary(state.queue);
      state.lastSync = getLocalTime();
      saveCache();
      updateConnectionUi('ok');
      renderAll();
    } catch (err) {
      updateConnectionUi('offline');
    }
  }

  function updateConnectionUi(status) {
    const dot = el('connDot');
    const text = el('connText');
    const cfgBanner = el('configBanner');
    dot.className = 'status-dot';

    if (state.mode === 'unconfigured' || status === 'unconfigured') {
      dot.classList.add('warn');
      text.textContent = 'API Belum Diisi';
      cfgBanner.style.display = 'flex';
      return;
    }

    cfgBanner.style.display = 'none';
    if (status === 'offline') {
      dot.classList.add('offline');
      text.textContent = 'Koneksi Terputus';
    } else if (status === 'connecting') {
      dot.classList.add('warn');
      text.textContent = 'Menghubungkan...';
    } else {
      dot.classList.add('live');
      text.textContent = state.mode === 'gas-native' ? 'Terhubung (Apps Script)' : 'Terhubung Google Sheets';
    }
  }

  /* ===========================
   * RENDERERS
   * =========================== */

  function renderAll() {
    renderPosyanduSelects();
    renderKpis();
    renderBadges();
    renderPesertaSearch();
    renderDaftarQueue();
    renderNonNakesQueue();
    renderNakesQueue();
    renderMonitor();
    renderAdminView();
  }

  function renderPosyanduSelects() {
    const active = state.posyandu.filter((p) => String(p.status_aktif || 'AKTIF').toUpperCase() !== 'NONAKTIF');
    const list = active.length ? active : state.posyandu;
    const gSel = el('globalPosyandu');
    gSel.innerHTML = list.length
      ? list.map((p) => `<option value="${esc(p.id)}">${esc(p.nama)}${p.rw ? ' (RW ' + esc(p.rw) + ')' : ''}</option>`).join('')
      : '<option value="">Belum ada Posyandu</option>';
    if (state.selectedPosyanduId && list.some((p) => p.id === state.selectedPosyanduId)) {
      gSel.value = state.selectedPosyanduId;
    }

    const rSel = el('repPosyandu');
    const prevR = rSel.value;
    rSel.innerHTML = '<option value="">Semua Posyandu</option>' +
      state.posyandu.map((p) => `<option value="${esc(p.id)}">${esc(p.nama)}${p.rw ? ' (RW ' + esc(p.rw) + ')' : ''}</option>`).join('');
    if (prevR) rSel.value = prevR;
  }

  function renderKpis() {
    const s = state.summary;
    el('kpiDaftarTotal').textContent = s.total;
    el('kpiDaftarNon').textContent = s.menunggu_non_nakes;
    el('kpiDaftarNakes').textContent = s.menunggu_nakes;
    el('kpiDaftarDone').textContent = s.selesai;
    el('daftarLastSync').textContent = state.lastSync ? 'Sync ' + state.lastSync : 'Belum sync';
  }

  function renderBadges() {
    const bNon = el('badgeNonNakes');
    const bNk = el('badgeNakes');
    bNon.textContent = state.summary.menunggu_non_nakes;
    bNon.style.display = state.summary.menunggu_non_nakes > 0 ? 'inline-grid' : 'none';
    bNk.textContent = state.summary.menunggu_nakes;
    bNk.style.display = state.summary.menunggu_nakes > 0 ? 'inline-grid' : 'none';
  }

  function renderPesertaSearch() {
    const q = (el('searchPesertaInput').value || '').trim().toLowerCase();
    el('pesertaCountChip').textContent = `${state.peserta.length} peserta`;
    let items = state.peserta;
    if (q) {
      items = items.filter((p) =>
        (p.nama || '').toLowerCase().includes(q) ||
        (p.nomor_peserta || '').toLowerCase().includes(q) ||
        (p.nik || '').toLowerCase().includes(q) ||
        (p.no_hp || '').toLowerCase().includes(q) ||
        (p.nama_ibu || '').toLowerCase().includes(q)
      );
    }
    const container = el('pesertaSearchList');
    if (!items.length) {
      container.innerHTML = `<div class="empty-state">${state.mode === 'unconfigured'
        ? 'Menunggu programmer mengisi <code>API_URL</code> di <code>config.js</code>.'
        : `Tidak ditemukan peserta${q ? ' untuk "' + esc(q) + '"' : ''}. Gunakan tab <strong>Peserta Baru</strong> untuk mendaftarkan.`}</div>`;
      return;
    }
    const shown = items.slice(0, 30);
    container.innerHTML = shown.map((p) => {
      const age = formatAge(p.tanggal_lahir);
      const activeToday = state.queue.find((k) => k.peserta_id === p.id && k.status !== 'BATAL' && k.status !== 'SELESAI');
      return `
        <div class="peserta-row">
          <div style="min-width:0;flex:1">
            <div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.nama)}</div>
            <div class="q-meta">
              <span>${esc(p.nomor_peserta || '-')}</span>
              <span>•</span>
              <span>${esc(p.kategori || '-')}</span>
              <span>•</span>
              <span>${esc(p.jenis_kelamin || '-')} / ${esc(age)}</span>
              ${p.nama_ibu && p.nama_ibu !== '-' ? `<span>• Ibu: ${esc(p.nama_ibu)}</span>` : ''}
            </div>
          </div>
          <div class="btn-row" style="flex-shrink:0">
            <button type="button" class="btn btn-sm btn-ghost" data-history-id="${esc(p.id)}" data-history-name="${esc(p.nama)}">Riwayat</button>
            ${activeToday
              ? `<span class="badge badge-nakes">No. ${pad2(activeToday.nomor_antrean)}</span>`
              : `<button type="button" class="btn btn-sm btn-primary" data-enqueue-id="${esc(p.id)}">+ Antrean</button>`}
          </div>
        </div>`;
    }).join('') + (items.length > 30 ? `<div class="hint" style="margin-top:8px;text-align:center">Menampilkan 30 dari ${items.length} hasil. Persempit pencarian.</div>` : '');
  }

  function renderDaftarQueue() {
    const box = el('daftarQueueList');
    if (!state.queue.length) {
      box.innerHTML = '<div class="empty-state">Belum ada antrean pada tanggal dan Posyandu ini.</div>';
      return;
    }
    box.innerHTML = state.queue.map((k) => `
      <div class="queue-item" data-jump-visit="${esc(k.id)}" data-status="${esc(k.status)}">
        <div class="q-num ${statusClass(k.status)}">${pad2(k.nomor_antrean)}</div>
        <div class="q-body">
          <div class="q-name">${esc(k.nama)}</div>
          <div class="q-meta">
            <span>${esc(k.kategori || '-')}</span>
            <span>•</span>
            <span>Daftar ${esc(k.waktu_daftar || '-')}</span>
          </div>
        </div>
        ${statusBadge(k.status)}
      </div>`).join('');
  }

  function renderNonNakesQueue() {
    const q = (el('nnSearch').value || '').trim().toLowerCase();
    const list = state.queue.filter((k) => {
      if (k.status !== state.nnFilter) return false;
      if (!q) return true;
      return (k.nama || '').toLowerCase().includes(q) || String(k.nomor_antrean).includes(q);
    });
    el('nnListTitle').textContent = state.nnFilter === 'MENUNGGU_NON_NAKES' ? 'Antrean Menunggu Pengukuran' : 'Sudah Diukur (Menunggu Nakes)';
    el('nnCountChip').textContent = list.length;

    const box = el('nnQueueList');
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">Tidak ada peserta dalam daftar ini.</div>';
      return;
    }
    box.innerHTML = list.map((k) => `
      <div class="queue-item ${state.selectedNnVisitId === k.id ? 'selected' : ''}" data-select-nn="${esc(k.id)}">
        <div class="q-num ${statusClass(k.status)}">${pad2(k.nomor_antrean)}</div>
        <div class="q-body">
          <div class="q-name">${esc(k.nama)}</div>
          <div class="q-meta">
            <span>${esc(k.kategori || '-')}</span>
            <span>•</span>
            <span>${esc(formatAge(k.tanggal_lahir))}</span>
            ${k.berat_badan_kg ? `<span>• BB ${esc(k.berat_badan_kg)} kg</span>` : ''}
          </div>
        </div>
        <span class="badge badge-neutral">Pilih</span>
      </div>`).join('');
  }

  function renderNakesQueue() {
    const q = (el('nkSearch').value || '').trim().toLowerCase();
    const list = state.queue.filter((k) => {
      if (k.status !== state.nkFilter) return false;
      if (!q) return true;
      return (k.nama || '').toLowerCase().includes(q) || String(k.nomor_antrean).includes(q);
    });
    el('nkListTitle').textContent = state.nkFilter === 'MENUNGGU_NAKES' ? 'Antrean Menunggu Pemeriksaan' : 'Layanan Selesai Hari Ini';
    el('nkCountChip').textContent = list.length;

    const box = el('nkQueueList');
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">Tidak ada peserta dalam daftar ini.</div>';
      return;
    }
    box.innerHTML = list.map((k) => `
      <div class="queue-item ${state.selectedNkVisitId === k.id ? 'selected' : ''}" data-select-nk="${esc(k.id)}">
        <div class="q-num ${statusClass(k.status)}">${pad2(k.nomor_antrean)}</div>
        <div class="q-body">
          <div class="q-name">${esc(k.nama)}</div>
          <div class="q-meta">
            <span>${esc(k.kategori || '-')}</span>
            ${k.berat_badan_kg ? `<span>• BB ${esc(k.berat_badan_kg)} kg</span>` : ''}
            ${k.tinggi_badan_cm ? `<span>• TB ${esc(k.tinggi_badan_cm)} cm</span>` : ''}
            ${k.rujukan ? `<span style="color:var(--danger);font-weight:700">• Rujuk: ${esc(k.rujukan)}</span>` : ''}
          </div>
        </div>
        <span class="badge badge-neutral">${k.status === 'SELESAI' ? 'Edit' : 'Periksa'}</span>
      </div>`).join('');
  }

  function renderMonitor() {
    const pos = state.posyandu.find((p) => p.id === state.selectedPosyanduId);
    el('monTitle').textContent = pos ? `${pos.nama}${pos.rw ? ' • RW ' + pos.rw : ''}` : 'Posyandu';
    el('monSub').textContent = `${formatDateLong(state.tanggal)} • Update terakhir: ${state.lastSync || '-'}`;

    const non = state.queue.filter((k) => k.status === 'MENUNGGU_NON_NAKES');
    const nakes = state.queue.filter((k) => k.status === 'MENUNGGU_NAKES');
    const done = state.queue.filter((k) => k.status === 'SELESAI');

    el('monTotal').textContent = state.summary.total;
    el('monNon').textContent = non.length;
    el('monNakes').textContent = nakes.length;
    el('monDone').textContent = done.length;
    el('monColNonCount').textContent = non.length;
    el('monColNakesCount').textContent = nakes.length;
    el('monColDoneCount').textContent = done.length;

    const renderCol = (arr, cls, stageLabel) => {
      if (!arr.length) return '<div class="empty-state">Kosong</div>';
      return arr.map((k) => {
        const displayName = state.monitorPrivacy ? maskName(k.nama) : k.nama;
        return `
          <div class="monitor-card ${cls}" data-speak-no="${k.nomor_antrean}" data-speak-name="${esc(k.nama)}" data-speak-stage="${esc(stageLabel)}" title="Klik untuk panggil suara">
            <div class="big-no">${pad2(k.nomor_antrean)}</div>
            <div style="min-width:0;flex:1">
              <div style="font-size:17px;font-weight:750;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(displayName)}</div>
              <div class="q-meta">${esc(k.kategori || '-')} • ${esc(k.waktu_daftar || '')}</div>
            </div>
          </div>`;
      }).join('');
    };

    el('monColNon').innerHTML = renderCol(non, 'non', 'meja pengukuran');
    el('monColNakes').innerHTML = renderCol(nakes, 'nakes', 'meja kesehatan');
    el('monColDone').innerHTML = renderCol(done.slice().reverse(), 'done', 'selesai dilayani');
  }

  function renderAdminView() {
    el('pinLockBox').style.display = state.adminUnlocked ? 'none' : 'block';
    el('adminContent').style.display = state.adminUnlocked ? 'block' : 'none';
    if (!state.adminUnlocked) return;

    const badge = el('adminStatusBadge');
    badge.className = state.mode === 'unconfigured' ? 'badge badge-nakes' : 'badge badge-done';
    badge.textContent = state.mode === 'unconfigured' ? 'API Belum Diisi' : 'Terhubung';

    el('adminStatusBody').innerHTML = `
      <div class="status-row"><span>Google Sheet</span><strong>${esc(state.spreadsheetTitle || '-')}</strong></div>
      <div class="status-row"><span>Mode Koneksi</span><strong>${state.mode === 'gas-native' ? 'Apps Script Native' : state.mode === 'fetch-api' ? 'config.js (Web App)' : 'Belum dikonfigurasi'}</strong></div>
      <div class="status-row"><span>Total Posyandu</span><strong>${state.posyandu.length}</strong></div>
      <div class="status-row"><span>Total Peserta</span><strong>${state.peserta.length}</strong></div>
      <div class="status-row"><span>Total Kunjungan (DB)</span><strong>${state.dbCounts.kunjungan ?? '-'}</strong></div>
      <div class="status-row"><span>Sync Terakhir</span><strong>${esc(state.lastSync || '-')}</strong></div>
    `;

    const listBox = el('posyanduManageList');
    if (!state.posyandu.length) {
      listBox.innerHTML = '<div class="empty-state">Belum ada lokasi Posyandu.</div>';
      return;
    }
    listBox.innerHTML = state.posyandu.map((p) => `
      <div class="peserta-row">
        <div style="min-width:0">
          <div style="font-weight:700">${esc(p.nama)} <span class="badge ${p.status_aktif === 'NONAKTIF' ? 'badge-batal' : 'badge-done'}" style="margin-left:4px">${esc(p.status_aktif || 'AKTIF')}</span></div>
          <div class="q-meta">${esc(p.id)} • RW ${esc(p.rw || '-')} • ${esc(p.alamat || '-')}</div>
        </div>
        <button type="button" class="btn btn-sm btn-secondary" data-edit-pos="${esc(p.id)}">Edit</button>
      </div>`).join('');
  }

  /* ===========================
   * REPORT
   * =========================== */

  async function loadReport(showToast = true) {
    if (state.mode === 'unconfigured') return;
    const startDate = el('repStart').value || state.tanggal;
    const endDate = el('repEnd').value || startDate;
    const posyandu_id = el('repPosyandu').value || '';
    try {
      const res = await apiCall('report', { startDate, endDate, posyandu_id });
      state.reportItems = res.items || [];
      state.reportMeta = { startDate, endDate, posyandu_id, summary: res.summary, byKategori: res.byKategori, byPosyandu: res.byPosyandu };
      renderReport();
      if (showToast) toast('Laporan berhasil dimuat.', 'ok');
    } catch (err) {
      toast('Gagal memuat laporan: ' + err.message, 'error');
    }
  }

  function renderReport() {
    const m = state.reportMeta;
    if (!m) {
      el('repTableBody').innerHTML = '<tr><td colspan="11" style="text-align:center;color:var(--text-muted);padding:20px">Klik "Tampilkan Laporan" untuk memuat data.</td></tr>';
      return;
    }
    const s = m.summary || emptySummary();
    el('repTotal').textContent = s.total;
    el('repDone').textContent = s.selesai;
    el('repNon').textContent = s.menunggu_non_nakes;
    el('repNakes').textContent = s.menunggu_nakes;
    el('repRujukan').textContent = s.rujukan;

    const posObj = state.posyandu.find((p) => p.id === m.posyandu_id);
    el('printMeta').textContent = `Periode: ${m.startDate} s/d ${m.endDate} | Lokasi: ${posObj ? posObj.nama : 'Semua Posyandu'} | Total: ${s.total} kunjungan | Dicetak: ${getLocalToday()} ${getLocalTime()}`;

    renderBars('repByKategori', m.byKategori || {}, s.total);
    renderBars('repByPosyandu', m.byPosyandu || {}, s.total);
    renderReportTable();
  }

  function renderBars(containerId, map, total) {
    const box = el(containerId);
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
    if (!entries.length) {
      box.innerHTML = '<div class="empty-state" style="padding:14px">Belum ada data.</div>';
      return;
    }
    box.innerHTML = entries.map(([label, count]) => {
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      return `
        <div class="bar-row">
          <div class="bar-label"><span>${esc(label)}</span><strong>${count} (${pct}%)</strong></div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>`;
    }).join('');
  }

  function renderReportTable() {
    const q = (el('repTableSearch').value || '').trim().toLowerCase();
    const rows = state.reportItems.filter((k) => {
      if (!q) return true;
      return (k.nama || '').toLowerCase().includes(q) ||
        (k.status || '').toLowerCase().includes(q) ||
        (k.kategori || '').toLowerCase().includes(q) ||
        (k.rujukan || '').toLowerCase().includes(q);
    });
    const tb = el('repTableBody');
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="11" style="text-align:center;color:var(--text-muted);padding:20px">Tidak ada data kunjungan pada filter ini.</td></tr>';
      return;
    }
    tb.innerHTML = rows.map((k) => `
      <tr>
        <td>${esc(k.tanggal_kunjungan)}</td>
        <td><strong>${pad2(k.nomor_antrean)}</strong></td>
        <td>${esc(k.posyandu_nama || k.posyandu_id)}</td>
        <td><strong>${esc(k.nama)}</strong><div class="hint">${esc(k.nomor_peserta || '')}</div></td>
        <td>${esc(k.kategori || '-')}</td>
        <td>${statusBadge(k.status)}</td>
        <td>${k.berat_badan_kg || '-'}/${k.tinggi_badan_cm || '-'}</td>
        <td>${k.lingkar_kepala_cm || '-'}/${k.lingkar_lengan_cm || '-'}/${k.lingkar_perut_cm || '-'}</td>
        <td>${k.sistolik_mmhg ? esc(k.sistolik_mmhg + '/' + (k.diastolik_mmhg || '-')) : '-'} / ${k.gula_darah || '-'}</td>
        <td>${k.rujukan ? `<span class="badge badge-batal">${esc(k.rujukan)}</span>` : '-'}</td>
        <td class="wrap-cell">${esc([k.keluhan, k.tindakan].filter(Boolean).join(' • ') || '-')}</td>
      </tr>`).join('');
  }

  function exportCsv() {
    if (!state.reportItems.length) return toast('Belum ada data laporan untuk diekspor.', 'warn');
    const headers = [
      'id', 'tanggal_kunjungan', 'posyandu_id', 'posyandu_nama', 'nomor_antrean', 'status',
      'nomor_peserta', 'nama', 'jenis_kelamin', 'tanggal_lahir', 'kategori', 'nik', 'no_hp', 'nama_ibu', 'alamat',
      'waktu_daftar', 'berat_badan_kg', 'tinggi_badan_cm', 'lingkar_kepala_cm', 'lingkar_lengan_cm', 'lingkar_perut_cm',
      'catatan_non_nakes', 'waktu_non_nakes', 'sistolik_mmhg', 'diastolik_mmhg', 'gula_darah',
      'keluhan', 'tindakan', 'rujukan', 'catatan_nakes', 'waktu_nakes', 'updated_at'
    ];
    const lines = [headers.join(',')];
    state.reportItems.forEach((row) => {
      lines.push(headers.map((h) => csvCell(row[h] !== undefined && row[h] !== null ? row[h] : '')).join(','));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Rekap_Posyandu_${el('repStart').value}_sd_${el('repEnd').value}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast('File CSV berhasil diunduh.', 'ok');
  }

  /* ===========================
   * FORM HELPERS
   * =========================== */

  function selectNnVisit(id) {
    const k = state.queue.find((x) => x.id === id);
    if (!k) return;
    state.selectedNnVisitId = id;
    renderNonNakesQueue();
    el('nnEmpty').style.display = 'none';
    el('formNonNakes').style.display = 'block';
    el('nnSelectedInfo').innerHTML = `<strong>No. ${pad2(k.nomor_antrean)} — ${esc(k.nama)}</strong> (${esc(k.kategori || '-')}, ${esc(k.jenis_kelamin || '-')}, ${esc(formatAge(k.tanggal_lahir))})`;
    el('nnBB').value = k.berat_badan_kg !== '' ? k.berat_badan_kg : '';
    el('nnTB').value = k.tinggi_badan_cm !== '' ? k.tinggi_badan_cm : '';
    el('nnLK').value = k.lingkar_kepala_cm !== '' ? k.lingkar_kepala_cm : '';
    el('nnLiLA').value = k.lingkar_lengan_cm !== '' ? k.lingkar_lengan_cm : '';
    el('nnLP').value = k.lingkar_perut_cm !== '' ? k.lingkar_perut_cm : '';
    el('nnCatatan').value = k.catatan_non_nakes || '';
    updateLiveBmi();
    if (window.innerWidth < 820) el('formNonNakes').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function updateLiveBmi() {
    const bb = parseFloat(el('nnBB').value);
    const tb = parseFloat(el('nnTB').value);
    const box = el('nnBmiBox');
    if (bb > 0 && tb > 0) {
      const bmi = bb / Math.pow(tb / 100, 2);
      box.innerHTML = `<span class="k">IMT</span><span class="v">${bmi.toFixed(1)} kg/m²</span>`;
    } else {
      box.innerHTML = '<span class="k">IMT</span><span class="v">—</span>';
    }
  }

  function selectNkVisit(id) {
    const k = state.queue.find((x) => x.id === id);
    if (!k) return;
    state.selectedNkVisitId = id;
    renderNakesQueue();
    el('nkEmpty').style.display = 'none';
    el('formNakes').style.display = 'block';
    el('btnNkHistory').style.display = 'inline-flex';
    el('btnNkHistory').dataset.pid = k.peserta_id;
    el('btnNkHistory').dataset.pname = k.nama;

    el('nkSelectedInfo').innerHTML = `<strong>No. ${pad2(k.nomor_antrean)} — ${esc(k.nama)}</strong> (${esc(k.kategori || '-')}, ${esc(k.jenis_kelamin || '-')}, ${esc(formatAge(k.tanggal_lahir))})`;
    const bmiVal = (Number(k.berat_badan_kg) > 0 && Number(k.tinggi_badan_cm) > 0)
      ? (Number(k.berat_badan_kg) / Math.pow(Number(k.tinggi_badan_cm) / 100, 2)).toFixed(1)
      : '—';
    el('nkNonNakesSummary').innerHTML = `
      <div class="metric-box"><div class="k">BB (kg)</div><div class="v">${esc(k.berat_badan_kg || '—')}</div></div>
      <div class="metric-box"><div class="k">TB (cm)</div><div class="v">${esc(k.tinggi_badan_cm || '—')}</div></div>
      <div class="metric-box"><div class="k">IMT</div><div class="v">${esc(bmiVal)}</div></div>
      <div class="metric-box"><div class="k">LK (cm)</div><div class="v">${esc(k.lingkar_kepala_cm || '—')}</div></div>
      <div class="metric-box"><div class="k">LiLA (cm)</div><div class="v">${esc(k.lingkar_lengan_cm || '—')}</div></div>
      <div class="metric-box"><div class="k">LP (cm)</div><div class="v">${esc(k.lingkar_perut_cm || '—')}</div></div>
    `;
    const noteBox = el('nkNonNakesNote');
    if (k.catatan_non_nakes) {
      noteBox.textContent = 'Catatan Non-Nakes: ' + k.catatan_non_nakes;
      noteBox.style.display = 'block';
    } else {
      noteBox.style.display = 'none';
    }

    el('nkSis').value = k.sistolik_mmhg !== '' ? k.sistolik_mmhg : '';
    el('nkDia').value = k.diastolik_mmhg !== '' ? k.diastolik_mmhg : '';
    el('nkGula').value = k.gula_darah !== '' ? k.gula_darah : '';
    el('nkKeluhan').value = k.keluhan || '';
    el('nkTindakan').value = k.tindakan || '';
    el('nkCatatan').value = k.catatan_nakes || '';

    const ruj = String(k.rujukan || '').trim();
    if (!ruj) { el('nkRujukanPreset').value = ''; el('nkRujukanDetail').value = ''; }
    else if (ruj.startsWith('Puskesmas')) { el('nkRujukanPreset').value = 'Puskesmas'; el('nkRujukanDetail').value = ruj.replace(/^Puskesmas\s*[-:]?\s*/i, ''); }
    else if (ruj.startsWith('Rumah Sakit')) { el('nkRujukanPreset').value = 'Rumah Sakit'; el('nkRujukanDetail').value = ruj.replace(/^Rumah Sakit\s*[-:]?\s*/i, ''); }
    else { el('nkRujukanPreset').value = 'Lainnya'; el('nkRujukanDetail').value = ruj; }

    updateVitalAlert();
    if (window.innerWidth < 820) el('formNakes').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function updateVitalAlert() {
    const sis = Number(el('nkSis').value || 0);
    const dia = Number(el('nkDia').value || 0);
    const gds = Number(el('nkGula').value || 0);
    const msgs = [];
    if (sis && dia && sis <= dia) msgs.push('Periksa angka tensi: Sistolik harus lebih besar dari Diastolik.');
    if (sis >= 140 || dia >= 90) msgs.push('Tekanan darah tinggi (≥140/90 mmHg) — evaluasi tindak lanjut/rujukan.');
    if (sis > 0 && sis < 90) msgs.push('Tekanan darah rendah (<90 mmHg) — perhatikan gejala penyerta.');
    if (gds >= 200) msgs.push('Gula darah tinggi (≥200 mg/dL) — pertimbangkan edukasi/rujukan.');
    if (gds > 0 && gds < 70) msgs.push('Gula darah rendah (<70 mg/dL) — waspadai hipoglikemia.');
    const box = el('nkVitalAlert');
    if (msgs.length) {
      box.className = 'alert-inline ' + ((sis >= 160 || gds >= 250 || (gds > 0 && gds < 70)) ? 'danger' : 'warn');
      box.textContent = msgs.join(' ');
      box.style.display = 'block';
    } else {
      box.style.display = 'none';
    }
  }

  function collectNewPesertaPayload() {
    const nik = (el('pNik').value || '').replace(/\D+/g, '');
    if (nik && nik.length !== 16) throw new Error('NIK jika diisi harus tepat 16 digit angka.');
    return {
      nama: (el('pNama').value || '').trim(),
      jenis_kelamin: el('pJK').value,
      tanggal_lahir: el('pDob').value,
      kategori: el('pKategori').value,
      nik,
      no_hp: (el('pHp').value || '').trim(),
      nama_ibu: (el('pIbu').value || '').trim(),
      alamat: (el('pAlamat').value || '').trim(),
    };
  }

  function showTicketModal(visit) {
    el('ticketPosyandu').textContent = `${visit.posyandu_nama || state.selectedPosyanduId} • ${visit.tanggal_kunjungan}`;
    el('ticketNo').textContent = pad2(visit.nomor_antrean);
    el('ticketName').textContent = visit.nama || '';
    el('ticketMeta').textContent = `${visit.nomor_peserta || ''} • ${visit.kategori || ''} • Menuju Meja Non-Nakes`;
    el('modalTicket').classList.add('open');
  }

  async function openHistoryModal(pesertaId, nama) {
    el('histModalTitle').textContent = `Riwayat Kunjungan — ${nama}`;
    el('histModalBody').innerHTML = '<div class="empty-state">Memuat riwayat...</div>';
    el('modalHistory').classList.add('open');
    try {
      const res = await apiCall('history', { peserta_id: pesertaId });
      const items = res.items || [];
      if (!items.length) {
        el('histModalBody').innerHTML = '<div class="empty-state">Belum ada riwayat kunjungan.</div>';
        return;
      }
      el('histModalBody').innerHTML = `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Tanggal</th><th>Posyandu</th><th>BB/TB</th><th>TD / GDS</th><th>Keluhan / Tindakan</th><th>Rujukan</th></tr></thead>
            <tbody>
              ${items.map((k) => `
                <tr>
                  <td>${esc(k.tanggal_kunjungan)}<div class="hint">#${pad2(k.nomor_antrean)}</div></td>
                  <td>${esc(k.posyandu_nama || k.posyandu_id)}</td>
                  <td>${k.berat_badan_kg || '-'}/${k.tinggi_badan_cm || '-'}</td>
                  <td>${k.sistolik_mmhg ? esc(k.sistolik_mmhg + '/' + (k.diastolik_mmhg || '-')) : '-'} / ${k.gula_darah || '-'}</td>
                  <td class="wrap-cell">${esc([k.keluhan, k.tindakan, k.catatan_nakes].filter(Boolean).join(' • ') || '-')}</td>
                  <td>${k.rujukan ? `<span class="badge badge-batal">${esc(k.rujukan)}</span>` : '-'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    } catch (err) {
      el('histModalBody').innerHTML = `<div class="alert-inline danger">${esc(err.message)}</div>`;
    }
  }

  /* ===========================
   * EVENTS
   * =========================== */

  function bindEvents() {
    document.querySelectorAll('.nav-btn[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    el('globalPosyandu').addEventListener('change', (e) => {
      state.selectedPosyanduId = e.target.value;
      localStorage.setItem(KEYS.POSYANDU, state.selectedPosyanduId);
      resetForms();
      syncQueueOnly();
    });
    el('globalDate').addEventListener('change', (e) => {
      state.tanggal = e.target.value || getLocalToday();
      resetForms();
      syncQueueOnly();
    });
    el('btnSync').addEventListener('click', () => syncBootstrap(true));
    el('btnTheme').addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
    });
    el('btnFlushPending').addEventListener('click', flushPending);

    // Daftar mode
    document.querySelectorAll('[data-daftar-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.daftarMode = btn.dataset.daftarMode;
        document.querySelectorAll('[data-daftar-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        el('panelPesertaLama').style.display = state.daftarMode === 'lama' ? 'block' : 'none';
        el('panelPesertaBaru').style.display = state.daftarMode === 'baru' ? 'block' : 'none';
      });
    });

    el('searchPesertaInput').addEventListener('input', renderPesertaSearch);

    el('pDob').addEventListener('change', () => {
      const dob = el('pDob').value;
      el('pAgePreview').textContent = dob ? `Usia: ${formatAge(dob)}` : 'Usia dihitung otomatis';
      if (dob) el('pKategori').value = suggestKategori(dob);
    });

    el('formPesertaBaru').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.isSaving) return;
      if (!state.selectedPosyanduId) return toast('Pilih Posyandu aktif terlebih dahulu.', 'warn');
      let peserta;
      try { peserta = collectNewPesertaPayload(); } catch (err) { return toast(err.message, 'warn'); }
      state.isSaving = true;
      const btn = el('btnSubmitBaruVisit');
      btn.disabled = true; btn.textContent = 'Menyimpan...';
      const payload = { peserta, posyandu_id: state.selectedPosyanduId, tanggal_kunjungan: state.tanggal };
      try {
        const res = await apiCall('registerNewAndVisit', payload);
        if (res.peserta) state.peserta.push(res.peserta);
        if (res.item) state.queue.push(res.item);
        state.summary = computeSummary(state.queue);
        saveCache();
        renderAll();
        el('formPesertaBaru').reset();
        el('pAgePreview').textContent = 'Usia dihitung otomatis';
        showTicketModal(res.item);
      } catch (err) {
        if (isNetworkError(err)) {
          pushPending('registerNewAndVisit', payload, 'Daftar baru: ' + peserta.nama);
          toast('Koneksi terputus. Data disimpan sementara untuk dikirim ulang.', 'warn');
        } else {
          toast('Gagal menyimpan: ' + err.message, 'error');
        }
      } finally {
        state.isSaving = false;
        btn.disabled = false; btn.textContent = 'Simpan & Ambil Antrean';
      }
    });

    el('btnSubmitBaruOnly').addEventListener('click', async () => {
      if (state.isSaving) return;
      let peserta;
      try { peserta = collectNewPesertaPayload(); } catch (err) { return toast(err.message, 'warn'); }
      if (!peserta.nama) return toast('Nama peserta wajib diisi.', 'warn');
      state.isSaving = true;
      try {
        const res = await apiCall('savePeserta', { item: peserta });
        if (res.item) state.peserta.push(res.item);
        saveCache();
        renderAll();
        el('formPesertaBaru').reset();
        toast(`Biodata ${res.item.nama} (${res.item.nomor_peserta}) tersimpan.`, 'ok');
      } catch (err) {
        toast('Gagal menyimpan: ' + err.message, 'error');
      } finally {
        state.isSaving = false;
      }
    });

    el('pesertaSearchList').addEventListener('click', async (e) => {
      const histBtn = e.target.closest('[data-history-id]');
      if (histBtn) {
        openHistoryModal(histBtn.dataset.historyId, histBtn.dataset.historyName);
        return;
      }
      const enqBtn = e.target.closest('[data-enqueue-id]');
      if (!enqBtn || state.isSaving) return;
      if (!state.selectedPosyanduId) return toast('Pilih Posyandu terlebih dahulu.', 'warn');
      const payload = { posyandu_id: state.selectedPosyanduId, peserta_id: enqBtn.dataset.enqueueId, tanggal_kunjungan: state.tanggal };
      state.isSaving = true;
      enqBtn.disabled = true; enqBtn.textContent = '...';
      try {
        const res = await apiCall('registerVisit', payload);
        state.queue.push(res.item);
        state.summary = computeSummary(state.queue);
        saveCache();
        renderAll();
        showTicketModal(res.item);
      } catch (err) {
        if (isNetworkError(err)) {
          pushPending('registerVisit', payload, 'Masuk antrean');
          toast('Koneksi terputus. Disimpan sementara untuk dikirim ulang.', 'warn');
        } else {
          toast(err.message, 'error');
        }
      } finally {
        state.isSaving = false;
        renderPesertaSearch();
      }
    });

    el('daftarQueueList').addEventListener('click', (e) => {
      const row = e.target.closest('[data-jump-visit]');
      if (!row) return;
      const vid = row.dataset.jumpVisit;
      if (row.dataset.status === 'MENUNGGU_NON_NAKES') {
        switchTab('nonnakes');
        selectNnVisit(vid);
      } else if (row.dataset.status === 'MENUNGGU_NAKES') {
        switchTab('nakes');
        selectNkVisit(vid);
      }
    });

    // Non-Nakes
    document.querySelectorAll('[data-nn-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.nnFilter = btn.dataset.nnFilter;
        document.querySelectorAll('[data-nn-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderNonNakesQueue();
      });
    });
    el('nnSearch').addEventListener('input', renderNonNakesQueue);
    el('nnQueueList').addEventListener('click', (e) => {
      const row = e.target.closest('[data-select-nn]');
      if (row) selectNnVisit(row.dataset.selectNn);
    });
    el('nnBB').addEventListener('input', updateLiveBmi);
    el('nnTB').addEventListener('input', updateLiveBmi);
    el('btnNnReset').addEventListener('click', () => {
      state.selectedNnVisitId = '';
      el('formNonNakes').style.display = 'none';
      el('nnEmpty').style.display = 'block';
      renderNonNakesQueue();
    });
    el('formNonNakes').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedNnVisitId || state.isSaving) return;
      const payload = {
        id: state.selectedNnVisitId,
        berat_badan_kg: el('nnBB').value,
        tinggi_badan_cm: el('nnTB').value,
        lingkar_kepala_cm: el('nnLK').value,
        lingkar_lengan_cm: el('nnLiLA').value,
        lingkar_perut_cm: el('nnLP').value,
        catatan_non_nakes: el('nnCatatan').value,
      };
      state.isSaving = true;
      const btn = el('btnSaveNonNakes');
      btn.disabled = true; btn.textContent = 'Menyimpan...';
      try {
        const res = await apiCall('saveNonNakes', payload);
        replaceQueueItem(res.item);
        toast(`No. ${pad2(res.item.nomor_antrean)} diteruskan ke Meja Nakes.`, 'ok');
        state.selectedNnVisitId = '';
        el('formNonNakes').style.display = 'none';
        el('nnEmpty').style.display = 'block';
      } catch (err) {
        if (isNetworkError(err)) {
          pushPending('saveNonNakes', payload, 'Non-Nakes ' + payload.id);
          toast('Koneksi terputus. Hasil pengukuran disimpan sementara.', 'warn');
        } else {
          toast('Gagal menyimpan: ' + err.message, 'error');
        }
      } finally {
        state.isSaving = false;
        btn.disabled = false; btn.textContent = 'Simpan & Teruskan ke Nakes';
      }
    });
    el('btnNnCancelVisit').addEventListener('click', async () => {
      if (!state.selectedNnVisitId || !confirm('Batalkan antrean kunjungan ini?')) return;
      try {
        const res = await apiCall('updateStatus', { id: state.selectedNnVisitId, status: 'BATAL' });
        replaceQueueItem(res.item);
        state.selectedNnVisitId = '';
        el('formNonNakes').style.display = 'none';
        el('nnEmpty').style.display = 'block';
        toast('Antrean dibatalkan.', 'warn');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Nakes
    document.querySelectorAll('[data-nk-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.nkFilter = btn.dataset.nkFilter;
        document.querySelectorAll('[data-nk-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderNakesQueue();
      });
    });
    el('nkSearch').addEventListener('input', renderNakesQueue);
    el('nkQueueList').addEventListener('click', (e) => {
      const row = e.target.closest('[data-select-nk]');
      if (row) selectNkVisit(row.dataset.selectNk);
    });
    el('nkSis').addEventListener('input', updateVitalAlert);
    el('nkDia').addEventListener('input', updateVitalAlert);
    el('nkGula').addEventListener('input', updateVitalAlert);
    el('btnNkHistory').addEventListener('click', (e) => {
      const b = e.currentTarget;
      if (b.dataset.pid) openHistoryModal(b.dataset.pid, b.dataset.pname || '');
    });
    el('formNakes').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.selectedNkVisitId || state.isSaving) return;
      const preset = el('nkRujukanPreset').value;
      const det = (el('nkRujukanDetail').value || '').trim();
      let rujukan = '';
      if (preset === 'Lainnya') rujukan = det || 'Lainnya';
      else if (preset) rujukan = det ? `${preset} - ${det}` : preset;
      const payload = {
        id: state.selectedNkVisitId,
        sistolik_mmhg: el('nkSis').value,
        diastolik_mmhg: el('nkDia').value,
        gula_darah: el('nkGula').value,
        keluhan: el('nkKeluhan').value,
        tindakan: el('nkTindakan').value,
        rujukan,
        catatan_nakes: el('nkCatatan').value,
      };
      state.isSaving = true;
      const btn = el('btnSaveNakes');
      btn.disabled = true; btn.textContent = 'Menyimpan...';
      try {
        const res = await apiCall('saveNakes', payload);
        replaceQueueItem(res.item);
        toast(`Layanan No. ${pad2(res.item.nomor_antrean)} selesai disimpan.`, 'ok');
        state.selectedNkVisitId = '';
        el('formNakes').style.display = 'none';
        el('nkEmpty').style.display = 'block';
        el('btnNkHistory').style.display = 'none';
      } catch (err) {
        if (isNetworkError(err)) {
          pushPending('saveNakes', payload, 'Nakes ' + payload.id);
          toast('Koneksi terputus. Hasil Nakes disimpan sementara.', 'warn');
        } else {
          toast('Gagal menyimpan: ' + err.message, 'error');
        }
      } finally {
        state.isSaving = false;
        btn.disabled = false; btn.textContent = 'Simpan & Selesaikan Layanan';
      }
    });
    el('btnNkBackToNon').addEventListener('click', async () => {
      if (!state.selectedNkVisitId) return;
      try {
        const res = await apiCall('updateStatus', { id: state.selectedNkVisitId, status: 'MENUNGGU_NON_NAKES' });
        replaceQueueItem(res.item);
        state.selectedNkVisitId = '';
        el('formNakes').style.display = 'none';
        el('nkEmpty').style.display = 'block';
        el('btnNkHistory').style.display = 'none';
        toast('Peserta dikembalikan ke antrean Non-Nakes.', 'ok');
      } catch (err) { toast(err.message, 'error'); }
    });

    // Monitor
    el('monInterval').addEventListener('change', (e) => {
      state.monitorIntervalSec = Number(e.target.value);
      localStorage.setItem(KEYS.MON_INTERVAL, String(state.monitorIntervalSec));
      restartMonitorTimer();
    });
    el('btnMonPrivacy').addEventListener('click', () => {
      state.monitorPrivacy = !state.monitorPrivacy;
      localStorage.setItem(KEYS.MON_PRIVACY, state.monitorPrivacy ? '1' : '0');
      updateMonitorButtons();
      renderMonitor();
    });
    el('btnMonSound').addEventListener('click', () => {
      state.monitorSound = !state.monitorSound;
      localStorage.setItem(KEYS.MON_SOUND, state.monitorSound ? '1' : '0');
      updateMonitorButtons();
    });
    el('btnMonFull').addEventListener('click', () => {
      const stage = el('monitorStage');
      if (!document.fullscreenElement) {
        if (stage.requestFullscreen) stage.requestFullscreen().catch(() => {});
        stage.classList.add('is-fullscreen');
      } else {
        if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
        stage.classList.remove('is-fullscreen');
      }
    });
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) el('monitorStage').classList.remove('is-fullscreen');
    });
    el('tab-monitor').addEventListener('click', (e) => {
      const card = e.target.closest('[data-speak-no]');
      if (!card || !state.monitorSound) return;
      speakQueue(card.dataset.speakNo, card.dataset.speakName, card.dataset.speakStage);
    });

    // Report
    document.querySelectorAll('[data-rep-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const today = getLocalToday();
        if (btn.dataset.repRange === 'today') { el('repStart').value = today; el('repEnd').value = today; }
        else if (btn.dataset.repRange === '7d') { const d = new Date(); d.setDate(d.getDate() - 6); el('repStart').value = toDateInput(d); el('repEnd').value = today; }
        else if (btn.dataset.repRange === 'month') { el('repStart').value = today.slice(0, 8) + '01'; el('repEnd').value = today; }
        loadReport(true);
      });
    });
    el('btnLoadReport').addEventListener('click', () => loadReport(true));
    el('repTableSearch').addEventListener('input', renderReportTable);
    el('btnExportCsv').addEventListener('click', exportCsv);
    el('btnPrintReport').addEventListener('click', () => window.print());

    // Admin PIN (Simple & Honest Error Handling)
    el('formPinUnlock').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = (el('pinInput').value || '').trim();
      const errBox = el('pinError');
      const btn = el('btnPinSubmit');
      errBox.style.display = 'none';

      if (state.mode === 'unconfigured') {
        errBox.textContent = 'URL API belum diisi oleh programmer di file config.js.';
        errBox.style.display = 'block';
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Memeriksa...';
      try {
        const res = await apiCall('verifyPin', { pin });
        if (typeof res.valid !== 'boolean') {
          errBox.textContent = 'Respon server tidak sesuai. Pastikan Code.gs v3 sudah di-deploy ulang.';
          errBox.style.display = 'block';
          return;
        }
        if (res.valid) {
          state.adminUnlocked = true;
          state.adminPin = pin;
          sessionStorage.setItem(KEYS.ADMIN_OK, '1');
          sessionStorage.setItem(KEYS.ADMIN_PIN, pin);
          el('pinInput').value = '';
          renderAdminView();
          toast('Akses admin terbuka.', 'ok');
        } else {
          errBox.textContent = 'PIN salah.';
          errBox.style.display = 'block';
        }
      } catch (err) {
        errBox.textContent = 'Gagal memeriksa PIN ke server: ' + err.message;
        errBox.style.display = 'block';
      } finally {
        btn.disabled = false;
        btn.textContent = 'Masuk';
      }
    });

    el('btnLockAdmin').addEventListener('click', () => {
      state.adminUnlocked = false;
      state.adminPin = '';
      sessionStorage.removeItem(KEYS.ADMIN_OK);
      sessionStorage.removeItem(KEYS.ADMIN_PIN);
      renderAdminView();
    });

    el('btnRefreshStatus').addEventListener('click', async () => {
      try {
        const res = await apiCall('ping');
        state.spreadsheetTitle = res.spreadsheetTitle || state.spreadsheetTitle;
        state.dbCounts = res.counts || state.dbCounts;
        state.lastSync = getLocalTime();
        saveCache();
        updateConnectionUi('ok');
        renderAdminView();
        toast(`Terhubung ke ${res.spreadsheetTitle} (v${res.version}).`, 'ok');
      } catch (err) {
        updateConnectionUi('offline');
        toast('Koneksi gagal: ' + err.message, 'error');
      }
    });

    el('btnInitDb').addEventListener('click', async () => {
      try {
        const res = await apiCall('initDatabase', { pin: state.adminPin });
        toast(res.message || 'Header sheet siap.', 'ok');
        syncBootstrap(false);
      } catch (err) { toast('Gagal merapikan header: ' + err.message, 'error'); }
    });

    el('formPosyandu').addEventListener('submit', async (e) => {
      e.preventDefault();
      const item = {
        id: el('posEditId').value || '',
        nama: el('posNama').value.trim(),
        rw: el('posRw').value.trim(),
        alamat: el('posAlamat').value.trim(),
        status_aktif: el('posStatus').value,
      };
      try {
        const res = await apiCall('savePosyandu', { pin: state.adminPin, item });
        state.posyandu = res.items || state.posyandu;
        el('formPosyandu').reset();
        el('posEditId').value = '';
        el('btnCancelPosEdit').style.display = 'none';
        saveCache();
        renderAll();
        toast('Data Posyandu berhasil disimpan.', 'ok');
      } catch (err) { toast(err.message, 'error'); }
    });
    el('btnCancelPosEdit').addEventListener('click', () => {
      el('formPosyandu').reset();
      el('posEditId').value = '';
      el('btnCancelPosEdit').style.display = 'none';
    });
    el('posyanduManageList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-edit-pos]');
      if (!btn) return;
      const p = state.posyandu.find((x) => x.id === btn.dataset.editPos);
      if (!p) return;
      el('posEditId').value = p.id;
      el('posNama').value = p.nama;
      el('posRw').value = p.rw || '';
      el('posAlamat').value = p.alamat || '';
      el('posStatus').value = p.status_aktif || 'AKTIF';
      el('btnCancelPosEdit').style.display = 'inline-flex';
    });

    document.querySelectorAll('.accordion-head').forEach((head) => {
      head.addEventListener('click', () => head.parentElement.classList.toggle('open'));
    });

    el('btnTicketClose').addEventListener('click', () => el('modalTicket').classList.remove('open'));
    el('btnTicketGoNn').addEventListener('click', () => { el('modalTicket').classList.remove('open'); switchTab('nonnakes'); });
    el('btnHistClose').addEventListener('click', () => el('modalHistory').classList.remove('open'));
    [el('modalTicket'), el('modalHistory')].forEach((m) => {
      m.addEventListener('click', (e) => { if (e.target === m) m.classList.remove('open'); });
    });

    window.addEventListener('online', () => {
      updatePendingBanner();
      syncBootstrap(false);
    });
  }

  function resetForms() {
    state.selectedNnVisitId = '';
    state.selectedNkVisitId = '';
    el('formNonNakes').style.display = 'none';
    el('nnEmpty').style.display = 'block';
    el('formNakes').style.display = 'none';
    el('nkEmpty').style.display = 'block';
    el('btnNkHistory').style.display = 'none';
  }

  /* ===========================
   * TIMERS & SPEECH
   * =========================== */

  function startClock() {
    if (state.clockTimer) clearInterval(state.clockTimer);
    const tick = () => { el('monClock').textContent = getLocalTime(); };
    tick();
    state.clockTimer = setInterval(tick, 1000);
  }

  function restartMonitorTimer() {
    if (state.monitorTimer) clearInterval(state.monitorTimer);
    if (state.monitorIntervalSec > 0) {
      state.monitorTimer = setInterval(() => {
        if (state.activeTab === 'monitor' || state.activeTab === 'nonnakes' || state.activeTab === 'nakes') {
          syncQueueOnly();
        }
      }, state.monitorIntervalSec * 1000);
    }
  }

  function updateMonitorButtons() {
    el('btnMonPrivacy').textContent = state.monitorPrivacy ? 'Nama Disamarkan' : 'Samarkan Nama';
    el('btnMonSound').textContent = state.monitorSound ? 'Suara: ON' : 'Suara: OFF';
  }

  function speakQueue(no, name, stage) {
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const spokenName = state.monitorPrivacy ? '' : `, atas nama ${name}`;
      const msg = new SpeechSynthesisUtterance(`Nomor antrean ${no}${spokenName}, silakan menuju ${stage}.`);
      msg.lang = 'id-ID';
      msg.rate = 0.95;
      window.speechSynthesis.speak(msg);
    } catch (e) {}
  }

  /* ===========================
   * HELPERS
   * =========================== */

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.nav-btn[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tab));
    if (tab === 'rekap' && !state.reportMeta) loadReport(false);
    if (tab === 'monitor') renderMonitor();
    if (tab === 'admin') renderAdminView();
  }

  function replaceQueueItem(item) {
    if (!item) return;
    const idx = state.queue.findIndex((x) => x.id === item.id);
    if (idx >= 0) state.queue[idx] = item;
    else state.queue.push(item);
    state.summary = computeSummary(state.queue);
    saveCache();
    renderAll();
  }

  function computeSummary(arr) {
    const s = emptySummary();
    (arr || []).forEach((it) => {
      s.total++;
      if (it.status === 'MENUNGGU_NON_NAKES') s.menunggu_non_nakes++;
      else if (it.status === 'MENUNGGU_NAKES') s.menunggu_nakes++;
      else if (it.status === 'SELESAI') s.selesai++;
      else if (it.status === 'BATAL') s.batal++;
      const r = String(it.rujukan || '').trim().toLowerCase();
      if (r && r !== 'tidak' && r !== '-') s.rujukan++;
    });
    return s;
  }

  function isNetworkError(err) {
    return state.mode === 'fetch-api' && /fetch|network|failed|load failed|offline/i.test(String(err && err.message || ''));
  }

  function applyTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    localStorage.setItem(KEYS.THEME, t);
    const icon = el('themeIcon');
    if (icon) {
      icon.innerHTML = t === 'light'
        ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'
        : '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>';
    }
  }

  function el(id) { return document.getElementById(id); }

  function esc(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function csvCell(val) {
    let s = String(val === undefined || val === null ? '' : val);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function pad2(n) { return String(n || 0).padStart(2, '0'); }

  function statusClass(s) {
    if (s === 'MENUNGGU_NON_NAKES') return 'non';
    if (s === 'MENUNGGU_NAKES') return 'nakes';
    if (s === 'SELESAI') return 'done';
    return '';
  }

  function statusBadge(s) {
    if (s === 'MENUNGGU_NON_NAKES') return '<span class="badge badge-non">Non-Nakes</span>';
    if (s === 'MENUNGGU_NAKES') return '<span class="badge badge-nakes">Nakes</span>';
    if (s === 'SELESAI') return '<span class="badge badge-done">Selesai</span>';
    if (s === 'BATAL') return '<span class="badge badge-batal">Batal</span>';
    return `<span class="badge badge-neutral">${esc(s)}</span>`;
  }

  function maskName(name) {
    return String(name || '').split(/\s+/).map((w) => {
      if (!w) return '';
      if (w.length <= 2) return w[0] + '*';
      return w.slice(0, 2) + '*'.repeat(Math.min(4, w.length - 2));
    }).join(' ');
  }

  function getLocalToday() { return toDateInput(new Date()); }
  function toDateInput(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function getLocalTime() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  }
  function formatDateLong(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || '-';
    const [y, m, d] = ymd.split('-').map(Number);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return `${d} ${months[(m - 1) % 12]} ${y}`;
  }
  function formatAge(dobStr) {
    if (!dobStr || !/^\d{4}-\d{2}-\d{2}$/.test(dobStr)) return '-';
    const [y, m, d] = dobStr.split('-').map(Number);
    const now = new Date();
    let years = now.getFullYear() - y;
    let months = now.getMonth() - (m - 1);
    if (now.getDate() < d) months--;
    if (months < 0) { years--; months += 12; }
    if (years < 0) return '-';
    return years < 5 ? `${years} th ${months} bln` : `${years} th`;
  }
  function suggestKategori(dobStr) {
    if (!dobStr || !/^\d{4}-\d{2}-\d{2}$/.test(dobStr)) return 'Dewasa';
    const [y, m, d] = dobStr.split('-').map(Number);
    const now = new Date();
    let age = now.getFullYear() - y;
    if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
    if (age < 5) return 'Balita';
    if (age < 12) return 'Anak';
    if (age < 18) return 'Remaja';
    if (age >= 60) return 'Lansia';
    return 'Dewasa';
  }
  function toast(msg, type = 'ok') {
    const wrap = el('toastWrap');
    const div = document.createElement('div');
    div.className = 'toast' + (type === 'error' ? ' error' : type === 'warn' ? ' warn' : '');
    div.textContent = msg;
    wrap.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.25s';
      setTimeout(() => div.remove(), 260);
    }, 3400);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
