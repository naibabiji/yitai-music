package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path"
	"slices"
	"strings"
	"syscall"
	"time"
)

type uploadSnapshot struct {
	trackFile
	Version string `json:"version"`
}

// A group is one song and/or its TXT and LRC companions, in wire order.
type uploadPlan struct {
	Paths    []string          `json:"paths"`
	Existing []*uploadSnapshot `json:"existing"`
	Choice   string            `json:"choice"`
	Sizes    []int64           `json:"sizes"`
}

func (a app) inspect(paths []string) ([]*uploadSnapshot, error) {
	if len(paths) == 0 || len(paths) > 3 {
		return nil, errors.New("上传分组无效")
	}
	seen := map[string]bool{}
	audio, words := 0, 0
	for _, name := range paths {
		ext := strings.ToLower(path.Ext(name))
		if stem(name) != stem(paths[0]) || seen[ext] {
			return nil, errors.New("同组文件名重复或不匹配")
		}
		seen[ext] = true
		switch {
		case audioPath(name):
			audio++
		case lyricPath(name):
			words++
		default:
			return nil, errors.New("文件名或格式不支持")
		}
	}
	if audio > 1 {
		return nil, errors.New("同一组只能包含一首歌")
	}
	// Check each existing parent, never follow a symlink through a missing subdirectory.
	for dir := path.Dir(paths[0]); dir != "."; dir = path.Dir(dir) {
		info, err := a.music.Lstat(dir)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.IsDir() {
			return nil, errors.New("目录不可访问或路径被文件占用")
		}
	}
	result := make([]*uploadSnapshot, len(paths))
	dir := path.Dir(paths[0])
	if _, err := a.music.Lstat(dir); os.IsNotExist(err) {
		if audio == 0 {
			return nil, errors.New("请先上传同名歌曲")
		}
		return result, nil
	}
	var lyrics []string
	if words > 0 {
		tracks, others, ok := a.siblings(paths[0])
		if !ok {
			return nil, errors.New("目录不可访问或文件类型不支持")
		}
		if len(tracks) > 1 || audio == 0 && len(tracks) != 1 || audio == 1 && len(tracks) == 1 && !slices.Contains(paths, tracks[0]) {
			return nil, errors.New("请确认同一目录下有且仅有一首同名歌曲")
		}
		lyrics = others
	}
	for i, name := range paths {
		if lyricPath(name) {
			for _, p := range lyrics {
				if strings.EqualFold(path.Ext(p), path.Ext(name)) {
					name = p
					break
				}
			}
		}
		info, err := a.music.Lstat(name)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return nil, errors.New("目标不可访问或同名位置不是普通文件")
		}
		version := fileVersion(info)
		result[i] = &uploadSnapshot{describe(name, info), version}
	}
	return result, nil
}

func (a app) checkUpload(w http.ResponseWriter, r *http.Request) {
	var plan uploadPlan
	if !data(r, &plan) {
		fail(w, 400, "上传参数无效")
		return
	}
	files, err := a.inspect(plan.Paths)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	reply(w, 200, files)
}

func (a app) destinations(plan uploadPlan) ([]string, error) {
	current, err := a.inspect(plan.Paths)
	if err != nil {
		return nil, err
	}
	equal := slices.EqualFunc(current, plan.Existing, func(x, y *uploadSnapshot) bool {
		return x == y || x != nil && y != nil && *x == *y
	})
	if !equal {
		return nil, errors.New("目标已变化，请重新上传并核对")
	}
	names := slices.Clone(plan.Paths)
	conflict := false
	for i, f := range current {
		if lyricPath(names[i]) {
			names[i] = stem(names[i]) + strings.ToLower(path.Ext(names[i]))
		}
		if f != nil {
			conflict = true
			if plan.Choice == "replace" {
				names[i] = f.Path
			}
		}
	}
	if !conflict && plan.Choice == "new" || conflict && plan.Choice == "replace" {
		return names, nil
	}
	if !conflict || plan.Choice != "both" {
		return nil, errors.New("请先处理同名文件")
	}
	// Allocate the suffix once, avoiding existing songs in other formats as well.
	dir := path.Dir(names[0])
	entries, err := fs.ReadDir(a.music.FS(), dir)
	if err != nil {
		return nil, errors.New("无法检查保留位置")
	}
	taken := map[string]bool{}
	for _, entry := range entries {
		name := entry.Name()
		if audioPath(name) || lyricPath(name) {
			taken[stem(name)] = true
		}
	}
	for n := 1; ; n++ {
		prefix := fmt.Sprintf("%s (%d)", stem(names[0]), n)
		if taken[path.Base(prefix)] {
			continue
		}
		for i, p := range names {
			names[i] = prefix + path.Ext(p)
		}
		return names, nil
	}
}

func tempName() string {
	var id [16]byte
	rand.Read(id[:])
	return ".upload-" + hex.EncodeToString(id[:])
}

