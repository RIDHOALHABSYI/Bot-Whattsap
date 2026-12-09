import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from 'baileys';
import pino from 'pino';
import sharp from 'sharp';
import QRCode from 'qrcode';
import fs from 'fs';
import { execFile } from 'child_process';

// ============ PENGATURAN ============
// Nomor WhatsApp untuk login pertama kali: node index.js 62812xxxxxxx
const NOMOR = (process.argv[2] || '').replace(/\D/g, '');
// true  = siapa pun yang chat ke nomor bot bisa memakai perintah
// false = hanya kamu sendiri (lewat chat ke diri sendiri / grup)
const IZIN_SEMUA = true;
const MAKS_MB = 90;                 // batas ukuran unduhan
const MAKS_DURASI_MUSIK = 15 * 60;  // detik
const MAKS_BERSAMAAN = 2;           // unduhan yang boleh jalan bersamaan
// ====================================

const logger = pino({ level: 'warn' });
const TMP = 'unduhan', SIMPAN = 'tersimpan', DATA = 'data';
for (const d of [TMP, SIMPAN, DATA]) fs.mkdirSync(d, { recursive: true });

// ---------- penyimpanan sederhana (JSON) ----------
const muat = (nama, awal) => {
  try { return JSON.parse(fs.readFileSync(`${DATA}/${nama}.json`, 'utf8')); } catch { return awal; }
};
const tulis = (nama, nilai) => fs.writeFileSync(`${DATA}/${nama}.json`, JSON.stringify(nilai, null, 2));
const tabungan = muat('tabungan', {});
const favorit = muat('favorit', {});
const senyap = new Set(muat('senyap', []));

// ---------- alat bantu ----------
const hapus = (...berkas) => berkas.forEach((f) => { try { if (f) fs.unlinkSync(f); } catch {} });
const norm = (j) => (j || '').split('@')[0].split(':')[0];
const rupiah = (n) => 'Rp' + Math.round(n).toLocaleString('id-ID');

function buka(msg) {
  let x = msg;
  for (let i = 0; i < 5; i++) {
    const dalam =
      x?.viewOnceMessage?.message ||
      x?.viewOnceMessageV2?.message ||
      x?.viewOnceMessageV2Extension?.message ||
      x?.ephemeralMessage?.message ||
      x?.documentWithCaptionMessage?.message;
    if (!dalam) break;
    x = dalam;
  }
  return x;
}
const sekaliLihat = (msg, isi) =>
  Boolean(msg?.viewOnceMessage || msg?.viewOnceMessageV2 || msg?.viewOnceMessageV2Extension) ||
  Boolean(isi?.imageMessage?.viewOnce);

const unduh = (sock, pesan) =>
  downloadMediaMessage(pesan, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });

function parseUang(s) {
  const t = String(s || '').toLowerCase().replace(/rp\.?/g, '').trim();
  const mm = t.match(/^([\d.,]+)\s*(jt|juta|rb|ribu|k)?$/);
  if (!mm) return null;
  const satuan = mm[2];
  const angka = satuan ? mm[1].replace(',', '.') : mm[1].replace(/[.,]/g, '');
  let n = parseFloat(angka);
  if (!isFinite(n) || n <= 0) return null;
  if (satuan === 'jt' || satuan === 'juta') n *= 1e6;
  else if (satuan) n *= 1e3;
  return Math.round(n);
}

function hitung(ekspresi) {
  const e = ekspresi.replace(/,/g, '.').replace(/[x×]/gi, '*').replace(/\^/g, '**');
  if (e.length > 100 || !/^[0-9+\-*/().%\s]+$/.test(e)) throw new Error('Ekspresi tidak valid');
  const r = Function(`"use strict"; return (${e})`)();
  if (typeof r !== 'number' || !isFinite(r)) throw new Error('Hasil tidak valid');
  return r;
}

