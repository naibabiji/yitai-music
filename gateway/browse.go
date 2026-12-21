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

func (a app) browseFolders(w http.ResponseWriter, r *http.Request, s session) {
	var in struct{ Offset int }
	if !data(r, &in) || in.Offset < 0 || in.Offset > 1<<31-201 {
		fail(w, 400, "分页参数无效")
		return
	}
	if s.rights.Restricted {
		songs, code := a.allowedSongs(r.Context(), s)
		if code == 403 {
			libraryExpired(w)
			return
		}
		if code != 200 {
			fail(w, 502, "无法读取文件夹")
			return
		}
		end := min(len(songs), in.Offset+200)
		reply(w, 200, map[string]any{"songs": songs[min(end, in.Offset):end], "more": len(songs) > end})
		return
	}
	var page []librarySong
	endpoint := fmt.Sprintf("/api/song?_sort=path&_order=ASC&_start=%d&_end=%d", in.Offset, in.Offset+200)
	status := native(r.Context(), "GET", endpoint, s.Token, nil, &page)
	if status != 200 {
		if status == 401 || status == 403 {
			libraryExpired(w)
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

// One compact collection for local pagination and playback. Do not return
// native paths, authorization fields or the rest of the upstream metadata.
func (a app) songIndex(w http.ResponseWriter, r *http.Request, s session) {
	songs, code := a.allowedSongs(r.Context(), s)
	if code == 403 {
		libraryExpired(w)
		return
	}
	if code != 200 {
		fail(w, 502, "曲库读取失败，请重试")
		return
	}
	type track struct {
		ID         string  `json:"id"`
		Title      string  `json:"title"`
		Artist     string  `json:"artist"`
		Album      string  `json:"album"`
		Duration   float64 `json:"duration"`
		CoverArt   string  `json:"coverArt,omitempty"`
		Track      int     `json:"track,omitempty"`
		DiscNumber int     `json:"discNumber,omitempty"`
	}
	result := make([]track, 0, len(songs))
	for _, t := range songs {
		result = append(result, track{t.ID, t.Title, t.Artist, t.Album, t.Duration, t.CoverArt, t.Track, t.DiscNumber})
	}
	reply(w, 200, result)
}

func libraryExpired(w http.ResponseWriter) {
	fail(w, 403, "曲库访问已失效，请退出后重新登录。")
}
