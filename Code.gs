/**
 * ============================================================================
 * SISTEM POSYANDU v3.1 — Backend Google Apps Script (Real-Time 5 Perangkat)
 * ============================================================================
 * Kompatibel penuh dengan struktur Google Sheets "Database Posyandu v3":
 *   - posyandu
 *   - peserta
 *   - kunjungan
 *
 * Fitur Utama v3.1:
 *   1. Real-time sync super ringan (CacheService version token + scope per
 *      Posyandu & Tanggal) — ping ~100-300 ms tanpa membaca Sheet jika tidak
 *      ada perubahan!
 *   2. LockService anti-konflik saat 5 HP aktif menulis bersamaan.
 *   3. Nilai pengukuran 0 (nol) diterima, disimpan, dan dikembalikan utuh
 *      sebagai angka 0 (bukan dianggap kosong).
 *   4. Feed event real-time (NEW_QUEUE, TO_NAKES, DONE, BATAL, KEMBALI_NN)
 *      untuk notifikasi HP petugas, layar Monitor suara Bahasa Indonesia, dan
 *      layar Pengawas.
 *
 * Catatan Deploy:
 *   - Pastikan Execute as: Me
 *   - Who has access: Anyone
 *   - Setelah edit kode ini, buat "New deployment" atau "Manage deployments"
 *     -> Edit -> Version: New version -> Deploy.
 */

var CONFIG = {
  ADMIN_PIN: '1234', // Ubah PIN admin sesuai kebutuhan
  TIMEZONE: 'Asia/Jakarta',
  SYNC_CACHE_KEY: 'POSYANDU_V31_SYNC_STATE',
  SYNC_PROP_KEY: 'POSYANDU_V31_SYNC_STATE',
  CACHE_TTL_SEC: 21600, // 6 jam
  MAX_EVENTS_PER_SCOPE: 25,
  MAX_SCOPES_KEEP: 12,
  SHEETS: {
    POSYANDU: 'posyandu',
    PESERTA: 'peserta',
    KUNJUNGAN: 'kunjungan'
  },
  HEADERS: {
    posyandu: ['id', 'nama', 'rw', 'alamat', 'status_aktif', 'created_at'],
    peserta: ['id', 'nomor_peserta', 'nama', 'jenis_kelamin', 'tanggal_lahir', 'nik', 'no_hp', 'alamat', 'nama_ibu', 'kategori', 'created_at'],
    kunjungan: [
      'id', 'tanggal_kunjungan', 'posyandu_id', 'peserta_id', 'nomor_antrean', 'status', 'waktu_daftar',
      'berat_badan_kg', 'tinggi_badan_cm', 'lingkar_kepala_cm', 'lingkar_lengan_cm', 'lingkar_perut_cm',
      'catatan_non_nakes', 'waktu_non_nakes',
      'sistolik_mmhg', 'diastolik_mmhg', 'gula_darah', 'keluhan', 'tindakan', 'rujukan', 'catatan_nakes', 'waktu_nakes',
      'updated_at'
    ]
  },
  NUMERIC_KUNJUNGAN_FIELDS: [
    'nomor_antrean',
    'berat_badan_kg', 'tinggi_badan_cm', 'lingkar_kepala_cm', 'lingkar_lengan_cm', 'lingkar_perut_cm',
    'sistolik_mmhg', 'diastolik_mmhg', 'gula_darah'
  ]
};

// ============================================================================
// ENTRY POINTS
// ============================================================================

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  return handleRequest_(params);
}

function doPost(e) {
  var payload = {};
  try {
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    }
  } catch (err) {
    return jsonOut_({ ok: false, error: 'Format JSON tidak valid: ' + err.message });
  }
  return handleRequest_(payload);
}

