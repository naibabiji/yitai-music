package main

import (
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestUploadDecisions(t *testing.T) {
	a := musicTest(t)
	write := func(p string) {
		t.Helper()
		if err := a.music.WriteFile(p, []byte(p), 0644); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{"歌.mp3", "歌.LRC", "歌 (1).flac", "歌 (2).txt", "blocked"} {
		write(p)
	}
	plan := uploadPlan{Paths: []string{"歌.mp3", "歌.lrc", "歌.txt"}}
	old, err := a.inspect(plan.Paths)
	if err != nil || old[0] == nil || old[1] == nil || old[2] != nil {
		t.Fatal(old, err)
	}
	plan.Existing = old
	for _, choice := range []string{"", "new", "skip", "unknown"} {
		plan.Choice = choice
		if _, err := a.destinations(plan); err == nil {
			t.Fatal("accepted", choice)
		}
	}
	plan.Choice = "both"
	if got, err := a.destinations(plan); err != nil || !reflect.DeepEqual(got, []string{"歌 (3).mp3", "歌 (3).lrc", "歌 (3).txt"}) {
		t.Fatal(got, err)
	}
	plan.Choice = "replace"
	if got, err := a.destinations(plan); err != nil || got[1] != "歌.LRC" {
		t.Fatal(got, err)
	}
	write("歌.txt")
	if _, err := a.destinations(plan); err == nil {
		t.Fatal("new conflict")
	}
	plan.Existing, _ = a.inspect(plan.Paths)
	if err := a.music.WriteFile("new.mp3", []byte("changed"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := a.music.Rename("new.mp3", "歌.mp3"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.destinations(plan); err == nil {
		t.Fatal("stale replacement")
	}
	for _, paths := range [][]string{{"../歌.mp3"}, {"bad.exe"}, {"歌.mp3", "other.lrc"}, {"歌.lrc", "歌.LRC"}, {"歌.mp3", "歌.flac"}, {"new/song.lrc"}} {
		if _, err := a.inspect(paths); err == nil {
			t.Fatal(paths)
		}
	}
	if _, err := a.inspect([]string{"blocked/file.mp3"}); err == nil || !strings.Contains(err.Error(), "目录") {
		t.Fatal(err)
	}
	if err := a.music.Symlink(".", "shortcut"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.inspect([]string{"shortcut/new/a.mp3"}); err == nil {
		t.Fatal("symlink")
	}
	if _, err := a.inspect([]string{"new/dir/a.mp3", "new/dir/a.txt"}); err != nil {
		t.Fatal(err)
	}
}

func TestUploadRollback(t *testing.T) {
	a := musicTest(t)
	for _, p := range []string{"a.mp3", "a.txt", "temp1", "temp2", "temp3"} {
		if err := a.music.WriteFile(p, []byte(p), 0644); err != nil {
			t.Fatal(err)
		}
	}
	// Third member races with a new file. Restore first and remove the second.
	if err := a.commitFiles([]string{"a.mp3", "a.lrc", "a.txt"}, []string{"temp1", "temp2", "temp3"}, []bool{true, false, false}); err == nil {
		t.Fatal("expected conflict")
	}
	for _, p := range []string{"a.mp3", "a.txt"} {
		if b, err := a.music.ReadFile(p); err != nil || string(b) != p {
			t.Fatal(p, err)
		}
	}
	if _, err := a.music.Stat("a.lrc"); !os.IsNotExist(err) {
		t.Fatal("new lyric left behind")
	}
}

// Run only in the isolated, one-MiB tmpfs rehearsal. Never exhaust a host disk.
func TestFullUploadVolume(t *testing.T) {
	if os.Getenv("YITAI_TEST_TMPFS") != "small" {
		t.Skip("requires the isolated small volume")
	}
	a := musicTest(t)
	const name = "track.lrc"
	if err := a.music.WriteFile(name, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/", nil)
	w := httptest.NewRecorder()
	a.publish(w, r, name, strings.NewReader(strings.Repeat("x", 2<<20)), false, true)
	if w.Code != 400 || !strings.Contains(w.Body.String(), "空间不足") {
		t.Fatalf("unexpected status %d", w.Code)
	}
	b, err := a.music.ReadFile(name)
	if err != nil || string(b) != "original" {
		t.Fatal("lost original", err)
	}
	files, err := os.ReadDir(a.music.Name())
	if err != nil || len(files) != 1 || files[0].Name() != name {
		t.Fatal("temporary file left", err)
	}
}
