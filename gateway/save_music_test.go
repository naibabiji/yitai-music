package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSaveMusic(t *testing.T) {
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	a := musicTest(t)
	a.sessions = t.TempDir()
	for _, name := range []string{"admin", "family"} {
		raw, _ := json.Marshal(session{ID: name, Username: name, Until: time.Now().Add(time.Hour)})
		if err := os.WriteFile(a.filename(name), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	// Simulate ffprobe here. The Docker smoke test uses the actual binary.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "ffprobe"), []byte(`#!/bin/sh
read -r content
[ "$content" = sample ] || exit 1
echo '{"streams":[{"codec_type":"audio"}],"format":{"format_name":"flac"}}'
`), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	old, oldMedia := client, mediaClient
	defer func() { client = old; mediaClient = oldMedia }()
	scans, hits := 0, 0
	client = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/rest/startScan" {
			scans++
			if scans > 1 {
				return nil, io.ErrUnexpectedEOF
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"subsonic-response":{"status":"ok"}}`))}, nil
		}
		return (sourceAuthStub{}).RoundTrip(r)
	})}
	mediaClient = &http.Client{CheckRedirect: oldMedia.CheckRedirect, Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		hits++
		if r.Method != "GET" || r.Header.Get("Referer")+r.Header.Get("Cookie")+r.Header.Get("Authorization")+r.Header.Get("X-Yitai-Account") != "" {
			t.Error("credentials sent")
		}
		body := "sample\n"
		res := &http.Response{StatusCode: 200, Header: http.Header{}, ContentLength: -1}
		switch r.URL.Path {
		case "/start":
			res.StatusCode = 302
			res.Header.Set("Location", "https://cdn.invalid/audio.bin")
		case "/blocked":
			res.StatusCode = 302
			res.Header.Set("Location", "http://127.0.0.1/")
		case "/partial":
			res.StatusCode = 206
		case "/oversized":
			res.ContentLength = onlineSongLimit + 1
		case "/short":
			res.ContentLength = 8888
		case "/bad":
			body = "not audio"
		case "/audio.bin":
		default:
			t.Fatal("unexpected media destination")
		}
		res.Body = io.NopCloser(strings.NewReader(body))
		return res, nil
	})}
	var lyric string
	call := func(user, title, address string, code int) string {
		t.Helper()
		raw, _ := json.Marshal(saveMusicInput{Lyric: lyric, Title: title, Artist: "A/B", Quality: "320k", Address: address})
		r := httptest.NewRequest("POST", "/api/saveMusic", bytes.NewReader(raw))
		r.AddCookie(&http.Cookie{Name: cookieName, Value: user})
		r.Header.Set("X-Yitai", "1")
		r.Header.Set("X-Yitai-Account", session{ID: user}.scope())
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if code != w.Code || strings.Contains(w.Body.String(), "secret") {
			t.Fatal(code, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	const addr = "https://media.invalid/start?token=secret"
	call("family", "Song", addr, 403)
	if !strings.Contains(call("admin", "", addr, 400), "歌曲名称") {
		t.Fatal("missing filename error")
	}
	if !strings.Contains(call("admin", "Song", "https://example.com/self", 400), "播放地址") {
		t.Fatal("missing media address error")
	}
	for _, u := range []string{"file:///tmp/test", "http://192.168.1.1/", "http://[::1]/", "https://name:pass@audio.invalid/", "https://audio.invalid:22/"} {
		call("admin", "Song", u, 400)
	}
	if hits != 0 {
		t.Fatal("unexpected request")
	}
	call("admin", "Song", "https://media.invalid/oversized", 413)
	for _, name := range []string{"blocked", "partial", "short", "bad"} {
		call("admin", "Song", "https://media.invalid/"+name, 502)
	}
	entries, err := os.ReadDir(a.music.Name())
	if err != nil || len(entries) != 0 || scans != 0 {
		t.Fatal("partial files or scan", err)
	}
	lyric = "bad\x00"
	call("admin", "Song", addr, 400)
	lyric = "[00:01.00]歌词"
	body := call("admin", "Song", addr, 200)
	if v, err := a.music.ReadFile("在线音乐/A_B - Song [320k].lrc"); err != nil || string(v) != lyric {
		t.Fatal("missing paired lyrics", err)
	}
	lyric = ""
	if !strings.Contains(body, `"scanStarted":true`) {
		t.Fatal(body)
	}
	before := hits
	call("admin", "Song", addr, 409)
	raw, err := a.music.ReadFile("在线音乐/A_B - Song [320k].flac")
	if hits != before || scans != 1 || err != nil || string(raw) != "sample\n" {
		t.Fatal("duplicate download or invalid file", err)
	}
	body = call("admin", "Second", addr, 200)
	if !strings.Contains(body, `"scanStarted":false`) || scans != 2 {
		t.Fatal(body)
	}
	if _, err = a.music.Stat("在线音乐/A_B - Second [320k].flac"); err != nil {
		t.Fatal(err)
	}

	lyric = "纯文本歌词"
	call("admin", "Plain", addr, 200)
	if v, err := a.music.ReadFile("在线音乐/A_B - Plain [320k].txt"); err != nil || string(v) != lyric {
		t.Fatal("missing text", err)
	}
	if err := os.WriteFile(filepath.Join(a.music.Name(), "在线音乐/A_B - Existing [320k].LRC"), []byte("old"), 0644); err != nil {
		t.Fatal(err)
	}
	before = hits
	call("admin", "Existing", addr, 409)
	if hits != before {
		t.Fatal("download despite existing lyrics")
	}
	if _, err := a.music.Stat("在线音乐/A_B - Existing [320k].flac"); !os.IsNotExist(err) {
		t.Fatal("unexpected audio")
	}
}

func TestChunkedSaveLimit(t *testing.T) {
	a := musicTest(t)
	body := http.MaxBytesReader(nil, io.NopCloser(strings.NewReader("abcde")), 4)
	_, _, err := a.stage(httptest.NewRequest("POST", "/", nil), body, true, -1)
	if _, ok := err.(*http.MaxBytesError); !ok {
		t.Fatal(err)
	}
	if entries, e := os.ReadDir(a.music.Name()); e != nil || len(entries) != 0 {
		t.Fatal("temporary file left", e)
	}
}
