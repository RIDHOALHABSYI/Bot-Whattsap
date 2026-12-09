# Bot Keren - Bot WhatsApp (Baileys)

Bot WhatsApp tanpa browser. Unduh video & musik, bikin stiker (termasuk gaya brat), game seru, kunci grup, catat tabungan, dan lainnya.

> Library tidak resmi. Ada risiko nomor dibatasi/diblokir. Pakai nomor cadangan kalau bisa.

## Pasang (GitHub Codespaces, dari HP)

1. Buat repo baru di GitHub (Private), unggah 4 file ini: `index.js`, `package.json`, `setup.sh`, `README.md`.
2. Di repo: tombol hijau **Code** > tab **Codespaces** > **Create codespace on main**.
3. Di terminal Codespace:

       bash setup.sh
       node index.js 62812xxxxxxx

   Ganti dengan nomor WhatsApp kamu (awalan kode negara, tanpa + dan 0).
4. Muncul **KODE PAIRING**. Di WhatsApp: Setelan > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon saja > masukkan kode.
5. Setelah muncul "Bot siap!", kirim `!menu` ke nomor bot, lalu `!cek` untuk memastikan semua alat terpasang.

Jalankan lagi nanti cukup: `node index.js`

> **Penting:** Codespace yang dibuat ulang akan menghapus folder `bin` (yt-dlp). Bot versi ini mengunduh yt-dlp otomatis saat start, tapi `bash setup.sh` tetap harus dijalankan sekali di Codespace baru untuk memasang ffmpeg dan library.

## Perintah

| Perintah | Fungsi |
|---|---|
| `!dl <link>` | Unduh video (TikTok, Instagram, YouTube, Facebook, X, dll). TikTok slide foto juga didukung |
| `!mp3 <link>` | Ambil suara dari link jadi MP3 |
| `!music <link/judul>` | Putar musik: link YouTube, link Spotify (satu lagu), atau ketik judul |
| `!tomp3` | Reply video/voice note, jadikan MP3 |
| `!fav`, `!playlist`, `!putar <no>`, `!hapusfav <no>` | Playlist per chat |
| `!stiker` | Foto/video jadi stiker |
| `!brat <teks>`, `!bratijo <teks>` | Stiker teks gaya brat (putih / hijau) |
| `!gambar` (alias `!vo`) | Stiker / foto / video / VN sekali lihat jadi biasa |
| `!unduh` | Kirim foto sebagai file kualitas asli |
| `!hapus` | Hapus media sekali lihat yang tersimpan |
| `!khodam <nama>`, `!jodoh a & b`, `!rate <apa>` | Cek khodam, kecocokan, dan rating (hasil tetap untuk input sama) |
| `!apakah`, `!kapan`, `!truth`, `!dare` | Kerang ajaib, ramalan waktu, truth or dare |
| `!suit <pilihan>`, `!tebak`, `!slot`, `!dadu`, `!koin`, `!acak a,b,c` | Game kecil |
| `!ai <tanya>` | Tanya AI (butuh kunci API, lihat bawah) |
| `!cuaca [kota]` | Cuaca singkat |
| `!ingatkan 10m minum obat` | Pengingat (d = detik, m = menit, j = jam, maks 24 jam) |
| `!qr <teks/link>` | Bikin kode QR |
| `!qr wifi <nama> <sandi>` | QR Wi-Fi, teman tinggal scan untuk tersambung |
| `!bacaqr` | Reply foto berisi QR, bot membacakan isinya |
| `!mute [menit]`, `!unmute` | Kunci/buka grup (hanya admin yang bisa kirim) |
| `!tagall`, `!hidetag <pesan>` | Tag semua anggota (admin) |
| `!senyap`, `!aktif` | Bot diam/aktif di chat itu (admin untuk grup) |
| `!masuk`, `!keluar`, `!saldo`, `!riwayat` | Catatan tabungan per chat |
| `!hitung`, `!ping`, `!waktu`, `!cek` | Alat kecil dan cek status bot |

### Apa itu `!qr`?
QR code adalah gambar kotak-kotak yang bisa discan kamera HP. `!qr https://contoh.com` membuat QR untuk link tersebut. `!qr wifi RumahKu sandi123` membuat QR Wi-Fi. Sebaliknya, `!bacaqr` membaca isi QR dari foto.

## Catatan

- **Foto/video sekali lihat:** yang masuk ke bot disimpan otomatis di folder `tersimpan` (bot harus ada di chat/grup itu saat pesannya dikirim). Cara pakai: reply pesannya dengan `!gambar`. Tanpa reply, bot memakai yang terakhir di chat itu. Daftar tetap ada walau bot dimatikan.
- **Spotify:** bot tidak mengunduh dari Spotify (terkunci DRM). Ia membaca judul dari link lalu mencari lagunya di YouTube.
- **TikTok:** bot memakai layanan pihak ketiga (tikwm.com) lebih dulu, lalu yt-dlp sebagai cadangan.
- **YouTube dari Codespaces** sering diblokir ("Sign in to confirm you're not a bot"). Solusinya: ekspor cookies akun YouTube ke file `cookies.txt` (ekstensi "Get cookies.txt LOCALLY" di browser desktop), lalu taruh di folder proyek. Pakai akun cadangan.
- **Fitur `!ai`:** isi kunci API Anthropic sebelum menyalakan bot: `export ANTHROPIC_API_KEY=kunci_kamu`. Tanpa itu, fitur lain tetap jalan.
- Postingan privat atau yang butuh login tidak bisa diunduh.
- Ukuran maksimal unduhan 90 MB, durasi musik maksimal 15 menit (ubah di bagian PENGATURAN `index.js`).
- `IZIN_SEMUA = true` berarti siapa pun yang chat ke nomor bot bisa memakai perintah. Ubah ke `false` kalau hanya mau dipakai sendiri.
- Folder `sesi` berisi kunci login WhatsApp. Jangan pernah diunggah ke GitHub.
- Unduh hanya konten yang kamu berhak simpan, dan hormati aturan platform serta hak cipta.
- Kalau yt-dlp mulai gagal, perbarui: `rm bin/yt-dlp && bash setup.sh`.
