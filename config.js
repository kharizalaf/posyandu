/**
 * Konfigurasi Terpusat Sistem Posyandu v3.1
 * -------------------------------------------------
 * Ganti API_URL dengan URL Web App Google Apps Script (.../exec)
 * milik deployment terbaru Anda.
 */
window.POSYANDU_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbw_q4J9SOmAAB-3pu701OWne9NDYzPM7ANdA2VS6jqHDbXt5mMKJTJUxvNVTj0MS3O0/exec",
  APP_VERSION: "3.1.0",

  // Live Sync 5 perangkat (ping cache super ringan tanpa membaca Sheet jika tidak berubah)
  SYNC_INTERVAL_MS: 3000,      // 3 detik saat tab HP aktif (bisa diubah dari Monitor)
  SYNC_IDLE_MS: 12000,         // 12 detik saat tab di background untuk hemat baterai & kuota
  REQUEST_TIMEOUT_MS: 15000,   // Batas timeout koneksi (ms)

  // Ambang peringatan tunggu lama untuk layar Pengawas (menit)
  MAX_WAIT_ALERT_MINUTES: 15,

  // Pengaturan Suara Bahasa Indonesia (Web Speech API)
  DEFAULT_VOICE_LANG: "id-ID",
  DEFAULT_VOICE_RATE: 0.92,
  DEFAULT_VOICE_PITCH: 1.0,
  AUTO_SPEAK_DEFAULT: true,    // TV/Monitor otomatis bersuara setelah tombol Aktifkan Audio diklik

  // Sinkronisasi instan 0 ms antar tab di perangkat yang sama
  ENABLE_BROADCAST_CHANNEL: true
};
