import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  downloadContentFromMessage,
} from 'baileys';
import pino from 'pino';
let sharp = null;
try { sharp = (await import('sharp')).default; } catch (e) { console.log('[INFO] sharp tidak bisa dipakai, fitur gambar dimatikan'); sharp = () => { console.log(new Error('SHARP DIPANGGIL').stack); throw new Error('Fitur gambar tidak tersedia'); }; }
process.on('unhandledRejection', (e) => console.log('[ERROR]', e?.message || e));
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';

// ============ PENGATURAN ============
// Nomor WhatsApp untuk login pertama kali: node index.js 62812xxxxxxx
const NOMOR = (process.argv[2] || '').replace(/\D/g, '');
// true  = siapa pun yang chat ke nomor bot bisa memakai perintah
// false = hanya kamu sendiri (lewat chat ke diri sendiri / grup)
const IZIN_SEMUA = true;
const MAKS_MB = 90;                 // batas ukuran unduhan
const MAKS_DURASI_MP3 = 15 * 60;    // detik
const MAKS_BERSAMAAN = 2;           // unduhan yang boleh jalan bersamaan
const MAKS_SEKALI_LIHAT = 100;      // jumlah media sekali lihat yang disimpan (yang lama dihapus otomatis)
const KOTA_BAWAAN = 'Surabaya';     // dipakai !cuaca dan !sholat kalau tanpa nama kota
// ====================================

const logger = pino({ level: 'warn' });

// Semua folder dihitung dari lokasi index.js, jadi bot tetap jalan dari folder mana pun
const DIR = path.dirname(fileURLToPath(import.meta.url));
const p = (...x) => path.join(DIR, ...x);
const TMP = p('unduhan'), SIMPAN = p('tersimpan'), DATA = p('data');
const COOKIES = p('cookies.txt');
for (const d of [TMP, SIMPAN, DATA]) fs.mkdirSync(d, { recursive: true });
for (const f of fs.readdirSync(TMP)) { try { fs.unlinkSync(path.join(TMP, f)); } catch {} } // sisa unduhan lama

// ---------- penyimpanan sederhana (JSON) ----------
const muat = (nama, awal) => {
  try { return JSON.parse(fs.readFileSync(`${DATA}/${nama}.json`, 'utf8')); } catch { return awal; }
};
const tulis = (nama, nilai) => fs.writeFileSync(`${DATA}/${nama}.json`, JSON.stringify(nilai, null, 2));
const tabungan = muat('tabungan', {});
const catatan = muat('catatan', {});
const senyap = new Set(muat('senyap', []));
const pengaturanGrup = muat('grup', { welcome: [], antilink: [] });
const welcome = new Set(pengaturanGrup.welcome || []);
const antilink = new Set(pengaturanGrup.antilink || []);
const simpanGrup = () => tulis('grup', { welcome: [...welcome], antilink: [...antilink] });
const pengingat = muat('pengingat', []);
// Indeks media sekali lihat: tetap ada walau bot dimatikan lalu dinyalakan lagi
const sekaliIdx = muat('sekali', { cache: {}, terakhir: {}, urutan: [] });
sekaliIdx.cache ||= {}; sekaliIdx.terakhir ||= {};
sekaliIdx.urutan ||= Object.keys(sekaliIdx.cache);
const simpanIdx = () => tulis('sekali', sekaliIdx);
// Catatan untuk !cek, supaya mudah mencari tahu kalau media sekali lihat tidak tertangkap
const infoSekali = { masuk: 0, tersimpan: 0, gagal: 0, tertunda: 0, galat: '' };

// ---------- alat bantu ----------
const hapus = (...berkas) => berkas.forEach((f) => { try { if (f) fs.unlinkSync(f); } catch {} });
const norm = (j) => (j || '').split('@')[0].split(':')[0];
const rupiah = (n) => 'Rp' + Math.round(n).toLocaleString('id-ID');
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36';

// Acak yang TIDAK mengulang hasil sebelumnya untuk kunci yang sama (mis. chat + isi perintah)
const hasilTerakhir = new Map();
function acakBeda(kunci, buat) {
  if (hasilTerakhir.size > 2000) hasilTerakhir.clear();
  const lalu = hasilTerakhir.get(kunci);
  let v = buat();
  for (let i = 0; i < 20 && v === lalu; i++) v = buat();
  hasilTerakhir.set(kunci, v);
  return v;
}
const acakDari = (arr, kunci = '') => arr[acakBeda('pilih|' + kunci + '|' + arr.length, () => Math.floor(Math.random() * arr.length))];

async function ambilJSON(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('Layanan menjawab HTTP ' + r.status);
  return r.json();
}
// "1.000", "1,5", "250" -> angka
function angkaBebas(s) {
  const t = String(s).trim();
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) return parseFloat(t.replace(/\./g, ''));
  return parseFloat(t.replace(',', '.'));
}

// Membuka bungkusan pesan (sekali lihat, pesan sementara, dll) dan mencatat apakah sekali lihat
function bukaInfo(msg) {
  let x = msg, sekali = false;
  for (let i = 0; i < 6; i++) {
    const v = x?.viewOnceMessage?.message || x?.viewOnceMessageV2?.message || x?.viewOnceMessageV2Extension?.message;
    const w = x?.ephemeralMessage?.message || x?.documentWithCaptionMessage?.message;
    if (v) { sekali = true; x = v; continue; }
    if (w) { x = w; continue; }
    break;
  }
  if (x?.imageMessage?.viewOnce || x?.videoMessage?.viewOnce || x?.audioMessage?.viewOnce) sekali = true;
  return { isi: x, sekali };
}
const buka = (msg) => bukaInfo(msg).isi;
const NODE = { gambar: 'imageMessage', video: 'videoMessage', audio: 'audioMessage', stiker: 'stickerMessage' };
const TIPE = { gambar: 'image', video: 'video', audio: 'audio', stiker: 'sticker' };
const jenisDari = (x) =>
  x?.imageMessage ? 'gambar' : x?.videoMessage ? 'video' : x?.stickerMessage ? 'stiker' : x?.audioMessage ? 'audio' : null;

// Unduh media: cara biasa dulu, kalau gagal pakai cara langsung dari isi pesan
async function unduhMedia(sock, pesan, isi) {
  try {
    return await downloadMediaMessage(pesan, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
  } catch (e1) {
    const jenis = jenisDari(isi);
    const node = jenis && isi[NODE[jenis]];
    if (!node) throw e1;
    try {
      const aliran = await downloadContentFromMessage(node, TIPE[jenis]);
      const potongan = [];
      for await (const c of aliran) potongan.push(c);
      const buf = Buffer.concat(potongan);
      if (!buf.length) throw e1;
      return buf;
    } catch { throw e1; }
  }
}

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
const tiktok = (u) => { try { return /(^|\.)tiktok\.com$/i.test(new URL(u).hostname); } catch { return false; } };

// ---------- menjalankan program luar (yt-dlp, ffmpeg) ----------
function jalankan(cmd, args, timeout = 5 * 60 * 1000) {
  return new Promise((ok, gagal) => {
    execFile(cmd, args, { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') return gagal(new Error(`${path.basename(cmd)} belum terpasang`));
        const pesan = (stderr || err.message).split('\n').map((s) => s.trim()).filter(Boolean).slice(-2).join(' ');
        return gagal(new Error(pesan || 'Perintah gagal'));
      }
      ok(stdout);
    });
  });
}

