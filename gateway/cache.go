package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"strconv"
)

const mediaVersion = "X-Yitai-Version"

// A local copy is usable only after the current user's library confirms
// access. Failure to locate a file falls back to the normal stream.
func (a app) validateAudio(w http.ResponseWriter, r *http.Request, s session, upstream *http.Request) bool {
	id := r.URL.Query().Get("id")
	var song struct{ Path, ID string }
	if !songID.MatchString(id) || native(r.Context(), "GET", "/api/song/"+id, s.Token, nil, &song) != 200 || song.ID != id || !audioPath(song.Path) {
		return false
	}
	info, err := a.music.Lstat(song.Path)
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	tag := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprint(song.Path, "/", fileVersion(info), "/", info.Size()))))
	w.Header().Set(mediaVersion, tag)
	if tag != r.Header.Get(mediaVersion) {
		return false
	}
	offset, err := strconv.ParseInt(r.Header.Get("X-Yitai-Prefix"), 10, 64)
	if err != nil || offset <= 0 {
		return false
	}
	if offset == info.Size() {
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	// Only resume contiguous prefixes. Preserve arbitrary seek ranges.
	if offset < info.Size() && upstream.Header.Get("Range") == "bytes=0-" {
		upstream.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	return false
}

// Validate against the actual upstream payload, including edited sidecar
// lyrics. Do not buffer arbitrarily large responses.
func sendAsset(w http.ResponseWriter, r *http.Request, body io.Reader) {
	const limit = 4 << 20
	b, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		w.Header().Del("Content-Length")
		fail(w, 502, "资源读取失败")
		return
	}
	if len(b) <= limit {
		tag := fmt.Sprintf("%x", sha256.Sum256(b))
		w.Header().Set(mediaVersion, tag)
		if tag == r.Header.Get(mediaVersion) {
			w.Header().Del("Content-Length")
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	w.Write(b)
	io.Copy(w, body)
}
