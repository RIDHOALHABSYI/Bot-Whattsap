# Bot Keren - Bot WhatsApp (Baileys)

Bot WhatsApp tanpa browser. Unduh video, stiker (termasuk gaya brat), game seru, alat berguna, moderasi grup, catat tabungan, dan lainnya.

> Library tidak resmi. Ada risiko nomor dibatasi/diblokir. Pakai nomor cadangan kalau bisa.

## Pasang (GitHub Codespaces, dari HP)

1. Buat repo baru di GitHub (Private), unggah 4 file ini: `index.js`, `package.json`, `setup.sh`, `README.md`.
2. Di repo: tombol hijau **Code** > tab **Codespaces** > **Create codespace on main**.
3. Di terminal Codespace:

       bash setup.sh
       node index.js 62812xxxxxxx

   Ganti dengan nomor WhatsApp kamu (awalan kode negara, tanpa + dan 0).
4. Muncul **KODE PAIRING**. Di WhatsApp: Setelan > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon saja > masukkan kode.
5. Setelah muncul "Bot siap!", kirim `!menu`, lalu `!cek` untuk memastikan semua alat terpasang.

Jalankan lagi nanti cukup: `node index.js`

## Update dari versi lama
Timpa keempat file di GitHub (nama sama), lalu di Codespace: tekan Ctrl+C, jalankan `git pull`, `bash setup.sh`, lalu `node index.js`. Folder `sesi`, `data`, dan `tersimpan` tidak ikut tertimpa.

## Perintah

**Unduh**

| Perintah | Fungsi |
|---|---|
| `!dl <link>` | Unduh video (TikTok, Instagram, Facebook, X, dll). TikTok slide foto juga didukung |
| `!mp3 <link>` | Ambil suara dari link jadi MP3 |
| `!tomp3` | Reply video/voice note, jadikan MP3 |
| `!short <link>` | Pendekkan link |

**Stiker dan foto**

| Perintah | Fungsi |
|---|---|
| `!stiker` | Foto/video jadi stiker |
| `!brat <teks>`, `!bratijo <teks>` | Stiker teks gaya brat (putih / hijau) |
| `!gambar` (alias `!vo`) | Stiker / foto / video / VN sekali lihat jadi biasa |
| `!unduh` | Kirim foto sebagai file kualitas asli |
| `!hapus` | Hapus media sekali lihat yang tersimpan |

**Seru-seruan** (hasilnya selalu diacak ulang, tidak mengulang hasil sebelumnya)

`!khodam <nama>`, `!jodoh a & b`, `!rate <apa>`, `!apakah`, `!kapan`, `!truth`, `!dare`, `!suit <pilihan>`, `!tebak`, `!slot`, `!dadu`, `!koin`, `!acak a,b,c`, `!polling Pertanyaan | opsi 1 | opsi 2`

**Berguna**

| Perintah | Fungsi |
|---|---|
| `!ai <tanya>` | Tanya AI (butuh kunci API, lihat Catatan) |
| `!tr <bahasa> <teks>` | Terjemahan, contoh `!tr en selamat pagi` (bisa juga reply pesan) |
| `!wiki <kata>` | Ringkasan Wikipedia |
| `!cuaca [kota]`, `!sholat [kota]` | Cuaca dan jadwal sholat |
| `!kurs [jumlah] <dari> [ke]` | Kurs mata uang, contoh `!kurs 10 usd` |
| `!tts [bahasa] <teks>` | Teks jadi suara |
| `!qr <teks/link>`, `!qr wifi <nama> <sandi>`, `!bacaqr` | Buat dan baca kode QR |
| `!hitung`, `!patungan <total> <orang>`, `!pass [panjang]` | Kalkulator, bagi tagihan, password acak |
| `!catat`, `!catatan`, `!hapuscatat <no/semua>` | Catatan per chat |
| `!ingatkan 10m minum obat`, `!pengingat`, `!batalingat <no>` | Pengingat (d = detik, m = menit, j = jam, maks 24 jam) |
| `!ping`, `!waktu`, `!cek` | Cek bot dan status alat |

**Grup (khusus admin)**

`!mute [menit]`, `!unmute`, `!tagall`, `!hidetag`, `!kick @orang`, `!promote @orang`, `!demote @orang`, `!linkgrup`, `!infogrup`, `!antilink on/off`, `!welcome on/off`, `!senyap`, `!aktif`

Perintah `!mute`, `!kick`, `!promote`, `!demote`, `!linkgrup`, dan `!antilink` mengharuskan nomor bot dijadikan admin grup.

**Tabungan**

`!masuk`, `!keluar`, `!saldo`, `!riwayat`, `!undo` (batalkan catatan terakhir), `!resetsaldo ya`

## Catatan

- **Media sekali lihat:** yang masuk ke bot disimpan otomatis di folder `tersimpan` (maksimal 100, yang lama dihapus otomatis). Bot harus sudah ada di chat/grup itu saat pesannya dikirim. Cara pakai: reply pesannya dengan `!gambar` atau `!vo`. Tanpa reply, bot memakai yang terakhir di chat itu. Kalau tidak tertangkap, ketik `!cek` untuk melihat jumlah yang masuk, berhasil, gagal, dan galat terakhir.
- **TikTok:** bot memakai layanan pihak ketiga (tikwm.com) lebih dulu, lalu yt-dlp sebagai cadangan.
- **YouTube dari Codespaces** sering diblokir ("Sign in to confirm you're not a bot"). Solusinya: ekspor cookies akun YouTube ke file `cookies.txt` (ekstensi "Get cookies.txt LOCALLY" di browser desktop), lalu taruh di folder proyek. Pakai akun cadangan. Tanpa itu, pakai link TikTok, Instagram publik, Facebook, atau X.
- **Fitur musik sudah dihapus.**
- **Fitur `!ai`:** isi kunci API Anthropic sebelum menyalakan bot: `export ANTHROPIC_API_KEY=kunci_kamu`. Tanpa itu, fitur lain tetap jalan.
- `!tr`, `!wiki`, `!kurs`, `!sholat`, `!tts`, `!short`, dan `!cuaca` memakai layanan gratis pihak ketiga yang bisa sewaktu-waktu lambat atau berubah.
- Postingan privat atau yang butuh login tidak bisa diunduh.
- Ukuran maksimal unduhan 90 MB (ubah di bagian PENGATURAN `index.js`).
- `IZIN_SEMUA = true` berarti siapa pun yang chat ke nomor bot bisa memakai perintah. Ubah ke `false` kalau hanya mau dipakai sendiri.
- Folder `sesi` berisi kunci login WhatsApp. Jangan pernah diunggah ke GitHub.
- Unduh hanya konten yang kamu berhak simpan, dan hormati aturan platform serta hak cipta.
- Kalau yt-dlp mulai gagal, perbarui: `rm bin/yt-dlp && bash setup.sh`.
