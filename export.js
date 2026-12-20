/**
 * ============================================================================
 * MODUL EKSPOR TERPADU (100% OFFLINE / ZERO-CDN) — v3.3.0
 * Mendukung:
 * 1. Ekspor Excel ASLI (.xlsx OOXML multi-sheet: "Ringkasan" & "Detail Kunjungan")
 *    menggunakan pure-JS stored ZIP writer + CRC-32.
 * 2. Ekspor CSV (UTF-8 BOM, RFC-4180, proteksi formula injection).
 * 3. Cetak Laporan PDF Resmi (A4 Landscape + blok tanda tangan).
 * ============================================================================
 */
window.PosyanduExport = (function () {
  'use strict';

  function sanitizeFormula(val) {
    if (val === null || val === undefined) return '';
    const s = String(val);
    return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  }

  function escapeXml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function csvCell(val) {
    const clean = sanitizeFormula(val);
    if (/[",\r\n]/.test(clean)) {
      return '"' + clean.replace(/"/g, '""') + '"';
    }
    return clean;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 800);
  }

  function fmtOptNum(v) {
    if (v === '' || v === null || v === undefined) return '';
    return Number(v);
  }

  const DETAIL_HEADERS = [
    'No', 'Tanggal', 'Posyandu ID', 'Nama Posyandu', 'No Antrean', 'Status',
    'No Peserta', 'Nama Peserta', 'JK', 'Tgl Lahir', 'Kategori', 'NIK', 'No HP', 'Nama Ibu', 'Alamat Peserta',
    'Waktu Daftar', 'BB (kg)', 'TB (cm)', 'LK (cm)', 'LiLA (cm)', 'Lingkar Perut (cm)', 'Catatan Non-Nakes', 'Petugas Non-Nakes', 'Waktu Non-Nakes',
    'Sistolik (mmHg)', 'Diastolik (mmHg)', 'Gula Darah', 'Jenis Gula', 'Satuan Gula',
    'Keluhan', 'Tindakan', 'Rujukan', 'Catatan Nakes', 'Petugas Nakes', 'Waktu Nakes',
    'Pindahan Dari'
  ];

  function rowToArray(r, idx) {
    const p = r.peserta || {};
    return [
      idx + 1,
      r.tanggal_kunjungan || '',
      r.posyandu_id || '',
      r.posyandu_nama || '',
      r.nomor_antrean !== '' ? Number(r.nomor_antrean) : '',
      r.status || '',
      p.nomor_peserta || '',
      p.nama || '',
      p.jenis_kelamin || '',
      p.tanggal_lahir || '',
      p.kategori || '',
      p.nik || '',
      p.no_hp || '',
      p.nama_ibu || '',
      p.alamat || '',
      r.waktu_daftar || '',
      fmtOptNum(r.berat_badan_kg),
      fmtOptNum(r.tinggi_badan_cm),
      fmtOptNum(r.lingkar_kepala_cm),
      fmtOptNum(r.lingkar_lengan_cm),
      fmtOptNum(r.lingkar_perut_cm),
      r.catatan_non_nakes || '',
      r.petugas_non_nakes || '',
      r.waktu_non_nakes || '',
      fmtOptNum(r.sistolik_mmhg),
      fmtOptNum(r.diastolik_mmhg),
      fmtOptNum(r.gula_darah),
      r.jenis_gula_darah || '',
      r.satuan_gula_darah || '',
      r.keluhan || '',
      r.tindakan || '',
      r.rujukan || '',
      r.catatan_nakes || '',
      r.petugas_nakes || '',
      r.waktu_nakes || '',
      r.posyandu_sebelumnya_nama || ''
    ];
  }

  // -------------------- 1. CSV --------------------
  function exportToCSV(reportData, filename) {
    const rows = reportData.rows || [];
    const lines = [];
    lines.push(DETAIL_HEADERS.map(csvCell).join(','));
    rows.forEach((r, i) => {
      lines.push(rowToArray(r, i).map(csvCell).join(','));
    });
    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, filename || 'Laporan_Posyandu.csv');
  }

  // -------------------- 2. PURE-JS OOXML .XLSX WRITER --------------------
  const CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8Bytes(str) {
    return new TextEncoder().encode(str);
  }

  function u16(n) { return [n & 0xFF, (n >>> 8) & 0xFF]; }
  function u32(n) { return [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF]; }

  function buildStoredZip(files) {
    // files: Array<{ name: string, content: string }>
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    // Fixed safe DOS timestamp (2026-12-20 12:00:00)
    const dosTime = (12 << 11) | (0 << 5) | 0;
    const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 20;

    for (let i = 0; i < files.length; i++) {
      const nameBytes = utf8Bytes(files[i].name);
      const dataBytes = utf8Bytes(files[i].content);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const localHeader = new Uint8Array([
        0x50, 0x4B, 0x03, 0x04,
        ...u16(20), ...u16(0), ...u16(0),
        ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(size), ...u32(size),
        ...u16(nameBytes.length), ...u16(0)
      ]);
      localParts.push(localHeader, nameBytes, dataBytes);

      const centralHeader = new Uint8Array([
        0x50, 0x4B, 0x01, 0x02,
        ...u16(20), ...u16(20), ...u16(0), ...u16(0),
        ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(size), ...u32(size),
        ...u16(nameBytes.length), ...u16(0), ...u16(0),
        ...u16(0), ...u16(0), ...u32(0), ...u32(offset)
      ]);
      centralParts.push(centralHeader, nameBytes);

      offset += localHeader.length + nameBytes.length + dataBytes.length;
    }

    const centralSize = centralParts.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array([
      0x50, 0x4B, 0x05, 0x06,
      ...u16(0), ...u16(0),
      ...u16(files.length), ...u16(files.length),
      ...u32(centralSize), ...u32(offset),
      ...u16(0)
    ]);

    const totalLen = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of localParts) { out.set(part, pos); pos += part.length; }
    for (const part of centralParts) { out.set(part, pos); pos += part.length; }
    out.set(eocd, pos);
    return out;
  }

  function colLetter(indexZero) {
    let n = indexZero;
    let s = '';
    while (n >= 0) {
      s = String.fromCharCode((n % 26) + 65) + s;
      n = Math.floor(n / 26) - 1;
    }
    return s;
  }

  function makeCellXml(val, colIdx, rowNum, styleIdx) {
    const ref = colLetter(colIdx) + rowNum;
    const sAttr = styleIdx !== undefined ? ' s="' + styleIdx + '"' : '';
    if (val === '' || val === null || val === undefined) {
      return '<c r="' + ref + '"' + sAttr + '/>';
    }
    if (typeof val === 'number' && isFinite(val)) {
      return '<c r="' + ref + '"' + sAttr + ' t="n"><v>' + val + '</v></c>';
    }
    const clean = sanitizeFormula(val);
    return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + escapeXml(clean) + '</t></is></c>';
  }

  function buildWorksheetXml(rowsSpec, colWidths) {
    // rowsSpec: Array<{ cells: any[], style?: number, styles?: number[] }>
    let colsXml = '';
    if (colWidths && colWidths.length > 0) {
      colsXml = '<cols>' + colWidths.map((w, i) =>
        '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'
      ).join('') + '</cols>';
    }
    let sheetData = '<sheetData>';
    for (let r = 0; r < rowsSpec.length; r++) {
      const spec = rowsSpec[r];
      const rowNum = r + 1;
      sheetData += '<row r="' + rowNum + '">';
      for (let c = 0; c < spec.cells.length; c++) {
        const sIdx = (spec.styles && spec.styles[c] !== undefined) ? spec.styles[c] : spec.style;
        sheetData += makeCellXml(spec.cells[c], c, rowNum, sIdx);
      }
      sheetData += '</row>';
    }
    sheetData += '</sheetData>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      colsXml + sheetData + '</worksheet>';
  }

  function exportToXLSX(reportData, filename, branding) {
    const f = reportData.filters || {};
    const sum = reportData.summary || {};
    const kpi = sum.kpi || {};
    const avg = sum.averages || {};
    const rows = reportData.rows || [];

    // Sheet 1: Ringkasan
    const s1 = [];
    s1.push({ cells: [branding || 'SISTEM POSYANDU TERPADU v3.3.0 — RINGKASAN LAPORAN'], style: 3 });
    s1.push({ cells: ['Dibuat pada', reportData.generatedAt || ''], styles: [2, 0] });
    s1.push({ cells: ['Periode', (f.start_date || 'Semua') + ' s.d. ' + (f.end_date || 'Semua')], styles: [2, 0] });
    s1.push({ cells: ['Posyandu', f.posyandu_label || 'Semua Posyandu'], styles: [2, 0] });
    s1.push({ cells: ['Filter Status / Kategori', (f.status || 'ALL') + ' / ' + (f.kategori || 'ALL')], styles: [2, 0] });
    s1.push({ cells: [] });
    s1.push({ cells: ['Indikator KPI', 'Jumlah'], style: 1 });
    s1.push({ cells: ['Total Kunjungan', Number(kpi.total || 0)], styles: [0, 0] });
    s1.push({ cells: ['Selesai', Number(kpi.selesai || 0)], styles: [0, 0] });
    s1.push({ cells: ['Menunggu Nakes', Number(kpi.menunggu_nakes || 0)], styles: [0, 0] });
    s1.push({ cells: ['Menunggu Non-Nakes', Number(kpi.menunggu_non_nakes || 0)], styles: [0, 0] });
    s1.push({ cells: ['Batal', Number(kpi.batal || 0)], styles: [0, 0] });
    s1.push({ cells: ['Kasus dengan Rujukan', Number(sum.rujukanCount || 0)], styles: [0, 0] });
    s1.push({ cells: [] });
    s1.push({ cells: ['Rekap Per Posyandu', 'Total', 'Selesai', 'Menunggu Nakes', 'Menunggu Non-Nakes', 'Batal'], style: 1 });
    (sum.byPosyandu || []).forEach(p => {
      s1.push({
        cells: [p.posyandu, p.total, p.selesai, p.menunggu_nakes, p.menunggu_non_nakes, p.batal],
        style: 0
      });
    });
    s1.push({ cells: [] });
    s1.push({ cells: ['Rekap Per Kategori Peserta', 'Jumlah'], style: 1 });
    (sum.byKategori || []).forEach(k => {
      s1.push({ cells: [k.kategori, k.jumlah], style: 0 });
    });
    s1.push({ cells: [] });
    s1.push({ cells: ['Rata-Rata Pengukuran (Data Terisi > 0)', 'Nilai'], style: 1 });
    s1.push({ cells: ['Berat Badan (kg)', avg.berat_badan_kg !== null && avg.berat_badan_kg !== undefined ? Number(avg.berat_badan_kg) : ''], style: 0 });
    s1.push({ cells: ['Tinggi Badan (cm)', avg.tinggi_badan_cm !== null && avg.tinggi_badan_cm !== undefined ? Number(avg.tinggi_badan_cm) : ''], style: 0 });
    s1.push({ cells: ['Sistolik (mmHg)', avg.sistolik_mmhg !== null && avg.sistolik_mmhg !== undefined ? Number(avg.sistolik_mmhg) : ''], style: 0 });
    s1.push({ cells: ['Diastolik (mmHg)', avg.diastolik_mmhg !== null && avg.diastolik_mmhg !== undefined ? Number(avg.diastolik_mmhg) : ''], style: 0 });
    s1.push({ cells: ['Gula Darah', avg.gula_darah !== null && avg.gula_darah !== undefined ? Number(avg.gula_darah) : ''], style: 0 });

    const sheet1Xml = buildWorksheetXml(s1, [38, 16, 14, 18, 22, 12]);

    // Sheet 2: Detail Kunjungan
    const s2 = [{ cells: DETAIL_HEADERS, style: 1 }];
    rows.forEach((r, idx) => {
      s2.push({ cells: rowToArray(r, idx), style: 0 });
    });
    const sheet2Widths = [
      6, 13, 12, 22, 11, 20,
      12, 24, 6, 13, 13, 20, 16, 18, 28,
      11, 9, 9, 9, 10, 13, 24, 18, 12,
      11, 11, 11, 12, 10,
      24, 24, 20, 24, 18, 12, 20
    ];
    const sheet2Xml = buildWorksheetXml(s2, sheet2Widths);

    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>';

    const rootRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    const workbookXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      '<sheet name="Ringkasan" sheetId="1" r:id="rId1"/>' +
      '<sheet name="Detail Kunjungan" sheetId="2" r:id="rId2"/>' +
      '</sheets></workbook>';

    const workbookRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    // Style index: 0=default bordered, 1=header teal bold white, 2=bold label, 3=title large bold
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="4">' +
        '<font><sz val="10"/><name val="Calibri"/><color rgb="FF111827"/></font>' +
        '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>' +
        '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF0F172A"/></font>' +
        '<font><b/><sz val="13"/><name val="Calibri"/><color rgb="FF0F766E"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0F766E"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2">' +
        '<border><left/><right/><top/><bottom/><diagonal/></border>' +
        '<border>' +
          '<left style="thin"><color rgb="FFCBD5E1"/></left>' +
          '<right style="thin"><color rgb="FFCBD5E1"/></right>' +
          '<top style="thin"><color rgb="FFCBD5E1"/></top>' +
          '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>' +
          '<diagonal/>' +
        '</border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '<cellXfs count="4">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
        '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>' +
      '</cellXfs>' +
      '</styleSheet>';

    const zipBytes = buildStoredZip([
      { name: '[Content_Types].xml', content: contentTypesXml },
      { name: '_rels/.rels', content: rootRelsXml },
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
      { name: 'xl/styles.xml', content: stylesXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
      { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml }
    ]);

    const blob = new Blob([zipBytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    downloadBlob(blob, filename || 'Laporan_Posyandu.xlsx');
  }

  // -------------------- 3. CETAK PDF (A4 LANDSCAPE) --------------------
  function printReportPDF(reportData, branding) {
    const f = reportData.filters || {};
    const sum = reportData.summary || {};
    const kpi = sum.kpi || {};
    const rows = reportData.rows || [];

    const tableRows = rows.map((r, i) => {
      const p = r.peserta || {};
      const tensi = (r.sistolik_mmhg !== '' || r.diastolik_mmhg !== '')
        ? (r.sistolik_mmhg === '' ? '-' : r.sistolik_mmhg) + '/' + (r.diastolik_mmhg === '' ? '-' : r.diastolik_mmhg)
        : '-';
      const gd = r.gula_darah !== '' ? r.gula_darah + (r.satuan_gula_darah ? ' ' + r.satuan_gula_darah : '') : '-';
      return '<tr>' +
        '<td>' + (i + 1) + '</td>' +
        '<td>' + escapeHtml(r.tanggal_kunjungan) + '</td>' +
        '<td>' + escapeHtml(r.posyandu_nama) + '</td>' +
        '<td style="text-align:center">' + escapeHtml(r.nomor_antrean) + '</td>' +
        '<td><strong>' + escapeHtml(p.nama || '-') + '</strong><br><span class="sub">' + escapeHtml(p.nomor_peserta || '') + ' · ' + escapeHtml(p.kategori || '') + '</span></td>' +
        '<td style="text-align:center">' + escapeHtml(p.jenis_kelamin || '-') + '</td>' +
        '<td style="text-align:center">' + (r.berat_badan_kg === '' ? '-' : r.berat_badan_kg) + ' / ' + (r.tinggi_badan_cm === '' ? '-' : r.tinggi_badan_cm) + '</td>' +
        '<td style="text-align:center">' + (r.lingkar_kepala_cm === '' ? '-' : r.lingkar_kepala_cm) + ' / ' + (r.lingkar_lengan_cm === '' ? '-' : r.lingkar_lengan_cm) + ' / ' + (r.lingkar_perut_cm === '' ? '-' : r.lingkar_perut_cm) + '</td>' +
        '<td style="text-align:center">' + escapeHtml(tensi) + '</td>' +
        '<td style="text-align:center">' + escapeHtml(gd) + '</td>' +
        '<td>' + escapeHtml([r.keluhan, r.tindakan, r.rujukan ? 'Rujuk: ' + r.rujukan : ''].filter(Boolean).join(' | ') || '-') + '</td>' +
        '<td>' + escapeHtml(r.status) + '</td>' +
      '</tr>';
    }).join('');

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<title>Laporan Layanan Posyandu</title>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  body { font-family: Arial, sans-serif; color: #111827; font-size: 10.5px; margin: 0; }
  .head { border-bottom: 2px solid #0f766e; padding-bottom: 8px; margin-bottom: 12px; display: flex; justify-content: space-between; align-items: flex-end; }
  .head h1 { margin: 0; font-size: 16px; color: #0f766e; }
  .head .meta { font-size: 10px; color: #475569; text-align: right; }
  .kpis { display: flex; gap: 8px; margin-bottom: 12px; }
  .kpi { flex: 1; border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 10px; background: #f8fafc; }
  .kpi .l { font-size: 9px; color: #64748b; text-transform: uppercase; }
  .kpi .v { font-size: 16px; font-weight: 700; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 6px; vertical-align: top; }
  th { background: #0f766e; color: #fff; font-size: 9.5px; text-align: left; }
  .sub { font-size: 9px; color: #64748b; }
  .signs { display: flex; justify-content: space-between; margin-top: 26px; page-break-inside: avoid; }
  .sign-box { width: 30%; text-align: center; }
  .sign-space { height: 54px; }
  .no-print { text-align: right; margin-bottom: 10px; }
  @media print { .no-print { display: none; } }
</style>
</head>
<body>
  <div class="no-print">
    <button onclick="window.print()" style="padding:7px 14px;background:#0f766e;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Cetak / Simpan sebagai PDF</button>
  </div>
  <div class="head">
    <div>
      <h1>${escapeHtml(branding || 'LAPORAN LAYANAN POSYANDU TERPADU')}</h1>
      <div>Posyandu: <strong>${escapeHtml(f.posyandu_label || 'Semua Posyandu')}</strong> · Periode: <strong>${escapeHtml(f.start_date || 'Semua')} s.d. ${escapeHtml(f.end_date || 'Semua')}</strong> · Status: ${escapeHtml(f.status || 'ALL')} · Kategori: ${escapeHtml(f.kategori || 'ALL')}</div>
    </div>
    <div class="meta">Dicetak: ${escapeHtml(reportData.generatedAt || '')}<br>Sistem Posyandu v3.3.0</div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="l">Total Kunjungan</div><div class="v">${Number(kpi.total || 0)}</div></div>
    <div class="kpi"><div class="l">Selesai</div><div class="v">${Number(kpi.selesai || 0)}</div></div>
    <div class="kpi"><div class="l">Menunggu Nakes</div><div class="v">${Number(kpi.menunggu_nakes || 0)}</div></div>
    <div class="kpi"><div class="l">Menunggu Non-Nakes</div><div class="v">${Number(kpi.menunggu_non_nakes || 0)}</div></div>
    <div class="kpi"><div class="l">Batal</div><div class="v">${Number(kpi.batal || 0)}</div></div>
    <div class="kpi"><div class="l">Rujukan</div><div class="v">${Number(sum.rujukanCount || 0)}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:26px">No</th>
        <th>Tanggal</th>
        <th>Posyandu</th>
        <th style="width:36px">Antr.</th>
        <th>Peserta</th>
        <th style="width:24px">JK</th>
        <th>BB / TB<br>(kg / cm)</th>
        <th>LK / LiLA / LP<br>(cm)</th>
        <th>Tensi<br>(mmHg)</th>
        <th>Gula Darah</th>
        <th>Keluhan / Tindakan / Rujukan</th>
        <th>Status</th>
      </tr>
    </thead>
    <tbody>${tableRows || '<tr><td colspan="12" style="text-align:center;padding:14px;">Tidak ada data sesuai filter.</td></tr>'}</tbody>
  </table>
  <div class="signs">
    <div class="sign-box">Mengetahui,<br>Kader Non-Nakes<div class="sign-space"></div>(...................................)</div>
    <div class="sign-box">Pemeriksa,<br>Tenaga Kesehatan / Bidan<div class="sign-space"></div>(...................................)</div>
    <div class="sign-box">Penanggung Jawab,<br>Admin / Ketua Posyandu<div class="sign-space"></div>(...................................)</div>
  </div>
</body>
</html>`;

    const win = window.open('', '_blank');
    if (!win) {
      throw new Error('Pop-up diblokir browser. Izinkan pop-up untuk mencetak laporan PDF.');
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
  }

  return {
    exportToCSV,
    exportToXLSX,
    printReportPDF
  };
})();