function handleRequest_(req) {
  var action = String(req.action || 'ping').trim();
  try {
    switch (action) {
      case 'ping':
        return jsonOut_(actionPing_(req));

      case 'bootstrap':
        return jsonOut_(actionBootstrap_(req));

      case 'getQueue':
        return jsonOut_(actionGetQueue_(req));

      case 'getPeserta':
      case 'searchPeserta':
        return jsonOut_(actionGetPeserta_(req));

      case 'getPosyandu':
        return jsonOut_(actionGetPosyandu_());

      case 'createPeserta':
        return jsonOut_(withLock_(function () { return actionCreatePeserta_(req); }));

      case 'createKunjungan':
        return jsonOut_(withLock_(function () { return actionCreateKunjungan_(req); }));

      case 'saveNonNakes':
        return jsonOut_(withLock_(function () { return actionSaveNonNakes_(req); }));

      case 'saveNakes':
        return jsonOut_(withLock_(function () { return actionSaveNakes_(req); }));

      case 'updateStatus':
        return jsonOut_(withLock_(function () { return actionUpdateStatus_(req); }));

      case 'getHistory':
        return jsonOut_(actionGetHistory_(req));

      case 'getReport':
        return jsonOut_(actionGetReport_(req));

      case 'verifyPin':
        return jsonOut_(actionVerifyPin_(req));

      case 'adminStatus':
      case 'getStatus':
        requirePin_(req);
        return jsonOut_(actionAdminStatus_(req));

      case 'initDb':
        requirePin_(req);
        return jsonOut_(withLock_(function () { return actionInitDb_(); }));

      case 'savePosyandu':
        requirePin_(req);
        return jsonOut_(withLock_(function () { return actionSavePosyandu_(req); }));

      case 'deletePosyandu':
        requirePin_(req);
        return jsonOut_(withLock_(function () { return actionDeletePosyandu_(req); }));

      default:
        return jsonOut_({ ok: false, error: 'Action tidak dikenal: ' + action });
    }
  } catch (err) {
    return jsonOut_({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(12000);
  try {
    return fn();
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function getAdminPin_() {
  var prop = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN');
  return String(prop || CONFIG.ADMIN_PIN).trim();
}

function requirePin_(req) {
  var given = String(req.pin || '').trim();
  if (!given || given !== getAdminPin_()) {
    throw new Error('PIN admin tidak sesuai.');
  }
}

// ============================================================================
// SYNC ENGINE (CACHE-FIRST, ZERO SHEET READ FOR PING)
// ============================================================================

function scopeKey_(posyanduId, tanggal) {
  return String(posyanduId || 'ALL').trim() + '|' + String(tanggal || todayStr_()).trim();
}

function getSyncState_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get(CONFIG.SYNC_CACHE_KEY);
  if (!raw) {
    raw = PropertiesService.getScriptProperties().getProperty(CONFIG.SYNC_PROP_KEY);
    if (raw) {
      try { cache.put(CONFIG.SYNC_CACHE_KEY, raw, CONFIG.CACHE_TTL_SEC); } catch (_) {}
    }
  }
  if (!raw) {
    return { global_v: 1, master_v: 1, scopes: {} };
  }
  try {
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') throw new Error('bad');
    if (!parsed.scopes || typeof parsed.scopes !== 'object') parsed.scopes = {};
    if (!parsed.global_v) parsed.global_v = 1;
    if (!parsed.master_v) parsed.master_v = 1;
    return parsed;
  } catch (_) {
    return { global_v: 1, master_v: 1, scopes: {} };
  }
}

function saveSyncState_(state) {
  // Trim old scopes so CacheService/PropertiesService stays small (< 10KB)
  var keys = Object.keys(state.scopes || {});
  if (keys.length > CONFIG.MAX_SCOPES_KEEP) {
    keys.sort(function (a, b) {
      return (state.scopes[b].v || 0) - (state.scopes[a].v || 0);
    });
    var nextScopes = {};
    for (var i = 0; i < CONFIG.MAX_SCOPES_KEEP; i++) {
      nextScopes[keys[i]] = state.scopes[keys[i]];
    }
    state.scopes = nextScopes;
  }
  var json = JSON.stringify(state);
  try { CacheService.getScriptCache().put(CONFIG.SYNC_CACHE_KEY, json, CONFIG.CACHE_TTL_SEC); } catch (_) {}
  try { PropertiesService.getScriptProperties().setProperty(CONFIG.SYNC_PROP_KEY, json); } catch (_) {}
}

function bumpSync_(posyanduId, tanggal, eventObj, bumpMaster) {
  var state = getSyncState_();
  var nextV = Math.max(Date.now(), (state.global_v || 0) + 1);
  state.global_v = nextV;
  if (bumpMaster) {
    state.master_v = nextV;
  }
  if (posyanduId && tanggal) {
    var key = scopeKey_(posyanduId, tanggal);
    if (!state.scopes[key]) {
      state.scopes[key] = { v: 0, updated_at: '', events: [] };
    }
    state.scopes[key].v = nextV;
    state.scopes[key].updated_at = nowDateTimeStr_();
    if (eventObj) {
      var ev = {
        id: 'EV-' + nextV + '-' + randCode_(3),
        v: nextV,
        ts: nowTimeStr_(),
        type: String(eventObj.type || 'UPDATE'),
        kunjungan_id: String(eventObj.kunjungan_id || ''),
        nomor_antrean: eventObj.nomor_antrean !== undefined && eventObj.nomor_antrean !== '' ? Number(eventObj.nomor_antrean) : '',
        nama: String(eventObj.nama || ''),
        status: String(eventObj.status || ''),
        posyandu_id: String(posyanduId),
        tanggal: String(tanggal),
        message: String(eventObj.message || ''),
        role: String(eventObj.role || '')
      };
      var evs = state.scopes[key].events || [];
      evs.push(ev);
      if (evs.length > CONFIG.MAX_EVENTS_PER_SCOPE) {
        evs = evs.slice(evs.length - CONFIG.MAX_EVENTS_PER_SCOPE);
      }
      state.scopes[key].events = evs;
    }
  }
  saveSyncState_(state);
  return { v: nextV, master_v: state.master_v };
}

function actionPing_(req) {
  var posId = String(req.posyandu_id || '').trim();
  var tanggal = normalizeDate_(req.tanggal) || todayStr_();
  var clientV = Number(req.v || 0) || 0;
  var clientMasterV = Number(req.master_v || 0) || 0;

  var state = getSyncState_();
  var key = scopeKey_(posId, tanggal);
  var scope = state.scopes[key] || { v: state.global_v || 1, updated_at: '', events: [] };
  var serverV = Number(scope.v || 0);
  var serverMasterV = Number(state.master_v || 0);

  // If scope has never been bumped directly, still keep consistent deterministic v
  if (!state.scopes[key]) {
    serverV = 0;
  }

  var newEvents = [];
  if (scope.events && scope.events.length) {
    newEvents = scope.events.filter(function (ev) { return Number(ev.v || 0) > clientV; });
  }

  return {
    ok: true,
    scope: key,
    v: serverV,
    master_v: serverMasterV,
    global_v: state.global_v || 0,
    changed: clientV !== serverV,
    master_changed: clientMasterV !== serverMasterV,
    updated_at: scope.updated_at || '',
    events: newEvents,
    server_time: nowTimeStr_(),
    server_datetime: nowDateTimeStr_()
  };
}

// ============================================================================
// ACTIONS
// ============================================================================

function actionBootstrap_(req) {
  ensureAllSheetsExist_();
  var tanggal = normalizeDate_(req.tanggal) || todayStr_();
  var posyanduList = readObjects_(CONFIG.SHEETS.POSYANDU);
  var activePos = posyanduList.filter(function (p) { return String(p.status_aktif || 'AKTIF').toUpperCase() === 'AKTIF'; });
  var posId = String(req.posyandu_id || (activePos[0] && activePos[0].id) || (posyanduList[0] && posyanduList[0].id) || '').trim();
  var pesertaList = readObjects_(CONFIG.SHEETS.PESERTA);
  var pesertaMap = indexById_(pesertaList);
  var posMap = indexById_(posyanduList);

  var allKunjungan = readObjects_(CONFIG.SHEETS.KUNJUNGAN);
  var queue = allKunjungan
    .filter(function (k) {
      return normalizeDate_(k.tanggal_kunjungan) === tanggal && (!posId || String(k.posyandu_id) === posId);
    })
    .map(function (k) { return enrichKunjungan_(k, pesertaMap, posMap); })
    .sort(sortByAntrean_);

  var state = getSyncState_();
  var key = scopeKey_(posId, tanggal);
  var scope = state.scopes[key] || { v: 0, updated_at: '', events: [] };

  return {
    ok: true,
    posyandu: posyanduList,
    active_posyandu_id: posId,
    tanggal: tanggal,
    peserta: pesertaList,
    queue: queue,
    sync: {
      scope: key,
      v: Number(scope.v || 0),
      master_v: Number(state.master_v || 0),
      global_v: Number(state.global_v || 0),
      updated_at: scope.updated_at || '',
      events: scope.events || []
    },
    server_time: nowTimeStr_(),
    server_datetime: nowDateTimeStr_()
  };
}

function actionGetPosyandu_() {
  ensureAllSheetsExist_();
  var state = getSyncState_();
  return { ok: true, posyandu: readObjects_(CONFIG.SHEETS.POSYANDU), master_v: Number(state.master_v || 0) };
}

function actionGetPeserta_(req) {
  ensureAllSheetsExist_();
  var list = readObjects_(CONFIG.SHEETS.PESERTA);
  var q = String(req.q || '').trim().toLowerCase();
  if (q) {
    list = list.filter(function (p) {
      return [p.nama, p.nik, p.nomor_peserta, p.no_hp, p.nama_ibu, p.alamat]
        .some(function (val) { return String(val || '').toLowerCase().indexOf(q) !== -1; });
    });
  }
  var state = getSyncState_();
  return { ok: true, peserta: list, master_v: Number(state.master_v || 0) };
}

function actionGetQueue_(req) {
  ensureAllSheetsExist_();
  var posId = String(req.posyandu_id || '').trim();
  var tanggal = normalizeDate_(req.tanggal) || todayStr_();

  var posyanduList = readObjects_(CONFIG.SHEETS.POSYANDU);
  var pesertaList = readObjects_(CONFIG.SHEETS.PESERTA);
  var pesertaMap = indexById_(pesertaList);
  var posMap = indexById_(posyanduList);

  var allKunjungan = readObjects_(CONFIG.SHEETS.KUNJUNGAN);
  var queue = allKunjungan
    .filter(function (k) {
      return normalizeDate_(k.tanggal_kunjungan) === tanggal && (!posId || String(k.posyandu_id) === posId);
    })
    .map(function (k) { return enrichKunjungan_(k, pesertaMap, posMap); })
    .sort(sortByAntrean_);

  var state = getSyncState_();
  var key = scopeKey_(posId, tanggal);
  var scope = state.scopes[key] || { v: 0, updated_at: '', events: [] };

  return {
    ok: true,
    posyandu_id: posId,
    tanggal: tanggal,
    queue: queue,
    sync: {
      scope: key,
      v: Number(scope.v || 0),
      master_v: Number(state.master_v || 0),
      updated_at: scope.updated_at || '',
      events: scope.events || []
    },
    server_time: nowTimeStr_(),
    server_datetime: nowDateTimeStr_()
  };
}

function actionCreatePeserta_(req) {
  ensureAllSheetsExist_();
  var nama = String(req.nama || '').trim();
  if (!nama) throw new Error('Nama lengkap wajib diisi.');
  var jk = String(req.jenis_kelamin || 'P').trim().toUpperCase();
  if (jk !== 'L' && jk !== 'P') jk = 'P';
  var dob = normalizeDate_(req.tanggal_lahir);
  if (!dob) throw new Error('Tanggal lahir wajib diisi.');
  var kategori = String(req.kategori || 'Balita').trim();
  var nik = cleanDigits_(req.nik);
  var noHp = cleanDigits_(req.no_hp);
  var alamat = String(req.alamat || '').trim();
  var namaIbu = String(req.nama_ibu || '').trim();

  var sheet = getSheet_(CONFIG.SHEETS.PESERTA);
  var existing = readObjects_(CONFIG.SHEETS.PESERTA);

  // Next nomor peserta PST-XXXX
  var maxNo = 0;
  existing.forEach(function (p) {
    var m = String(p.nomor_peserta || '').match(/(\d+)$/);
    if (m) {
      var n = parseInt(m[1], 10);
      if (n > maxNo) maxNo = n;
    }
  });
  var nextNoStr = 'PST-' + ('0000' + (maxNo + 1)).slice(-4);
  var id = 'P-' + String(Date.now()).slice(-5) + randCode_(4);
  var createdAt = todayStr_();

  var rowObj = {
    id: id,
    nomor_peserta: nextNoStr,
    nama: nama,
    jenis_kelamin: jk,
    tanggal_lahir: dob,
    nik: nik ? ("'" + nik) : '',
    no_hp: noHp ? ("'" + noHp) : '',
    alamat: alamat,
    nama_ibu: namaIbu,
    kategori: kategori,
    created_at: createdAt
  };
  appendObject_(sheet, CONFIG.HEADERS.peserta, rowObj);

  var pesertaOut = {
    id: id,
    nomor_peserta: nextNoStr,
    nama: nama,
    jenis_kelamin: jk,
    tanggal_lahir: dob,
    nik: nik,
    no_hp: noHp,
    alamat: alamat,
    nama_ibu: namaIbu,
    kategori: kategori,
    created_at: createdAt
  };

  var kunjunganOut = null;
  var syncInfo = null;
  if (req.create_visit && req.posyandu_id) {
    var visitRes = createKunjunganInternal_(req.posyandu_id, req.tanggal || todayStr_(), pesertaOut, req.role || 'Pendaftar', true);
    kunjunganOut = visitRes.kunjungan;
    syncInfo = visitRes.sync;
  } else {
    syncInfo = bumpSync_(req.posyandu_id || '', normalizeDate_(req.tanggal) || todayStr_(), null, true);
  }

  return {
    ok: true,
    peserta: pesertaOut,
    kunjungan: kunjunganOut,
    sync: syncInfo
  };
}

function actionCreateKunjungan_(req) {
  ensureAllSheetsExist_();
  var posId = String(req.posyandu_id || '').trim();
  var pesertaId = String(req.peserta_id || '').trim();
  var tanggal = normalizeDate_(req.tanggal) || todayStr_();
  if (!posId) throw new Error('Posyandu wajib dipilih.');
  if (!pesertaId) throw new Error('Peserta wajib dipilih.');

  var pesertaList = readObjects_(CONFIG.SHEETS.PESERTA);
  var pesertaMap = indexById_(pesertaList);
  var peserta = pesertaMap[pesertaId];
  if (!peserta) throw new Error('Data peserta tidak ditemukan.');

  var res = createKunjunganInternal_(posId, tanggal, peserta, req.role || 'Pendaftar', false, Boolean(req.force));
  return {
    ok: true,
    kunjungan: res.kunjungan,
    sync: res.sync,
    duplicate_warning: res.duplicate_warning || ''
  };
}

function createKunjunganInternal_(posId, tanggalRaw, peserta, role, bumpMaster, force) {
  var tanggal = normalizeDate_(tanggalRaw) || todayStr_();
  var sheet = getSheet_(CONFIG.SHEETS.KUNJUNGAN);
  var all = readObjects_(CONFIG.SHEETS.KUNJUNGAN);

  var maxAntrean = 0;
  var activeDup = null;
  all.forEach(function (k) {
    if (String(k.posyandu_id) === String(posId) && normalizeDate_(k.tanggal_kunjungan) === tanggal) {
      var no = Number(k.nomor_antrean || 0);
      if (no > maxAntrean) maxAntrean = no;
      if (!force && String(k.peserta_id) === String(peserta.id) &&
          (k.status === 'MENUNGGU_NON_NAKES' || k.status === 'MENUNGGU_NAKES')) {
        activeDup = k;
      }
    }
  });

  if (activeDup) {
    throw new Error('Peserta ' + peserta.nama + ' sudah aktif di antrean #' + activeDup.nomor_antrean + ' (' + activeDup.status.replace(/_/g, ' ') + ').');
  }

  var nextAntrean = maxAntrean + 1;
  var kId = 'K-' + String(Date.now()).slice(-5) + randCode_(4);
  var waktuDaftar = nowTimeStr_();
  var updatedAt = nowDateTimeStr_();

  var rowObj = {
    id: kId,
    tanggal_kunjungan: tanggal,
    posyandu_id: String(posId),
    peserta_id: String(peserta.id),
    nomor_antrean: nextAntrean,
    status: 'MENUNGGU_NON_NAKES',
    waktu_daftar: waktuDaftar,
    berat_badan_kg: '',
    tinggi_badan_cm: '',
    lingkar_kepala_cm: '',
    lingkar_lengan_cm: '',
    lingkar_perut_cm: '',
    catatan_non_nakes: '',
    waktu_non_nakes: '',
    sistolik_mmhg: '',
    diastolik_mmhg: '',
    gula_darah: '',
    keluhan: '',
    tindakan: '',
    rujukan: '',
    catatan_nakes: '',
    waktu_nakes: '',
    updated_at: updatedAt
  };
  appendObject_(sheet, CONFIG.HEADERS.kunjungan, rowObj);

  var posMap = indexById_(readObjects_(CONFIG.SHEETS.POSYANDU));
  var enriched = enrichKunjungan_(rowObj, indexById_([peserta]), posMap);

  var syncInfo = bumpSync_(posId, tanggal, {
    type: 'NEW_QUEUE',
    kunjungan_id: kId,
    nomor_antrean: nextAntrean,
    nama: peserta.nama,
    status: 'MENUNGGU_NON_NAKES',
    role: role || 'Pendaftar',
    message: 'Antrean #' + pad2_(nextAntrean) + ' (' + peserta.nama + ') masuk ke Non-Nakes'
  }, Boolean(bumpMaster));

  return { kunjungan: enriched, sync: syncInfo };
}

function actionSaveNonNakes_(req) {
  ensureAllSheetsExist_();
  var kId = String(req.kunjungan_id || '').trim();
  if (!kId) throw new Error('ID kunjungan wajib diisi.');

  var bb = parseOptionalNum_(req.berat_badan_kg);
  var tb = parseOptionalNum_(req.tinggi_badan_cm);
  var lk = parseOptionalNum_(req.lingkar_kepala_cm);
  var lila = parseOptionalNum_(req.lingkar_lengan_cm);
  var lp = parseOptionalNum_(req.lingkar_perut_cm);

  // Angka 0 DIPERBOLEHKAN! Hanya tolak bila kosong atau negatif.
  if (bb === '') throw new Error('Berat Badan wajib diisi (boleh diisi 0 jika tidak diukur).');
  if (tb === '') throw new Error('Tinggi/Panjang Badan wajib diisi (boleh diisi 0 jika tidak diukur).');
  if (bb < 0 || tb < 0 || (lk !== '' && lk < 0) || (lila !== '' && lila < 0) || (lp !== '' && lp < 0)) {
    throw new Error('Nilai pengukuran tidak boleh bernilai negatif.');
  }

  var found = findRowById_(CONFIG.SHEETS.KUNJUNGAN, kId);
  if (!found) throw new Error('Data kunjungan tidak ditemukan.');

  var prevStatus = String(found.obj.status || '');
  var nextStatus = (prevStatus === 'SELESAI') ? 'SELESAI' : 'MENUNGGU_NAKES';
  var waktuNN = found.obj.waktu_non_nakes ? String(found.obj.waktu_non_nakes) : nowTimeStr_();
  if (prevStatus === 'MENUNGGU_NON_NAKES' || !waktuNN) waktuNN = nowTimeStr_();
  var updatedAt = nowDateTimeStr_();

  var updates = {
    berat_badan_kg: bb,
    tinggi_badan_cm: tb,
    lingkar_kepala_cm: lk,
    lingkar_lengan_cm: lila,
    lingkar_perut_cm: lp,
    catatan_non_nakes: String(req.catatan_non_nakes || '').trim(),
    waktu_non_nakes: waktuNN,
    status: nextStatus,
    updated_at: updatedAt
  };
  updateRowFields_(found.sheet, found.headers, found.rowIndex, updates);

  var merged = mergeObj_(found.obj, updates);
  var pesertaMap = indexById_(readObjects_(CONFIG.SHEETS.PESERTA));
  var posMap = indexById_(readObjects_(CONFIG.SHEETS.POSYANDU));
  var enriched = enrichKunjungan_(merged, pesertaMap, posMap);

  var evType = prevStatus === 'MENUNGGU_NON_NAKES' ? 'TO_NAKES' : 'UPDATE_NON_NAKES';
  var msg = prevStatus === 'MENUNGGU_NON_NAKES'
    ? ('Antrean #' + pad2_(enriched.nomor_antrean) + ' (' + enriched.nama + ') selesai diukur → menuju Nakes')
    : ('Pengukuran antrean #' + pad2_(enriched.nomor_antrean) + ' (' + enriched.nama + ') diperbarui');

  var syncInfo = bumpSync_(enriched.posyandu_id, normalizeDate_(enriched.tanggal_kunjungan), {
    type: evType,
    kunjungan_id: kId,
    nomor_antrean: enriched.nomor_antrean,
    nama: enriched.nama,
    status: nextStatus,
    role: req.role || 'Non-Nakes',
    message: msg
  }, false);

  return { ok: true, kunjungan: enriched, sync: syncInfo };
}

function actionSaveNakes_(req) {
  ensureAllSheetsExist_();
  var kId = String(req.kunjungan_id || '').trim();
  if (!kId) throw new Error('ID kunjungan wajib diisi.');

  var sis = parseOptionalNum_(req.sistolik_mmhg);
  var dia = parseOptionalNum_(req.diastolik_mmhg);
  var gula = parseOptionalNum_(req.gula_darah);

  // Angka 0 DIPERBOLEHKAN!
  if ((sis !== '' && sis < 0) || (dia !== '' && dia < 0) || (gula !== '' && gula < 0)) {
    throw new Error('Nilai tanda vital tidak boleh bernilai negatif.');
  }

  var found = findRowById_(CONFIG.SHEETS.KUNJUNGAN, kId);
  if (!found) throw new Error('Data kunjungan tidak ditemukan.');

  var prevStatus = String(found.obj.status || '');
  var waktuNk = (prevStatus === 'SELESAI' && found.obj.waktu_nakes) ? String(found.obj.waktu_nakes) : nowTimeStr_();
  var updatedAt = nowDateTimeStr_();

  var updates = {
    sistolik_mmhg: sis,
    diastolik_mmhg: dia,
    gula_darah: gula,
    keluhan: String(req.keluhan || '').trim(),
    tindakan: String(req.tindakan || '').trim(),
    rujukan: String(req.rujukan || '').trim(),
    catatan_nakes: String(req.catatan_nakes || '').trim(),
    waktu_nakes: waktuNk,
    status: 'SELESAI',
    updated_at: updatedAt
  };
  updateRowFields_(found.sheet, found.headers, found.rowIndex, updates);

  var merged = mergeObj_(found.obj, updates);
  var pesertaMap = indexById_(readObjects_(CONFIG.SHEETS.PESERTA));
  var posMap = indexById_(readObjects_(CONFIG.SHEETS.POSYANDU));
  var enriched = enrichKunjungan_(merged, pesertaMap, posMap);

  var msg = prevStatus === 'SELESAI'
    ? ('Pemeriksaan #' + pad2_(enriched.nomor_antrean) + ' (' + enriched.nama + ') diperbarui')
    : ('Antrean #' + pad2_(enriched.nomor_antrean) + ' (' + enriched.nama + ') selesai dilayani');

  var syncInfo = bumpSync_(enriched.posyandu_id, normalizeDate_(enriched.tanggal_kunjungan), {
    type: 'DONE',
    kunjungan_id: kId,
    nomor_antrean: enriched.nomor_antrean,
    nama: enriched.nama,
    status: 'SELESAI',
    role: req.role || 'Nakes',
    message: msg
  }, false);

  return { ok: true, kunjungan: enriched, sync: syncInfo };
}

function actionUpdateStatus_(req) {
  ensureAllSheetsExist_();
  var kId = String(req.kunjungan_id || '').trim();
  var status = String(req.status || '').trim().toUpperCase();
  var allowed = ['MENUNGGU_NON_NAKES', 'MENUNGGU_NAKES', 'SELESAI', 'BATAL'];
  if (!kId) throw new Error('ID kunjungan wajib diisi.');
  if (allowed.indexOf(status) === -1) throw new Error('Status tidak valid: ' + status);

  var found = findRowById_(CONFIG.SHEETS.KUNJUNGAN, kId);
  if (!found) throw new Error('Data kunjungan tidak ditemukan.');

  var updates = { status: status, updated_at: nowDateTimeStr_() };
  updateRowFields_(found.sheet, found.headers, found.rowIndex, updates);

  var merged = mergeObj_(found.obj, updates);
  var pesertaMap = indexById_(readObjects_(CONFIG.SHEETS.PESERTA));
  var posMap = indexById_(readObjects_(CONFIG.SHEETS.POSYANDU));
  var enriched = enrichKunjungan_(merged, pesertaMap, posMap);

  var evType = status === 'BATAL' ? 'BATAL' : (status === 'MENUNGGU_NON_NAKES' ? 'KEMBALI_NN' : 'STATUS_CHANGE');
  var msg = status === 'BATAL'
    ? ('Antrean #' + pad2_(enriched.nomor_antrean) + ' (' + enriched.nama + ') dibatalkan')
    : status === 'MENUNGGU_NON_NAKES'
      ? ('Antrean #' + pad2_(enriched.nomor_antrean) + ' (' + enriched.nama + ') dikembalikan ke Non-Nakes')
      : ('Status antrean #' + pad2_(enriched.nomor_antrean) + ' → ' + status);

  var syncInfo = bumpSync_(enriched.posyandu_id, normalizeDate_(enriched.tanggal_kunjungan), {
    type: evType,
    kunjungan_id: kId,
    nomor_antrean: enriched.nomor_antrean,
    nama: enriched.nama,
    status: status,
    role: req.role || 'Petugas',
    message: msg
  }, false);

  return { ok: true, kunjungan: enriched, sync: syncInfo };
}

function actionGetHistory_(req) {
  ensureAllSheetsExist_();
  var pesertaId = String(req.peserta_id || '').trim();
  if (!pesertaId) throw new Error('ID peserta wajib diisi.');
  var pesertaMap = indexById_(readObjects_(CONFIG.SHEETS.PESERTA));
  var posMap = indexById_(readObjects_(CONFIG.SHEETS.POSYANDU));
  var all = readObjects_(CONFIG.SHEETS.KUNJUNGAN);
  var history = all
    .filter(function (k) { return String(k.peserta_id) === pesertaId; })
    .map(function (k) { return enrichKunjungan_(k, pesertaMap, posMap); })
    .sort(function (a, b) {
      var cmp = String(b.tanggal_kunjungan || '').localeCompare(String(a.tanggal_kunjungan || ''));
      if (cmp !== 0) return cmp;
      return String(b.waktu_daftar || '').localeCompare(String(a.waktu_daftar || ''));
    });
  return { ok: true, peserta: pesertaMap[pesertaId] || null, history: history };
}

function actionGetReport_(req) {
  ensureAllSheetsExist_();
  var start = normalizeDate_(req.start) || todayStr_();
  var end = normalizeDate_(req.end) || start;
  var posId = String(req.posyandu_id || '').trim();

  var pesertaMap = indexById_(readObjects_(CONFIG.SHEETS.PESERTA));
  var posMap = indexById_(readObjects_(CONFIG.SHEETS.POSYANDU));
  var rows = readObjects_(CONFIG.SHEETS.KUNJUNGAN)
    .filter(function (k) {
      var d = normalizeDate_(k.tanggal_kunjungan);
      if (!d || d < start || d > end) return false;
      if (posId && String(k.posyandu_id) !== posId) return false;
      return true;
    })
    .map(function (k) { return enrichKunjungan_(k, pesertaMap, posMap); })
    .sort(function (a, b) {
      var cmp = String(b.tanggal_kunjungan || '').localeCompare(String(a.tanggal_kunjungan || ''));
      if (cmp !== 0) return cmp;
      return Number(a.nomor_antrean || 0) - Number(b.nomor_antrean || 0);
    });

  return { ok: true, start: start, end: end, posyandu_id: posId, rows: rows };
}

// ============================================================================
// ADMIN ACTIONS
// ============================================================================

function actionVerifyPin_(req) {
  var ok = String(req.pin || '').trim() === getAdminPin_();
  return { ok: ok, error: ok ? '' : 'PIN admin salah.' };
}

function actionAdminStatus_() {
  ensureAllSheetsExist_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var state = getSyncState_();
  return {
    ok: true,
    spreadsheet_name: ss.getName(),
    spreadsheet_url: ss.getUrl(),
    timezone: CONFIG.TIMEZONE,
    counts: {
      posyandu: readObjects_(CONFIG.SHEETS.POSYANDU).length,
      peserta: readObjects_(CONFIG.SHEETS.PESERTA).length,
      kunjungan: readObjects_(CONFIG.SHEETS.KUNJUNGAN).length
    },
    sync_global_v: state.global_v || 0,
    sync_master_v: state.master_v || 0,
    active_scopes: Object.keys(state.scopes || {}).length,
    server_datetime: nowDateTimeStr_()
  };
}

function actionInitDb_() {
  ensureAllSheetsExist_();
  var sPos = getSheet_(CONFIG.SHEETS.POSYANDU);
  if (sPos.getLastRow() <= 1) {
    appendObject_(sPos, CONFIG.HEADERS.posyandu, {
      id: 'PSY-01', nama: 'Posyandu Melati 1', rw: '01', alamat: 'Edit di menu Admin', status_aktif: 'AKTIF', created_at: todayStr_()
    });
  }
  var sync = bumpSync_('', '', null, true);
  return { ok: true, message: 'Struktur sheet & header berhasil diperiksa dan dirapikan.', sync: sync };
}

function actionSavePosyandu_(req) {
  ensureAllSheetsExist_();
  var nama = String(req.nama || '').trim();
  if (!nama) throw new Error('Nama Posyandu wajib diisi.');
  var rw = String(req.rw || '').trim();
  var alamat = String(req.alamat || '').trim();
  var status = String(req.status_aktif || 'AKTIF').trim().toUpperCase();
  if (status !== 'AKTIF' && status !== 'NONAKTIF') status = 'AKTIF';
  var editId = String(req.id || '').trim();

  var sheet = getSheet_(CONFIG.SHEETS.POSYANDU);
  if (editId) {
    var found = findRowById_(CONFIG.SHEETS.POSYANDU, editId);
    if (!found) throw new Error('Posyandu tidak ditemukan: ' + editId);
    updateRowFields_(found.sheet, found.headers, found.rowIndex, {
      nama: nama, rw: rw ? ("'" + rw) : '', alamat: alamat, status_aktif: status
    });
  } else {
    var all = readObjects_(CONFIG.SHEETS.POSYANDU);
    var maxNo = 0;
    all.forEach(function (p) {
      var m = String(p.id || '').match(/(\d+)$/);
      if (m) {
        var n = parseInt(m[1], 10);
        if (n > maxNo) maxNo = n;
      }
    });
    var newId = 'PSY-' + ('00' + (maxNo + 1)).slice(-2);
    appendObject_(sheet, CONFIG.HEADERS.posyandu, {
      id: newId, nama: nama, rw: rw ? ("'" + rw) : '', alamat: alamat, status_aktif: status, created_at: todayStr_()
    });
  }

  var sync = bumpSync_('', '', null, true);
  return { ok: true, posyandu: readObjects_(CONFIG.SHEETS.POSYANDU), sync: sync };
}

function actionDeletePosyandu_(req) {
  ensureAllSheetsExist_();
  var id = String(req.id || '').trim();
  if (!id) throw new Error('ID Posyandu wajib diisi.');
  var found = findRowById_(CONFIG.SHEETS.POSYANDU, id);
  if (!found) throw new Error('Posyandu tidak ditemukan.');
  updateRowFields_(found.sheet, found.headers, found.rowIndex, { status_aktif: 'NONAKTIF' });
  var sync = bumpSync_('', '', null, true);
  return { ok: true, posyandu: readObjects_(CONFIG.SHEETS.POSYANDU), sync: sync };
}

// ============================================================================
// SHEET HELPERS (ZERO-SAFE!)
// ============================================================================

function getSheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(name);
}

function ensureAllSheetsExist_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(CONFIG.HEADERS).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    var expected = CONFIG.HEADERS[name];
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    } else {
      // Pastikan kolom yang belum ada ditambahkan di kanan tanpa merusak data lama
      var curHeaders = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0]
        .map(function (h) { return String(h || '').trim(); });
      expected.forEach(function (h) {
        if (curHeaders.indexOf(h) === -1) {
          var newCol = sheet.getLastColumn() + 1;
          sheet.getRange(1, newCol).setValue(h).setFontWeight('bold');
          curHeaders.push(h);
        }
      });
    }
  });
}