// Cari yt-dlp; kalau belum ada, unduh sendiri (Linux/Codespaces)
let YTDLP = null;
const ytdlpSiap = siapkanYtdlp();
async function siapkanYtdlp() {
  const lokal = p('bin', 'yt-dlp');
  const bisa = (cmd) => jalankan(cmd, ['--version'], 20000).then(() => true).catch(() => false);
  try {
    if (fs.existsSync(lokal) && await bisa(lokal)) return (YTDLP = lokal);
    if (await bisa('yt-dlp')) return (YTDLP = 'yt-dlp');
    if (process.platform === 'linux') {
      console.log('yt-dlp belum ada, mengunduh otomatis...');
      const nama = process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
      const r = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${nama}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      fs.mkdirSync(p('bin'), { recursive: true });
      hapus(lokal);
      fs.writeFileSync(lokal, Buffer.from(await r.arrayBuffer()));
      fs.chmodSync(lokal, 0o755);
      if (await bisa(lokal)) { console.log('yt-dlp terpasang.'); return (YTDLP = lokal); }
    }
  } catch (e) { console.log('Gagal menyiapkan yt-dlp:', e?.message || e); }
  console.log('PERINGATAN: yt-dlp tidak tersedia. Jalankan: bash setup.sh (Termux: pkg install yt-dlp)');
  return null;
}
let FFMPEG = false;
jalankan('ffmpeg', ['-version'], 10000).then(() => { FFMPEG = true; }).catch(() => {
  console.log('PERINGATAN: ffmpeg belum terpasang. Stiker video & MP3 butuh ini. Jalankan: bash setup.sh');
});

async function yt(args) {
  await ytdlpSiap;
  if (!YTDLP) throw new Error('yt-dlp belum terpasang. Jalankan: bash setup.sh');
  const dasar = ['--no-playlist', '--no-warnings', ...(fs.existsSync(COOKIES) ? ['--cookies', COOKIES] : [])];
  try {
    return await jalankan(YTDLP, [...dasar, '--js-runtimes', 'node', ...args]);
  } catch (e) {
    // yt-dlp versi lama tidak kenal --js-runtimes
    if (/no such option|unrecognized arguments/i.test(e.message)) return jalankan(YTDLP, [...dasar, ...args]);
    throw e;
  }
}

// Ubah pesan error teknis jadi kalimat yang mudah dipahami
function jelaskan(e) {
  const t = String(e?.message || e);
  if (/yt-dlp belum terpasang/i.test(t)) return 'yt-dlp belum terpasang di server bot. Jalankan: bash setup.sh lalu nyalakan ulang bot.';
  if (/ffmpeg belum terpasang/i.test(t)) return 'ffmpeg belum terpasang di server bot. Jalankan: bash setup.sh';
  if (/sign in to confirm|not a bot|cookies/i.test(t)) return 'YouTube memblokir server bot (butuh cookies.txt). Coba link dari TikTok, Instagram, Facebook, atau X.';
  if (/private|login required|not available|unavailable/i.test(t)) return 'Konten privat, dihapus, atau dibatasi, jadi tidak bisa diunduh.';
  if (/timed out|ETIMEDOUT|timeout|aborted/i.test(t)) return 'Waktu habis, coba lagi sebentar lagi.';
  if (/fetch failed/i.test(t)) return 'Gagal terhubung ke layanan di internet, coba lagi nanti.';
  return t;
}

const cariFile = (id) => {
  const f = fs.readdirSync(TMP).find((x) => x.startsWith(id + '.'));
  return f ? `${TMP}/${f}` : null;
};
const idBaru = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

