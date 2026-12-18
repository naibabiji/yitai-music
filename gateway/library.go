package main

import (
	"cmp"
	"io/fs"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"sync"
	"syscall"
)

func validPath(name string) bool {
	if !fs.ValidPath(name) || strings.ContainsAny(name, "\\\x00\r\n") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") {
			return false
		}
	}
	return true
}
func audioPath(name string) bool {
	if !validPath(name) {
		return false
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".wav", ".aac":
		return true
	}
	return false
}
func (a app) upload(w http.ResponseWriter, r *http.Request, name string) {
	if lyricPath(name) {
		a.uploadLyrics(w, r, name)
		return
	}
	if !audioPath(name) {
		fail(w, 400, "文件名或格式不支持")
		return
	}
	if _, err := a.music.Lstat(name); !os.IsNotExist(err) {
		if err != nil {
			fail(w, 409, "目录不可访问")
			return
		}
		fail(w, 409, "同名文件已存在")
		return
	}
	a.publish(w, r, name, r.Body, true, false)
}

type trackFile struct {
	Path     string `json:"path"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
}

func describe(name string, info fs.FileInfo) trackFile {
	return trackFile{name, info.Size(), info.ModTime().UnixMilli()}
}

// Empty string denotes the music root. Never accept a symlink as a folder.
func (a app) folder(dir string) bool {
	if dir == "" {
		return true
	}
	if !validPath(dir) {
		return false
	}
	for dir != "." {
		info, err := a.music.Lstat(dir)
		if err != nil || !info.IsDir() {
			return false
		}
		dir = path.Dir(dir)
	}
	return true
}

var edits sync.Mutex

func (a app) current(file trackFile) bool {
	if !audioPath(file.Path) {
		return false
	}
	parent := path.Dir(file.Path)
	if parent != "." && !a.folder(parent) {
		return false
	}
	info, err := a.music.Lstat(file.Path)
	return err == nil && info.Mode().IsRegular() && describe(file.Path, info) == file
}

func (a app) move(file trackFile, dir string) string {
	edits.Lock()
	defer edits.Unlock()
	if !a.folder(dir) {
		return "目标文件夹不可用"
	}
	if !a.current(file) {
		return "文件已变化，请刷新后重试"
	}
	target := path.Join(dir, path.Base(file.Path))
	if target == file.Path {
		return "已经在此文件夹"
	}
	return a.moveGroup(file.Path, target)
}

func (a app) list(w http.ResponseWriter, r *http.Request, s session) {
	var input struct {
		Dir                  *string
		Query                string
		Page                 int
		Sort                 string
		Desc                 bool
		Missing, TargetsOnly bool
	}
	if !data(r, &input) {
		fail(w, 400, "参数无效")
		return
	}
	if input.Dir != nil && !a.folder(*input.Dir) {
		fail(w, 400, "文件夹不存在，请重新选择")
		return
	}
	const limit = 20
	page := max(1, input.Page)
	query := strings.ToLower(strings.TrimSpace(input.Query))
	files := []trackFile{}
	dirs := []string{}
	lyrics := map[string][]trackFile{}
	storage := r.URL.Path == "/api/storage"
	var words, other int64
	var size int64
	total, count := 0, 0
	err := fs.WalkDir(a.music.FS(), ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := r.Context().Err(); err != nil {
			return err
		}
		if d.IsDir() {
			if name == "." {
				return nil
			}
			if !validPath(name) {
				return fs.SkipDir
			}
			if !storage {
				dirs = append(dirs, name)
			}
			return nil
		}
		if storage && d.Type().IsRegular() && !audioPath(name) {
			if !validPath(name) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if lyricPath(name) {
				words += info.Size()
			} else {
				other += info.Size()
			}
			return nil
		}
		if d.Type().IsRegular() && lyricPath(name) && r.URL.Path == "/api/files" {
			info, err := d.Info()
			if err != nil {
				return err
			}
			lyrics[stem(name)] = append(lyrics[stem(name)], describe(name, info))
		}
		if !d.Type().IsRegular() || !audioPath(name) {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		count++
		size += info.Size()
		if storage || r.URL.Path == "/api/folders" {
			return nil
		}
		if input.Dir != nil && path.Dir(name) != path.Clean(*input.Dir) {
			return nil
		}
		if query != "" && !strings.Contains(strings.ToLower(name), query) {
			return nil
		}
		files = append(files, describe(name, info))
		total++
		return nil
	})
	var disk syscall.Statfs_t
	if err != nil || syscall.Statfs(a.music.Name(), &disk) != nil {
		fail(w, 500, "曲库目录读取失败")
		return
	}
	if storage {
		block := uint64(disk.Bsize)
		reply(w, 200, map[string]any{"count": count, "songs": size, "lyrics": words, "other": other, "capacity": disk.Blocks * block, "free": disk.Bavail * block, "used": (disk.Blocks - disk.Bfree) * block})
		return
	}
	index := map[string]bool{}
	check := !input.TargetsOnly && s.Token != "" && r.URL.Path == "/api/files"
	if check && input.Missing {
		index = lyricIndex(r, s, input.Dir)
		if index == nil {
			fail(w, 502, "无法核对内嵌歌词，请刷新或重新登录")
			return
		}
	}
	if input.Missing {
		files = slices.DeleteFunc(files, func(f trackFile) bool { return lyricKind(lyrics[stem(f.Path)], index, f.Path) != "暂无歌词" })
		total = len(files)
	}
	pages := max(1, (total+limit-1)/limit)
	page = min(page, pages)
	// Sort all matches before slicing to keep page boundaries stable.
	slices.SortFunc(files, func(a, b trackFile) int {
		var order int
		switch input.Sort {
		case "size":
			order = cmp.Compare(a.Size, b.Size)
		case "modified":
			order = cmp.Compare(a.Modified, b.Modified)
		case "name":
			order = strings.Compare(path.Base(a.Path), path.Base(b.Path))
		}
		if order == 0 {
			order = strings.Compare(a.Path, b.Path)
		}
		if input.Desc {
			return -order
		}
		return order
	})
	files = files[(page-1)*limit : min(total, page*limit)]
	type row struct {
		trackFile
		Lyrics []trackFile `json:"lyrics,omitempty"`
		Kind   string      `json:"kind"`
	}
	rows := make([]row, len(files))
	for i, f := range files {
		sidecars := lyrics[stem(f.Path)]
		// Avoid fetching the whole catalogue for ordinary pages.
		if check && !input.Missing && len(sidecars) == 0 {
			song := indexedByPath(r, s, f.Path)
			if song.Lyrics != nil {
				index[f.Path] = song.hasLyrics()
			}
		}
		rows[i] = row{f, sidecars, lyricKind(sidecars, index, f.Path)}
	}
	reply(w, 200, map[string]any{"files": rows, "dirs": dirs, "size": size, "free": disk.Bavail * uint64(disk.Bsize), "count": count, "total": total, "page": page, "pages": pages})
}

func (a app) admin(w http.ResponseWriter, r *http.Request, s session) {
	switch r.URL.Path {
	case "/api/files", "/api/folders", "/api/storage":
		a.list(w, r, s)
	case "/api/folder":
		var input struct{ Parent, Name string }
		if !data(r, &input) || !a.folder(input.Parent) || !validPath(input.Name) || strings.Contains(input.Name, "/") || strings.TrimSpace(input.Name) != input.Name {
			fail(w, 400, "请填写有效的单层文件夹名")
			return
		}
		edits.Lock()
		defer edits.Unlock()
		dir := path.Join(input.Parent, input.Name)
		if err := a.music.Mkdir(dir, 0755); err != nil {
			fail(w, 409, "无法创建，请检查是否重名或目录不可写")
			return
		}
		reply(w, 200, dir)
	case "/api/move":
		var input struct {
			File trackFile
			Dir  *string
		}
		if !data(r, &input) || input.Dir == nil {
			fail(w, 400, "请选择目标文件夹")
			return
		}
		if msg := a.move(input.File, *input.Dir); msg != "" {
			fail(w, 409, msg)
			return
		}
		reply(w, 200, true)
	case "/api/versions":
		a.versions(w, r, s)
	case "/api/songFile":
		a.songFile(w, r, s)
	case "/api/removeLyric":
		a.removeLyric(w, r)
	case "/api/uploadCheck":
		a.checkUpload(w, r)
	case "/api/uploadGroup":
		a.uploadGroup(w, r)
	case "/api/saveMusic":
		a.saveMusic(w, r, s)
	case "/api/upload":
		a.upload(w, r, r.URL.Query().Get("path"))
	case "/api/delete":
		a.deleteSong(w, r)
	case "/api/rename":
		a.rename(w, r)
	case "/api/reassign":
		a.reassign(w, r)
	case "/api/scan", "/api/scanStatus":
		method := "getScanStatus"
		if r.URL.Path == "/api/scan" {
			method = "startScan"
		}
		res, code := s.call(r.Context(), method)
		if code != 200 {
			fail(w, 502, "扫描请求失败，请稍后重试")
			return
		}
		reply(w, 200, res.ScanStatus)
	case "/api/users":
		var users []struct {
			UserName string `json:"userName"`
			IsAdmin  bool   `json:"isAdmin"`
		}
		if native(r.Context(), "GET", "/api/user", s.Token, nil, &users) != 200 {
			fail(w, 403, "管理授权已过期，请重新登录")
			return
		}
		reply(w, 200, users)
	case "/api/create":
		var input struct{ Username, Password string }
		if !data(r, &input) || strings.TrimSpace(input.Username) == "" || input.Password == "" {
			fail(w, 400, "请填写用户名与密码")
			return
		}
		var libs []struct {
			ID int `json:"id"`
		}
		if native(r.Context(), "GET", "/api/library", s.Token, nil, &libs) != 200 || len(libs) != 1 {
			fail(w, 400, "创建用户需要一个可用曲库，请检查曲库数量和账号权限")
			return
		}
		user := map[string]any{"userName": strings.TrimSpace(input.Username), "name": strings.TrimSpace(input.Username), "password": input.Password, "isAdmin": false, "libraries": libs}
		if native(r.Context(), "POST", "/api/user", s.Token, user, nil) != 200 {
			fail(w, 400, "无法创建，请检查用户名是否重复或重新登录")
			return
		}
		reply(w, 200, true)
	default:
		http.NotFound(w, r)
	}
}
