import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from 'baileys';
import pino from 'pino';
import sharp from 'sharp';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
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
const KOTA_BAWAAN = 'Surabaya';     // dipakai !cuaca kalau tanpa nama kota
// ====================================

const logger = pino({ level: 'warn' });

// Semua folder dihitung dari lokasi index.js, jadi bot tetap jalan dari folder mana pun
const DIR = path.dirname(fileURLToPath(import.meta.url));
const p = (...x) => path.join(DIR, ...x);
const TMP = p('unduhan'), SIMPAN = p('tersimpan'), DATA = p('data');
const COOKIES = p('cookies.txt');
for (const d of [TMP, SIMPAN, DATA]) fs.mkdirSync(d, { recursive: true });

// ---------- penyimpanan sederhana (JSON) ----------
const muat = (nama, awal) => {
  try { return JSON.parse(fs.readFileSync(`${DATA}/${nama}.json`, 'utf8')); } catch { return awal; }
};
const tulis = (nama, nilai) => fs.writeFileSync(`${DATA}/${nama}.json`, JSON.stringify(nilai, null, 2));
const tabungan = muat('tabungan', {});
const favorit = muat('favorit', {});
const senyap = new Set(muat('senyap', []));
const pengingat = muat('pengingat', []);
// Indeks media sekali lihat: tetap ada walau bot dimatikan lalu dinyalakan lagi
const sekaliIdx = muat('sekali', { cache: {}, terakhir: {} });
const simpanIdx = () => tulis('sekali', sekaliIdx);

// ---------- alat bantu ----------
const hapus = (...berkas) => berkas.forEach((f) => { try { if (f) fs.unlinkSync(f); } catch {} });
const norm = (j) => (j || '').split('@')[0].split(':')[0];
const rupiah = (n) => 'Rp' + Math.round(n).toLocaleString('id-ID');
const acakDari = (arr) => arr[Math.floor(Math.random() * arr.length)];
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36';

// Hash tetap: nama yang sama selalu dapat hasil yang sama (biar seru dibanding-bandingkan)
const hash = (s) => {
  let h = 2166136261;
  for (const c of String(s).toLowerCase().trim()) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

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
const jenisDari = (x) =>
  x?.imageMessage ? 'gambar' : x?.videoMessage ? 'video' : x?.stickerMessage ? 'stiker' : x?.audioMessage ? 'audio' : null;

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

// Cari yt-dlp; kalau belum ada, unduh sendiri (Linux/Codespaces). Ini penyebab error "spawn yt-dlp ENOENT".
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
  if (/sign in to confirm|not a bot|cookies/i.test(t)) return 'YouTube minta login (server dianggap bot). Pasang cookies.txt, lihat README.';
  if (/private|login required|not available|unavailable/i.test(t)) return 'Konten privat, dihapus, atau dibatasi, jadi tidak bisa diunduh.';
  if (/timed out|ETIMEDOUT|timeout/i.test(t)) return 'Waktu habis, coba lagi sebentar lagi.';
  return t;
}

const cariFile = (id) => {
  const f = fs.readdirSync(TMP).find((x) => x.startsWith(id + '.'));
  return f ? `${TMP}/${f}` : null;
};
const idBaru = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

// ---------- TikTok lewat tikwm (cadangan/utama untuk TikTok) ----------
async function dataTikTok(url) {
  const r = await fetch('https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(url), {
    headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000),
  });
  const j = await r.json();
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
  return { file: await simpanDariUrl(sumber, 'mp4'), judul: d.title || 'TikTok', link: url, durasi: '' };
}
async function tiktokAudio(url) {
  const d = await dataTikTok(url);
  if (!d.music) throw new Error('Musik TikTok tidak ditemukan');
  const judul = [d.music_info?.title, d.music_info?.author].filter(Boolean).join(' - ') || d.title || 'TikTok';
  return { file: await simpanDariUrl(d.music, 'mp3'), judul, link: url, durasi: '' };
}