// ---------- TikTok lewat tikwm (utama untuk TikTok, yt-dlp sebagai cadangan) ----------
async function dataTikTok(url) {
  const j = await ambilJSON('https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(url));
  if (j.code !== 0 || !j.data) throw new Error(j.msg || 'TikTok tidak bisa dibaca');
  return j.data;
}
const mutlak = (u) => (/^https?:/i.test(u) ? u : 'https://www.tikwm.com' + u);
async function simpanDariUrl(u, ext) {
  const file = `${TMP}/${idBaru()}.${ext}`;
  const r = await fetch(mutlak(u), { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error('Unduhan gagal, HTTP ' + r.status);
  if (Number(r.headers.get('content-length') || 0) > MAKS_MB * 1048576) throw new Error('File terlalu besar.');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAKS_MB * 1048576) throw new Error('File terlalu besar.');
  fs.writeFileSync(file, buf);
  return file;
}
async function tiktokVideo(url) {
  const d = await dataTikTok(url);
  if (Array.isArray(d.images) && d.images.length) return { fotos: d.images.slice(0, 10), judul: d.title || 'TikTok' };
  const sumber = d.hdplay || d.play;
  if (!sumber) throw new Error('Video TikTok tidak ditemukan');
  return { file: await simpanDariUrl(sumber, 'mp4'), judul: d.title || 'TikTok' };
}
async function tiktokAudio(url) {
  const d = await dataTikTok(url);
  if (!d.music) throw new Error('Musik TikTok tidak ditemukan');
  const judul = [d.music_info?.title, d.music_info?.author].filter(Boolean).join(' - ') || d.title || 'TikTok';
  return { file: await simpanDariUrl(d.music, 'mp3'), judul };
}

// ---------- yt-dlp ----------
async function ambilYtdlp(sumber, audio) {
  const id = idBaru();
  const opsi = audio
    ? ['-x', '--audio-format', 'mp3', '--audio-quality', '2', '--match-filter', `duration<=${MAKS_DURASI_MP3}`]
    : ['-f', 'bv*[height<=720]+ba/b[height<=720]/b', '--merge-output-format', 'mp4'];
  const out = await yt([
    ...opsi, '--max-filesize', `${MAKS_MB}M`,
    '--print', 'before_dl:%(title)s', '--no-simulate',
    '-o', `${TMP}/${id}.%(ext)s`, sumber,
  ]);
  const file = cariFile(id);
  if (!file) {
    throw new Error(audio
      ? `Audio tidak ditemukan atau lebih dari ${MAKS_DURASI_MP3 / 60} menit.`
      : 'Video tidak bisa diunduh (mungkin terlalu besar, privat, atau dibatasi).');
  }
  return { file, judul: (out.split('\n').find(Boolean) || 'Tanpa judul').trim() };
}

async function ambil(sumber, audio) {
  if (tiktok(sumber)) {
    try { return await (audio ? tiktokAudio(sumber) : tiktokVideo(sumber)); }
    catch (e1) {
      try { return await ambilYtdlp(sumber, audio); }
      catch (e2) {
        const j2 = jelaskan(e2);
        throw new Error(j2 === e2.message ? `${j2} (TikTok: ${jelaskan(e1)})` : j2);
      }
    }
  }
  return ambilYtdlp(sumber, audio);
}

// ---------- stiker ----------
async function bikinStikerLama(buf, video) {
  if (!video) {
    return sharp(buf)
      .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp().toBuffer();
  }
  const id = idBaru();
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

// Stiker teks gaya "brat": huruf kecil, rata kiri, agak blur
function bungkus(kata, maks) {
  const baris = []; let cur = '';
  for (let k of kata) {
    while (k.length > maks) {
      if (cur) { baris.push(cur); cur = ''; }
      baris.push(k.slice(0, maks)); k = k.slice(maks);
    }
    if (!cur) cur = k;
    else if ((cur + ' ' + k).length <= maks) cur += ' ' + k;
    else { baris.push(cur); cur = k; }
  }
  if (cur) baris.push(cur);
  return baris;
}
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function tataBrat(teks) {
  const W = 512, PAD = 28, kotak = W - 2 * PAD;
  const kata = teks.toLowerCase().replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  let ukuran = 170, baris = [];
  for (; ukuran >= 24; ukuran -= 4) {
    const maks = Math.max(1, Math.floor(kotak / (ukuran * 0.6)));
    baris = bungkus(kata, maks);
    if (baris.length * ukuran * 1.1 <= kotak) break;
  }
  baris = baris.slice(0, Math.max(1, Math.floor(kotak / (ukuran * 1.1))));
  return { ukuran, baris, PAD, W };
}
async function bikinBrat(teks, hijau) {
  const { ukuran, baris, PAD, W } = tataBrat(teks);
  const bg = hijau ? '#8ACF00' : '#FFFFFF';
  const isi = baris.map((b, i) =>
    `<text x="${PAD}" y="${Math.round(PAD + ukuran * 0.85 + i * ukuran * 1.1)}" font-size="${ukuran}" ` +
    `font-family="Arial Narrow, Arial, Liberation Sans, DejaVu Sans, sans-serif" font-weight="bold" fill="#000">${xml(b)}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}"><rect width="100%" height="100%" fill="${bg}"/>${isi}</svg>`;
  return sharp(Buffer.from(svg)).blur(1.4).webp({ quality: 90 }).toBuffer();
}

// ---------- baca QR dari gambar ----------
async function bacaQR(buf) {
  const { data, info } = await sharp(buf)
    .resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const hasil = jsQR(new Uint8ClampedArray(data), info.width, info.height);
  return hasil?.data || null;
}

// ---------- info grup ----------
async function infoGrup(sock, jid, m) {
  const meta = await sock.groupMetadata(jid);
  const pengirim = [m?.key?.participant, m?.key?.participantAlt].filter(Boolean).map(norm);
  const adminIds = meta.participants.filter((x) => x.admin)
    .flatMap((x) => [x.id, x.lid, x.phoneNumber]).filter(Boolean).map(norm);
  const akuIds = [sock.user?.id, sock.user?.lid].filter(Boolean).map(norm);
  return {
    meta, adminIds, akuIds,
    pengirimAdmin: Boolean(m?.key?.fromMe) || pengirim.some((x) => adminIds.includes(x)),
    botAdmin: akuIds.some((x) => adminIds.includes(x)),
  };
}
// Siapa yang dimaksud: @mention, pesan yang di-reply, atau nomor yang diketik
function targetDari(isi, arg) {
  const c = isi?.extendedTextMessage?.contextInfo;
  if (c?.mentionedJid?.[0]) return c.mentionedJid[0];
  if (c?.participant && c?.stanzaId) return c.participant;
  const d = (arg || '').replace(/\D/g, '');
  return d.length >= 8 ? d + '@s.whatsapp.net' : null;
}

// ---------- konten seru ----------
const KHODAM = [
  ['Macan Putih', 'auranya bikin kucing tetangga hormat'],
  ['Kucing Oren Kebal', 'nggak mempan dimarahin siapa pun'],
  ['Sandal Jepit Sebelah', 'selalu ada, tapi pasangannya entah di mana'],
  ['Kulkas Dua Pintu', 'dingin di luar, penuh isi di dalam'],
  ['Naga Wi-Fi', 'sinyalnya kuat kalau lagi nggak butuh'],
  ['Ayam Geprek Level 5', 'pedas omongannya, manis hatinya'],
  ['Pocong Pakai Hoodie', 'seram tapi tetap stylish'],
  ['Burung Hantu Begadang', 'baru hidup jam 2 pagi'],
  ['Power Bank 1%', 'hampir habis tapi masih berjuang'],
  ['Es Teh Manis Jumbo', 'bikin semua urusan terasa lebih ringan'],
  ['Dinosaurus Rebahan', 'kuat banget, tapi mager'],
  ['Kodok Ngorok Pro Max', 'suaranya terdengar sampai RT sebelah'],
  ['Singa Lagi Healing', 'tenang, tapi jangan diganggu'],
  ['Nasi Padang Dua Bungkus', 'rezeki selalu ngikut'],
  ['Cicak Sakti Mandraguna', 'diam-diam merayap, tahu-tahu sukses'],
  ['Kambing Hitam Nasional', 'sering disalahkan, padahal nggak ngapa-ngapain'],
  ['Kura-kura Ninja Shopee', 'paket datang tiap hari, dompet menangis'],
  ['Semut Rangrang Overthinking', 'kecil tapi mikirnya jauh'],
];
const TRUTH = [
  'Hal paling memalukan yang pernah kamu lakukan di depan gebetan?',
  'Siapa orang terakhir yang kamu stalking di Instagram?',
  'Lagu apa yang kamu dengar diam-diam tapi malu mengaku?',
  'Pernah pura-pura sibuk biar nggak dibalas chatnya? Kapan?',
  'Kebohongan kecil apa yang paling sering kamu bilang?',
  'Apa kebiasaan anehmu yang cuma kamu yang tahu?',
  'Siapa di grup ini yang menurutmu paling lucu, dan kenapa?',
  'Apa hal yang kamu sesali bulan ini?',
  'Kapan terakhir kali kamu nangis, dan gara-gara apa?',
  'Aplikasi apa yang paling bikin kamu lupa waktu?',
];
const DARE = [
  'Kirim voice note nyanyi reff lagu apa saja, 10 detik!',
  'Ganti foto profil jadi foto jelek kamu selama 1 jam.',
  'Kirim selfie ekspresi paling aneh ke grup.',
  'Tulis pantun cinta untuk orang di atas pesanmu.',
  'Ketik pesan berikutnya hanya pakai emoji selama 5 menit.',
  'Kirim stiker paling random yang kamu punya.',
  'Bilang "aku ganteng/cantik banget" lewat voice note.',
  'Ceritakan lelucon terburuk yang kamu tahu.',
  'Tirukan suara hewan pilihan grup lewat voice note.',
];
const SLOT = ['🍒', '🍋', '🍉', '⭐', '7️⃣', '🍇'];
const JAWAB = ['Iya banget 🔥', 'Nggak dulu deh', 'Mungkin', 'Coba tanya lagi nanti', 'Pasti dong!', 'Hmm kayaknya nggak', '50:50 sih', 'Bisa jadi... 👀', 'Jelas nggak 😂', 'Percaya aja sama prosesnya'];
const SUIT = { batu: '🪨', gunting: '✂️', kertas: '📄' };
const MENANG = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };
const BAHASA_TTS = new Set(['id', 'en', 'ja', 'ko', 'ar', 'es', 'fr', 'de', 'ms', 'hi', 'th']);

// ---------- pengingat ----------
let sockAktif = null;
const timers = new Map(); // id pengingat -> timer
function jadwalkan(item) {
  if (timers.has(item.id)) return;
  const jalan = async () => {
    try {
      if (!sockAktif) throw new Error('belum tersambung');
      await sockAktif.sendMessage(item.jid, { text: `⏰ *Pengingat*\n${item.teks}` });
    } catch { timers.set(item.id, setTimeout(jalan, 10000)); return; }
    batalkan(item.id);
  };
  timers.set(item.id, setTimeout(jalan, Math.min(Math.max(0, item.waktu - Date.now()), 2 ** 31 - 1)));
}
function batalkan(id) {
  clearTimeout(timers.get(id)); timers.delete(id);
  const i = pengingat.findIndex((x) => x.id === id);
  if (i >= 0) { pengingat.splice(i, 1); tulis('pengingat', pengingat); }
}
pengingat.forEach(jadwalkan);

// ---------- AI (opsional, butuh kunci API) ----------
async function tanyaAI(pertanyaan) {
  const kunci = process.env.ANTHROPIC_API_KEY;
  if (!kunci) throw new Error('Fitur !ai belum aktif. Isi kunci API dulu: export ANTHROPIC_API_KEY=kunci_kamu lalu nyalakan ulang bot.');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': kunci, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'claude-haiku-5-5',
      max_tokens: 600,
      system: 'Kamu asisten di WhatsApp. Jawab dalam bahasa Indonesia santai tapi sopan, ringkas (maksimal sekitar 150 kata), tanpa format markdown berat.',
      messages: [{ role: 'user', content: pertanyaan }],
    }),
    signal: AbortSignal.timeout(60000),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || 'AI gagal menjawab');
  return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim() || 'AI tidak menjawab.';
}

// ---------- bot ----------
const tebakan = new Map(); // id chat -> { angka, sisa }
let aktif = 0;