function readObjects_(sheetName) {
  var sheet = getSheet_(sheetName);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h || '').trim(); });
  var isKunjungan = (sheetName === CONFIG.SHEETS.KUNJUNGAN);
  var out = [];

  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    if (!row[0] && row[0] !== 0) continue; // skip blank row
    var obj = {};
    for (var c = 0; c < headers.length; c++) {
      var h = headers[c];
      if (!h) continue;
      var val = row[c];
      if (isKunjungan && CONFIG.NUMERIC_KUNJUNGAN_FIELDS.indexOf(h) !== -1) {
        obj[h] = parseOptionalNum_(val);
      } else if (h === 'tanggal_kunjungan' || h === 'tanggal_lahir' || h === 'created_at') {
        obj[h] = normalizeDate_(val);
      } else if (h === 'waktu_daftar' || h === 'waktu_non_nakes' || h === 'waktu_nakes') {
        obj[h] = normalizeTime_(val);
      } else if (h === 'updated_at') {
        obj[h] = normalizeDateTime_(val);
      } else {
        obj[h] = (val === null || val === undefined) ? '' : String(val).trim();
      }
    }
    out.push(obj);
  }
  return out;
}

function findRowById_(sheetName, id) {
  var sheet = getSheet_(sheetName);
  if (!sheet || sheet.getLastRow() <= 1) return null;
  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h || '').trim(); });
  var idCol = headers.indexOf('id');
  if (idCol === -1) idCol = 0;
  var isKunjungan = (sheetName === CONFIG.SHEETS.KUNJUNGAN);

  for (var r = 1; r < values.length; r++) {
    if (String(values[r][idCol]).trim() === String(id).trim()) {
      var obj = {};
      for (var c = 0; c < headers.length; c++) {
        var h = headers[c];
        if (!h) continue;
        var val = values[r][c];
        if (isKunjungan && CONFIG.NUMERIC_KUNJUNGAN_FIELDS.indexOf(h) !== -1) {
          obj[h] = parseOptionalNum_(val);
        } else if (h === 'tanggal_kunjungan' || h === 'tanggal_lahir' || h === 'created_at') {
          obj[h] = normalizeDate_(val);
        } else if (h === 'waktu_daftar' || h === 'waktu_non_nakes' || h === 'waktu_nakes') {
          obj[h] = normalizeTime_(val);
        } else if (h === 'updated_at') {
          obj[h] = normalizeDateTime_(val);
        } else {
          obj[h] = (val === null || val === undefined) ? '' : String(val).trim();
        }
      }
      return { sheet: sheet, headers: headers, rowIndex: r + 1, obj: obj };
    }
  }
  return null;
}

