package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSessionCleanup(t *testing.T) {
	a := app{sessions: t.TempDir()}
	for _, s := range []session{{ID: "one", Until: time.Now().Add(time.Hour)}, {ID: "two", Until: time.Now().Add(time.Hour)}, {ID: "expired", Until: time.Now().Add(-time.Hour)}} {
		b, _ := json.Marshal(s)
		if err := os.WriteFile(a.filename(s.ID), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	a.clean("one")
	for _, id := range []string{"one", "two", "expired"} {
		if _, ok := a.read(a.filename(id)); ok != (id == "two") {
			t.Fatal(id)
		}
	}
}
func TestUnauthenticated(t *testing.T) {
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	a := app{sessions: t.TempDir()}
	for _, p := range []string{"/api/onlineCatalog", "/api/saveMusic", "/api/resolveMusic", "/api/sources", "/api/sourceScript", "/api/downloadSource", "/api/addSource", "/api/removeSource", "/api/browseFolders", "/rest/createPlaylist", "/rest/updatePlaylist", "/rest/deletePlaylist", "/api/upload", "/api/delete", "/api/users", "/rest/star", "/api/password"} {
		r := httptest.NewRequest("POST", p, nil)
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatal(p, w.Code)
		}
		r.Header.Set("X-Yitai", "1")
		w = httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if w.Code != 401 {
			t.Fatal(p, w.Code)
		}
	}
}
func TestAudioPaths(t *testing.T) {
	for _, name := range []string{"../x.mp3", "music/../x.mp3", "/x.ogg", "a\\b.flac", "x.mp3.exe", "cache/.x/song.mp3", "a//b.wav"} {
		if audioPath(name) {
			t.Fatal(name)
		}
	}
	if !audioPath("演唱会/一 首歌.FLAC") {
		t.Fatal("valid path")
	}
}

func TestStaleAccount(t *testing.T) {
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	a := app{sessions: t.TempDir()}
	s := session{ID: "second", Until: time.Now().Add(time.Hour)}
	data, _ := json.Marshal(s)
	file := a.filename("test-session")
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, scope := range []string{"", (session{ID: "first"}).scope()} {
		for _, path := range []string{"/api/onlineCatalog", "/api/saveMusic", "/api/resolveMusic", "/api/sources", "/api/sourceScript", "/api/downloadSource", "/api/addSource", "/api/removeSource", "/api/logout", "/api/remember", "/api/uploadGroup", "/api/delete", "/rest/star", "/rest/updatePlaylist", "/rest/stream?scope=" + scope} {
			r := httptest.NewRequest("POST", path, nil)
			if r.URL.Path == "/rest/stream" {
				r.Method = "GET"
			}
			r.Header.Set("Cookie", cookieName+"=test-session")
			r.Header.Set("X-Yitai", "1")
			r.Header.Set("X-Yitai-Account", scope)
			w := httptest.NewRecorder()
			a.ServeHTTP(w, r)
			if w.Code != 401 || len(w.Result().Cookies()) != 0 {
				t.Fatal(path, w.Code)
			}
		}
	}
	if _, ok := a.read(file); !ok {
		t.Fatal("stale logout removed current session")
	}
}

func TestAdminLink(t *testing.T) {
	for _, tc := range []struct {
		link, host     string
		admin, visible bool
	}{
		{"", "127.0.0.1:8863", true, false},
		{"http://127.0.0.1:8862/", "127.0.0.1:8863", true, true},
		{"http://127.0.0.1:8862/", "music.example", true, false},
		{"https://admin.example/music/", "music.example", true, true},
		{"https://admin.example/", "music.example", false, false},
		{"http://admin.example/", "music.example", true, false},
		{"https://user@admin.example/", "music.example", true, false},
		{"https://admin.example/?token=test", "music.example", true, false},
		{"javascript:alert(1)", "music.example", true, false},
	} {
		t.Setenv("YITAI_ADMIN_URL", tc.link)
		var info response
		info.User.AdminRole = tc.admin
		r := httptest.NewRequest("POST", "/api/session", nil)
		r.Host = tc.host
		w := httptest.NewRecorder()
		app{}.identity(w, r, session{ID: "demo"}, info)
		var data map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		link, shown := data["adminURL"]
		if _, ok := data["playerVersion"]; ok != tc.admin {
			t.Fatal("player version visibility")
		}
		if shown != tc.visible || (shown && link != tc.link) || data["version"] != nil {
			t.Errorf("wrong account response for %+v", tc)
		}
	}
}

func TestOnlineDisabled(t *testing.T) {
	a := app{sessions: t.TempDir()}
	for _, value := range []string{"", "false", "invalid"} {
		t.Setenv("ONLINE_MUSIC_ENABLED", value)
		for _, path := range []string{"/online/", "/online/audio-worker.js", "/api/onlineCatalog", "/api/saveMusic", "/api/resolveMusic", "/api/sources", "/api/sourceScript", "/api/downloadSource", "/api/addSource", "/api/removeSource"} {
			method := "POST"
			if strings.HasPrefix(path, "/online/") {
				method = "GET"
			}
			w := httptest.NewRecorder()
			a.ServeHTTP(w, httptest.NewRequest(method, path, nil))
			if w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal(value, path, w.Code)
			}
		}
	}
	for _, value := range []string{"true", "false"} {
		t.Setenv("ONLINE_MUSIC_ENABLED", value)
		w := httptest.NewRecorder()
		app{}.identity(w, httptest.NewRequest("POST", "/api/session", nil), session{ID: "private"}, response{})
		var user struct {
			Online bool
			ID     string
		}
		if json.Unmarshal(w.Body.Bytes(), &user) != nil || user.ID != "private" || user.Online != (value == "true") {
			t.Fatal(value)
		}
	}
}

func TestOnlinePages(t *testing.T) {
	a := app{onlineDir: t.TempDir()}
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	for url, file := range map[string]string{"/online/": "index.html", "/online/audio-worker.js": "audio-worker.js"} {
		if err := os.WriteFile(filepath.Join(a.onlineDir, file), []byte(file), 0600); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		a.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if w.Code != 200 || w.Body.String() != file || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(url, w.Code)
		}
		wantPolicy := ""
		if file == "audio-worker.js" {
			wantPolicy = "upgrade-insecure-requests"
		}
		if w.Header().Get("Content-Security-Policy") != wantPolicy {
			t.Fatal("unexpected media policy", url)
		}
	}
	for _, url := range []string{"/online/index.html", "/online/other", "/online/../index.html"} {
		w := httptest.NewRecorder()
		a.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if w.Code != 404 {
			t.Fatal(url, w.Code)
		}
	}
}