function urlAman(teks) {
  let u;
  try { u = new URL(teks); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
  if (h.includes(':')) return false; // IPv6
  return true;
}

// ---------- yt-dlp & ffmpeg ----------
const YTDLP = fs.existsSync('bin/yt-dlp') ? './bin/yt-dlp' : 'yt-dlp';
const DASAR = [
  '--no-playlist', '--no-warnings', '--js-runtimes', 'node',
  ...(fs.existsSync('cookies.txt') ? ['--cookies', 'cookies.txt'] : []),
];

function jalankan(cmd, args, timeout = 5 * 60 * 1000) {
  return new Promise((ok, gagal) => {
    execFile(cmd, args, { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const pesan = (stderr || err.message).split('\n').map((s) => s.trim()).filter(Boolean).slice(-2).join(' ');
        return gagal(new Error(pesan || 'Perintah gagal'));
      }
      ok(stdout);
    });
  });
}
const yt = (args) => jalankan(YTDLP, [...DASAR, ...args]);

const cariFile = (id) => {
  const f = fs.readdirSync(TMP).find((x) => x.startsWith(id + '.'));
  return f ? `${TMP}/${f}` : null;
};

const TEMPLATE = 'before_dl:%(title)s\t%(webpage_url)s\t%(duration_string)s';
async function ambil(sumber, audio) {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const opsi = audio
    ? ['-x', '--audio-format', 'mp3', '--audio-quality', '2', '--match-filter', `duration<=${MAKS_DURASI_MUSIK}`]
    : ['-f', 'bv*[height<=720]+ba/b[height<=720]/b', '--merge-output-format', 'mp4'];
  const out = await yt([
    ...opsi, '--max-filesize', `${MAKS_MB}M`,
    '--print', TEMPLATE, '--no-simulate',
    '-o', `${TMP}/${id}.%(ext)s`, sumber,
  ]);
  const file = cariFile(id);
  if (!file) {
    throw new Error(audio
      ? `Lagu tidak ditemukan atau lebih dari ${MAKS_DURASI_MUSIK / 60} menit.`
      : 'Video tidak bisa diunduh (mungkin terlalu besar, privat, atau dibatasi).');
  }
  const baris = out.split('\n').find((l) => l.includes('\t')) || '';
  const [judul, link, durasi] = baris.split('\t');
  return { file, judul: (judul || 'Tanpa judul').trim(), link: link || '', durasi: durasi || '' };
}

