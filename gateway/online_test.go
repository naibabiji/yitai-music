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

type catalogRoundTrip func(*http.Request) (*http.Response, error)

func (f catalogRoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCatalog(t *testing.T) {
	old := catalogClient
	defer func() { catalogClient = old }()
	hits := 0
	catalogClient = &http.Client{CheckRedirect: old.CheckRedirect, Transport: catalogRoundTrip(func(r *http.Request) (*http.Response, error) {
		hits++
		if r.URL.Host != "songsearch.kugou.com" || r.URL.Query().Get("keyword") != "a &page=9" || r.URL.Query().Get("page") != "1" || r.Header.Get("Cookie") != "" || r.Header.Get("X-Yitai-Account") != "" {
			t.Fatal("incorrect request")
		}
		response := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"status":1,"data":{"total":21,"lists":[{"Audioid":123,"SongName":"a &amp; b","HQFileHash":"hi","FileHash":"lo","private":"hidden"}]}}`))}
		if hits == 2 {
			response.StatusCode = 302
			response.Header = http.Header{"Location": []string{"https://other.invalid/"}}
		}
		if hits == 3 {
			response.StatusCode = 429
		}
		return response, nil
	})}
	call := func(input string, code int) string {
		t.Helper()
		r := httptest.NewRequest("POST", "/api/onlineCatalog", strings.NewReader(input))
		r.Header.Set("Cookie", "test=private")
		r.Header.Set("X-Yitai-Account", "private")
		w := httptest.NewRecorder()
		onlineCatalog(w, r)
		if w.Code != code {
			t.Fatalf("unexpected status %d", w.Code)
		}
		return w.Body.String()
	}
	for _, raw := range []string{`{"kind":"detail","id":"1/../2"}`, `{"kind":"detail","id":"https://other.invalid"}`, `{"kind":"songs","query":" ","page":1}`, `{"kind":"other","page":2,"query":"keyword"}`} {
		call(raw, 400)
	}
	input := `{"kind":"songs","query":"a &page=9","page":1}`
	result := call(input, 200)
	if strings.Contains(result, "hidden") || !strings.Contains(result, `"more":true`) || !strings.Contains(result, `"hash":"hi"`) {
		t.Fatal(result)
	}
	call(input, 502)
	call(input, 429)
	if hits != 3 {
		t.Fatal(hits)
	}
}
func TestCatalogParsing(t *testing.T) {
	q := catalogQuery{Kind: "lists", Page: 1}
	page, err := q.parse([]byte(`{"status":1,"data":{"total":1,"info":[{"specialid":42,"specialname":"test","songcount":72}]}}`))
	if err != nil || len(page.Lists) != 1 || page.Lists[0].ID != "42" || page.More {
		t.Fatal(page, err)
	}
	q.Kind = "detail"
	page, err = q.parse([]byte(`<script>var data=[{"audio_id":12,"audio_name":"piece","hash_128":"abc","timelength":10220}],specialData={};</script>`))
	if err != nil || len(page.Songs) != 1 || page.Songs[0].Duration != 10 {
		t.Fatal(page, err)
	}
	for _, raw := range []string{"<html>", "var data=alert(1)", "var data=[{}]"} {
		if _, err = q.parse([]byte(raw)); err == nil {
			t.Fatal(raw)
		}
	}
}
func TestCatalogLive(t *testing.T) {
	if os.Getenv("YITAI_TEST_CATALOG") != "1" {
		t.Skip("optional public directory check")
	}
	id := ""
	for _, kind := range []string{"songs", "lists", "detail"} {
		q := catalogQuery{Kind: kind, Page: 1, Query: "月光奏鸣曲", ID: id}
		data, _ := json.Marshal(q)
		w := httptest.NewRecorder()
		onlineCatalog(w, httptest.NewRequest("POST", "/api/onlineCatalog", strings.NewReader(string(data))))
		if w.Code != 200 {
			t.Fatal(kind, w.Code, w.Body.String())
		}
		var page catalogPage
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatal(kind, err)
		}
		if kind == "lists" {
			if len(page.Lists) == 0 {
				t.Fatal("no lists")
			}
			id = page.Lists[0].ID
		} else if len(page.Songs) == 0 || len(page.Songs[0].Types) == 0 {
			t.Fatal(kind, "missing songs or quality")
		}
		t.Log(kind, len(page.Lists), len(page.Songs), page.More)
	}
}

func TestKuwoCatalog(t *testing.T) {
	q := catalogQuery{Source: "kw", Kind: "songs", Query: "测试 &pn=9", Page: 1}
	req, err := http.NewRequest("GET", q.endpoint(), nil)
	if err != nil || req.URL.Host != "search.kuwo.cn" || req.URL.Query().Get("pn") != "0" || req.URL.Query().Get("all") != q.Query {
		t.Fatal("invalid endpoint")
	}
	body := []byte(`{"TOTAL":"21","abslist":[{"MUSICRID":"MUSIC_123","SONGNAME":"曲目 (Live)","NAME":"曲目","ARTIST":"A&amp;B","ALBUM":"专辑","ALBUMID":"42","DURATION":"194","N_MINFO":"level:p,bitrate:320,format:mp3;level:h,bitrate:128,format:mp3;level:a,bitrate:20000,format:zp"}]}`)
	p, err := q.parse(body)
	if err != nil || !p.More || len(p.Songs) != 1 {
		t.Fatal(p, err)
	}
	s := p.Songs[0]
	if s.MusicRID != "MUSIC_123" || s.AudioID != "" || s.Source != "kw" || s.Duration != 194 || s.Name != "曲目 (Live)" || s.Singer != "A&B" || s.AlbumID != "42" || len(s.Types) != 2 || s.Types[0].Type != "128k" {
		t.Fatal(s)
	}
	q.Page++
	if p, err = q.parse(body); err != nil || p.More {
		t.Fatal(err)
	}
	for _, raw := range []string{`{}`, `{"TOTAL":"2","abslist":[{"MUSICRID":"abc","NAME":"x"}]}`, `<html>`} {
		if _, err := q.parse([]byte(raw)); err == nil {
			t.Fatal("invalid body")
		}
	}
	q.Source = "other"
	if q.endpoint() != "" {
		t.Fatal("unknown platform")
	}
	q.Source = "kw"
	q.Kind = "lists"
	if q.endpoint() != "" {
		t.Fatal("wrong platform")
	}
}
func TestKuwoLive(t *testing.T) {
	if os.Getenv("YITAI_TEST_CATALOG") != "1" {
		t.Skip("optional public directory check")
	}
	w := httptest.NewRecorder()
	onlineCatalog(w, httptest.NewRequest("POST", "/api/onlineCatalog", strings.NewReader(`{"source":"kw","query":"七里香 周杰伦","kind":"songs","page":1}`)))
	var page catalogPage
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil {
		t.Fatal(w.Code)
	}
	for _, s := range page.Songs {
		if s.MusicRID == "MUSIC_94237" && s.Name == "七里香" && s.Singer == "周杰伦" && len(s.Types) > 0 {
			t.Log(len(page.Songs), s.Duration, s.Types)
			return
		}
	}
	t.Fatal("no matching recording")
}

func TestNeteaseCatalog(t *testing.T) {
	q := catalogQuery{Kind: "songs", Source: "wy", Page: 2, Query: "a &offset=90"}
	if q.endpoint() != "https://music.163.com/api/search/get?limit=20&offset=20&s=a+%26offset%3D90&type=1" {
		t.Fatal(q.endpoint())
	}
	p, err := q.parse([]byte(`{"code":200,"result":{"songCount":41,"songs":[{"id":9007199254740993,"name":"Demo","duration":269700,"artists":[{"name":"A"},{"name":"B"}],"album":{"name":"Record","id":82}}]}}`))
	if err != nil || !p.More || len(p.Songs) != 1 {
		t.Fatal(err, p)
	}
	s := p.Songs[0]
	if s.ID != "9007199254740993" || s.Source != "wy" || s.Singer != "A、B" || s.Duration != 270 || s.AlbumID != "82" {
		t.Fatal(s)
	}
	for _, input := range []string{`{"code":403}`, `{"code":200,"result":{}}`, `{"code":200,"result":{"songCount":1,"songs":[{}]}}`} {
		if _, err := q.parse([]byte(input)); err == nil {
			t.Fatal(input)
		}
	}
	q.Kind = "lists"
	if q.endpoint() != "" {
		t.Fatal("unsupported kind")
	}
}
