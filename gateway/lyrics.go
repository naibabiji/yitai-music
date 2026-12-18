package main

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

func stem(name string) string { return strings.TrimSuffix(name, path.Ext(name)) }
func lyricPath(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return validPath(name) && (ext == ".lrc" || ext == ".txt")
}

// Resolve exact basenames on disk, including audio extensions such as .MP3.
func (a app) siblings(name string) (audio, lyrics []string, ok bool) {
	dir := path.Dir(name)
	if dir != "." && !a.folder(dir) {
		return
	}
	entries, err := fs.ReadDir(a.music.FS(), dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if stem(e.Name()) != path.Base(stem(name)) {
			continue
		}
		p := path.Join(dir, e.Name())
		if !lyricPath(p) && !audioPath(p) {
			continue
		}
		if !e.Type().IsRegular() {
			return
		}
		if audioPath(p) {
			audio = append(audio, p)
		} else {
			lyrics = append(lyrics, p)
		}
	}
	return audio, lyrics, true
}

const maxLyrics = 1 << 20 // Navidrome's external lyric reader limit
func readLyrics(reader io.Reader) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(reader, maxLyrics+1))
	if err != nil || len(body) > maxLyrics || !utf8.Valid(body) || bytes.IndexByte(body, 0) >= 0 || len(bytes.TrimSpace(bytes.TrimPrefix(body, []byte("\xef\xbb\xbf")))) == 0 {
		return nil, errors.New("请选择非空 UTF-8 歌词，最大 1 MiB")
	}
	return body, nil
}
func (a app) uploadLyrics(w http.ResponseWriter, r *http.Request, name string) {
	body, err := readLyrics(r.Body)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	edits.Lock()
	defer edits.Unlock()
	audio, lyrics, ok := a.siblings(name)
	if !ok || len(audio) != 1 {
		fail(w, 409, "请确认同一目录下有且仅有一首同名歌曲")
		return
	}
	if target := r.URL.Query().Get("song"); target != "" && target != audio[0] {
		fail(w, 409, "歌曲已变化，请刷新")
		return
	}
	for _, p := range lyrics {
		if strings.EqualFold(path.Ext(p), path.Ext(name)) {
			q := r.URL.Query()
			if q.Has("replace") {
				size, err1 := strconv.ParseInt(q.Get("size"), 10, 64)
				modified, err2 := strconv.ParseInt(q.Get("modified"), 10, 64)
				if err1 != nil || err2 != nil || p != name || !a.currentLyric(trackFile{p, size, modified}) {
					fail(w, 409, "原歌词已变化，请刷新")
					return
				}
				a.publish(w, r, p, bytes.NewReader(body), false, true)
				return
			}
			fail(w, 409, "同名歌词已存在，请先在曲库管理中检查")
			return
		}
	}
	if r.URL.Query().Has("replace") {
		fail(w, 409, "原歌词不存在，请刷新")
		return
	}
	a.publish(w, r, stem(name)+strings.ToLower(path.Ext(name)), bytes.NewReader(body), false, false)
}

var songID = regexp.MustCompile("^[a-zA-Z0-9_-]+$")

func (a app) songFile(w http.ResponseWriter, r *http.Request, s session) {
	var input struct{ ID string }
	var song struct{ Path, ID string }
	if !data(r, &input) || !songID.MatchString(input.ID) {
		fail(w, 400, "歌曲编号无效")
		return
	}
	if native(r.Context(), "GET", "/api/song/"+input.ID, s.Token, nil, &song) != 200 || song.ID != input.ID || !audioPath(song.Path) {
		fail(w, 409, "无法定位歌曲，请重新登录或从曲库管理上传")
		return
	}
	info, err := a.music.Lstat(song.Path)
	if err != nil || !a.current(describe(song.Path, info)) {
		fail(w, 409, "歌曲已变化，请刷新曲库")
		return
	}
	reply(w, 200, song.Path)
}

func (a app) removeLyric(w http.ResponseWriter, r *http.Request) {
	var input struct{ Song, File trackFile }
	if !data(r, &input) {
		fail(w, 400, "参数无效")
		return
	}
	edits.Lock()
	defer edits.Unlock()
	f := input.File
	if !a.current(input.Song) || !lyricPath(f.Path) || stem(f.Path) != stem(input.Song.Path) {
		fail(w, 409, "请刷新歌曲")
		return
	}
	tracks, _, ok := a.siblings(f.Path)
	if !ok || len(tracks) != 1 || !a.currentLyric(f) {
		fail(w, 409, "歌词已变化或多首歌曲共用，请检查")
		return
	}
	if a.music.Remove(f.Path) != nil {
		fail(w, 500, "删除歌词失败")
		return
	}
	reply(w, 200, true)
}

func (a app) moveGroup(source, target string) string {
	tracks, lyrics, ok := a.siblings(source)
	other, existing, available := a.siblings(target)
	if !ok || !available {
		return "无法检查同名文件"
	}
	if len(existing) > 0 || len(lyrics) > 0 && (len(tracks) != 1 || len(other) > 0) {
		return "有同名歌词或多首歌曲共用歌词，已跳过"
	}
	sources := append(lyrics, source)
	var targets []string
	// Establish every link before unlinking anything. On failure keep at least one copy.
	for _, p := range sources {
		dest := stem(target) + path.Ext(p)
		if err := a.music.Link(p, dest); err != nil {
			for _, created := range targets {
				if a.music.Remove(created) != nil {
					return "目标有残留文件，请刷新检查"
				}
			}
			if os.IsExist(err) {
				return "目标已有同名文件"
			}
			return "无法移动，请检查权限和磁盘位置"
		}
		targets = append(targets, dest)
	}
	for i, p := range sources {
		if a.music.Remove(p) != nil {
			for j := 0; j < i; j++ {
				if a.music.Link(targets[j], sources[j]) != nil {
					return "文件分布在两个目录，请检查"
				}
			}
			for _, dest := range targets {
				if a.music.Remove(dest) != nil {
					return "目标有残留文件，请刷新检查"
				}
			}
			return "原文件无法移除，已取消移动"
		}
	}
	return ""
}