// ---------- Spotify -> cari lagunya di YouTube ----------
const dekode = (s) => s.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');
async function judulSpotify(url) {
  if (!/\/track\//.test(url)) throw new Error('Spotify: kirim link satu lagu (track), bukan album atau playlist.');
  const bersih = url.split('?')[0];
  let t = '';
  try {
    const html = await (await fetch(bersih, { headers: { 'user-agent': 'Mozilla/5.0' } })).text();
    t = dekode((html.match(/<title>([^<]+)<\/title>/i) || [])[1] || '');
  } catch {}
  if (!t) {
    try {
      const j = await (await fetch('https://open.spotify.com/oembed?url=' + encodeURIComponent(bersih))).json();
      t = j.title || '';
    } catch {}
  }
  if (!t) throw new Error('Gagal membaca judul dari link Spotify.');
  t = t.replace(/\s*\|\s*Spotify\s*$/i, '')
       .replace(/\s+-\s+(song|lagu)\s+(and lyrics\s+|dan lirik\s+)?(by|oleh)\s+/i, ' ')
       .replace(/\s+·\s+/g, ' ');
  return t + ' audio';
}
async function sumberMusik(teks) {
  if (/^https?:\/\//i.test(teks)) {
    if (!urlAman(teks)) throw new Error('Link tidak diizinkan.');
    if (/open\.spotify\.com/i.test(teks)) return 'ytsearch1:' + (await judulSpotify(teks));
    return teks;
  }
  return 'ytsearch1:' + teks;
}

// ---------- stiker ----------
async function bikinStiker(buf, video) {
  if (!video) {
    return sharp(buf)
      .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp().toBuffer();
  }
  const id = Date.now();
  const masuk = `${TMP}/${id}.mp4`, keluar = `${TMP}/${id}.webp`;
  fs.writeFileSync(masuk, buf);
  try {
    await jalankan('ffmpeg', [
      '-y', '-i', masuk, '-t', '6', '-an',
      '-vf', 'fps=15,scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-loop', '0', '-c:v', 'libwebp', '-q:v', '40', '-compression_level', '6', keluar,
    ]);
    return fs.readFileSync(keluar);
  } finally { hapus(masuk, keluar); }
}

// ---------- info grup ----------
async function infoGrup(sock, jid, m) {
  const meta = await sock.groupMetadata(jid);
  const pengirim = [m.key.participant, m.key.participantAlt].filter(Boolean).map(norm);
  const admin = meta.participants.filter((p) => p.admin)
    .flatMap((p) => [p.id, p.lid, p.phoneNumber]).filter(Boolean).map(norm);
  const aku = [sock.user?.id, sock.user?.lid].filter(Boolean).map(norm);
  return {
    meta,
    pengirimAdmin: Boolean(m.key.fromMe) || pengirim.some((x) => admin.includes(x)),
    botAdmin: aku.some((x) => admin.includes(x)),
  };
}

// ---------- bot ----------
const cache = new Map();    // id pesan -> foto sekali lihat tersimpan
const terakhir = new Map(); // id chat  -> foto sekali lihat terakhir
const musikTerakhir = new Map();
let aktif = 0;

const MENU =
`*BOT KEREN*

*Unduh*
!dl <link> - video (TikTok, IG, YouTube, FB, X, dll)
!mp3 <link> - ambil suaranya jadi MP3
!music <link / judul> - putar musik (link YouTube, Spotify, atau ketik judul)

*Playlist (seperti Spotify)*
!fav - simpan lagu terakhir ke playlist chat ini
!playlist - lihat daftar lagu
!putar <no> - putar lagu dari playlist
!hapusfav <no> - hapus dari playlist

*Stiker & foto*
!stiker - foto/video jadi stiker (reply atau kirim dengan keterangan)
!gambar - stiker/foto sekali lihat jadi gambar biasa
!unduh - kirim foto sebagai file kualitas asli
!hapus - hapus foto sekali lihat yang tersimpan

*Grup (admin)*
!mute [menit] - kunci grup, hanya admin yang bisa kirim
!unmute - buka kunci grup
!tagall [pesan] - tag semua anggota
!hidetag <pesan> - kirim pesan dan tag diam-diam
!senyap / !aktif - bot diam / aktif lagi di chat ini

*Tabungan*
!masuk <jumlah> [ket] | !keluar <jumlah> [ket]
!saldo | !riwayat
Contoh: !masuk 50rb gaji, !keluar 1,5jt sewa

*Lainnya*
!hitung 12*(3+4) | !qr <teks> | !dadu | !koin | !acak a,b,c
!ping | !waktu`;

async function mulai() {
  const { state, saveCreds } = await useMultiFileAuthState('sesi');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger });
  sock.ev.on('creds.update', saveCreds);

  let sudahMinta = false;
  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (qr && !sock.authState.creds.registered && !sudahMinta) {
      sudahMinta = true;
      if (!NOMOR) { console.log('Isi nomor. Contoh: node index.js 62812xxxxxxx'); process.exit(1); }
      try {
        const kode = await sock.requestPairingCode(NOMOR);
        console.log('\nKODE PAIRING:', kode);
        console.log('WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon saja\n');
      } catch (e) { console.log('Gagal minta kode:', e?.message || e); }
    }
    if (connection === 'open') console.log('Bot siap!');
    if (connection === 'close') {
      const status = lastDisconnect?.error?.output?.statusCode;
      console.log('Terputus, kode:', status);
      if (status === DisconnectReason.loggedOut) console.log('Hapus folder sesi lalu jalankan ulang.');
      else mulai();
    }
  });

  // Cari media: di pesan ini, di pesan yang di-reply, atau foto sekali lihat terakhir
  async function ambilMedia(m, isi) {
    const jenisDari = (x) =>
      x?.imageMessage ? 'gambar' : x?.videoMessage ? 'video' : x?.stickerMessage ? 'stiker' : null;
    const langsung = jenisDari(isi);
    if (langsung) return { jenis: langsung, buf: await unduh(sock, m) };

    const ctx = isi?.extendedTextMessage?.contextInfo;
    if (ctx?.stanzaId) {
      if (cache.has(ctx.stanzaId) && fs.existsSync(cache.get(ctx.stanzaId)))
        return { jenis: 'gambar', buf: fs.readFileSync(cache.get(ctx.stanzaId)) };
      const q = buka(ctx.quotedMessage);
      const jenis = jenisDari(q);
      if (jenis) {
        const buf = await unduh(sock, {
          key: { remoteJid: m.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant },
          message: ctx.quotedMessage,
        });
        return { jenis, buf };
      }
    }
    const p = terakhir.get(m.key.remoteJid);
    return p && fs.existsSync(p) ? { jenis: 'gambar', buf: fs.readFileSync(p) } : null;
  }

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        if (!m.message) continue;
        const jid = m.key.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;
        const isi = buka(m.message);

        // Simpan otomatis foto sekali lihat yang masuk
        if (!m.key.fromMe && isi?.imageMessage && sekaliLihat(m.message, isi)) {
          const buf = await unduh(sock, m);
          const file = `${SIMPAN}/${Date.now()}_${m.key.id}.jpg`;
          fs.writeFileSync(file, buf);
          cache.set(m.key.id, file);
          terakhir.set(jid, file);
          console.log('Foto sekali lihat tersimpan:', file);
        }

        const teksAsli = (
          isi?.conversation || isi?.extendedTextMessage?.text || isi?.imageMessage?.caption || isi?.videoMessage?.caption || ''
        ).trim();
        if (!teksAsli.startsWith('!')) continue;
        if (!IZIN_SEMUA && !m.key.fromMe) continue;

        const [kata, ...sisa] = teksAsli.split(/\s+/);
        const cmd = kata.slice(1).toLowerCase();
        let arg = sisa.join(' ').trim();
        // Kalau argumen kosong, ambil dari pesan yang di-reply (misalnya link)
        if (!arg) {
          const q = buka(isi?.extendedTextMessage?.contextInfo?.quotedMessage);
          arg = (q?.conversation || q?.extendedTextMessage?.text || '').trim();
        }

        const grup = jid.endsWith('@g.us');
        const kirim = (t, extra = {}) => sock.sendMessage(jid, { text: t, ...extra }, { quoted: m });

        // Mode senyap
        if (senyap.has(jid) && cmd !== 'aktif') continue;

        switch (cmd) {
          case 'menu': case 'help': case 'bantuan':
            await kirim(MENU); break;
          case 'ping':
            await kirim('pong'); break;
          case 'waktu':
            await kirim(new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB'); break;

          // ===== UNDUH VIDEO =====
          case 'dl': case 'video': case 'tiktok': case 'tt': case 'ig': case 'instagram':
          case 'yt': case 'youtube': case 'fb': case 'facebook': case 'twitter': case 'x': {
            if (!urlAman(arg)) { await kirim('Kirim link yang benar. Contoh: !dl https://vt.tiktok.com/xxxx'); break; }
            if (aktif >= MAKS_BERSAMAAN) { await kirim('Bot sedang sibuk, coba lagi sebentar.'); break; }
            aktif++;
            let hasil;
            try {
              await kirim('Mengunduh video...');
              hasil = await ambil(arg, false);
              const ukuran = fs.statSync(hasil.file).size / 1048576;
              if (ukuran > MAKS_MB) throw new Error('File terlalu besar.');
              const pesan = ukuran > 60
                ? { document: { url: hasil.file }, mimetype: 'video/mp4', fileName: `${hasil.judul.slice(0, 60)}.mp4` }
                : { video: { url: hasil.file }, caption: hasil.judul };
              await sock.sendMessage(jid, pesan, { quoted: m });
            } finally { aktif--; hapus(hasil?.file); }
            break;
          }

          // ===== UNDUH SUARA / MUSIK =====
          case 'mp3': case 'audio': case 'ytmp3': case 'music': case 'play': case 'lagu': case 'putar': {
            let sumber = arg;
            if (cmd === 'putar') {
              const daftar = favorit[jid] || [];
              const no = parseInt(arg, 10);
              if (!no || !daftar[no - 1]) { await kirim('Pilih nomor dari !playlist. Contoh: !putar 1'); break; }
              sumber = daftar[no - 1].sumber;
            }
            if (!sumber) { await kirim('Kirim link atau judul lagu.\nContoh: !music https://youtu.be/xxxx\natau: !music payung teduh akad'); break; }
            if ((cmd === 'mp3' || cmd === 'audio' || cmd === 'ytmp3') && !urlAman(sumber)) { await kirim('Kirim link yang benar. Untuk cari judul, pakai !music.'); break; }
            if (aktif >= MAKS_BERSAMAAN) { await kirim('Bot sedang sibuk, coba lagi sebentar.'); break; }
            aktif++;
            let hasil;
            try {
              await kirim('Mencari dan mengunduh lagu...');
              const final = /^ytsearch1:/.test(sumber) ? sumber : await sumberMusik(sumber);
              hasil = await ambil(final, true);
              musikTerakhir.set(jid, { judul: hasil.judul, sumber: hasil.link || final });
              await kirim(`${hasil.judul}${hasil.durasi ? '\nDurasi: ' + hasil.durasi : ''}\nKetik !fav untuk simpan ke playlist.`);
              await sock.sendMessage(jid, {
                audio: { url: hasil.file }, mimetype: 'audio/mpeg', fileName: `${hasil.judul.slice(0, 60)}.mp3`,
              }, { quoted: m });
            } finally { aktif--; hapus(hasil?.file); }
            break;
          }

          // ===== PLAYLIST =====
          case 'fav': {
            const t = musikTerakhir.get(jid);
            if (!t) { await kirim('Belum ada lagu. Putar dulu dengan !music.'); break; }
            favorit[jid] = favorit[jid] || [];
            if (favorit[jid].some((x) => x.sumber === t.sumber)) { await kirim('Lagu itu sudah ada di playlist.'); break; }
            favorit[jid].push(t); tulis('favorit', favorit);
            await kirim(`Ditambahkan ke playlist (no ${favorit[jid].length}): ${t.judul}`);
            break;
          }
          case 'playlist': {
            const daftar = favorit[jid] || [];
            await kirim(daftar.length
              ? 'Playlist:\n' + daftar.map((x, i) => `${i + 1}. ${x.judul}`).join('\n') + '\n\nPutar: !putar <no>'
              : 'Playlist kosong. Putar lagu dengan !music lalu ketik !fav.');
            break;
          }
          case 'hapusfav': {
            const daftar = favorit[jid] || [];
            const no = parseInt(arg, 10);
            if (!no || !daftar[no - 1]) { await kirim('Contoh: !hapusfav 2'); break; }
            const [dibuang] = daftar.splice(no - 1, 1); tulis('favorit', favorit);
            await kirim('Dihapus: ' + dibuang.judul);
            break;
          }

          // ===== STIKER & FOTO =====
          case 'stiker': case 'sticker': case 's': {
            const md = await ambilMedia(m, isi);
            if (!md || md.jenis === 'stiker') { await kirim('Reply foto/video dengan !stiker, atau kirim foto dengan keterangan !stiker.'); break; }
            const webp = await bikinStiker(md.buf, md.jenis === 'video');
            await sock.sendMessage(jid, { sticker: webp }, { quoted: m });
            break;
          }
          case 'gambar': case 'toimg': {
            const md = await ambilMedia(m, isi);
            if (!md) { await kirim('Reply foto/stiker dengan perintah ini.'); break; }
            const buf = md.jenis === 'stiker' ? await sharp(md.buf).png().toBuffer() : md.buf;
            await sock.sendMessage(jid, { image: buf }, { quoted: m });
            break;
          }
          case 'unduh': {
            const md = await ambilMedia(m, isi);
            if (!md || md.jenis !== 'gambar') { await kirim('Reply foto dengan !unduh.'); break; }
            await sock.sendMessage(jid, { document: md.buf, mimetype: 'image/jpeg', fileName: `foto_${Date.now()}.jpg` }, { quoted: m });
            break;
          }
          case 'hapus': {
            for (const f of fs.readdirSync(SIMPAN)) hapus(`${SIMPAN}/${f}`);
            cache.clear(); terakhir.clear();
            await kirim('Foto tersimpan sudah dihapus.');
            break;
          }

          // ===== GRUP =====
          case 'mute': case 'unmute': case 'tagall': case 'hidetag': case 'senyap': case 'aktif': {
            if (!grup) { await kirim('Perintah ini hanya untuk grup.'); break; }
            const g = await infoGrup(sock, jid, m);
            if (!g.pengirimAdmin) { await kirim('Hanya admin grup yang bisa memakai perintah ini.'); break; }

            if (cmd === 'senyap') {
              senyap.add(jid); tulis('senyap', [...senyap]);
              await kirim('Bot diam di grup ini. Ketik !aktif untuk menyalakan lagi.');
            } else if (cmd === 'aktif') {
              senyap.delete(jid); tulis('senyap', [...senyap]);
              await kirim('Bot aktif lagi.');
            } else if (cmd === 'mute' || cmd === 'unmute') {
              if (!g.botAdmin) { await kirim('Jadikan nomor bot sebagai admin dulu.'); break; }
              if (cmd === 'mute') {
                await sock.groupSettingUpdate(jid, 'announcement');
                const menit = parseInt(arg, 10);
                if (menit > 0 && menit <= 1440) {
                  setTimeout(() => sock.groupSettingUpdate(jid, 'not_announcement').catch(() => {}), menit * 60000);
                  await kirim(`Grup dikunci ${menit} menit. Hanya admin yang bisa kirim pesan.`);
                } else {
                  await kirim('Grup dikunci. Hanya admin yang bisa kirim pesan. Ketik !unmute untuk membuka.');
                }
              } else {
                await sock.groupSettingUpdate(jid, 'not_announcement');
                await kirim('Grup dibuka. Semua anggota bisa kirim pesan.');
              }
            } else {
              const ids = g.meta.participants.map((p) => p.id);
              if (cmd === 'tagall') {
                const daftar = ids.map((id) => '@' + norm(id)).join(' ');
                await kirim((arg ? arg + '\n\n' : 'Perhatian semua!\n\n') + daftar, { mentions: ids });
              } else {
                if (!arg) { await kirim('Contoh: !hidetag rapat jam 8'); break; }
                await kirim(arg, { mentions: ids });
              }
            }
            break;
          }

          // ===== TABUNGAN =====
          case 'masuk': case 'keluar': {
            const [angka, ...ket] = arg.split(/\s+/);
            const n = parseUang(angka);
            if (!n) { await kirim(`Contoh: !${cmd} 50rb makan siang`); break; }
            tabungan[jid] = tabungan[jid] || [];
            tabungan[jid].push({ t: Date.now(), jenis: cmd, jumlah: n, ket: ket.join(' ') });
            tulis('tabungan', tabungan);
            const sal = tabungan[jid].reduce((a, x) => a + (x.jenis === 'masuk' ? x.jumlah : -x.jumlah), 0);
            await kirim(`${cmd === 'masuk' ? 'Pemasukan' : 'Pengeluaran'} ${rupiah(n)} tercatat.\nSaldo: ${rupiah(sal)}`);
            break;
          }
          case 'saldo': {
            const d = tabungan[jid] || [];
            const masuk = d.filter((x) => x.jenis === 'masuk').reduce((a, x) => a + x.jumlah, 0);
            const keluar = d.filter((x) => x.jenis === 'keluar').reduce((a, x) => a + x.jumlah, 0);
            await kirim(`Pemasukan: ${rupiah(masuk)}\nPengeluaran: ${rupiah(keluar)}\n*Saldo: ${rupiah(masuk - keluar)}*`);
            break;
          }
          case 'riwayat': {
            const d = (tabungan[jid] || []).slice(-10);
            await kirim(d.length
              ? '10 catatan terakhir:\n' + d.map((x) =>
                `${new Date(x.t).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta' })} ${x.jenis === 'masuk' ? '+' : '-'}${rupiah(x.jumlah)} ${x.ket}`.trim()).join('\n')
              : 'Belum ada catatan.');
            break;
          }

          // ===== LAINNYA =====
          case 'hitung':
            await kirim(`${arg} = ${hitung(arg)}`); break;
          case 'qr': {
            if (!arg) { await kirim('Contoh: !qr https://contoh.com'); break; }
            const png = await QRCode.toBuffer(arg, { width: 512, margin: 2 });
            await sock.sendMessage(jid, { image: png, caption: 'QR code' }, { quoted: m });
            break;
          }
          case 'dadu':
            await kirim('Dadu: ' + (1 + Math.floor(Math.random() * 6))); break;
          case 'koin':
            await kirim(Math.random() < 0.5 ? 'Angka' : 'Gambar'); break;
          case 'acak': {
            const pilihan = arg.split(',').map((s) => s.trim()).filter(Boolean);
            await kirim(pilihan.length > 1 ? 'Terpilih: ' + pilihan[Math.floor(Math.random() * pilihan.length)] : 'Contoh: !acak nasi, mie, roti');
            break;
          }
          default:
            break;
        }
      } catch (e) {
        console.log('Error:', e?.message || e);
        try { await sock.sendMessage(m.key.remoteJid, { text: 'Gagal: ' + (e?.message || e) }, { quoted: m }); } catch {}
      }
    }
  });
}

mulai();
