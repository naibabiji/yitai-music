package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func musicTest(t *testing.T) app {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	return app{music: root}
}

func TestMove(t *testing.T) {
	a := musicTest(t)
	if err := a.music.MkdirAll("分类/音乐", 0755); err != nil {
		t.Fatal(err)
	}
	if err := a.music.WriteFile("歌.mp3", []byte("one"), 0644); err != nil {
		t.Fatal(err)
	}
	info, _ := a.music.Stat("歌.mp3")
	song := describe("歌.mp3", info)
	if err := a.music.Symlink("分类", "shortcut"); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"", "..", "/", "shortcut", "shortcut/音乐", "分类/.hidden", "不存在"} {
		if a.move(song, dir) == "" {
			t.Fatal(dir)
		}
	}
	if err := a.music.WriteFile("分类/歌.mp3", []byte("two"), 0644); err != nil {
		t.Fatal(err)
	}
	if a.move(song, "分类") == "" {
		t.Fatal("overwrote duplicate")
	}
	if b, _ := a.music.ReadFile("分类/歌.mp3"); string(b) != "two" {
		t.Fatal("target changed")
	}
	stale := song
	stale.Size++
	if a.move(stale, "分类/音乐") == "" {
		t.Fatal("moved changed song")
	}
	if msg := a.move(song, "分类/音乐"); msg != "" {
		t.Fatal(msg)
	}
	if _, err := a.music.Stat(song.Path); !os.IsNotExist(err) {
		t.Fatal("old file remains")
	}
	song.Path = "分类/音乐/歌.mp3"
	if msg := a.move(song, ""); msg != "" {
		t.Fatal(msg)
	}
	if b, _ := a.music.ReadFile("歌.mp3"); string(b) != "one" {
		t.Fatal("content changed")
	}
}

func TestPages(t *testing.T) {
	a := musicTest(t)
	if err := a.music.Mkdir("子目录", 0755); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 42; i++ {
		name := fmt.Sprintf("Song%02d.mp3", i)
		if i == 41 {
			name = "子目录/" + name
		}
		if err := a.music.WriteFile(name, []byte("one"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		body                string
		total, page, length int
		first               string
	}{
		{`{}`, 42, 1, 20, "Song00.mp3"},
		{`{"dir":"","page":2}`, 41, 2, 20, "Song20.mp3"},
		{`{"page":999}`, 42, 3, 2, "Song40.mp3"},
		{`{"query":"SONG4","dir":"子目录"}`, 1, 1, 1, "子目录/Song41.mp3"},
		{`{"query":"none"}`, 0, 1, 0, ""},
	} {
		w := httptest.NewRecorder()
		a.list(w, httptest.NewRequest("POST", "/api/files", strings.NewReader(tc.body)), session{})
		var v struct {
			Files              []trackFile
			Count, Total, Page int
			Dirs               []string
		}
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		if v.Total != tc.total || v.Count != 42 || v.Page != tc.page || len(v.Files) != tc.length || len(v.Dirs) != 1 || tc.length > 0 && v.Files[0].Path != tc.first {
			t.Fatal(tc.body, v)
		}
	}
}

func TestGlobalSort(t *testing.T) {
	a := musicTest(t)
	for i := 0; i < 23; i++ {
		name := fmt.Sprintf("%02d.mp3", i)
		if err := a.music.WriteFile(name, make([]byte, 23-i), 0644); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct{ query, first string }{
		{`{"sort":"size"}`, "22.mp3"},
		{`{"sort":"size","page":2}`, "02.mp3"},
		{`{"sort":"name","desc":true,"page":2}`, "02.mp3"},
		{`{"sort":"size","desc":true}`, "00.mp3"},
	} {
		w := httptest.NewRecorder()
		a.list(w, httptest.NewRequest("POST", "/api/files", strings.NewReader(tc.query)), session{})
		var body struct{ Files []trackFile }
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || len(body.Files) == 0 || body.Files[0].Path != tc.first {
			t.Fatal(tc.query, w.Body.String())
		}
	}
}

func TestLyricPair(t *testing.T) {
	a := musicTest(t)
	write := func(name string) {
		t.Helper()
		if err := a.music.WriteFile(name, []byte("test"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	send := func(name, body string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		a.upload(w, httptest.NewRequest("POST", "/api/upload", strings.NewReader(body)), name)
		if w.Code != want {
			t.Fatalf("%s: %d", name, w.Code)
		}
	}
	send("歌.lrc", "无对应", 409)
	write("歌.MP3")
	send("歌.lrc", "\x00", 400)
	send("歌.lrc", strings.Repeat("a", maxLyrics+1), 400)
	send("歌.LRC", "[00:01.00]测试", 200)
	send("歌.lrc", "覆盖", 409)
	send("歌.txt", "文字", 200)
	info, _ := a.music.Stat("歌.MP3")
	song := describe("歌.MP3", info)
	if err := a.music.Mkdir("目录", 0755); err != nil {
		t.Fatal(err)
	}
	write("目录/歌.txt")
	if a.move(song, "目录") == "" {
		t.Fatal("replaced lyrics")
	}
	if err := a.music.Remove("目录/歌.txt"); err != nil {
		t.Fatal(err)
	}
	write("歌.ogg")
	if a.move(song, "目录") == "" {
		t.Fatal("moved shared lyrics")
	}
	if err := a.music.Remove("歌.ogg"); err != nil {
		t.Fatal(err)
	}
	if msg := a.move(song, "目录"); msg != "" {
		t.Fatal(msg)
	}
	for _, ext := range []string{".MP3", ".txt", ".lrc"} {
		if _, err := a.music.Stat("目录/歌" + ext); err != nil {
			t.Fatal(err)
		}
		if _, err := a.music.Stat("歌" + ext); !os.IsNotExist(err) {
			t.Fatal(ext)
		}
	}
}
