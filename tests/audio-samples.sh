#!/usr/bin/env bash
# Usage: bash tests/audio-samples.sh "$(mktemp -d)"
set -eu
docker run --rm --network none --user "$(id -u):$(id -g)" -v "${1:?temporary folder}:/out" \
  --entrypoint ffmpeg deluan/navidrome:0.65.0 -nostdin -v error -f lavfi -i 'sine=frequency=440:duration=3' \
  -c:a alac -ac 2 -sample_fmt s16p -metadata title=Lossless /out/apple.m4a \
  -c:a alac -ac 1 -sample_fmt s32p /out/apple24.m4a \
  -c:a aac -ac 2 -b:a 128k /out/aac.m4a \
  -c:a aac -ac 2 -b:a 128k /out/raw.aac \
  -c:a libmp3lame -b:a 192k /out/equal.mp3 \
  -c:a libmp3lame -b:a 320k /out/high.mp3 \
  -c:a libmp3lame -b:a 96k /out/low.mp3 \
  -c:a libopus /out/opus.opus \
  -c:a libvorbis /out/vorbis.ogg \
  -c:a flac /out/song.flac
