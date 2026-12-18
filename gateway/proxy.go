package main

import (
	"io"
	"net/http"
	"net/url"
	"strings"
)

// Only the operations used by this player are available through its session.
func (a app) proxy(w http.ResponseWriter, r *http.Request, s session) {
	method := strings.TrimPrefix(r.URL.Path, "/rest/")
	p := url.Values{}
	switch method {
	case "stream":
		if r.Method != "GET" || r.URL.Query().Get("id") == "" {
			http.NotFound(w, r)
			return
		}
		p.Set("id", r.URL.Query().Get("id"))
		p.Set("format", "raw")
	case "createPlaylist", "updatePlaylist", "deletePlaylist":
		if r.ParseForm() != nil {
			fail(w, 400, "歌单参数无效")
			return
		}
		fields := map[string][]string{
			"createPlaylist": {"name", "playlistId", "songId"},
			"updatePlaylist": {"name", "playlistId", "songIdToAdd", "songIndexToRemove"},
			"deletePlaylist": {"id"},
		}
		for _, key := range fields[method] {
			if r.PostForm.Has(key) {
				p[key] = r.PostForm[key]
			}
		}
	case "search3", "getAlbumList2", "getArtists", "getArtist", "getAlbum", "getPlaylists", "getPlaylist", "getLyricsBySongId", "getStarred2", "star", "unstar", "getCoverArt", "getSong":
		if r.ParseForm() != nil {
			fail(w, 400, "参数无效")
			return
		}
		for _, key := range []string{"id", "query", "songCount", "albumCount", "artistCount", "songOffset", "albumOffset", "artistOffset", "type", "size", "offset"} {
			if r.PostForm.Has(key) {
				p.Set(key, r.PostForm.Get(key))
			}
		}
	default:
		http.NotFound(w, r)
		return
	}
	if a.limitREST(w, r, s, method, p) {
		return
	}
	req, err := s.request(r.Context(), method, p)
	if err != nil {
		fail(w, 502, "请求失败")
		return
	}
	if method == "stream" {
		req.Header.Set("Range", r.Header.Get("Range"))
		if r.Header.Get("X-Yitai-Cache") == "1" && a.validateAudio(w, r, s, req) {
			return
		}
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fail(w, 502, "曲库不可用")
		return
	}
	defer res.Body.Close()
	for _, key := range []string{"Accept-Ranges", "Content-Type", "Content-Range", "Content-Length", "Last-Modified"} {
		if value := res.Header.Get(key); value != "" {
			w.Header().Set(key, value)
		}
	}
	if (method == "getCoverArt" || method == "getLyricsBySongId") && res.StatusCode == 200 && r.Header.Get("X-Yitai-Cache") == "1" {
		sendAsset(w, r, res.Body)
		return
	}
	w.WriteHeader(res.StatusCode)
	io.Copy(w, res.Body)
}
