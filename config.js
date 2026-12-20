/**
 * ============================================================================
 * KONFIGURASI TERPUSAT — SISTEM POSYANDU TERPADU v3.3.0
 * ============================================================================
 * Cukup ubah API_URL di satu file ini saat melakukan deployment Web App
 * Google Apps Script baru, agar seluruh perangkat petugas terhubung ke
 * satu sumber database yang sama.
 */
window.POSYANDU_CONFIG = {
  APP_NAME: 'Sistem Posyandu Terpadu',
  APP_SUBTITLE: 'Antrean Real-Time & Layanan Kesehatan Warga',
  APP_VERSION: '3.3.0',
  INSTANSI_LABEL: 'Posyandu ',

  // Tempelkan URL Web App (/exec) hasil deployment Google Apps Script Anda di sini:
  // Contoh: 'https://script.google.com/macros/s/AKfycbx.../exec'
  API_URL: 'https://script.google.com/macros/s/AKfycbw_q4J9SOmAAB-3pu701OWne9NDYzPM7ANdA2VS6jqHDbXt5mMKJTJUxvNVTj0MS3O0/exec',

  // Pengaturan sinkronisasi multi-perangkat (ms)
  POLL_INTERVAL_MS: 5000,          // Tab operasional (Pendaftaran, Non-Nakes, Nakes, Pengawas)
  DISPLAY_POLL_INTERVAL_MS: 3500,  // Layar Antrean Publik (TV / Tablet)
  REQUEST_TIMEOUT_MS: 20000,

  // Posyandu default saat pertama kali dibuka
  DEFAULT_POSYANDU_ID: 'PSY-01',

  // Pengaturan suara antrean Bahasa Indonesia
  VOICE_ENABLED_DEFAULT: true,
  VOICE_LANG: 'id-ID',
  VOICE_RATE: 0.94,
  VOICE_PITCH: 1.0,

  // Tema default: 'dark' atau 'light'
  DEFAULT_THEME: 'dark',

  // Zona waktu layanan
  TIMEZONE: 'Asia/Jakarta'
};
