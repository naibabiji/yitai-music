package main

import (
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
)

func leaf(name string) bool {
	return validPath(name) && !strings.Contains(name, "/") && strings.TrimSpace(name) == name
}

func (a app) rename(w http.ResponseWriter, r *http.Request) {
	var in struct {
		File         *trackFile
		Folder, Name string
	}
	if !data(r, &in) || !leaf(in.Name) {
		fail(w, 400, "请输入有效的新名称")
		return
	}
	edits.Lock()
	defer edits.Unlock()
	if in.File != nil {
		f := *in.File
		if !a.current(f) {
			fail(w, 409, "歌曲已变化，请刷新")
			return
		}
		target := path.Join(path.Dir(f.Path), in.Name+path.Ext(f.Path))
		if msg := a.moveGroup(f.Path, target); msg != "" {
			fail(w, 409, msg)
			return
		}
		reply(w, 200, target)
		return
	}
	if in.Folder == "" || !a.folder(in.Folder) {
		fail(w, 409, "文件夹不可用")
		return
	}
	target := path.Join(path.Dir(in.Folder), in.Name)
	if _, err := a.music.Lstat(target); !os.IsNotExist(err) {
		fail(w, 409, "目标名称已存在或不可用")
		return
	}
	if a.music.Rename(in.Folder, target) != nil {
		fail(w, 409, "文件夹改名失败，请检查权限")
		return
	}
	reply(w, 200, target)
}

func (a app) currentLyric(f trackFile) bool {
	if !lyricPath(f.Path) {
		return false
	}
	info, err := a.music.Lstat(f.Path)
	return err == nil && info.Mode().IsRegular() && describe(f.Path, info) == f
}

func (a app) reassign(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Song, File trackFile
		Target     string
	}
	if !data(r, &in) || !audioPath(in.Target) || !lyricPath(in.File.Path) || stem(in.Song.Path) != stem(in.File.Path) {
		fail(w, 400, "请选择目标歌曲")
		return
	}
	edits.Lock()
	defer edits.Unlock()
	tracks, _, ok := a.siblings(in.File.Path)
	targets, others, available := a.siblings(in.Target)
	if !ok || !available || len(tracks) != 1 || len(targets) != 1 || targets[0] != in.Target || !a.current(in.Song) || !a.currentLyric(in.File) {
		fail(w, 409, "文件已变化或存在同名歌曲，请检查")
		return
	}
	ext := path.Ext(in.File.Path)
	for _, p := range others {
		if strings.EqualFold(path.Ext(p), ext) {
			fail(w, 409, "目标歌曲已有该格式歌词")
			return
		}
	}
	target := stem(in.Target) + ext
	if a.music.Link(in.File.Path, target) != nil {
		fail(w, 409, "无法关联，请检查重名和权限")
		return
	}
	if a.music.Remove(in.File.Path) != nil {
		if a.music.Remove(target) != nil {
			fail(w, 409, "两处都保留了歌词，请检查")
			return
		}
		fail(w, 409, "无法移除原歌词，已取消")
		return
	}
	reply(w, 200, true)
}

func (a app) deleteSong(w http.ResponseWriter, r *http.Request) {
	var in struct {
		trackFile
		DeleteLyrics bool
		Lyrics       []trackFile
	}
	if !data(r, &in) || !audioPath(in.Path) {
		fail(w, 400, "无效文件")
		return
	}
	edits.Lock()
	defer edits.Unlock()
	if !a.current(in.trackFile) {
		fail(w, 409, "文件已变化，请刷新后重试")
		return
	}
	if in.DeleteLyrics {
		tracks, files, ok := a.siblings(in.Path)
		if !ok || len(files) != len(in.Lyrics) || len(files) > 0 && len(tracks) != 1 {
			fail(w, 409, "歌词已变化或多首歌曲共用，已跳过")
			return
		}
		for _, p := range files {
			if !slices.ContainsFunc(in.Lyrics, func(f trackFile) bool { return f.Path == p && a.currentLyric(f) }) {
				fail(w, 409, "歌词已变化，已跳过")
				return
			}
		}
		for _, p := range files {
			if a.music.Remove(p) != nil {
				fail(w, 500, "歌曲保留，部分歌词可能已删除，请刷新检查")
				return
			}
		}
	}
	if a.music.Remove(in.Path) != nil {
		fail(w, 500, "歌曲删除失败，请刷新检查歌词和权限")
		return
	}
	reply(w, 200, true)
}
