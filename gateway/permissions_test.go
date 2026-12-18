package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPermissionBoundaries(t *testing.T) {
	a := app{access: t.TempDir()}
	s := session{ID: "user", Username: "User"}
	if a.applyPermissions(&s, true) != 200 || !s.rights.Online || !s.rights.allows("root.mp3") {
		t.Fatal("existing account changed")
	}
	old := s.browserScope()
	p := permissions{Restricted: true, Folders: []string{"Demo"}}
	for _, name := range []string{"root.mp3", "Demo2/x.mp3", "Demo/../x.mp3", "Demo/.secret/x.mp3", "Demo/file.txt"} {
		if p.allows(name) {
			t.Fatal(name)
		}
	}
	if !p.allows("Demo/Disc/x.mp3") {
		t.Fatal("nested song denied")
	}
	g := grants{pendingName("user"): {Permissions: p, Revision: "first"}}
	if e := a.saveGrants(g); e != nil {
		t.Fatal(e)
	}
	if a.applyPermissions(&s, false) != 401 || a.applyPermissions(&s, true) != 200 || s.browserScope() == old || s.rights.Online {
		t.Fatal("pending grant")
	}
	if err := os.Remove(filepath.Join(a.access, "users.json")); err != nil {
		t.Fatal(err)
	}
	if a.applyPermissions(&s, true) != 503 {
		t.Fatal("missing grant file failed open")
	}
}

func TestDisabledFeatures(t *testing.T) {
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	old := client
	client = &http.Client{Transport: sourceAuthStub{}}
	defer func() { client = old }()
	a := app{access: t.TempDir(), sessions: t.TempDir(), sources: t.TempDir()}
	s := session{ID: "user", Username: "user", Revision: "changed", Until: time.Now().Add(time.Hour)}
	g := grants{s.ID: {Permissions: permissions{Restricted: true, Online: true}, Revision: s.Revision}}
	if err := a.saveGrants(g); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(s)
	if err := os.WriteFile(a.filename("test"), b, 0600); err != nil {
		t.Fatal(err)
	}
	for _, route := range []string{"/api/password", "/api/resolveMusic", "/api/sourceScript", "/api/downloadSource", "/api/addSource", "/rest/getStarred2", "/rest/star", "/rest/unstar", "/rest/createPlaylist", "/rest/updatePlaylist", "/rest/deletePlaylist", "/rest/getPlaylist", "/rest/getPlaylists", "/api/permissions", "/api/sources", "/rest/search3"} {
		r := httptest.NewRequest("POST", route, strings.NewReader(`{"shared":true,"id":"`+strings.Repeat("a", 64)+`"}`))
		r.Header.Set("X-Yitai", "1")
		r.Header.Set("X-Yitai-Account", s.browserScope())
		r.AddCookie(&http.Cookie{Name: cookieName, Value: "test"})
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if route == "/api/sources" || route == "/rest/search3" {
			if w.Code != 200 || route == "/api/sources" && strings.TrimSpace(w.Body.String()) != "[]" {
				t.Fatal(route, w.Code, w.Body.String())
			}
		} else if w.Code != 403 {
			t.Fatal(route, w.Code)
		}
	}
}

func TestRestoredFolderPolicy(t *testing.T) {
	a := app{access: t.TempDir()}
	for _, raw := range []string{`{"restricted":true}`, `{"restricted":true,"folders":null}`, `{"restricted":true,"folders":[]}`, `{}`, `null`} {
		b := []byte(`{"u":{"revision":"r","permissions":` + raw + `}}`)
		if err := os.WriteFile(filepath.Join(a.access, "users.json"), b, 0600); err != nil {
			t.Fatal(err)
		}
		s := session{ID: "u"}
		code := a.applyPermissions(&s, true)
		if code == 503 && (raw == "{}" || raw == "null") {
			continue
		}
		if code != 200 || !s.rights.Restricted || s.rights.allows("Other/private.mp3") || s.rights.Folders == nil {
			t.Errorf("unexpected restored rights for %s", raw)
		}
	}
	if (permissions{Restricted: true}).allows("Other/private.mp3") {
		t.Fatal("nil folder list allowed a song")
	}
}