// ---------- yt-dlp ----------
const TEMPLATE = 'before_dl:%(title)s\t%(webpage_url)s\t%(duration_string)s';
async function ambilYtdlp(sumber, audio) {
  const id = idBaru();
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

// TikTok: coba tikwm dulu (lebih stabil), lalu yt-dlp. Lainnya: yt-dlp.
async function ambil(sumber, audio) {
  if (/^https?:/i.test(sumber) && tiktok(sumber)) {
    try { return await (audio ? tiktokAudio(sumber) : tiktokVideo(sumber)); }
    catch (e1) {
      try { return await ambilYtdlp(sumber, audio); }
      catch (e2) { throw new Error(jelaskan(e2) === e2.message ? `${e2.message} (cadangan: ${e1.message})` : jelaskan(e2)); }
    }
  }
  return ambilYtdlp(sumber, audio);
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
];
const DARE = [
  'Kirim voice note nyanyi reff lagu apa saja, 10 detik!',
  'Ganti foto profil jadi foto jelek kamu selama 1 jam.',
  'Chat orang ke-3 di kontakmu dengan kata "kangen" (lalu jelaskan).',
  'Kirim selfie ekspresi paling aneh ke grup.',
  'Tulis pantun cinta untuk orang di atas pesanmu.',
  'Ketik pesan berikutnya hanya pakai emoji selama 5 menit.',
  'Kirim stiker paling random yang kamu punya.',
  'Bilang "aku ganteng/cantik banget" lewat voice note.',
];
const SLOT = ['🍒', '🍋', '🍉', '⭐', '7️⃣', '🍇'];
const JAWAB = ['Iya banget 🔥', 'Nggak dulu deh', 'Mungkin', 'Coba tanya lagi nanti', 'Pasti dong!', 'Hmm kayaknya nggak', '50:50 sih', 'Bisa jadi... 👀'];
const SUIT = { batu: '🪨', gunting: '✂️', kertas: '📄' };
const MENANG = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };

