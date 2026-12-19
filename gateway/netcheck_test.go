package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNetcheckRequiresLogin(t *testing.T) {
	old := client
	client = &http.Client{Transport: sourceAuthStub{}}
	defer func() { client = old }()
	a := app{sessions: t.TempDir(), netcheckDir: t.TempDir()}
	for _, file := range []string{"index.html", "sample.wav"} {
		if err := os.WriteFile(filepath.Join(a.netcheckDir, file), []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []string{"admin", "listener", "expired", ""} {
		s := session{ID: key, Username: key, Until: time.Now().Add(time.Hour)}
		if key == "expired" {
			s.Username = "admin"
			s.Until = time.Now().Add(-time.Hour)
		}
		if key != "" {
			data, _ := json.Marshal(s)
			if err := os.WriteFile(a.filename(key), data, 0600); err != nil {
				t.Fatal(err)
			}
		}
		for _, path := range []string{"/netcheck/", "/netcheck/sample.wav?check=1"} {
			for _, method := range []string{"GET", "HEAD"} {
				r := httptest.NewRequest(method, path, nil)
				if key != "" {
					r.AddCookie(&http.Cookie{Name: cookieName, Value: key})
				}
				want := 401
				if key == "admin" || key == "listener" {
					want = 200
				}
				if path != "/netcheck/" {
					r.Header.Set("Range", "bytes=1-3")
					if want == 200 {
						want = 206
					}
				}
				w := httptest.NewRecorder()
				a.ServeHTTP(w, r)
				if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
					t.Fatalf("%s %s %s: got %d, want %d", key, method, path, w.Code, want)
				}
				if want == 206 && method == "GET" && w.Body.String() != "ixt" {
					t.Fatal("wrong audio bytes")
				}
			}
		}
	}
}
