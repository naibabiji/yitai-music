package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

type sourceInfo struct {
	Shared   bool   `json:"shared,omitempty"`
	Resolver string `json:"resolver,omitempty"`
	ID       string `json:"id,omitempty"`
	Name     string `json:"name,omitempty"`
	URL      string `json:"url,omitempty"`
}

var errImportBusy = errors.New("当前导入较多，请稍后重试")
var sharedDenied = errors.New("administrator required")
var invalidSource = errors.New("invalid source")

const scriptLimit = 4 << 20

var sourceLimit = errors.New("音源超过限制，单个脚本 4 MiB，每个账号或共享区 64 MiB、128 条，全站 512 MiB、2048 条")
var sourceCommit sync.Mutex
var sourceImports = make(chan struct{}, 4)

// Serialize only accounting and replacement. In-flight files are bounded
// separately, and replacing the same record consumes no extra quota.
func commitSource(root, dir, tmp, target string) error {
	sourceCommit.Lock()
	defer sourceCommit.Unlock()
	info, err := os.Stat(tmp)
	if err != nil {
		return err
	}
	local, total := info.Size(), info.Size()
	records, all := 1, 1
	err = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if d.IsDir() || path == target || !strings.HasSuffix(path, ".source") {
			return nil
		}
		i, err := d.Info()
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		total += i.Size()
		all++
		if filepath.Dir(path) == dir {
			local += i.Size()
			records++
		}
		if local > 64<<20 || total > 512<<20 || records > 128 || all > 2048 {
			return sourceLimit
		}
		return nil
	})
	if err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

// Keep metadata and optional script bytes together. Listing reads only the
// leading JSON object. Saving never evaluates scripts or follows links.
func saveSource(root, dir string, r *http.Request, admin bool) (sourceInfo, error) {
	var item sourceInfo
	if r.ContentLength > scriptLimit+(128<<10) {
		return item, sourceLimit
	}
	r.Body = http.MaxBytesReader(nil, r.Body, scriptLimit+(128<<10))
	reader, err := r.MultipartReader()
	if err != nil {
		return item, invalidSource
	}
	meta, err := reader.NextPart()
	if err != nil || meta.FormName() != "confirmed" || json.NewDecoder(io.LimitReader(meta, 65536)).Decode(&item) != nil || item.ID != "" {
		return item, invalidSource
	}
	if item.Shared {
		if !admin {
			return item, sharedDenied
		}
		dir = filepath.Join(root, "shared")
		if item.Resolver != "" {
			item.Resolver = resolutionKey(item.Resolver)
			if item.Resolver == "" {
				return item, invalidSource
			}
		}
	} else if item.Resolver != "" {
		return item, invalidSource
	}
	if item.URL != "" {
		u, err := url.Parse(item.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || item.Name != "" {
			return item, invalidSource
		}
	} else if strings.TrimSpace(item.Name) == "" {
		return item, invalidSource
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return item, err
	}
	select {
	case sourceImports <- struct{}{}:
		defer func() { <-sourceImports }()
	default:
		return item, errImportBusy
	}
	tmp, err := os.CreateTemp(dir, ".import-")
	if err != nil {
		return item, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	hash := sha256.New()
	// Rechecking a link can change its resolver. Replace the same record so
	// obsolete targets do not remain authorized after an administrator updates it.
	identity := item
	identity.Resolver = ""
	if err = json.NewEncoder(hash).Encode(identity); err != nil {
		return item, err
	}
	out := io.MultiWriter(tmp, hash)
	if err = json.NewEncoder(tmp).Encode(item); err != nil {
		return item, err
	}
	if item.Name != "" {
		script, err := reader.NextPart()
		if err != nil || script.FormName() != "script" {
			return item, invalidSource
		}
		n, err := io.Copy(out, io.LimitReader(script, scriptLimit+1))
		if n > scriptLimit {
			return item, sourceLimit
		}
		if err != nil {
			return item, err
		}
		if n == 0 {
			return item, invalidSource
		}
	}
	if _, err := reader.NextPart(); err != io.EOF {
		return item, invalidSource
	}
	if err := tmp.Close(); err != nil {
		return item, err
	}
	item.ID = hex.EncodeToString(hash.Sum(nil))
	return item, commitSource(root, dir, tmp.Name(), filepath.Join(dir, item.ID+".source"))
}

func listSources(dir string) ([]sourceInfo, error) {
	items := []sourceInfo{}
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return items, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), ".source")
		if !ok {
			continue
		}
		file, err := os.Open(filepath.Join(dir, entry.Name()))
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			return nil, err
		}
		var item sourceInfo
		err = json.NewDecoder(file).Decode(&item)
		file.Close()
		if err != nil {
			return nil, err
		}
		item.ID = id
		items = append(items, item)
	}
	return items, nil
}

func (a app) sourceRequest(w http.ResponseWriter, r *http.Request, s session, admin bool) {
	dir := filepath.Join(a.sources, s.scope())
	var result any = true
	var err error
	switch r.URL.Path {
	case "/api/sources":
		shared := []sourceInfo{}
		var e error
		if s.Revision == "" || s.rights.Shared {
			shared, e = listSources(filepath.Join(a.sources, "shared"))
		}
		if e != nil {
			err = e
			break
		}
		personal, e := listSources(dir)
		result, err = append(shared, personal...), e
	case "/api/downloadSource":
		downloadSource(w, r, admin)
		return
	case "/api/addSource":
		result, err = saveSource(a.sources, dir, r, admin)
	case "/api/sourceScript", "/api/removeSource":
		var input struct {
			ID     string
			Shared bool
		}
		if !data(r, &input) || len(input.ID) != sha256.Size*2 {
			fail(w, 400, "音源编号无效")
			return
		}
		if _, err := hex.DecodeString(input.ID); err != nil {
			fail(w, 400, "音源编号无效")
			return
		}
		if input.Shared {
			if s.Revision != "" && !s.rights.Shared {
				fail(w, 403, "未授权使用共享音源")
				return
			}
			if r.URL.Path == "/api/removeSource" && !admin {
				fail(w, 403, "只有管理员可以移除共享音源")
				return
			}
			dir = filepath.Join(a.sources, "shared")
		}
		path := filepath.Join(dir, input.ID+".source")
		if r.URL.Path == "/api/sourceScript" {
			serveSourceScript(w, path)
			return
		}
		err = os.Remove(path)
		if os.IsNotExist(err) {
			err = nil
		}
	}
	if err == sourceLimit {
		fail(w, 413, err.Error())
		return
	}
	if err == errImportBusy {
		fail(w, 429, err.Error())
		return
	}
	if err == sharedDenied {
		fail(w, 403, "只有管理员可以添加共享音源")
		return
	}
	if err == invalidSource {
		fail(w, 400, "请检查音源链接或脚本文件")
		return
	}
	if err != nil {
		fail(w, 500, "音源配置读写失败，请重试")
		return
	}
	reply(w, 200, result)
}

// Files have one JSON header line followed by the original script bytes.
func serveSourceScript(w http.ResponseWriter, path string) {
	f, err := os.Open(path)
	if err != nil {
		fail(w, 404, "找不到音源文件，请重新打开音源列表")
		return
	}
	defer f.Close()
	reader := bufio.NewReader(f)
	line, err := reader.ReadBytes('\n')
	var info sourceInfo
	if err != nil || json.Unmarshal(line, &info) != nil || info.Name == "" {
		fail(w, 400, "该音源没有可读取的脚本文件")
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	io.Copy(w, reader)
}
