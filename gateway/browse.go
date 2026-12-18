package main

import (
	"fmt"
	"net/http"
)

// Only project indexed tracks visible to this user. Never send absolute
// library paths, lyrics or native authentication data to the browser.
type folderTrack struct {
	ID       string  `json:"id"`
	Path     string  `json:"path"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist"`
	Album    string  `json:"album"`
	Duration float64 `json:"duration"`
	CoverArt string  `json:"coverArt,omitempty"`
}

func (s session) browseFolders(w http.ResponseWriter, r *http.Request) {
	var in struct{ Offset int }
	if !data(r, &in) || in.Offset < 0 || in.Offset > 1<<31-201 {
		fail(w, 400, "分页参数无效")
		return
	}
	var page []struct {
		folderTrack
		Missing bool
		AlbumID string
	}
	endpoint := fmt.Sprintf("/api/song?_sort=path&_order=ASC&_start=%d&_end=%d", in.Offset, in.Offset+200)
	status := native(r.Context(), "GET", endpoint, s.Token, nil, &page)
	if status != 200 {
		if status == 401 || status == 403 {
			fail(w, 403, "文件夹访问已失效，请重新登录")
			return
		}
		fail(w, 502, "无法读取文件夹，请重试")
		return
	}
	songs := make([]folderTrack, 0, len(page))
	for _, item := range page {
		if item.Missing || item.ID == "" || !validPath(item.Path) {
			continue
		}
		if item.AlbumID != "" {
			item.CoverArt = "al-" + item.AlbumID
		}
		songs = append(songs, item.folderTrack)
	}
	reply(w, 200, map[string]any{"songs": songs, "more": len(page) == 200})
}