function appendObject_(sheet, defaultHeaders, obj) {
  var curHeaders = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0]
    .map(function (h) { return String(h || '').trim(); });
  var headers = curHeaders.length ? curHeaders : defaultHeaders;
  var row = headers.map(function (h) {
    if (!obj.hasOwnProperty(h)) return '';
    var v = obj[h];
    return (v === null || v === undefined) ? '' : v;
  });
  sheet.appendRow(row);
}

function updateRowFields_(sheet, headers, rowIndex, updates) {
  var rowRange = sheet.getRange(rowIndex, 1, 1, headers.length);
  var rowVals = rowRange.getValues()[0];
  Object.keys(updates).forEach(function (k) {
    var colIdx = headers.indexOf(k);
    if (colIdx !== -1) {
      var v = updates[k];
      rowVals[colIdx] = (v === null || v === undefined) ? '' : v;
    }
  });
  rowRange.setValues([rowVals]);
}

function enrichKunjungan_(k, pesertaMap, posMap) {
  var p = pesertaMap[String(k.peserta_id)] || {};
  var pos = posMap[String(k.posyandu_id)] || {};
  return {
    id: k.id,
    tanggal_kunjungan: normalizeDate_(k.tanggal_kunjungan),
    posyandu_id: String(k.posyandu_id || ''),
    posyandu_nama: String(pos.nama || k.posyandu_id || ''),
    peserta_id: String(k.peserta_id || ''),
    nomor_peserta: String(p.nomor_peserta || ''),
    nama: String(p.nama || '(Peserta tidak ditemukan)'),
    jenis_kelamin: String(p.jenis_kelamin || ''),
    tanggal_lahir: normalizeDate_(p.tanggal_lahir),
    nik: String(p.nik || ''),
    no_hp: String(p.no_hp || ''),
    alamat: String(p.alamat || ''),
    nama_ibu: String(p.nama_ibu || ''),
    kategori: String(p.kategori || ''),
    nomor_antrean: Number(k.nomor_antrean || 0),
    status: String(k.status || ''),
    waktu_daftar: normalizeTime_(k.waktu_daftar),
    berat_badan_kg: parseOptionalNum_(k.berat_badan_kg),
    tinggi_badan_cm: parseOptionalNum_(k.tinggi_badan_cm),
    lingkar_kepala_cm: parseOptionalNum_(k.lingkar_kepala_cm),
    lingkar_lengan_cm: parseOptionalNum_(k.lingkar_lengan_cm),
    lingkar_perut_cm: parseOptionalNum_(k.lingkar_perut_cm),
    catatan_non_nakes: String(k.catatan_non_nakes || ''),
    waktu_non_nakes: normalizeTime_(k.waktu_non_nakes),
    sistolik_mmhg: parseOptionalNum_(k.sistolik_mmhg),
    diastolik_mmhg: parseOptionalNum_(k.diastolik_mmhg),
    gula_darah: parseOptionalNum_(k.gula_darah),
    keluhan: String(k.keluhan || ''),
    tindakan: String(k.tindakan || ''),
    rujukan: String(k.rujukan || ''),
    catatan_nakes: String(k.catatan_nakes || ''),
    waktu_nakes: normalizeTime_(k.waktu_nakes),
    updated_at: normalizeDateTime_(k.updated_at)
  };
}

