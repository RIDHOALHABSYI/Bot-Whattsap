const fs = require("fs");
const path = require("path");

const BASE = __dirname;
const FOLDER = ["unduhan", "tmp", "temp"]; // hanya folder ini yang dibersihkan
const UMUR_MENIT = 10;                      // file lebih tua dari ini dihapus
const CEK_MENIT = 5;                        // dicek tiap berapa menit

function bersihkan(dir) {
  let hapus = 0;
  let isi;
  try { isi = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of isi) {
    const p = path.join(dir, e.name);
    try {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { hapus += bersihkan(p); continue; }
      const umur = (Date.now() - fs.statSync(p).mtimeMs) / 60000;
      if (umur > UMUR_MENIT) { fs.unlinkSync(p); hapus++; }
    } catch {}
  }
  return hapus;
}

function jalan() {
  let total = 0;
  for (const f of FOLDER) total += bersihkan(path.join(BASE, f));
  if (total) console.log(`[BERSIH] ${total} file lama dihapus`);
}

jalan();
setInterval(jalan, CEK_MENIT * 60000);
