#!/usr/bin/env bash
# Pemasangan sekali jalan: library Node, ffmpeg, dan yt-dlp
set -e
cd "$(dirname "$0")"

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then SUDO="sudo"; fi

echo "==> [1/4] Memasang library Node..."
npm install

echo "==> [2/4] Memasang ffmpeg..."
if command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg sudah ada."
elif command -v pkg >/dev/null 2>&1; then
  pkg install -y ffmpeg
else
  $SUDO apt-get update -y && $SUDO apt-get install -y ffmpeg
fi

echo "==> [3/4] Memasang yt-dlp..."
mkdir -p bin
if command -v pkg >/dev/null 2>&1; then
  pkg install -y yt-dlp
else
  case "$(uname -m)" in
    aarch64|arm64) NAMA=yt-dlp_linux_aarch64 ;;
    *)             NAMA=yt-dlp_linux ;;
  esac
  rm -f bin/yt-dlp
  curl -L --fail -o bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$NAMA"
  chmod +x bin/yt-dlp
  ./bin/yt-dlp --version
fi

echo "==> [4/4] Menyiapkan .gitignore..."
printf 'node_modules\nsesi\ntersimpan\nunduhan\ndata\nbin\ncookies.txt\n' > .gitignore

echo ""
echo "Selesai! Jalankan bot dengan:"
echo "  node index.js 62xxxxxxxxxx     (pertama kali, isi nomor WhatsApp)"
echo "  node index.js                  (berikutnya)"