// ---------- pengingat ----------
let sockAktif = null;
const terjadwal = new Set();
function jadwalkan(item) {
  if (terjadwal.has(item.id)) return;
  terjadwal.add(item.id);
  const jalan = async () => {
    try {
      if (!sockAktif) throw new Error('belum tersambung');
      await sockAktif.sendMessage(item.jid, { text: `⏰ *Pengingat*\n${item.teks}` });
    } catch { return setTimeout(jalan, 10000); }
    const i = pengingat.findIndex((x) => x.id === item.id);
    if (i >= 0) { pengingat.splice(i, 1); tulis('pengingat', pengingat); }
    terjadwal.delete(item.id);
  };
  setTimeout(jalan, Math.min(Math.max(0, item.waktu - Date.now()), 2 ** 31 - 1));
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
const musikTerakhir = new Map();
let aktif = 0;

const MENU =
`*BOT KEREN* ✨

*📥 Unduh*
!dl <link> - video (TikTok, IG, YouTube, FB, X, dll)
!mp3 <link> - ambil suaranya jadi MP3
!music <link / judul> - putar musik (YouTube, Spotify, atau ketik judul)
!tomp3 - reply video/VN, jadikan MP3

*🎧 Playlist*
!fav | !playlist | !putar <no> | !hapusfav <no>

*🖼️ Stiker & foto*
!stiker - foto/video jadi stiker
!brat <teks> - stiker teks gaya brat (putih)
!bratijo <teks> - stiker brat hijau
!gambar - stiker/foto/video sekali lihat jadi biasa (alias !vo)
!unduh - kirim foto sebagai file kualitas asli
!hapus - hapus media sekali lihat yang tersimpan

*🎲 Seru-seruan*
!khodam <nama> | !jodoh <nama> & <nama> | !rate <apa saja>
!apakah <tanya> | !kapan <tanya>
!truth | !dare | !suit batu/gunting/kertas
!tebak (main tebak angka) | !slot | !dadu | !koin | !acak a,b,c

*🛠️ Berguna*
!ai <tanya> - tanya AI (perlu kunci API)
!cuaca [kota] | !ingatkan 10m minum obat
!qr <teks/link> - bikin kode QR | !qr wifi <nama> <sandi>
!bacaqr - reply foto QR, bot bacakan isinya
!hitung 12*(3+4) | !ping | !waktu | !cek

*👥 Grup (admin)*
!mute [menit] | !unmute | !tagall [pesan] | !hidetag <pesan> | !senyap | !aktif

*💰 Tabungan*
!masuk <jumlah> [ket] | !keluar <jumlah> [ket] | !saldo | !riwayat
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

  // Simpan media sekali lihat (foto/video/vn) ke folder tersimpan
  async function simpanSekali(m, isi) {
    const jenis = jenisDari(isi);
    if (!jenis || jenis === 'stiker') return;
    const buf = await unduh(sock, m);
    const ext = { gambar: 'jpg', video: 'mp4', audio: 'ogg' }[jenis];
    const file = `${SIMPAN}/${Date.now()}_${m.key.id}.${ext}`;
    fs.writeFileSync(file, buf);
    const item = { file, jenis };
    sekaliIdx.cache[m.key.id] = item;
    sekaliIdx.terakhir[m.key.remoteJid] = item;
    simpanIdx();
    console.log(`Sekali lihat (${jenis}) tersimpan:`, path.basename(file));
  }
  const bacaItem = (item) =>
    item && fs.existsSync(item.file) ? { jenis: item.jenis, buf: fs.readFileSync(item.file) } : null;

  // Cari media: di pesan ini, di pesan yang di-reply, atau media sekali lihat terakhir
  async function ambilMedia(m, isi) {
    const langsung = jenisDari(isi);
    if (langsung) return { jenis: langsung, buf: await unduh(sock, m) };

    const ctx = isi?.extendedTextMessage?.contextInfo;
    if (ctx?.stanzaId) {
      const dariCache = bacaItem(sekaliIdx.cache[ctx.stanzaId]);
      if (dariCache) return dariCache;
      const jenis = jenisDari(buka(ctx.quotedMessage));
      if (jenis) {
        try {
          const buf = await unduh(sock, {
            key: { remoteJid: m.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant },
            message: ctx.quotedMessage,
          });
          return { jenis, buf };
        } catch (e) { console.log('Gagal unduh media yang di-reply:', e?.message || e); }
      }
    }
    return bacaItem(sekaliIdx.terakhir[m.key.remoteJid]);
  }

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        if (!m.message) continue;
        const jid = m.key.remoteJid;
        if (!jid || jid === 'status@broadcast') continue;
        const { isi, sekali } = bukaInfo(m.message);

        // Simpan otomatis media sekali lihat yang masuk (error-nya tidak ikut dikirim ke chat)
        if (!m.key.fromMe && sekali) {
          try { await simpanSekali(m, isi); }
          catch (e) { console.log('Gagal menyimpan media sekali lihat:', e?.message || e); }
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
          arg = (q?.conversation || q?.extendedTextMessage?.text || q?.imageMessage?.caption || '').trim();
        }

        const grup = jid.endsWith('@g.us');
        const kirim = (t, extra = {}) => sock.sendMessage(jid, { text: t, ...extra }, { quoted: m });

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
              `Media sekali lihat tersimpan: ${Object.keys(sekaliIdx.cache).length}\n` +
              `Fitur !ai: ${process.env.ANTHROPIC_API_KEY ? 'aktif' : 'belum aktif'}`);
            break;
          }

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
                break;
              }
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
              await kirim('Mencari dan mengunduh lagu... 🎧');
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
            if (!md) { await kirim('Reply stiker/foto/video sekali lihat dengan perintah ini.'); break; }
            if (md.jenis === 'stiker') await sock.sendMessage(jid, { image: await sharp(md.buf).png().toBuffer() }, { quoted: m });
            else if (md.jenis === 'video') await sock.sendMessage(jid, { video: md.buf }, { quoted: m });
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
            sekaliIdx.cache = {}; sekaliIdx.terakhir = {}; simpanIdx();
            await kirim('Media sekali lihat yang tersimpan sudah dihapus.');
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

          // ===== BERGUNA =====
          case 'hitung':
            if (!arg) { await kirim('Contoh: !hitung 12*(3+4)'); break; }
            await kirim(`${arg} = ${hitung(arg)}`); break;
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
          case 'ingatkan': {
            const mm = arg.match(/^(\d+)\s*(detik|dtk|d|menit|mnt|m|jam|j)?\s+(.+)$/i);
            if (!mm) { await kirim('Contoh: !ingatkan 10m minum obat\nSatuan: d (detik), m (menit), j (jam). Maksimal 24 jam.'); break; }
            const satuan = (mm[2] || 'm').toLowerCase();
            const detik = parseInt(mm[1], 10) * (/^(j|jam)$/.test(satuan) ? 3600 : /^(d|dtk|detik)$/.test(satuan) ? 1 : 60);
            if (detik < 1 || detik > 86400) { await kirim('Waktu pengingat 1 detik sampai 24 jam.'); break; }
            const item = { id: idBaru(), jid, waktu: Date.now() + detik * 1000, teks: mm[3] };
            pengingat.push(item); tulis('pengingat', pengingat); jadwalkan(item);
            await kirim(`Siap! Aku ingatkan ${mm[1]} ${/^(j|jam)$/.test(satuan) ? 'jam' : /^(d|dtk|detik)$/.test(satuan) ? 'detik' : 'menit'} lagi: ${mm[3]}`);
            break;
          }
          case 'ai': case 'tanya': {
            if (!arg) { await kirim('Contoh: !ai kasih ide caption buat foto liburan'); break; }
            await kirim('Mikir dulu... 🤔');
            await kirim(await tanyaAI(arg));
            break;
          }

          // ===== SERU-SERUAN =====
          case 'dadu':
            await kirim('🎲 Dadu: ' + (1 + Math.floor(Math.random() * 6))); break;
          case 'koin':
            await kirim(Math.random() < 0.5 ? '🪙 Angka' : '🪙 Gambar'); break;
          case 'acak': {
            const pilihan = arg.split(',').map((s) => s.trim()).filter(Boolean);
            await kirim(pilihan.length > 1 ? 'Terpilih: ' + acakDari(pilihan) : 'Contoh: !acak nasi, mie, roti');
            break;
          }
          case 'khodam': {
            if (!arg) { await kirim('Contoh: !khodam Budi'); break; }
            const [nama, arti] = KHODAM[hash(arg) % KHODAM.length];
            await kirim(`🔮 Khodam *${arg}* adalah:\n*${nama}*\n_${arti}_\n\n(Hiburan semata ya!)`);
            break;
          }
          case 'jodoh': {
            const dua = arg.split(/\s*(?:&|\+|\bdan\b|\bx\b)\s*/i).map((s) => s.trim()).filter(Boolean);
            if (dua.length < 2) { await kirim('Contoh: !jodoh Rani & Dimas'); break; }
            const persen = hash([dua[0], dua[1]].map((s) => s.toLowerCase()).sort().join('|')) % 101;
            const komentar = persen >= 85 ? 'Cocok banget, tinggal tentuin tanggal! 💍' : persen >= 60 ? 'Lumayan, pantas diperjuangkan 💕'
              : persen >= 35 ? 'Biasa aja, butuh usaha lebih 😅' : 'Hmm... mungkin temenan dulu aja 🫠';
            await kirim(`💘 *${dua[0]}* x *${dua[1]}*\nKecocokan: *${persen}%*\n${komentar}`);
            break;
          }
          case 'rate': {
            if (!arg) { await kirim('Contoh: !rate ketampananku'); break; }
            await kirim(`⭐ Rating *${arg}*: *${hash(arg) % 101}/100*`);
            break;
          }
          case 'apakah': {
            if (!arg) { await kirim('Contoh: !apakah aku bakal sukses'); break; }
            await kirim(`🎱 ${acakDari(JAWAB)}`);
            break;
          }
          case 'kapan': {
            if (!arg) { await kirim('Contoh: !kapan aku nikah'); break; }
            const n = 1 + Math.floor(Math.random() * 20);
            await kirim(`🔮 ${acakDari([`${n} hari lagi`, `${n} minggu lagi`, `${n} bulan lagi`, `${n} tahun lagi`, 'Besok', 'Nunggu hujan duit dulu'])}`);
            break;
          }
          case 'truth':
            await kirim('🫣 *Truth:* ' + acakDari(TRUTH)); break;
          case 'dare':
            await kirim('😈 *Dare:* ' + acakDari(DARE)); break;
          case 'slot': {
            const a = acakDari(SLOT), b = acakDari(SLOT), c = acakDari(SLOT);
            await kirim(`🎰 | ${a} | ${b} | ${c} |\n${a === b && b === c ? 'JACKPOT! 🎉' : a === b || b === c || a === c ? 'Hampir! Dua sama 😮' : 'Belum beruntung 😅'}`);
            break;
          }
          case 'suit': {
            const pilihan = arg.toLowerCase();
            if (!SUIT[pilihan]) { await kirim('Contoh: !suit batu (pilih batu, gunting, atau kertas)'); break; }
            const bot = acakDari(Object.keys(SUIT));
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
