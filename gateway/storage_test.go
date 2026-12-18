package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestLibraryStorage(t *testing.T) {
	a := musicTest(t)
	a.sessions = t.TempDir()
	old := client
	defer func() { client = old }()
	client = &http.Client{Transport: sourceAuthStub{}}
	if err := a.music.Mkdir("folder", 0755); err != nil {
		t.Fatal(err)
	}
	for file, content := range map[string]string{"folder/a.FLAC": "abcd", "b.mp3": "12", "folder/a.lrc": "abc", "cover.jpg": "x", ".upload-temp": "unfinished"} {
		if err := a.music.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := a.music.Symlink("b.mp3", "alias.mp3"); err != nil {
		t.Fatal(err)
	}
	for _, user := range []string{"member", "admin"} {
		s := session{Username: user, ID: user, Until: time.Now().Add(time.Hour)}
		body, _ := json.Marshal(s)
		if err := os.WriteFile(a.filename(user), body, 0600); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/api/storage", strings.NewReader("{}"))
		r.Header.Set("X-Yitai", "1")
		r.Header.Set("X-Yitai-Account", s.scope())
		r.AddCookie(&http.Cookie{Name: cookieName, Value: user})
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if user == "member" {
			if w.Code != 403 {
				t.Fatal(w.Code)
			}
			continue
		}
		var usage map[string]int64
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &usage) != nil || usage["count"] != 2 || usage["songs"] != 6 || usage["lyrics"] != 3 || usage["other"] != 1 || usage["capacity"] <= 0 || usage["used"]+usage["free"] > usage["capacity"] {
			t.Fatal(w.Code, w.Body.String())
		}
	}
}