func (a app) stage(r *http.Request, body io.Reader, audio bool, size int64) (string, string, error) {
	tmp := tempName()
	file, err := a.music.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0644)
	if err != nil {
		return "", "", errors.New("目录不可写")
	}
	defer file.Close()
	ready := false
	defer func() {
		if !ready {
			a.music.Remove(tmp)
		}
	}()
	n, err := io.Copy(file, body)
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return "", "", err
	}
	if err != nil || n == 0 || size >= 0 && size != n {
		return "", "", errors.New("文件为空、上传中断或空间不足")
	}
	var format string
	if audio {
		if _, err = file.Seek(0, 0); err != nil {
			return "", "", errors.New("读取失败")
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		probe := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "pipe", "-format_whitelist", "mp3,flac,ogg,mov,mp4,m4a,3gp,3g2,mj2,wav,aac", "-select_streams", "a:0", "-show_entries", "stream=codec_type:format=format_name", "-of", "json", "-i", "pipe:0")
		probe.Stdin = file
		output, err := probe.Output()
		var info struct {
			Streams []struct {
				Type string `json:"codec_type"`
			}
			Format struct {
				Name string `json:"format_name"`
			}
		}
		if err != nil || json.Unmarshal(output, &info) != nil || len(info.Streams) == 0 || info.Streams[0].Type != "audio" {
			return "", "", errors.New("未识别到有效音频")
		}
		format = info.Format.Name
	}
	if err := file.Close(); err != nil {
		return "", "", errors.New("文件写入失败，请检查磁盘空间")
	}
	ready = true
	return tmp, format, nil
}

// All members have been validated before publication. Keep old inodes until the
// last operation succeeds so a later write failure can restore earlier members.
func (a app) commitFiles(names, temps []string, replace []bool) error {
	backups := make([]string, len(names))
	for i, name := range names {
		if replace[i] {
			backup := tempName()
			if a.music.Link(name, backup) != nil {
				return errors.New("无法保留原文件，已取消覆盖")
			}
			backups[i] = backup
			defer func() {
				if backups[i] != "" {
					a.music.Remove(backups[i])
				}
			}()
		}
	}
	for i, name := range names {
		var err error
		if replace[i] {
			err = a.music.Rename(temps[i], name)
		} else {
			err = a.music.Link(temps[i], name)
		}
		if err == nil {
			continue
		}
		failed := false
		for j := i - 1; j >= 0; j-- {
			if replace[j] {
				if a.music.Rename(backups[j], names[j]) != nil {
					failed = true
					backups[j] = ""
				}
			} else if a.music.Remove(names[j]) != nil {
				failed = true
			}
		}
		if failed {
			return errors.New("回退未完成，请检查目录及 .upload- 备份")
		}
		if os.IsExist(err) {
			return errors.New("同名文件已存在")
		}
		return errors.New("保存失败，请检查目录权限和磁盘空间")
	}
	return nil
}

func (a app) publish(w http.ResponseWriter, r *http.Request, name string, body io.Reader, audio, replace bool) {
	tmp, _, err := a.stage(r, body, audio, -1)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	defer a.music.Remove(tmp)
	if audio {
		edits.Lock()
		defer edits.Unlock()
		if _, err = a.inspect([]string{name}); err != nil {
			fail(w, 409, err.Error())
			return
		}
		if a.music.MkdirAll(path.Dir(name), 0755) != nil {
			fail(w, 500, "目录无法创建")
			return
		}
	}
	if err = a.commitFiles([]string{name}, []string{tmp}, []bool{replace}); err != nil {
		fail(w, 409, err.Error())
		return
	}
	reply(w, 200, true)
}

func (a app) uploadGroup(w http.ResponseWriter, r *http.Request) {
	m, err := r.MultipartReader()
	if err != nil {
		fail(w, 400, "上传格式无效")
		return
	}
	first, err := m.NextPart()
	var plan uploadPlan
	if err != nil || first.FormName() != "plan" || json.NewDecoder(io.LimitReader(first, 65536)).Decode(&plan) != nil || len(plan.Sizes) != len(plan.Paths) {
		fail(w, 400, "上传参数无效")
		return
	}
	if _, err := a.destinations(plan); err != nil {
		fail(w, 409, err.Error())
		return
	}
	var temps []string
	var replace []bool
	for i, name := range plan.Paths {
		part, err := m.NextPart()
		if err != nil || part.FormName() != "file" || plan.Sizes[i] < 0 {
			fail(w, 400, "文件上传不完整")
			return
		}
		var body io.Reader = part
		if lyricPath(name) {
			b, err := readLyrics(part)
			if err != nil {
				fail(w, 400, err.Error())
				return
			}
			body = bytes.NewReader(b)
		}
		tmp, _, err := a.stage(r, body, audioPath(name), plan.Sizes[i])
		if err != nil {
			fail(w, 400, path.Base(name)+" · "+err.Error())
			return
		}
		defer a.music.Remove(tmp)
		temps = append(temps, tmp)
		replace = append(replace, plan.Choice == "replace" && plan.Existing[i] != nil)
	}
	if _, err = m.NextPart(); err != io.EOF || r.Context().Err() != nil {
		fail(w, 400, "上传未完整结束")
		return
	}
	edits.Lock()
	defer edits.Unlock()
	names, err := a.destinations(plan)
	if err != nil {
		fail(w, 409, err.Error())
		return
	}
	if a.music.MkdirAll(path.Dir(names[0]), 0755) != nil {
		fail(w, 500, "目录无法创建，请检查写入权限")
		return
	}
	if err = a.commitFiles(names, temps, replace); err != nil {
		fail(w, 409, err.Error())
		return
	}
	reply(w, 200, names)
}

func fileVersion(info os.FileInfo) string {
	version := fmt.Sprint(info.ModTime().UnixNano())
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		version = fmt.Sprintf("%d-%d-%s", stat.Dev, stat.Ino, version)
	}
	return version
}
