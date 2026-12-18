package main

import (
	"bufio"
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Same dial-time public address checks and no redirects as lookup requests.
func sourceHTTPS(address string) *url.URL {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.Opaque != "" || strings.ContainsAny(u.Host, "%\\") || (u.Port() != "" && u.Port() != "443") {
		return nil
	}
	return u
}

// Return inert text to the administrator for the existing file import flow.
// Only the browser runs the isolated script. The download URL is not persisted.
func downloadSource(w http.ResponseWriter, r *http.Request, admin bool) {
	if !admin {
		fail(w, 403, "只有管理员可以下载共享音源")
		return
	}
	var input struct{ URL string }
	if !data(r, &input) || len(input.URL) > 8192 {
		fail(w, 400, "音源链接无效")
		return
	}
	u := sourceHTTPS(input.URL)
	if u == nil {
		fail(w, 400, "请使用公网 HTTPS 脚本直链，或上传文件")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, u.String(), nil)
	if err != nil {
		fail(w, 400, "音源链接无效")
		return
	}
	res, err := resolveClient.Do(req)
	if err != nil {
		fail(w, 502, "VPS 无法下载音源，请检查链接或上传文件")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		fail(w, 502, "下载失败，请使用无需跳转的脚本直链或上传文件")
		return
	}
	const limit = scriptLimit
	raw, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(raw) > limit {
		fail(w, 502, "下载中断或脚本超过 4 MiB")
		return
	}
	content := bytes.TrimSpace(bytes.TrimPrefix(raw, []byte{0xef, 0xbb, 0xbf}))
	if len(content) == 0 || content[0] == '<' || !utf8.Valid(raw) || bytes.IndexByte(raw, 0) >= 0 || json.Valid(content) {
		fail(w, 502, "下载内容不是有效脚本，请检查直链")
		return
	}
	name := path.Base(u.Path)
	if !strings.HasSuffix(strings.ToLower(name), ".js") || len(name) > 240 {
		name = "source.js"
	}
	reply(w, 200, map[string]string{"name": name, "script": string(raw)})
}

// Bind the two supported API paths to the host declared by an administrator's
// stored file. No migration or client-provided allowlist is needed.
var primaryHost = regexp.MustCompile(`(?m)^[ \t]*primary\s*:\s*['"]([a-zA-Z0-9.-]+)['"]`)
var backendPath = regexp.MustCompile(`(?m)^[ \t]*backend\s*:\s*['"]/lx/api/['"]`)

func (a app) allowsSourceAPI(id string, u *url.URL) bool {
	if len(id) != 64 || u == nil || u.RawPath != "" {
		return false
	}
	if _, err := hex.DecodeString(id); err != nil {
		return false
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return false
	}
	for _, v := range q {
		if len(v) != 1 {
			return false
		}
	}
	switch u.Path {
	case "/lx/api/token.php":
		if len(q) != 1 || q.Get("device_id") == "" {
			return false
		}
	case "/lx/api/":
		if q.Get("songmid") == "" || q.Get("quality") == "" {
			return false
		}
		keys := []string{"source", "name", "singer", "songmid", "interval", "albumName", "quality"}
		switch q.Get("source") {
		case "kw", "wy":
		case "kg":
			keys = []string{"source", "quality", "songmid", "albumId", "mainHash", "hash"}
		default:
			return false
		}
		for _, k := range keys {
			delete(q, k)
		}
		if len(q) != 0 {
			return false
		}
	default:
		return false
	}
	f, err := os.Open(filepath.Join(a.sources, "shared", id+".source"))
	if err != nil {
		return false
	}
	defer f.Close()
	reader := bufio.NewReader(io.LimitReader(f, 128<<10))
	line, err := reader.ReadBytes('\n')
	var info sourceInfo
	if err != nil || json.Unmarshal(line, &info) != nil || !info.Shared || info.Name == "" {
		return false
	}
	script, err := io.ReadAll(reader)
	host := primaryHost.FindSubmatch(script)
	return err == nil && host != nil && strings.EqualFold(string(host[1]), u.Hostname()) && backendPath.Match(script)
}
