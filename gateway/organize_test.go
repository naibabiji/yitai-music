package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestOrganize(t *testing.T) {
	a := musicTest(t)
	write := func(p string) {
		t.Helper()
		if err := a.music.WriteFile(p, []byte(p), 0644); err != nil {
			t.Fatal(err)
		}
	}
	file := func(p string) trackFile {
		t.Helper()
		info, err := a.music.Stat(p)
		if err != nil {
			t.Fatal(err)
		}
		return describe(p, info)
	}
	absent := func(p string) {
		t.Helper()
		if _, err := a.music.Stat(p); !os.IsNotExist(err) {
			t.Fatal(p)
		}
	}
	call := func(method string, input any, code int) {
		t.Helper()
		b, _ := json.Marshal(input)
		w := httptest.NewRecorder()
		a.admin(w, httptest.NewRequest("POST", "/api/"+method, bytes.NewReader(b)), session{})
		if w.Code != code {
			t.Fatalf("%s got %d %s", method, w.Code, w.Body)
		}
	}
	type obj = map[string]any
	for _, p := range []string{"a.mp3", "a.lrc", "a.txt", "b.mp3"} {
		write(p)
	}
	for _, n := range []string{"../oops", "a/b", ".bad", ""} {
		call("rename", obj{"file": file("a.mp3"), "name": n}, 400)
	}
	call("rename", obj{"file": file("a.mp3"), "name": "b"}, 409)
	absent("b.txt")
	call("rename", obj{"file": file("a.mp3"), "name": "新.名"}, 200)
	for _, ext := range []string{".mp3", ".txt", ".lrc"} {
		file("新.名" + ext)
		absent("a" + ext)
	}
	call("reassign", obj{"song": file("新.名.mp3"), "file": file("新.名.lrc"), "target": "b.mp3"}, 200)
	absent("新.名.lrc")
	f := file("b.lrc")
	replace := func(size int64, code int) {
		t.Helper()
		w := httptest.NewRecorder()
		a.upload(w, httptest.NewRequest("POST", fmt.Sprintf("/api/upload?replace=1&size=%d&modified=%d", size, f.Modified), strings.NewReader("替换歌词")), "b.lrc")
		if w.Code != code {
			t.Fatal(w.Code)
		}
	}
	replace(f.Size+1, 409)
	replace(f.Size, 200)
	if b, _ := a.music.ReadFile("b.lrc"); string(b) != "替换歌词" {
		t.Fatal("replace")
	}
	del := obj{"path": "b.mp3", "size": file("b.mp3").Size, "modified": file("b.mp3").Modified, "deleteLyrics": true, "lyrics": []trackFile{f}}
	call("delete", del, 409)
	del["lyrics"] = []trackFile{file("b.lrc")}
	call("delete", del, 200)
	absent("b.lrc")
	absent("b.mp3")
	call("delete", file("新.名.mp3"), 200)
	file("新.名.txt")
	if err := a.music.MkdirAll("目录/下级", 0755); err != nil {
		t.Fatal(err)
	}
	write("目录/下级/a.mp3")
	call("rename", obj{"folder": "目录", "name": "新.名.txt"}, 409)
	call("rename", obj{"folder": "目录", "name": "新目录"}, 200)
	file("新目录/下级/a.mp3")
}
