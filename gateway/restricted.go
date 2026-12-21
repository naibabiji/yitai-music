package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"
)

type librarySong struct {
	folderTrack
	Missing    bool   `json:"missing,omitempty"`
	AlbumID    string `json:"albumId"`
	ArtistID   string `json:"artistId"`
	Track      int    `json:"track"`
	DiscNumber int    `json:"discNumber"`
}

func (a app) visible(s session, t librarySong) bool {
	if t.Missing || !songID.MatchString(t.ID) || !s.rights.allows(t.Path) || !a.folder(path.Dir(t.Path)) {
		return false
	}
	info, e := a.music.Lstat(t.Path)
	return e == nil && info.Mode().IsRegular()
}

func (a app) allowedSongs(ctx context.Context, s session) ([]librarySong, int) {
	songs := []librarySong{}
	if s.rights.Restricted && len(s.rights.Folders) == 0 {
		return songs, 200
	}
	seen := make(map[string]bool)
	for offset := 0; ; offset += 200 {
		var page []librarySong
		endpoint := fmt.Sprintf("/api/song?_sort=path&_order=ASC&_start=%d&_end=%d", offset, offset+200)
		// Let Navidrome narrow a single subtree before the exact check.
		if s.rights.Restricted && len(s.rights.Folders) == 1 {
			endpoint += "&path=" + url.QueryEscape(s.rights.Folders[0]+"/")
		}
		if code := native(ctx, "GET", endpoint, s.Token, nil, &page); code != 200 {
			if code == 401 || code == 403 {
				return nil, 403
			}
			return nil, 502
		}
		for _, t := range page {
			if t.Missing || !songID.MatchString(t.ID) {
				continue
			}
			if seen[t.ID] {
				return nil, 502
			}
			seen[t.ID] = true
			if s.rights.Restricted {
				if !a.visible(s, t) {
					continue
				}
				t.CoverArt = "mf-" + t.ID
			} else if t.AlbumID != "" {
				t.CoverArt = "al-" + t.AlbumID
			}
			songs = append(songs, t)
		}
		if len(page) < 200 {
			return songs, 200
		}
	}
}

func window[T any](items []T, offset, size string) []T {
	start, _ := strconv.Atoi(offset)
	n, err := strconv.Atoi(size)
	if err != nil {
		n = 100
	}
	start = max(0, min(start, len(items)))
	return items[start : start+max(0, min(n, 500, len(items)-start))]
}

type object = map[string]any

func subReply(w http.ResponseWriter, key string, value any) {
	reply(w, 200, object{"subsonic-response": object{"status": "ok", key: value}})
}

