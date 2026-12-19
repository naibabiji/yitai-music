package main

import (
	"crypto/sha256"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"syscall"
)

type folderPreview struct {
	Songs   int    `json:"songs"`
	Folders int    `json:"folders"`
	Files   int    `json:"files"`
	Size    int64  `json:"size"`
	Version string `json:"version"`
}

// Include sidecars and hidden files in the preview. Never follow links or
// remove a newly arrived file just because it lives under a confirmed path.
func (a app) inspectFolder(folder string) (folderPreview, []string, error) {
	var summary folderPreview
	var names []string
	h := sha256.New()
	root, err := a.music.Stat(".")
	if err != nil {
		return summary, nil, err
	}
	err = fs.WalkDir(a.music.FS(), folder, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := a.music.Lstat(name)
		if err != nil {
			return err
		}
		stat := info.Sys().(*syscall.Stat_t)
		if stat.Dev != root.Sys().(*syscall.Stat_t).Dev || strings.HasPrefix(d.Name(), ".upload-") {
			return fs.ErrInvalid
		}
		if info.IsDir() {
			if name != folder {
				summary.Folders++
			}
		} else if info.Mode().IsRegular() {
			summary.Files++
			summary.Size += info.Size()
			if audioPath(name) {
				summary.Songs++
			}
		} else {
			return fs.ErrInvalid
		}
		fmt.Fprintf(h, "%q %d %d %d %d %d\n", name, stat.Ino, info.Mode(), info.Size(), info.ModTime().UnixNano(), stat.Ctim.Nano())
		names = append(names, name)
		return nil
	})
	summary.Version = fmt.Sprintf("%x", h.Sum(nil))
	return summary, names, err
}

func (a app) editFolder(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Folder, Version string
		Dir             *string
	}
	if !data(r, &in) || in.Folder == "" || !validPath(in.Folder) {
		fail(w, 400, "请选择曲库根目录下的文件夹")
		return
	}
	edits.Lock()
	defer edits.Unlock()
	if !a.folder(in.Folder) {
		fail(w, 409, "文件夹已变化，请刷新")
		return
	}
	if r.URL.Path == "/api/moveFolder" {
		if in.Dir == nil || !a.folder(*in.Dir) || strings.HasPrefix(*in.Dir+"/", in.Folder+"/") {
			fail(w, 400, "请选择其他目标文件夹")
			return
		}
		target := path.Join(*in.Dir, path.Base(in.Folder))
		if _, err := a.music.Lstat(target); !os.IsNotExist(err) {
			fail(w, 409, "目标位置已有同名文件或文件夹，未移动")
			return
		}
		if a.music.Rename(in.Folder, target) != nil {
			fail(w, 409, "移动失败，请检查目录权限及磁盘位置")
			return
		}
		reply(w, 200, target)
		return
	}
	summary, names, err := a.inspectFolder(in.Folder)
	if err != nil {
		fail(w, 409, "无法核对目录，请检查权限、链接、挂载点或进行中的上传")
		return
	}
	if r.URL.Path == "/api/folderPreview" {
		reply(w, 200, summary)
		return
	}
	if r.URL.Path != "/api/deleteFolder" || in.Version != summary.Version {
		fail(w, 409, "文件夹内容已变化，请重新核对后删除")
		return
	}
	slices.Reverse(names)
	for _, name := range names {
		if a.music.Remove(name) != nil {
			fail(w, 500, "删除未完成，部分内容可能已删除，请刷新并扫描曲库")
			return
		}
	}
	reply(w, 200, true)
}
