# Bot Keren - Bot WhatsApp (Baileys)

Bot WhatsApp tanpa browser. Bisa unduh video & musik, bikin stiker, kunci grup, catat tabungan, dan lainnya.

> Library tidak resmi. Ada risiko nomor dibatasi/diblokir. Pakai nomor cadangan kalau bisa.

## Pasang (GitHub Codespaces, dari HP)

1. Buat repo baru di GitHub (Private), unggah 4 file ini: `index.js`, `package.json`, `setup.sh`, `README.md`.
2. Di repo: tombol hijau **Code** > tab **Codespaces** > **Create codespace on main**.
3. Di terminal Codespace:

       bash setup.sh
       node index.js 62812xxxxxxx

   Ganti dengan nomor WhatsApp kamu (awalan kode negara, tanpa + dan 0).
4. Muncul **KODE PAIRING**. Di WhatsApp: Setelan > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon saja > masukkan kode.
5. Setelah muncul "Bot siap!", kirim `!menu` ke nomor bot.

Jalankan lagi nanti cukup: `node index.js`

## Perintah

| Perintah | Fungsi |
|---|---|
| `!dl <link>` | Unduh video (TikTok, Instagram, YouTube, Facebook, X, dll) |
| `!mp3 <link>` | Ambil suara dari link jadi MP3 |
| `!music <link/judul>` | Putar musik: link YouTube, link Spotify (satu lagu), atau ketik judul |
| `!fav`, `!playlist`, `!putar <no>`, `!hapusfav <no>` | Playlist per chat |
| `!stiker` | Foto/video jadi stiker |
| `!gambar` | Stiker/foto sekali lihat jadi gambar biasa |
| `!unduh` | Kirim foto sebagai file kualitas asli |
| `!hapus` | Hapus foto sekali lihat yang tersimpan |
| `!mute [menit]`, `!unmute` | Kunci/buka grup (hanya admin yang bisa kirim) |
| `!tagall`, `!hidetag <pesan>` | Tag semua anggota (admin) |
| `!senyap`, `!aktif` | Bot diam/aktif di chat itu (admin untuk grup) |
| `!masuk`, `!keluar`, `!saldo`, `!riwayat` | Catatan tabungan per chat |
| `!hitung`, `!qr`, `!dadu`, `!koin`, `!acak` | Alat kecil |

Cara pakai stiker/foto: reply fotonya dengan perintah, atau kirim foto dengan keterangan `!stiker`. Foto "sekali lihat" yang masuk disimpan otomatis ke folder `tersimpan`; tanpa reply, bot memakai yang terakhir di chat itu.

## Catatan

- **Spotify:** bot tidak mengunduh dari Spotify (terkunci DRM). Ia membaca judul dari link lalu mencari lagunya di YouTube.
- **YouTube dari Codespaces** sering diblokir ("Sign in to confirm you're not a bot"). Solusinya: ekspor cookies akun YouTube ke file `cookies.txt` (ekstensi "Get cookies.txt LOCALLY" di browser desktop), lalu taruh di folder proyek. Pakai akun cadangan. TikTok, Instagram publik, Facebook, dan X biasanya jalan tanpa cookies.
- Postingan privat atau yang butuh login tidak bisa diunduh.
- Ukuran maksimal unduhan 90 MB, durasi musik maksimal 15 menit (ubah di bagian PENGATURAN `index.js`).
- `IZIN_SEMUA = true` berarti siapa pun yang chat ke nomor bot bisa memakai perintah. Ubah ke `false` kalau hanya mau dipakai sendiri.
- Folder `sesi` berisi kunci login WhatsApp. Jangan pernah diunggah ke GitHub.
- Unduh hanya konten yang kamu berhak simpan, dan hormati aturan platform serta hak cipta.
- Kalau yt-dlp mulai gagal, perbarui: `rm bin/yt-dlp && bash setup.sh`.
