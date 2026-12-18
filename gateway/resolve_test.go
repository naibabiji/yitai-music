package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMusicPeer(t *testing.T) {
	for _, addr := range []string{"localhost:80", "127.0.0.1:80", "[::1]:443", "[::ffff:10.1.1.1]:80", "192.168.1.1:443", "172.16.1.2:80", "100.100.100.200:80", "169.254.169.254:80", "168.63.129.16:80", "[fc00::1]:80", "[fe80::1]:80", "[64:ff9b::7f00:1]:80", "[2002:7f00:1::]:80", "0.0.0.0:80", "[::]:80", "224.0.0.1:80", "[2001:db8::1]:80"} {
		if checkMusicPeer(context.Background(), "tcp", addr, nil) == nil {
			t.Error(addr)
		}
	}
	for _, addr := range []string{"1.1.1.1:443", "[2606:4700:4700::1111]:80"} {
		if checkMusicPeer(context.Background(), "tcp", addr, nil) != nil {
			t.Error(addr)
		}
	}
}

func TestFetchResolution(t *testing.T) {
	old := resolveClient
	defer func() { resolveClient = old }()
	target, _ := url.Parse("http://music.invalid/song/id")
	for _, tc := range []struct {
		kind, body   string
		status, want int
	}{
		{"application/json", `{"url":"https://audio.invalid/sample"}`, 200, 200},
		{"text/plain", "no track", 404, 200},
		{"text/plain", "slow down", 429, 200},
		{"application/json", "{}", 302, 502},
		{"audio/mpeg", "music", 200, 502},
		{"text/html", "<html>", 200, 502},
		{"text/plain", strings.Repeat("x", 256<<10+1), 200, 502},
		{"", "\xff", 200, 502},
	} {
		calls := 0
		resolveClient = &http.Client{CheckRedirect: old.CheckRedirect, Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
			calls++
			if r.URL.String() != target.String() || r.Method != "GET" || r.Body != nil || r.Header.Get("Tag") != "ok" || r.Header.Get("Ver") != "1" || len(r.Header) != 2 {
				t.Fatal("unexpected upstream request")
			}
			return &http.Response{StatusCode: tc.status, Header: http.Header{"Location": {"http://localhost/"}, "Set-Cookie": {"s=private"}, "Content-Type": {tc.kind}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})}
		r := httptest.NewRequest("POST", "/api/resolveMusic", nil)
		r.Header.Set("Cookie", "secret")
		w := httptest.NewRecorder()
		fetchResolution(w, r, target, map[string]string{"Tag": "ok", "ver": "1", "cookie": "secret", "authorization": "secret", "X-Yitai-Account": "secret", "Host": "secret"})
		if calls != 1 || w.Code != tc.want || w.Header().Get("Set-Cookie") != "" || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "secret") {
			t.Fatal(tc.status, w.Code, calls)
		}
		if tc.want == 200 && !strings.Contains(w.Body.String(), tc.body) {
			t.Error("missing body")
		}
	}
}

func TestResolutionRoute(t *testing.T) {
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	old, oldAuth := resolveClient, client
	defer func() { resolveClient = old; client = oldAuth }()
	client = &http.Client{Transport: sourceAuthStub{}}
	calls := 0
	resolveClient = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"url":"https://audio.invalid/track"}`))}, nil
	})}
	a := app{sessions: t.TempDir(), sources: t.TempDir()}
	s := session{ID: "sample", Until: time.Now().Add(time.Hour)}
	b, _ := json.Marshal(s)
	if err := os.WriteFile(a.filename("test"), b, 0600); err != nil {
		t.Fatal(err)
	}
	call := func(address string, want int) {
		t.Helper()
		body, _ := json.Marshal(resolveInput{Address: address})
		r := httptest.NewRequest("POST", "/api/resolveMusic", bytes.NewReader(body))
		r.Header.Set("X-Yitai", "1")
		r.Header.Set("X-Yitai-Account", s.scope())
		r.AddCookie(&http.Cookie{Name: cookieName, Value: "test"})
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(w.Code, address)
		}
	}
	call("http://music.invalid/track", 403)
	dir := filepath.Join(a.sources, "shared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	route := "http://music.invalid/track/" + strings.Repeat("a", 32) + "/128k"
	entry, _ := json.Marshal(sourceInfo{Shared: true, Resolver: resolutionKey(route)})
	file := filepath.Join(dir, "demo.source")
	if err := os.WriteFile(file, entry, 0600); err != nil {
		t.Fatal(err)
	}
	for _, addr := range []string{"file:///sample", "http:///missing", "http://me:pass@music.invalid", "http://music.invalid:8080/", "http://music.invalid/#sample"} {
		call(addr, 400)
	}
	call("http://other.invalid/track", 403)
	call("http://music.invalid/track", 403)
	call(route+"?extra=yes", 403)
	call(strings.Replace(route, "music.invalid", "other.invalid", 1), 403)
	call(strings.Replace(route, "128k", "320k", 1), 403)
	call(strings.Replace(route, strings.Repeat("a", 32), strings.Repeat("B", 32), 1), 200)
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	call(route, 403)
	if calls != 1 {
		t.Fatal(calls)
	}
}

func TestSharedHTTPS(t *testing.T) {
	old := resolveClient
	defer func() { resolveClient = old }()
	calls := 0
	resolveClient = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Tag") != "" || r.Header.Get("X-Client") != "demo" || (r.Header.Get("X-Token") == "temporary") != (r.URL.Path == "/lx/api/") || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Fatal("incorrect forwarding")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"code":200}`))}, nil
	})}
	a := app{sources: t.TempDir()}
	id := strings.Repeat("a", 64)
	dir := filepath.Join(a.sources, "shared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, id+".source")
	if err := os.WriteFile(file, []byte(`{"shared":true,"name":"sample.js"}
 primary: 'music.invalid',
 backend: '/lx/api/',
`), 0600); err != nil {
		t.Fatal(err)
	}
	call := func(key, addr string, want int) {
		t.Helper()
		b, _ := json.Marshal(resolveInput{SourceID: key, Address: addr, Headers: map[string]string{"x-client": "demo", "x-token": "temporary", "tag": "private", "authorization": "private", "cookie": "private"}})
		w := httptest.NewRecorder()
		a.resolveMusic(w, httptest.NewRequest("POST", "/api/resolveMusic", bytes.NewReader(b)))
		if w.Code != want {
			t.Fatal(w.Code, addr)
		}
	}
	token := "https://music.invalid/lx/api/token.php?device_id=sample"
	lookup := "https://music.invalid/lx/api/?source=kw&songmid=42&quality=128k"
	call(id, token, 200)
	call(id, lookup, 200)
	call(id, strings.Replace(lookup, "kw", "wy", 1), 200)
	call(id, strings.Replace(lookup, "kw", "qq", 1), 403)
	call(id, strings.Replace(lookup, "kw", "kg", 1)+"&hash=123", 200)
	call("", lookup, 403)
	for _, s := range []string{strings.Replace(token, "music.invalid", "other.invalid", 1), token + "&extra=1", lookup + "&source=kw", lookup + "&url=other", strings.Replace(lookup, "/lx/api/", "/other/", 1)} {
		call(id, s, 403)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	call(id, token, 403)
	if calls != 4 {
		t.Fatal(calls)
	}
}
