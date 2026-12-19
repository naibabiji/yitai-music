package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestFolderEdits(t *testing.T) {
	a := musicTest(t)
	call := func(method, folder, dir, version string, code int) folderPreview {
		t.Helper()
		b, _ := json.Marshal(object{"folder": folder, "dir": dir, "version": version})
		w := httptest.NewRecorder()
		a.admin(w, httptest.NewRequest("POST", "/api/"+method, strings.NewReader(string(b))), session{})
		if w.Code != code {
			t.Fatal(method, folder, w.Code, w.Body.String())
		}
		var p folderPreview
		if method == "folderPreview" && code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
				t.Fatal(err)
			}
		}
		return p
	}
	for _, dir := range []string{"a/sub", "b/a", "c", "empty"} {
		if err := a.music.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
	}
	write := func(name string) {
		if err := a.music.WriteFile(name, []byte("demo"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("a/sub/1.mp3")
	write("a/.hidden")
	write("a/sub/1.lrc")
	write("keep.mp3")
	for _, name := range []string{"", ".", "/", "..", "../a", "a/../b"} {
		for _, m := range []string{"deleteFolder", "folderPreview", "moveFolder"} {
			call(m, name, "c", "", 400)
		}
	}
	call("moveFolder", "a", "a/sub", "", 400)
	call("moveFolder", "a", "b", "", 409)
	call("moveFolder", "a", "c", "", 200)
	p := call("folderPreview", "c/a", "", "", 200)
	if p.Songs != 1 || p.Files != 3 || p.Folders != 1 || p.Size != 12 {
		t.Fatal(p)
	}
	write("c/a/new.flac")
	call("deleteFolder", "c/a", "", p.Version, 409)
	p = call("folderPreview", "c/a", "", "", 200)
	if p.Files != 4 {
		t.Fatal(p)
	}
	call("deleteFolder", "c/a", "", p.Version, 200)
	if _, err := a.music.Stat("c/a"); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	p = call("folderPreview", "empty", "", "", 200)
	call("deleteFolder", "empty", "", p.Version, 200)
	if err := a.music.Symlink("../keep.mp3", "b/link"); err != nil {
		t.Fatal(err)
	}
	call("folderPreview", "b", "", "", 409)
	call("deleteFolder", "b", "", "", 409)
	if _, err := a.music.Stat("keep.mp3"); err != nil {
		t.Fatal(err)
	}
}

func TestIndexScope(t *testing.T) {
	a := musicTest(t)
	if err := a.music.Mkdir("ok", 0700); err != nil {
		t.Fatal(err)
	}
	if err := a.music.WriteFile("ok/song.mp3", nil, 0600); err != nil {
		t.Fatal(err)
	}
	old := client
	defer func() { client = old }()
	client = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`[{"id":"one","path":"ok/song.mp3","title":"T"},{"id":"other","path":"private/song.mp3"},{"id":"missing","missing":true}]`))}, nil
	})}
	for _, restricted := range []bool{true, false} {
		s := session{}
		s.rights.Restricted = restricted
		s.rights.Folders = []string{"ok"}
		w := httptest.NewRecorder()
		a.songIndex(w, httptest.NewRequest("POST", "/api/songIndex", nil), s)
		b := w.Body.String()
		if w.Code != 200 || !strings.Contains(b, "one") || strings.Contains(b, "path") || strings.Contains(b, "missing") || strings.Contains(b, "other") == restricted {
			t.Fatal(b)
		}
	}
}
