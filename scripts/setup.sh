#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export LOCAL_UID=$(id -u) LOCAL_GID=$(id -g)
mkdir -p data/yitai-sources data/yitai-access music/Smoke
docker compose run --rm --no-deps -T -v "$PWD/music/Smoke:/samples" --entrypoint /bin/sh navidrome -s <<'SH'
set -eu
cd /samples
tmp=$(mktemp -d)
for number in 1 2 3 4 5 6 7 8 9 10 11 12; do
    case $((number % 3)) in
        1) format=mp3 ;;
        2) format=flac ;;
        0) format=ogg ;;
    esac
    name=$(printf '%02d' "$number")
    file="$name.$format"
    if [ -s "$file" ]; then continue; fi
    ffmpeg -loglevel error -nostdin -y -f lavfi \
        -i "sine=frequency=$((220+20*number)):duration=8" \
        -af "volume=0.35,afade=in:d=0.3,afade=out:st=7:d=1" \
        -metadata artist="Yitai Test" -metadata album="Smoke" \
        -metadata track="$number" -metadata title="Tone $name ($format)" \
        "$tmp/part.$format"
    mv "$tmp/part.$format" "$file"
done
rmdir "$tmp"
SH
docker compose up -d
