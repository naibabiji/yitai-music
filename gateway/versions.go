package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"unicode/utf8"
)

type indexedSong struct {
	ID       string  `json:"id"`
	Path     string  `json:"path"`
	Lyrics   *string `json:"lyrics"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist"`
	Duration float64 `json:"duration"`
}

func indexedByPath(r *http.Request, s session, name string) indexedSong {
	var matches []indexedSong
	if native(r.Context(), "GET", "/api/song?_start=0&_end=10&path="+url.QueryEscape(name), s.Token, nil, &matches) == 200 {
		for _, m := range matches {
			if m.Path == name {
				return m
			}
		}
	}
	return indexedSong{Path: name}
}

func (m indexedSong) hasLyrics() bool {
	return m.Lyrics != nil && *m.Lyrics != "" && *m.Lyrics != "[]"
}

// Keep just a boolean per path. Never return the full catalogue's text in the file list.
func lyricIndex(r *http.Request, s session, dir *string) map[string]bool {
	index := map[string]bool{}
	prefix := ""
	if dir != nil && *dir != "" {
		prefix = *dir + "/"
	}
	for start := 0; ; {
		var page []indexedSong
		endpoint := fmt.Sprintf("/api/song?_sort=path&_order=ASC&_start=%d&_end=%d&path=%s", start, start+200, url.QueryEscape(prefix))
		if native(r.Context(), "GET", endpoint, s.Token, nil, &page) != 200 {
			return nil
		}
		if len(page) == 0 {
			return index
		}
		before := len(index)
		for _, item := range page {
			if item.Lyrics != nil {
				index[item.Path] = item.hasLyrics()
			}
		}
		if len(index) == before {
			return nil
		}
		start += len(page)
		if len(page) < 200 {
			return index
		}
	}
}

func (a app) versions(w http.ResponseWriter, r *http.Request, s session) {
	var input struct {
		File trackFile
		ID   string
	}
	if !data(r, &input) {
		fail(w, 400, "缺少歌曲")
		return
	}
	var song indexedSong
	if input.ID != "" {
		if !songID.MatchString(input.ID) || native(r.Context(), "GET", "/api/song/"+input.ID, s.Token, nil, &song) != 200 || song.ID != input.ID || !audioPath(song.Path) {
			fail(w, 409, "无法定位歌曲")
			return
		}
	} else {
		if !a.current(input.File) {
			fail(w, 409, "歌曲已变化，请刷新")
			return
		}
		song = indexedByPath(r, s, input.File.Path)
	}
	tracks, files, ok := a.siblings(song.Path)
	if !ok || len(tracks) == 0 {
		fail(w, 409, "请检查歌曲路径")
		return
	}
	texts := map[string]string{}
	for _, name := range files {
		f, err := a.music.Open(name)
		if err != nil {
			continue
		}
		b, err := io.ReadAll(io.LimitReader(f, maxLyrics+1))
		f.Close()
		if err == nil && len(b) <= maxLyrics && utf8.Valid(b) {
			texts[name] = string(b)
		}
	}
	var embedded []json.RawMessage
	if song.Lyrics != nil {
		_ = json.Unmarshal([]byte(*song.Lyrics), &embedded)
	}
	song.Lyrics = nil
	payload := map[string]any{"song": song, "texts": texts, "embedded": embedded, "indexed": song.ID != ""}
	if input.ID != "" && r.Header.Get("X-Yitai-Cache") == "1" {
		b, err := json.Marshal(payload)
		if err != nil {
			fail(w, 502, "歌词读取失败")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		sendAsset(w, r, bytes.NewReader(b))
		return
	}
	reply(w, 200, payload)
}

func lyricKind(files []trackFile, index map[string]bool, name string) string {
	kind := ""
	for _, f := range files {
		if strings.EqualFold(path.Ext(f.Path), ".lrc") {
			return "LRC"
		}
		kind = "TXT"
	}
	if kind != "" {
		return kind
	}
	value, ok := index[name]
	if !ok {
		return "待确认"
	}
	if value {
		return "内嵌"
	}
	return "暂无歌词"
}
