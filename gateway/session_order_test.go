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

func TestLogoutInvariant(t *testing.T) {
	a := app{sessions: t.TempDir()}
	s := session{ID: "test", Username: "test", Until: time.Now().Add(time.Hour)}
	b, _ := json.Marshal(s)
	if err := os.WriteFile(a.filename("original"), b, 0600); err != nil {
		t.Fatal(err)
	}
	call := func(name string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/api/"+name, strings.NewReader(`{"remember":true}`))
		r.Header.Set("X-Yitai", "1")
		r.Header.Set("X-Yitai-Account", s.scope())
		r.Header.Set("Content-Type", "application/json")
		r.AddCookie(&http.Cookie{Name: cookieName, Value: "original"})
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		return w
	}
	old := client
	defer func() { client = old }()
	client = &http.Client{Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		if w := call("logout"); w.Code != 200 {
			t.Fatal(w.Code)
		}
		return sourceAuthStub{}.RoundTrip(r)
	})}
	w := call("remember")
	if w.Code != 401 || len(w.Result().Cookies()) != 0 {
		t.Fatal("stale preference accepted", w.Code)
	}

}

func TestPreferenceRevocation(t *testing.T) {
	a := app{sessions: t.TempDir()}
	s := session{ID: "test", Until: time.Now().Add(time.Hour)}
	file := a.filename("single")
	b, _ := json.Marshal(s)
	if err := os.WriteFile(file, b, 0600); err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 2)
	for _, remember := range []bool{false, true} {
		go func() { _, code := updatePreference(file, s, remember); done <- code }()
	}
	if <-done != 200 || <-done != 200 {
		t.Fatal("preference update failed")
	}
	current, ok := a.read(file)
	if !ok || !current.Until.Equal(s.Until) {
		t.Fatal("session changed lifetime")
	}
	a.clean(s.ID)
	if _, code := updatePreference(file, s, true); code != 401 {
		t.Fatal("revoked session restored")
	}
	files, err := os.ReadDir(a.sessions)
	if err != nil || len(files) != 0 {
		t.Fatal("unexpected credentials", err)
	}
}
