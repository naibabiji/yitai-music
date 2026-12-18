package main

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type sourceAuthStub struct{}

func (sourceAuthStub) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Path != "/rest/getUser" {
		panic("unexpected outbound request")
	}
	if err := r.ParseForm(); err != nil {
		panic(err)
	}
	body := `{"subsonic-response":{"status":"ok"}}`
	if r.Form.Get("username") == "admin" {
		body = `{"subsonic-response":{"status":"ok","user":{"adminRole":true}}}`
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestAccountSources(t *testing.T) {
	t.Setenv("ONLINE_MUSIC_ENABLED", "true")
	old := client
	client = &http.Client{Transport: sourceAuthStub{}}
	defer func() { client = old }()
	a := app{sessions: t.TempDir(), sources: t.TempDir()}
	for _, key := range []string{"alice1", "alice2", "bob1"} {
		name := key[:len(key)-1]
		username := name
		if name == "alice" {
			username = "admin"
		}
		b, _ := json.Marshal(session{ID: name, Username: username, Until: time.Now().Add(time.Hour)})
		if err := os.WriteFile(a.filename(key), b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	call := func(key, action, meta, script string, status int) string {
		t.Helper()
		var buf bytes.Buffer
		typ := "application/json"
		if action == "addSource" {
			mw := multipart.NewWriter(&buf)
			if meta != "" {
				mw.WriteField("confirmed", meta)
			}
			if script != "" {
				part, _ := mw.CreateFormFile("script", "test.js")
				io.WriteString(part, script)
			}
			mw.Close()
			typ = mw.FormDataContentType()
		} else {
			buf.WriteString(meta)
		}
		req := httptest.NewRequest("POST", "/api/"+action, &buf)
		req.Header.Set("Content-Type", typ)
		req.Header.Set("X-Yitai", "1")
		req.Header.Set("X-Yitai-Account", session{ID: key[:len(key)-1]}.scope())
		req.AddCookie(&http.Cookie{Name: cookieName, Value: key})
		w := httptest.NewRecorder()
		a.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatal(action, w.Code, w.Body.String())
		}
		return strings.TrimSpace(w.Body.String())
	}
	list := func(key string) string { return call(key, "sources", "", "", 200) }
	if list("alice1") != "[]" {
		t.Fatal("unexpected defaults")
	}
	call("alice1", "addSource", "", "test", 400)
	call("bob1", "addSource", `{"name":"large.js"}`, strings.Repeat("x", scriptLimit+1), 413)
	if entries, err := os.ReadDir(filepath.Join(a.sources, session{ID: "bob"}.scope())); err != nil || len(entries) != 0 {
		t.Fatal("oversize residue", err)
	}
	call("bob1", "downloadSource", `{"url":"https://files.invalid/sample.js"}`, "", 403)
	call("alice1", "addSource", `{"url":"javascript:alert(1)"}`, "", 400)
	call("alice1", "addSource", `{"name":"empty.js"}`, "", 400)
	script := strings.Repeat("/* sample */", 10000)
	saved := call("alice1", "addSource", `{"name":"test.js"}`, script, 200)
	call("alice2", "addSource", `{"name":"test.js"}`, script, 200)
	if list("alice2") != "["+saved+"]" || list("bob1") != "[]" {
		t.Fatal("account scope or duplicate")
	}
	var src sourceInfo
	json.Unmarshal([]byte(saved), &src)
	raw, err := os.ReadFile(filepath.Join(a.sources, session{ID: "alice"}.scope(), src.ID+".source"))
	if err != nil || !bytes.HasSuffix(raw, []byte(script)) {
		t.Fatal("script not saved")
	}
	if call("alice2", "sourceScript", saved, "", 200) != script {
		t.Fatal("script read mismatch")
	}
	call("bob1", "sourceScript", saved, "", 404)
	call("alice1", "sourceScript", `{"id":"../"}`, "", 400)
	call("bob1", "removeSource", saved, "", 200)
	if list("alice1") != "["+saved+"]" {
		t.Fatal("cross-account remove")
	}
	call("alice2", "removeSource", saved, "", 200)
	link := call("alice1", "addSource", `{"url":"https://example.invalid/test.js"}`, "", 200)
	call("alice1", "sourceScript", saved, "", 404)
	call("alice2", "sourceScript", link, "", 400)
	meta := `{"shared":true,"name":"shared.js","resolver":"http://music.invalid/test/0123456789abcdef0123456789abcdef"}`
	call("bob1", "addSource", meta, script, 403)
	shared := call("alice1", "addSource", meta, script, 200)
	if list("bob1") != "["+shared+"]" || strings.Contains(shared, "music.invalid") {
		t.Fatal("sharing")
	}
	if call("bob1", "sourceScript", shared, "", 200) != script {
		t.Fatal("shared script")
	}
	updated := call("alice1", "addSource", strings.Replace(meta, "music.invalid", "new.invalid", 1), script, 200)
	if list("bob1") != "["+updated+"]" || updated == shared {
		t.Fatal("stale resolver after reimport")
	}
	call("bob1", "removeSource", shared, "", 403)
	call("alice1", "removeSource", shared, "", 200)
	call("bob1", "sourceScript", shared, "", 404)
	if list("bob1") != "[]" {
		t.Fatal("not removed")
	}
	a.clean("bob")
	if list("alice2") != "["+link+"]" {
		t.Fatal("link not saved")
	}
}

func TestSourceDownload(t *testing.T) {
	old := resolveClient
	defer func() { resolveClient = old }()
	count := 0
	resolveClient = &http.Client{CheckRedirect: old.CheckRedirect, Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		count++
		if r.Method != "GET" || len(r.Header) != 0 || r.URL.Host != "files.invalid" {
			t.Fatal("unexpected request")
		}
		code, body := 200, "// test"
		switch r.URL.Path {
		case "/redirect":
			code = 302
		case "/page":
			body = "  <html>"
		case "/large":
			body = strings.Repeat("x", 4<<20+1)
		}
		return &http.Response{StatusCode: code, Header: http.Header{"Location": {"http://localhost/"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	call := func(link string, admin bool, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "/api/downloadSource", strings.NewReader(`{"url":"`+link+`"}`))
		r.Header.Set("Cookie", "private")
		w := httptest.NewRecorder()
		downloadSource(w, r, admin)
		if w.Code != want || (want == 200 && strings.TrimSpace(w.Body.String()) != `{"name":"music.js","script":"// test"}`) {
			t.Fatal(w.Code)
		}
	}
	call("https://files.invalid/music.js", false, 403)
	for _, s := range []string{"file:///tmp", "http://files.invalid", "https://user@files.invalid", "https://files.invalid:8443/"} {
		call(s, true, 400)
	}
	call("https://files.invalid/music.js?q=private", true, 200)
	for _, s := range []string{"redirect", "page", "large"} {
		call("https://files.invalid/"+s, true, 502)
	}
	if count != 4 {
		t.Fatal(count)
	}
}

func TestSourceQuotaConcurrent(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "shared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(dir, "existing.source")
	if err := os.WriteFile(existing, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(existing, (64<<20)-1); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 2)
	for _, name := range []string{"a", "b"} {
		tmp := filepath.Join(dir, name)
		if err := os.WriteFile(tmp, []byte("1"), 0600); err != nil {
			t.Fatal(err)
		}
		go func() { done <- commitSource(root, dir, tmp, tmp+".source") }()
	}
	first, second := <-done, <-done
	if !((first == nil && second == sourceLimit) || (second == nil && first == sourceLimit)) {
		t.Fatal(first, second)
	}
}
