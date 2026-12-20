/**
 * =====================================================================
 * KONFIGURASI PROGRAMMER — Sistem Posyandu v3
 * User / Kader TIDAK perlu mengubah atau mengisi apa pun.
 * =====================================================================
 *
 * Cara pakai:
 * 1. Deploy Code.gs dari Google Sheet Anda sebagai Web App (Anyone).
 * 2. Salin URL Web App yang berakhiran /exec.
 * 3. Tempel URL tersebut di baris API_URL di bawah ini, lalu simpan.
 *
 * Catatan PIN Admin:
 * - PIN diatur HANYA di 1 tempat yaitu file Code.gs (baris: const ADMIN_PIN = '1234';)
 *   agar tidak pernah bentrok antara website dan server.
 */
window.POSYANDU_CONFIG = {
  APP_NAME: 'Sistem Posyandu',
  APP_VERSION: '3.0.0',
  API_URL: 'https://script.google.com/macros/s/AKfycby6I-2RaIbixcYLcB29LrH1TSCzKjr1K-_YWOSDfg2VlzoQsqIp-IxkysC-LbBX3NVY/exec', // <-- TEMPEL URL WEB APP (.../exec) DI SINI
  REFRESH_SEC: 15,
  CREATOR_CREDIT: 'Dikembangkan oleh Kharizal A — Tegal',
};