type albumView struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Artist string `json:"artist"`
	Cover  string `json:"coverArt"`
	Count  int    `json:"songCount"`
}
type artistView struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"albumCount"`
}

// Build metadata after filtering, including albums spanning several folders.
func restrictedCatalog(w http.ResponseWriter, m string, p url.Values, songs []librarySong) {
	q := strings.ToLower(strings.TrimSpace(p.Get("query")))
	matches := func(s string) bool { return strings.Contains(strings.ToLower(s), q) }
	id := p.Get("id")
	var tracks []librarySong
	albums := map[string]*albumView{}
	artists := map[string]*artistView{}
	byArtist := map[string]map[string]bool{}
	for _, t := range songs {
		if m == "getAlbum" && t.AlbumID == id || m == "search3" && matches(t.Title+" "+t.Artist+" "+t.Album) {
			tracks = append(tracks, t)
		}
		if albums[t.AlbumID] == nil {
			albums[t.AlbumID] = &albumView{t.AlbumID, t.Album, t.Artist, t.CoverArt, 0}
		}
		albums[t.AlbumID].Count++
		if artists[t.ArtistID] == nil {
			artists[t.ArtistID] = &artistView{t.ArtistID, t.Artist, 0}
			byArtist[t.ArtistID] = map[string]bool{}
		}
		byArtist[t.ArtistID][t.AlbumID] = true
	}
	var al []*albumView
	var ar []*artistView
	for k, v := range albums {
		if matches(v.Name+" "+v.Artist) && (m != "getArtist" || byArtist[id][k]) {
			al = append(al, v)
		}
	}
	for k, v := range artists {
		if matches(v.Name) {
			v.Count = len(byArtist[k])
			ar = append(ar, v)
		}
	}
	slices.SortFunc(al, func(a, b *albumView) int {
		if a.Name == b.Name {
			return strings.Compare(a.ID, b.ID)
		}
		return strings.Compare(a.Name, b.Name)
	})
	slices.SortFunc(ar, func(a, b *artistView) int {
		if a.Name == b.Name {
			return strings.Compare(a.ID, b.ID)
		}
		return strings.Compare(a.Name, b.Name)
	})
	switch m {
	case "getArtists":
		subReply(w, "artists", object{"index": []object{{"artist": ar}}})
	case "getAlbumList2":
		subReply(w, "albumList2", object{"album": window(al, p.Get("offset"), p.Get("size"))})
	case "getAlbum":
		if albums[id] == nil {
			fail(w, 403, "专辑不可用")
			return
		}
		subReply(w, "album", object{"id": id, "song": tracks})
	case "getArtist":
		if artists[id] == nil {
			fail(w, 403, "歌手不可用")
			return
		}
		subReply(w, "artist", object{"id": id, "album": al})
	case "search3":
		subReply(w, "searchResult3", object{"song": window(tracks, p.Get("songOffset"), p.Get("songCount")), "album": window(al, p.Get("albumOffset"), p.Get("albumCount")), "artist": window(ar, p.Get("artistOffset"), p.Get("artistCount"))})
	default:
		fail(w, 403, "未授权")
	}
}

type playlistView struct {
	ID     string        `json:"id"`
	Owner  string        `json:"owner"`
	Name   string        `json:"name"`
	Count  int           `json:"songCount"`
	Smart  bool          `json:"smart"`
	Public bool          `json:"public"`
	Entry  []librarySong `json:"entry,omitempty"`
}
type collectionResponse struct {
	Status    string
	Playlists struct{ Playlist []playlistView }
	Playlist  playlistView
	Starred2  struct{ Song []struct{ ID string } }
}

func (s session) collection(ctx context.Context, method, id string) (collectionResponse, bool) {
	var body struct {
		R collectionResponse `json:"subsonic-response"`
	}
	p := url.Values{}
	if id != "" {
		p.Set("id", id)
	}
	req, e := s.request(ctx, method, p)
	if e != nil {
		return body.R, false
	}
	res, e := client.Do(req)
	if e != nil {
		return body.R, false
	}
	defer res.Body.Close()
	ok := json.NewDecoder(res.Body).Decode(&body) == nil && body.R.Status == "ok"
	return body.R, ok
}

func (s session) restrictedCollection(w http.ResponseWriter, ctx context.Context, m string, p url.Values, songs []librarySong) bool {
	allowed := map[string]librarySong{}
	for _, t := range songs {
		allowed[t.ID] = t
	}
	owned := func(v playlistView) bool { return v.Owner == s.Username && !v.Smart && !v.Public && v.ID != "" }
	load := func(id string) (playlistView, bool) {
		meta, ok := s.collection(ctx, "getPlaylist", id)
		v := meta.Playlist
		if !ok || !owned(v) || v.ID != id || v.Count != len(v.Entry) {
			return v, false
		}
		for i, t := range v.Entry {
			song, ok := allowed[t.ID]
			if !ok {
				return v, false
			}
			v.Entry[i] = song
		}
		return v, true
	}
	if m == "getStarred2" || m == "getPlaylists" {
		meta, ok := s.collection(ctx, m, "")
		if !ok {
			fail(w, 502, "无法读取收藏或歌单")
			return true
		}
		if m == "getStarred2" {
			var result []librarySong
			for _, item := range meta.Starred2.Song {
				if t, ok := allowed[item.ID]; ok {
					result = append(result, t)
				}
			}
			subReply(w, "starred2", object{"song": result})
		} else {
			var lists []playlistView
			for _, item := range meta.Playlists.Playlist {
				if owned(item) {
					if v, ok := load(item.ID); ok {
						v.Entry = nil
						lists = append(lists, v)
					}
				}
			}
			subReply(w, "playlists", object{"playlist": lists})
		}
		return true
	}
	for _, key := range []string{"songId", "songIdToAdd"} {
		for _, id := range p[key] {
			if _, ok := allowed[id]; !ok {
				fail(w, 403, "歌曲不可用")
				return true
			}
		}
	}
	if m == "createPlaylist" && !p.Has("playlistId") {
		return false
	}
	id := p.Get("playlistId")
	if m == "getPlaylist" || m == "deletePlaylist" {
		id = p.Get("id")
	}
	if id == "" || len(p["playlistId"]) > 1 || len(p["id"]) > 1 {
		fail(w, 403, "歌单不可用")
		return true
	}
	v, ok := load(id)
	if !ok {
		fail(w, 403, "歌单不可用")
		return true
	}
	if m == "getPlaylist" {
		subReply(w, "playlist", v)
		return true
	}
	return false
}

// Return false only when the exact operation may proceed upstream.
func (a app) limitREST(w http.ResponseWriter, r *http.Request, s session, m string, p url.Values) bool {
	collection := false
	switch m {
	case "getPlaylists", "getPlaylist", "createPlaylist", "updatePlaylist", "deletePlaylist":
		if !s.rights.Playlists {
			fail(w, 403, "歌单已关闭")
			return true
		}
		collection = true
	case "getStarred2", "star", "unstar":
		if !s.rights.Favorites {
			fail(w, 403, "收藏已关闭")
			return true
		}
		collection = m == "getStarred2"
	}
	if !s.rights.Restricted {
		return false
	}
	switch m {
	case "stream", "getSong", "getLyricsBySongId", "star", "unstar", "getCoverArt":
		id := p.Get("id")
		if m == "getCoverArt" {
			id = strings.TrimPrefix(id, "mf-")
			p.Set("id", "mf-"+id)
		}
		var t librarySong
		if !songID.MatchString(id) || native(r.Context(), "GET", "/api/song/"+id, s.Token, nil, &t) != 200 || t.ID != id || !a.visible(s, t) {
			fail(w, 403, "歌曲不可用")
			return true
		}
		if m == "getSong" {
			t.CoverArt = "mf-" + id
			subReply(w, "song", t)
			return true
		}
		return false
	}
	songs, code := a.allowedSongs(r.Context(), s)
	if code == 403 {
		libraryExpired(w)
		return true
	}
	if code != 200 {
		fail(w, 502, "无法读取曲库")
		return true
	}
	if collection {
		return s.restrictedCollection(w, r.Context(), m, p, songs)
	}
	restrictedCatalog(w, m, p, songs)
	return true
}