const MENU =
`*BOT KEREN* ✨

*📥 Unduh*
!dl <link> - video (TikTok, IG, FB, X, dll)
!mp3 <link> - ambil suaranya jadi MP3
!tomp3 - reply video/VN, jadikan MP3
!short <link> - pendekkan link

*🖼️ Stiker & foto*
!stiker - foto/video jadi stiker
!brat <teks> | !bratijo <teks> - stiker teks gaya brat
!gambar (alias !vo) - stiker/foto/video sekali lihat jadi biasa
!unduh - kirim foto sebagai file kualitas asli
!hapus - hapus media sekali lihat yang tersimpan

*🎲 Seru-seruan*
!khodam <nama> | !jodoh <nama> & <nama> | !rate <apa saja>
!apakah <tanya> | !kapan <tanya> | !truth | !dare
!suit <batu/gunting/kertas> | !tebak | !slot | !dadu | !koin | !acak a,b,c
!polling Pertanyaan | opsi 1 | opsi 2

*🛠️ Berguna*
!ai <tanya> - tanya AI (perlu kunci API)
!tr <kode bahasa> <teks> - terjemahan (contoh: !tr en selamat pagi)
!wiki <kata> | !cuaca [kota] | !sholat [kota]
!kurs [jumlah] <dari> [ke] (contoh: !kurs 10 usd)
!tts [bahasa] <teks> - teks jadi suara
!qr <teks/link> | !qr wifi <nama> <sandi> | !bacaqr
!hitung 12*(3+4) | !patungan <total> <orang> | !pass [panjang]
!catat <teks> | !catatan | !hapuscatat <no/semua>
!ingatkan 10m minum obat | !pengingat | !batalingat <no>
!ping | !waktu | !cek

*👥 Grup (admin)*
!mute [menit] | !unmute | !tagall [pesan] | !hidetag <pesan>
!kick @orang | !promote @orang | !demote @orang | !linkgrup | !infogrup
!antilink on/off | !welcome on/off | !senyap | !aktif

*💰 Tabungan*
!masuk <jumlah> [ket] | !keluar <jumlah> [ket] | !saldo | !riwayat
!undo (batalkan catatan terakhir) | !resetsaldo ya
Contoh: !masuk 50rb gaji, !keluar 1,5jt sewa`;