// ============================================================================
// UTILITY HELPERS
// ============================================================================

function parseOptionalNum_(val) {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'number') return isNaN(val) ? '' : val;
  var s = String(val).trim().replace(',', '.');
  if (s === '') return '';
  var n = Number(s);
  return isNaN(n) ? '' : n;
}

function cleanDigits_(val) {
  return String(val || '').replace(/[^0-9+]/g, '').trim();
}

function normalizeDate_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  }
  var s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  var m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  return s;
}

function normalizeTime_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, CONFIG.TIMEZONE, 'HH:mm:ss');
  }
  var s = String(val).trim();
  var m = s.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
  if (m) return m[1].length === 5 ? (m[1] + ':00') : m[1];
  return s;
}

function normalizeDateTime_(val) {
  if (!val) return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
  }
  return String(val).trim();
}

function todayStr_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

function nowTimeStr_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'HH:mm:ss');
}

function nowDateTimeStr_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

function indexById_(list) {
  var m = {};
  (list || []).forEach(function (item) {
    if (item && item.id !== undefined) m[String(item.id)] = item;
  });
  return m;
}

function mergeObj_(a, b) {
  var res = {};
  Object.keys(a || {}).forEach(function (k) { res[k] = a[k]; });
  Object.keys(b || {}).forEach(function (k) { res[k] = b[k]; });
  return res;
}

function sortByAntrean_(a, b) {
  return Number(a.nomor_antrean || 0) - Number(b.nomor_antrean || 0);
}

function pad2_(n) {
  var x = parseInt(n, 10) || 0;
  return x < 10 ? '0' + x : String(x);
}

function randCode_(len) {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var out = '';
  for (var i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}
