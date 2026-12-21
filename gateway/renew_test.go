package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestLibraryRenewal(t *testing.T) {
	old := client
	defer func() { client = old }()
	for _, name := range []string{"success", "logout", "password", "expired", "permissions", "denied", "outage", "missing header", "preference"} {
		t.Run(name, func(t *testing.T) {
			a := app{sessions: t.TempDir()}
			file := a.filename("test")
			s := session{ID: "one", Token: "old", Until: time.Now().Add(lifetime).UTC()}
			if name == "expired" {
				s.Until = time.Now().Add(-time.Minute)
			}
			if name == "permissions" {
				s.Revision = "previous"
			}
			b, _ := json.Marshal(s)
			if err := os.WriteFile(file, b, 0600); err != nil {
				t.Fatal(err)
			}
			calls := 0
			client = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.URL.Path != "/api/keepalive/" || r.Header.Get("X-ND-Authorization") != "Bearer old" {
					t.Fatal("unexpected request")
				}
				res := &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("{}"))}
				res.Header.Set("X-ND-Authorization", "new")
				switch name {
				case "logout":
					if err := revoke(file); err != nil {
						t.Fatal(err)
					}
				case "password":
					a.clean(s.ID)
				case "denied":
					res.StatusCode = 401
				case "outage":
					return nil, io.ErrUnexpectedEOF
				case "missing header":
					res.Header = nil
				case "preference":
					if _, code := updatePreference(file, s, true); code != 200 {
						t.Fatal(code)
					}
				}
				return res, nil
			})}
			a.renewSessions()
			if (calls == 0) != (name == "expired" || name == "permissions") {
				t.Fatal("unexpected renewal count", calls)
			}
			got, ok := a.read(file)
			if name == "expired" || name == "password" || name == "logout" {
				if ok {
					t.Fatal("session recreated")
				}
				return
			}
			want := "old"
			if name == "success" || name == "preference" {
				want = "new"
			}
			if !ok || got.Token != want || !got.Until.Equal(s.Until) || got.Remember != (name == "preference") {
				t.Fatal("wrong session state")
			}
		})
	}
}

func TestExpiredLibraryMessage(t *testing.T) {
	old := client
	defer func() { client = old }()
	for _, code := range []int{401, 403, 502} {
		client = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader("{}"))}, nil
		})}
		for _, handler := range []func(http.ResponseWriter, *http.Request, session){app{}.songIndex, app{}.browseFolders} {
			w := httptest.NewRecorder()
			handler(w, httptest.NewRequest("POST", "/", strings.NewReader("{}")), session{})
			if code == 502 && w.Code != 502 || code != 502 && (w.Code != 403 || !strings.Contains(w.Body.String(), "重新登录")) {
				t.Fatal(code, w.Code)
			}
		}
	}
}