async function mulai() {
  const { state, saveCreds } = await useMultiFileAuthState(p('sesi'));
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger });
  sockAktif = sock;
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

  // Sambutan anggota baru
  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    try {
      if (action !== 'add' || !welcome.has(id) || senyap.has(id)) return;
      const ids = (participants || []).map((x) => (typeof x === 'string' ? x : x?.id)).filter(Boolean);
      if (!ids.length) return;
      const nama = (await sock.groupMetadata(id).catch(() => null))?.subject || 'grup ini';
      await sock.sendMessage(id, {
        text: `Selamat datang ${ids.map((x) => '@' + norm(x)).join(' ')} di *${nama}*! 🎉\nJangan lupa baca deskripsi grup ya. Ketik !menu kalau butuh bantuan bot.`,
        mentions: ids,
      });
    } catch (e) { console.log('Gagal kirim sambutan:', e?.message || e); }
  });

  // Simpan media sekali lihat (foto/video/vn) ke folder tersimpan
  async function simpanSekali(m, isi) {
    const jenis = jenisDari(isi);
    if (!jenis || jenis === 'stiker') return;
    const buf = await unduhMedia(sock, m, isi);
    const ext = { gambar: 'jpg', video: 'mp4', audio: 'ogg' }[jenis];
    const file = `${SIMPAN}/${Date.now()}_${m.key.id}.${ext}`;
    fs.writeFileSync(file, buf);
    const item = { file, jenis };
    sekaliIdx.cache[m.key.id] = item;
    sekaliIdx.terakhir[m.key.remoteJid] = item;
    sekaliIdx.urutan.push(m.key.id);
    while (sekaliIdx.urutan.length > MAKS_SEKALI_LIHAT) { // buang yang paling lama
      const lama = sekaliIdx.urutan.shift();
      hapus(sekaliIdx.cache[lama]?.file);
      delete sekaliIdx.cache[lama];
    }
    simpanIdx();
    console.log(`Sekali lihat (${jenis}) tersimpan:`, path.basename(file), `${(buf.length / 1024).toFixed(0)} KB`);
  }
  const bacaItem = (item) =>
    item && fs.existsSync(item.file) ? { jenis: item.jenis, buf: fs.readFileSync(item.file) } : null;

  // Cari media: di pesan ini, di pesan yang di-reply, atau media sekali lihat terakhir
  async function ambilMedia(m, isi) {
    const langsung = jenisDari(isi);
    if (langsung) return { jenis: langsung, buf: await unduhMedia(sock, m, isi) };

    const ctx = isi?.extendedTextMessage?.contextInfo;
    if (ctx?.stanzaId) {
      const dariCache = bacaItem(sekaliIdx.cache[ctx.stanzaId]);
      if (dariCache) return dariCache;
      const kutip = buka(ctx.quotedMessage);
      const jenis = jenisDari(kutip);
      if (jenis) {
        try {
          const buf = await unduhMedia(sock, {
            key: { remoteJid: m.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant },
            message: ctx.quotedMessage,
          }, kutip);
          return { jenis, buf };
        } catch (e) { console.log('Gagal unduh media yang di-reply:', e?.message || e); }
      }
    }
    return bacaItem(sekaliIdx.terakhir[m.key.remoteJid]);
  }

  const sudahResend = new Set();
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        const jid = m.key?.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;

        // Pesan yang belum bisa dibuka ("Menunggu pesan ini"): minta kirim ulang dari HP (sekali per pesan)
        if (!m.message) {
          if (m.messageStubType === 2 && !m.key.fromMe && !sudahResend.has(m.key.id)) {
            sudahResend.add(m.key.id);
            infoSekali.tertunda++;
            console.log('Pesan belum bisa dibuka, meminta kirim ulang:', m.key.id);
            try { if (typeof sock.requestPlaceholderResend === 'function') await sock.requestPlaceholderResend(m.key); } catch {}
          }
          continue;
        }
        const { isi, sekali } = bukaInfo(m.message);

        // Simpan otomatis media sekali lihat yang masuk (error-nya tidak ikut dikirim ke chat)
        if (!m.key.fromMe && sekali) {
          infoSekali.masuk++;
          try { await simpanSekali(m, isi); infoSekali.tersimpan++; }
          catch (e) {
            infoSekali.gagal++; infoSekali.galat = String(e?.message || e);
            console.log('Gagal menyimpan media sekali lihat:', infoSekali.galat);
          }
        }

        const teksAsli = (
          isi?.conversation || isi?.extendedTextMessage?.text || isi?.imageMessage?.caption || isi?.videoMessage?.caption || ''
        ).trim();
        const grup = jid.endsWith('@g.us');

        // Anti-link grup WhatsApp
        if (grup && !m.key.fromMe && antilink.has(jid) && /chat\.whatsapp\.com\//i.test(teksAsli)) {
          const g = await infoGrup(sock, jid, m);
          if (!g.pengirimAdmin && g.botAdmin) {
            await sock.sendMessage(jid, { delete: m.key });
            const pengirim = m.key.participant;
            await sock.sendMessage(jid, {
              text: `Link grup tidak diizinkan di sini${pengirim ? ', @' + norm(pengirim) : ''}.`,
              mentions: pengirim ? [pengirim] : [],
            });
            continue;
          }
        }

        if (!teksAsli.startsWith('!')) continue;
        if (!IZIN_SEMUA && !m.key.fromMe) continue;

        const [kata, ...sisa] = teksAsli.split(/\s+/);
        const cmd = kata.slice(1).toLowerCase();
        let arg = sisa.join(' ').trim();
        // Teks dari pesan yang di-reply (misalnya link atau kalimat)
        const kutipTeks = (() => {
          const q = buka(isi?.extendedTextMessage?.contextInfo?.quotedMessage);
          return (q?.conversation || q?.extendedTextMessage?.text || q?.imageMessage?.caption || q?.videoMessage?.caption || '').trim();
        })();
        if (!arg) arg = kutipTeks;

        const kirim = (t, extra = {}) => sock.sendMessage(jid, { text: t, ...extra }, { quoted: m });
        const kunci = `${jid}|${cmd}|${arg.toLowerCase()}`;

        // Mode senyap
        if (senyap.has(jid) && cmd !== 'aktif') continue;

        switch (cmd) {
          case 'menu': case 'help': case 'bantuan':
            await kirim(MENU); break;
          case 'ping':
            await kirim('pong 🏓'); break;
          case 'waktu':
            await kirim(new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB'); break;
          case 'cek': {
            await ytdlpSiap;
            let versi = '-';
            if (YTDLP) versi = (await jalankan(YTDLP, ['--version'], 20000).catch(() => '?')).trim();
            await kirim(
              `*Status bot*\nyt-dlp: ${YTDLP ? 'ada (' + versi + ')' : 'TIDAK ADA, jalankan bash setup.sh'}\n` +
              `ffmpeg: ${FFMPEG ? 'ada' : 'TIDAK ADA, jalankan bash setup.sh'}\n` +
              `cookies.txt: ${fs.existsSync(COOKIES) ? 'ada' : 'tidak ada (hanya perlu untuk YouTube)'}\n` +
              `Fitur !ai: ${process.env.ANTHROPIC_API_KEY ? 'aktif' : 'belum aktif'}\n\n` +
              `*Media sekali lihat*\nTersimpan sekarang: ${Object.keys(sekaliIdx.cache).length}\n` +
              `Sejak bot menyala: masuk ${infoSekali.masuk}, berhasil ${infoSekali.tersimpan}, gagal ${infoSekali.gagal}, tertunda ${infoSekali.tertunda}` +
              (infoSekali.galat ? `\nGalat terakhir: ${infoSekali.galat}` : ''));
            break;
          }

          // ===== MUSIK (sudah dihapus) =====
          case 'music': case 'play': case 'lagu': case 'putar': case 'fav': case 'playlist': case 'hapusfav':
            await kirim('Fitur musik sudah dihapus. Untuk ambil suara dari link TikTok/Instagram/dll, pakai !mp3 <link>.'); break;

          // ===== UNDUH VIDEO =====
          case 'dl': case 'video': case 'tiktok': case 'tt': case 'ig': case 'instagram':
          case 'yt': case 'youtube': case 'fb': case 'facebook': case 'twitter': case 'x': {
            if (!urlAman(arg)) { await kirim('Kirim link yang benar. Contoh: !dl https://vt.tiktok.com/xxxx'); break; }
            if (aktif >= MAKS_BERSAMAAN) { await kirim('Bot sedang sibuk, coba lagi sebentar.'); break; }
            aktif++;
            let hasil;
            try {
              await kirim('Mengunduh video... ⏳');
              hasil = await ambil(arg, false);
              if (hasil.fotos) { // TikTok berupa slide foto
                for (const [i, u] of hasil.fotos.entries())
                  await sock.sendMessage(jid, { image: { url: mutlak(u) }, caption: i === 0 ? hasil.judul : '' }, { quoted: m });
              } else {
                const ukuran = fs.statSync(hasil.file).size / 1048576;
                if (ukuran > MAKS_MB) throw new Error('File terlalu besar.');
                const pesan = ukuran > 60
                  ? { document: { url: hasil.file }, mimetype: 'video/mp4', fileName: `${hasil.judul.slice(0, 60)}.mp4` }
                  : { video: { url: hasil.file }, caption: hasil.judul };
                await sock.sendMessage(jid, pesan, { quoted: m });
              }
            } finally { aktif--; hapus(hasil?.file); }
            break;
          }

          // ===== AMBIL SUARA =====
          case 'mp3': case 'audio': case 'ytmp3': {
            if (!urlAman(arg)) { await kirim('Kirim link yang benar. Contoh: !mp3 https://vt.tiktok.com/xxxx'); break; }
            if (aktif >= MAKS_BERSAMAAN) { await kirim('Bot sedang sibuk, coba lagi sebentar.'); break; }
            aktif++;
            let hasil;
            try {
              await kirim('Mengambil suara... 🎧');
              hasil = await ambil(arg, true);
              await sock.sendMessage(jid, {
                audio: { url: hasil.file }, mimetype: 'audio/mpeg', fileName: `${hasil.judul.slice(0, 60)}.mp3`,
              }, { quoted: m });
            } finally { aktif--; hapus(hasil?.file); }
            break;
          }
          case 'tomp3': case 'tovn': {
            const md = await ambilMedia(m, isi);
            if (!md || (md.jenis !== 'video' && md.jenis !== 'audio')) { await kirim('Reply video atau voice note dengan !tomp3.'); break; }
            const masuk = `${TMP}/${idBaru()}.bin`, keluar = masuk.replace('.bin', '.mp3');
            fs.writeFileSync(masuk, md.buf);
            try {
              await jalankan('ffmpeg', ['-y', '-i', masuk, '-vn', '-codec:a', 'libmp3lame', '-q:a', '2', keluar]);
              await sock.sendMessage(jid, { audio: { url: keluar }, mimetype: 'audio/mpeg', fileName: 'audio.mp3' }, { quoted: m });
            } finally { hapus(masuk, keluar); }
            break;
          }
          case 'short': case 'shortlink': {
            if (!urlAman(arg)) { await kirim('Contoh: !short https://link-yang-panjang.com/abc'); break; }
            const r = await fetch('https://is.gd/create.php?format=simple&url=' + encodeURIComponent(arg),
              { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
            const t = (await r.text()).trim();
            await kirim(r.ok && /^https?:/i.test(t) ? `Link pendek: ${t}` : 'Gagal memendekkan link itu.');
            break;
          }

          // ===== STIKER & FOTO =====
          case 'stiker': case 'sticker': case 's': {
            const md = await ambilMedia(m, isi);
            if (!md || (md.jenis !== 'gambar' && md.jenis !== 'video')) { await kirim('Reply foto/video dengan !stiker, atau kirim foto dengan keterangan !stiker.'); break; }
            const webp = await bikinStiker(md.buf, md.jenis === 'video');
            await sock.sendMessage(jid, { sticker: webp }, { quoted: m });
            break;
          }
          case 'brat': case 'bratijo': {
            const teks = arg.slice(0, 200);
            if (!teks) { await kirim(`Contoh: !${cmd} aku capek tapi kuat`); break; }
            await sock.sendMessage(jid, { sticker: await bikinBrat(teks, cmd === 'bratijo') }, { quoted: m });
            break;
          }
          case 'gambar': case 'toimg': case 'vo': case 'buka': {
            const md = await ambilMedia(m, isi);
            if (!md) { await kirim('Belum ada media yang tersimpan. Reply stiker/foto/video sekali lihat dengan perintah ini. Cek !cek kalau media sekali lihat tidak tertangkap.'); break; }
            if (md.jenis === 'stiker') await sock.sendMessage(jid, { image: await sharp(md.buf).png().toBuffer() }, { quoted: m });
            else if (md.jenis === 'video') await sock.sendMessage(jid, { video: md.buf, mimetype: 'video/mp4' }, { quoted: m });
            else if (md.jenis === 'audio') await sock.sendMessage(jid, { audio: md.buf, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: m });
            else await sock.sendMessage(jid, { image: md.buf }, { quoted: m });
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
            sekaliIdx.cache = {}; sekaliIdx.terakhir = {}; sekaliIdx.urutan = []; simpanIdx();
            await kirim('Media sekali lihat yang tersimpan sudah dihapus.');
            break;
          }

          // ===== GRUP =====
          case 'mute': case 'unmute': case 'tagall': case 'hidetag': case 'senyap': case 'aktif':
          case 'kick': case 'promote': case 'demote': case 'linkgrup': case 'infogrup':
          case 'antilink': case 'welcome': {
            if (!grup) { await kirim('Perintah ini hanya untuk grup.'); break; }
            const g = await infoGrup(sock, jid, m);
            if (!g.pengirimAdmin) { await kirim('Hanya admin grup yang bisa memakai perintah ini.'); break; }
            const butuhBotAdmin = async () => { if (!g.botAdmin) { await kirim('Jadikan nomor bot sebagai admin dulu.'); return true; } return false; };

            if (cmd === 'senyap') {
              senyap.add(jid); tulis('senyap', [...senyap]);
              await kirim('Bot diam di grup ini. Ketik !aktif untuk menyalakan lagi.');
            } else if (cmd === 'aktif') {
              senyap.delete(jid); tulis('senyap', [...senyap]);
              await kirim('Bot aktif lagi.');
            } else if (cmd === 'mute' || cmd === 'unmute') {
              if (await butuhBotAdmin()) break;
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
            } else if (cmd === 'tagall' || cmd === 'hidetag') {
              const ids = g.meta.participants.map((x) => x.id);
              if (cmd === 'tagall') {
                const daftar = ids.map((id) => '@' + norm(id)).join(' ');
                await kirim((arg ? arg + '\n\n' : 'Perhatian semua!\n\n') + daftar, { mentions: ids });
              } else {
                if (!arg) { await kirim('Contoh: !hidetag rapat jam 8'); break; }
                await kirim(arg, { mentions: ids });
              }
            } else if (cmd === 'kick' || cmd === 'promote' || cmd === 'demote') {
              if (await butuhBotAdmin()) break;
              const target = targetDari(isi, sisa.join(' '));
              if (!target) { await kirim(`Tandai orangnya atau reply pesannya. Contoh: !${cmd} @nama`); break; }
              const tn = norm(target);
              if (g.akuIds.includes(tn)) { await kirim('Itu nomor bot sendiri 😅'); break; }
              if (cmd === 'kick' && g.adminIds.includes(tn)) { await kirim('Dia admin. Turunkan dulu jabatannya dengan !demote.'); break; }
              if (cmd === 'promote' && g.adminIds.includes(tn)) { await kirim('Dia sudah admin.'); break; }
              if (cmd === 'demote' && !g.adminIds.includes(tn)) { await kirim('Dia bukan admin.'); break; }
              const aksi = { kick: 'remove', promote: 'promote', demote: 'demote' }[cmd];
              const res = await sock.groupParticipantsUpdate(jid, [target], aksi);
              const status = String(res?.[0]?.status ?? '200');
              await kirim(status === '200'
                ? { kick: 'Sudah dikeluarkan dari grup.', promote: 'Sekarang jadi admin.', demote: 'Sekarang bukan admin lagi.' }[cmd]
                : `Gagal (kode ${status}). Pastikan orangnya masih ada di grup.`);
            } else if (cmd === 'linkgrup') {
              if (await butuhBotAdmin()) break;
              await kirim('https://chat.whatsapp.com/' + await sock.groupInviteCode(jid));
            } else if (cmd === 'infogrup') {
              const adm = g.meta.participants.filter((x) => x.admin).length;
              const dibuat = g.meta.creation ? new Date(g.meta.creation * 1000).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long' }) : '-';
              await kirim(`*${g.meta.subject}*\nAnggota: ${g.meta.participants.length} (admin ${adm})\nDibuat: ${dibuat}` +
                (g.meta.desc ? `\n\nDeskripsi:\n${String(g.meta.desc).slice(0, 500)}` : '') +
                `\n\nAnti-link: ${antilink.has(jid) ? 'aktif' : 'mati'} | Sambutan: ${welcome.has(jid) ? 'aktif' : 'mati'}`);
            } else { // antilink / welcome
              const set = cmd === 'antilink' ? antilink : welcome;
              const nama = cmd === 'antilink' ? 'Anti-link' : 'Sambutan anggota baru';
              const pilih = arg.toLowerCase();
              if (pilih !== 'on' && pilih !== 'off') { await kirim(`Contoh: !${cmd} on  atau  !${cmd} off\nSaat ini: ${set.has(jid) ? 'aktif' : 'mati'}`); break; }
              if (pilih === 'on' && cmd === 'antilink' && await butuhBotAdmin()) break;
              if (pilih === 'on') set.add(jid); else set.delete(jid);
              simpanGrup();
              await kirim(`${nama} ${pilih === 'on' ? 'diaktifkan' : 'dimatikan'}.` +
                (pilih === 'on' && cmd === 'antilink' ? '\nPesan berisi link grup WhatsApp dari non-admin akan dihapus.' : ''));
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
          case 'undo': {
            const d = tabungan[jid] || [];
            if (!d.length) { await kirim('Belum ada catatan untuk dibatalkan.'); break; }
            const x = d.pop(); tulis('tabungan', tabungan);
            await kirim(`Dibatalkan: ${x.jenis === 'masuk' ? '+' : '-'}${rupiah(x.jumlah)} ${x.ket}`.trim());
            break;
          }
          case 'resetsaldo': {
            if (arg.toLowerCase() !== 'ya') { await kirim('Ini menghapus SEMUA catatan tabungan di chat ini. Yakin? Ketik: !resetsaldo ya'); break; }
            delete tabungan[jid]; tulis('tabungan', tabungan);
            await kirim('Semua catatan tabungan di chat ini sudah dihapus.');
            break;
          }

          // ===== BERGUNA =====
          case 'hitung':
            if (!arg) { await kirim('Contoh: !hitung 12*(3+4)'); break; }
            await kirim(`${arg} = ${hitung(arg)}`); break;
          case 'patungan': case 'bagi': {
            const [total, orang] = arg.split(/\s+/);
            const t = parseUang(total), n = parseInt(orang, 10);
            if (!t || !n || n < 2 || n > 200) { await kirim('Contoh: !patungan 150rb 4  (total 150 ribu, dibagi 4 orang)'); break; }
            const per = Math.ceil(t / n);
            await kirim(`🧾 Total ${rupiah(t)} dibagi ${n} orang\nMasing-masing: *${rupiah(per)}*` +
              (per * n !== t ? `\n(dibulatkan ke atas, total terkumpul ${rupiah(per * n)})` : ''));
            break;
          }
          case 'pass': case 'password': {
            const n = Math.min(64, Math.max(8, parseInt(arg, 10) || 16));
            const huruf = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*?';
            let s = '';
            for (let i = 0; i < n; i++) s += huruf[crypto.randomInt(huruf.length)];
            await kirim(`🔐 Password acak (${n} karakter):\n${s}\n\nSaran: minta lewat chat pribadi ke bot, jangan di grup.`);
            break;
          }
          case 'qr': {
            if (!arg) {
              await kirim('*Apa itu !qr?*\nMengubah teks atau link jadi gambar kode QR yang bisa discan kamera HP.\n\n' +
                'Contoh:\n!qr https://instagram.com/akunmu  (QR link)\n!qr Halo, ini pesan rahasia  (QR teks)\n' +
                '!qr wifi RumahKu sandi123  (QR Wi-Fi, teman tinggal scan buat nyambung)\n\n' +
                'Mau baca isi QR dari foto? Reply fotonya dengan !bacaqr');
              break;
            }
            let isiQR = arg;
            const w = arg.match(/^wifi\s+(\S+)\s+(.+)$/i);
            if (w) isiQR = `WIFI:T:WPA;S:${w[1].replace(/([\\;,:"])/g, '\\$1')};P:${w[2].replace(/([\\;,:"])/g, '\\$1')};;`;
            const png = await QRCode.toBuffer(isiQR, { width: 512, margin: 2 });
            await sock.sendMessage(jid, { image: png, caption: w ? `QR Wi-Fi "${w[1]}". Scan untuk menyambung.` : 'Ini QR-nya. Scan pakai kamera HP.' }, { quoted: m });
            break;
          }
          case 'bacaqr': case 'scanqr': {
            const md = await ambilMedia(m, isi);
            if (!md || md.jenis !== 'gambar') { await kirim('Reply foto yang ada kode QR-nya dengan !bacaqr.'); break; }
            const isiQR = await bacaQR(md.buf);
            await kirim(isiQR ? `Isi QR:\n${isiQR}` : 'QR tidak terbaca. Coba foto yang lebih jelas dan lurus.');
            break;
          }
          case 'cuaca': {
            const kota = arg || KOTA_BAWAAN;
            const r = await fetch(`https://wttr.in/${encodeURIComponent(kota)}?format=%l:+%c+%t+(terasa+%f),+%C,+lembap+%h,+angin+%w&lang=id`,
              { headers: { 'user-agent': 'curl/8.0' }, signal: AbortSignal.timeout(20000) });
            const t = (await r.text()).trim();
            await kirim(r.ok && t && !/unknown location/i.test(t) ? t : `Kota "${kota}" tidak ditemukan.`);
            break;
          }
          case 'sholat': case 'salat': case 'jadwalsholat': {
            const kota = arg || KOTA_BAWAAN;
            const j = await ambilJSON(`https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(kota)}&country=Indonesia&method=20`);
            const t = j?.data?.timings;
            if (j.code !== 200 || !t) { await kirim(`Jadwal untuk "${kota}" tidak ditemukan.`); break; }
            const w = (k) => String(t[k]).split(' ')[0];
            await kirim(`🕌 Jadwal sholat ${kota}\n${j.data.date?.readable || ''}\nSubuh: ${w('Fajr')}\nTerbit: ${w('Sunrise')}\nDzuhur: ${w('Dhuhr')}\nAshar: ${w('Asr')}\nMaghrib: ${w('Maghrib')}\nIsya: ${w('Isha')}`);
            break;
          }
          case 'kurs': {
            const t = arg.split(/\s+/).filter(Boolean);
            let jumlah = 1;
            if (t.length && /^[\d.,]+$/.test(t[0])) jumlah = angkaBebas(t.shift());
            const dari = (t[0] || '').toUpperCase(), ke = (t[1] || 'IDR').toUpperCase();
            if (!(jumlah > 0) || !/^[A-Z]{3}$/.test(dari) || !/^[A-Z]{3}$/.test(ke)) { await kirim('Contoh: !kurs 10 usd  atau  !kurs 100 usd jpy'); break; }
            const j = await ambilJSON('https://open.er-api.com/v6/latest/' + dari);
            const rate = j?.rates?.[ke];
            if (j.result !== 'success' || !rate) { await kirim('Mata uang tidak dikenal. Pakai kode 3 huruf, misalnya USD, EUR, JPY, SGD.'); break; }
            const f = (n) => n.toLocaleString('id-ID', { maximumFractionDigits: 2 });
            await kirim(`💱 ${f(jumlah)} ${dari} = *${f(jumlah * rate)} ${ke}*\n(kurs tengah, bisa berbeda dengan kurs bank)`);
            break;
          }
          case 'tr': case 'translate': case 'terjemah': {
            const bhs = (sisa[0] || '').toLowerCase();
            const teks = (sisa.slice(1).join(' ') || kutipTeks).slice(0, 500);
            if (!/^[a-z]{2}(-[a-z]{2})?$/.test(bhs) || !teks) { await kirim('Contoh: !tr en selamat pagi\n(en = Inggris, id = Indonesia, ja = Jepang, ko = Korea, ar = Arab). Bisa juga reply pesan: !tr id'); break; }
            const cobaan = [`autodetect|${bhs}`, `${bhs === 'id' ? 'en' : 'id'}|${bhs}`];
            let hasil = '';
            for (const pasang of cobaan) {
              const j = await ambilJSON(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(teks)}&langpair=${encodeURIComponent(pasang)}`).catch(() => null);
              const tt = j?.responseData?.translatedText;
              if (j && Number(j.responseStatus) === 200 && tt && !/INVALID|QUERY LENGTH/i.test(tt)) { hasil = tt; break; }
            }
            await kirim(hasil ? `🌐 ${hasil}` : 'Gagal menerjemahkan. Cek kode bahasanya dan coba lagi.');
            break;
          }
          case 'wiki': {
            if (!arg) { await kirim('Contoh: !wiki Candi Borobudur'); break; }
            const cari = await ambilJSON(`https://id.wikipedia.org/w/api.php?action=opensearch&limit=1&format=json&search=${encodeURIComponent(arg)}`);
            const judul = cari?.[1]?.[0];
            if (!judul) { await kirim(`"${arg}" tidak ditemukan di Wikipedia.`); break; }
            const s = await ambilJSON('https://id.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(judul.replace(/ /g, '_')));
            const ringkas = String(s.extract || '').slice(0, 700);
            await kirim(`📚 *${s.title || judul}*\n${ringkas}${String(s.extract || '').length > 700 ? '...' : ''}\n\n${s.content_urls?.desktop?.page || ''}`.trim());
            break;
          }
          case 'tts': {
            let bhs = 'id', teks = arg;
            if (BAHASA_TTS.has((sisa[0] || '').toLowerCase()) && sisa.length > 1) { bhs = sisa[0].toLowerCase(); teks = sisa.slice(1).join(' '); }
            teks = teks.slice(0, 200);
            if (!teks) { await kirim('Contoh: !tts halo semuanya  atau  !tts en good morning'); break; }
            const r = await fetch(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${bhs}&q=${encodeURIComponent(teks)}`,
              { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000) });
            const buf = Buffer.from(await r.arrayBuffer());
            if (!r.ok || !buf.length) throw new Error('Layanan suara sedang tidak bisa dipakai');
            await sock.sendMessage(jid, { audio: buf, mimetype: 'audio/mpeg' }, { quoted: m });
            break;
          }
          case 'catat': {
            if (!arg) { await kirim('Contoh: !catat beli beras 5 kg'); break; }
            catatan[jid] = catatan[jid] || [];
            catatan[jid].push({ t: Date.now(), teks: arg.slice(0, 500) });
            tulis('catatan', catatan);
            await kirim(`📝 Tercatat (no ${catatan[jid].length}). Lihat semua: !catatan`);
            break;
          }
          case 'catatan': {
            const d = catatan[jid] || [];
            await kirim(d.length ? '📝 *Catatan*\n' + d.map((x, i) => `${i + 1}. ${x.teks}`).join('\n') + '\n\nHapus: !hapuscatat <no> atau !hapuscatat semua' : 'Belum ada catatan. Tambah dengan !catat <teks>.');
            break;
          }
          case 'hapuscatat': {
            const d = catatan[jid] || [];
            if (arg.toLowerCase() === 'semua') { delete catatan[jid]; tulis('catatan', catatan); await kirim('Semua catatan dihapus.'); break; }
            const no = parseInt(arg, 10);
            if (!no || !d[no - 1]) { await kirim('Contoh: !hapuscatat 2  atau  !hapuscatat semua'); break; }
            const [x] = d.splice(no - 1, 1); tulis('catatan', catatan);
            await kirim('Dihapus: ' + x.teks);
            break;
          }
          case 'ingatkan': {
            const mm = arg.match(/^(\d+)\s*(detik|dtk|d|menit|mnt|m|jam|j)?\s+(.+)$/i);
            if (!mm) { await kirim('Contoh: !ingatkan 10m minum obat\nSatuan: d (detik), m (menit), j (jam). Maksimal 24 jam.'); break; }
            const satuan = (mm[2] || 'm').toLowerCase();
            const jam = /^(j|jam)$/.test(satuan), dtk = /^(d|dtk|detik)$/.test(satuan);
            const detik = parseInt(mm[1], 10) * (jam ? 3600 : dtk ? 1 : 60);
            if (detik < 1 || detik > 86400) { await kirim('Waktu pengingat 1 detik sampai 24 jam.'); break; }
            const item = { id: idBaru(), jid, waktu: Date.now() + detik * 1000, teks: mm[3].slice(0, 300) };
            pengingat.push(item); tulis('pengingat', pengingat); jadwalkan(item);
            await kirim(`Siap! Aku ingatkan ${mm[1]} ${jam ? 'jam' : dtk ? 'detik' : 'menit'} lagi: ${item.teks}`);
            break;
          }
          case 'pengingat': {
            const d = pengingat.filter((x) => x.jid === jid);
            await kirim(d.length ? '⏰ *Pengingat aktif*\n' + d.map((x, i) =>
              `${i + 1}. ${new Date(x.waktu).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })} - ${x.teks}`).join('\n') + '\n\nBatalkan: !batalingat <no>' : 'Tidak ada pengingat aktif.');
            break;
          }
          case 'batalingat': {
            const d = pengingat.filter((x) => x.jid === jid);
            const no = parseInt(arg, 10);
            if (!no || !d[no - 1]) { await kirim('Contoh: !batalingat 1 (lihat nomor di !pengingat)'); break; }
            batalkan(d[no - 1].id);
            await kirim('Pengingat dibatalkan.');
            break;
          }
          case 'ai': case 'tanya': {
            if (!arg) { await kirim('Contoh: !ai kasih ide caption buat foto liburan'); break; }
            await kirim('Mikir dulu... 🤔');
            await kirim(await tanyaAI(arg));
            break;
          }

          // ===== SERU-SERUAN (hasil selalu diacak ulang) =====
          case 'dadu':
            await kirim('🎲 Dadu: ' + acakBeda(jid + '|dadu', () => 1 + Math.floor(Math.random() * 6))); break;
          case 'koin':
            await kirim(Math.random() < 0.5 ? '🪙 Angka' : '🪙 Gambar'); break;
          case 'acak': {
            const pilihan = arg.split(',').map((s) => s.trim()).filter(Boolean);
            await kirim(pilihan.length > 1 ? 'Terpilih: ' + acakDari(pilihan, kunci) : 'Contoh: !acak nasi, mie, roti');
            break;
          }
          case 'polling': case 'poll': {
            const bagian = arg.split('|').map((s) => s.trim()).filter(Boolean);
            if (bagian.length < 3 || bagian.length > 13) { await kirim('Contoh: !polling Makan di mana? | Warteg | Bakso | Geprek\n(2 sampai 12 pilihan)'); break; }
            await sock.sendMessage(jid, { poll: { name: bagian[0].slice(0, 250), values: bagian.slice(1).map((s) => s.slice(0, 100)), selectableCount: 1 } });
            break;
          }
          case 'khodam': {
            if (!arg) { await kirim('Contoh: !khodam Budi'); break; }
            const [nama, arti] = KHODAM[acakBeda(kunci, () => Math.floor(Math.random() * KHODAM.length))];
            await kirim(`🔮 Khodam *${arg}* adalah:\n*${nama}*\n_${arti}_\n\n(Hiburan semata ya!)`);
            break;
          }
          case 'jodoh': {
            const dua = arg.split(/\s*(?:&|\+|\bdan\b|\bx\b)\s*/i).map((s) => s.trim()).filter(Boolean);
            if (dua.length < 2) { await kirim('Contoh: !jodoh Rani & Dimas'); break; }
            const persen = acakBeda(kunci, () => Math.floor(Math.random() * 101));
            const komentar = persen >= 85 ? 'Cocok banget, tinggal tentuin tanggal! 💍' : persen >= 60 ? 'Lumayan, pantas diperjuangkan 💕'
              : persen >= 35 ? 'Biasa aja, butuh usaha lebih 😅' : 'Hmm... mungkin temenan dulu aja 🫠';
            await kirim(`💘 *${dua[0]}* x *${dua[1]}*\nKecocokan: *${persen}%*\n${komentar}`);
            break;
          }
          case 'rate': {
            if (!arg) { await kirim('Contoh: !rate ketampananku'); break; }
            await kirim(`⭐ Rating *${arg}*: *${acakBeda(kunci, () => Math.floor(Math.random() * 101))}/100*`);
            break;
          }
          case 'apakah': {
            if (!arg) { await kirim('Contoh: !apakah aku bakal sukses'); break; }
            await kirim(`🎱 ${acakDari(JAWAB, jid + '|apakah')}`);
            break;
          }
          case 'kapan': {
            if (!arg) { await kirim('Contoh: !kapan aku nikah'); break; }
            const n = 1 + Math.floor(Math.random() * 20);
            await kirim(`🔮 ${acakDari([`${n} hari lagi`, `${n} minggu lagi`, `${n} bulan lagi`, `${n} tahun lagi`, 'Besok', 'Nunggu hujan duit dulu'], jid + '|kapan')}`);
            break;
          }
          case 'truth':
            await kirim('🫣 *Truth:* ' + acakDari(TRUTH, jid + '|truth')); break;
          case 'dare':
            await kirim('😈 *Dare:* ' + acakDari(DARE, jid + '|dare')); break;
          case 'slot': {
            const pilihSlot = () => SLOT[Math.floor(Math.random() * SLOT.length)];
            const a = pilihSlot(), b = pilihSlot(), c = pilihSlot();
            await kirim(`🎰 | ${a} | ${b} | ${c} |\n${a === b && b === c ? 'JACKPOT! 🎉' : a === b || b === c || a === c ? 'Hampir! Dua sama 😮' : 'Belum beruntung 😅'}`);
            break;
          }
          case 'suit': {
            const pilihan = arg.toLowerCase();
            if (!SUIT[pilihan]) { await kirim('Contoh: !suit batu (pilih batu, gunting, atau kertas)'); break; }
            const bot = Object.keys(SUIT)[Math.floor(Math.random() * 3)];
            const hasil = pilihan === bot ? 'Seri 🤝' : MENANG[pilihan] === bot ? 'Kamu menang! 🎉' : 'Aku menang! 😎';
            await kirim(`Kamu: ${SUIT[pilihan]} ${pilihan}\nAku: ${SUIT[bot]} ${bot}\n${hasil}`);
            break;
          }
          case 'tebak': {
            const g = tebakan.get(jid);
            const n = parseInt(arg, 10);
            if (!g || arg === '') {
              tebakan.set(jid, { angka: 1 + Math.floor(Math.random() * 100), sisa: 7 });
              await kirim('🎯 Aku pikirkan angka 1-100. Kamu punya 7 kesempatan!\nTebak dengan: !tebak 50');
              break;
            }
            if (!n || n < 1 || n > 100) { await kirim('Tebak angka 1-100. Contoh: !tebak 50'); break; }
            g.sisa--;
            if (n === g.angka) { tebakan.delete(jid); await kirim(`🎉 Benar! Angkanya ${g.angka}.`); }
            else if (g.sisa <= 0) { tebakan.delete(jid); await kirim(`Kesempatan habis. Angkanya ${g.angka}. Main lagi: !tebak`); }
            else await kirim(`${n < g.angka ? 'Terlalu kecil ⬆️' : 'Terlalu besar ⬇️'} (sisa ${g.sisa} kesempatan)`);
            break;
          }
          default:
            break;
        }
      } catch (e) {
        console.log('Error:', e?.message || e);
        try { await sock.sendMessage(m.key.remoteJid, { text: 'Gagal: ' + jelaskan(e) }, { quoted: m }); } catch {}
      }
    }
  });
}

mulai();

// ---------- stiker via ffmpeg (tanpa sharp) ----------
async function bikinStikerLama(buf, video) {
  const { execFile } = await import('node:child_process');
  const fsp = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const id = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const inp = path.join(os.tmpdir(), 'stk_' + id + '.in');
  const out = path.join(os.tmpdir(), 'stk_' + id + '.webp');
  const vf = 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';
  const args = video
    ? ['-y', '-t', '6', '-i', inp, '-vf', 'fps=12,' + vf, '-c:v', 'libwebp_anim', '-loop', '0', '-an', '-quality', '40', out]
    : ['-y', '-i', inp, '-vf', vf, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '75', out];
  try {
    await fsp.writeFile(inp, buf);
    await new Promise((resolve, reject) => {
      execFile('ffmpeg', args, { timeout: 60000 }, (err, so, se) =>
        err ? reject(new Error('ffmpeg gagal: ' + String(se || err.message).slice(-300))) : resolve());
    });
    return await fsp.readFile(out);
  } finally {
    fsp.unlink(inp).catch(() => {});
    fsp.unlink(out).catch(() => {});
  }
}
