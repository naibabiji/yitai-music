package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Missing accounts keep the original behavior. Restricted with no folders
// means no local music, including when a previously selected folder disappears.
type permissions struct {
	Restricted bool     `json:"restricted"`
	Folders    []string `json:"folders"`
	Online     bool     `json:"online"`
	Shared     bool     `json:"shared"`
	Import     bool     `json:"import"`
	Password   bool     `json:"password"`
	Favorites  bool     `json:"favorites"`
	Playlists  bool     `json:"playlists"`
}

func defaultPermissions() permissions {
	return permissions{Folders: []string{}, Online: true, Shared: true, Import: true, Password: true, Favorites: true, Playlists: true}
}

type grant struct {
	Permissions permissions `json:"permissions"`
	Revision    string      `json:"revision"`
}

// Restore incomplete records with no access. Only an explicit false value
// for restricted should grant the whole library.
func (g *grant) UnmarshalJSON(b []byte) error {
	type storedGrant grant
	v := storedGrant{Permissions: permissions{Restricted: true}}
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	if v.Permissions.Folders == nil {
		v.Permissions.Folders = []string{}
	}
	*g = grant(v)
	return nil
}

type accountUser struct {
	ID          string      `json:"id"`
	Username    string      `json:"userName"`
	Admin       bool        `json:"isAdmin"`
	Permissions permissions `json:"permissions"`
}

func (s session) browserScope() string {
	if s.Revision == "" {
		return s.scope()
	}
	hash := sha256.Sum256([]byte(s.scope() + ":" + s.Revision))
	return hex.EncodeToString(hash[:])
}

var policyMu sync.Mutex

type grants map[string]grant

func (a app) loadGrants() (grants, error) {
	if a.access == "" {
		return grants{}, nil
	}
	b, err := os.ReadFile(filepath.Join(a.access, "users.json"))
	if os.IsNotExist(err) {
		// A fresh installation has no policies. Losing an existing file
		// must not turn all configured accounts into unrestricted ones.
		entries, listErr := os.ReadDir(a.access)
		if listErr != nil {
			return nil, listErr
		}
		for _, entry := range entries {
			if entry.Name() == "initialized" {
				return nil, err
			}
		}
		return grants{}, nil
	}
	if err != nil {
		return nil, err
	}
	var g grants
	if json.Unmarshal(b, &g) != nil || g == nil {
		return nil, errors.New("invalid permissions")
	}
	for _, v := range g {
		if v.Revision == "" {
			return nil, errors.New("missing revision")
		}
	}
	return g, nil
}

// Replace only the selected file. Readers see either complete version.
func (a app) writeAccess(name string, value any) error {
	if a.access == "" {
		return errors.New("missing access directory")
	}
	f, err := os.CreateTemp(a.access, ".permissions-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(value)
	if closeErr := f.Close(); err != nil {
		return err
	} else if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), filepath.Join(a.access, name))
}

func (a app) saveGrants(g grants) error {
	if err := a.writeAccess("users.json", g); err != nil {
		return err
	}
	return os.MkdirAll(filepath.Join(a.access, "initialized"), 0700)
}

func pendingName(name string) string { return "pending:" + strings.ToLower(strings.TrimSpace(name)) }

func (g grants) forUser(s session) grant {
	if p, ok := g[s.ID]; ok {
		return p
	}
	if p, ok := g[pendingName(s.Username)]; ok {
		return p
	}
	return grant{Permissions: defaultPermissions()}
}

func (p permissions) permits(route string, onlineRequest bool) bool {
	if onlineRequest && !p.Online {
		return false
	}
	switch route {
	case "/api/resolveMusic":
		return p.Shared
	case "/api/addSource", "/api/downloadSource":
		return p.Import
	case "/api/password":
		return p.Password
	}
	return true
}

func (a app) applyPermissions(s *session, login bool) int {
	// Atomic rename keeps readers independent of upstream account creation.
	g, err := a.loadGrants()
	if err != nil {
		return 503
	}
	p := g.forUser(*s)
	if !login && s.Revision != p.Revision {
		return 401
	}
	s.Revision = p.Revision
	s.rights = p.Permissions
	return 200
}

func (p permissions) allows(name string) bool {
	if !p.Restricted {
		return true
	}
	if !audioPath(name) {
		return false
	}
	for _, dir := range p.Folders {
		if validPath(dir) && strings.HasPrefix(name, dir+"/") {
			return true
		}
	}
	return false
}

func (a app) users(w http.ResponseWriter, r *http.Request, s session) {
	var input struct {
		ID, Username, Password string
		Permissions            *permissions
	}
	create := r.URL.Path == "/api/create"
	list := r.URL.Path == "/api/users"
	if !list && !data(r, &input) {
		fail(w, 400, "参数不完整")
		return
	}
	input.Username = strings.TrimSpace(input.Username)
	if create && (input.Username == "" || input.Password == "") {
		fail(w, 400, "请填写用户名与密码")
		return
	}
	if !list && !create && (input.Permissions == nil || input.ID == "") {
		fail(w, 400, "请选择普通账号")
		return
	}
	p := defaultPermissions()
	if input.Permissions != nil {
		p = *input.Permissions
	}
	if !p.Restricted || p.Folders == nil {
		p.Folders = []string{}
	}
	for _, dir := range p.Folders {
		if dir == "" || !a.folder(dir) {
			fail(w, 400, "请选择现有曲库目录")
			return
		}
	}
	policyMu.Lock()
	defer policyMu.Unlock()
	var users []accountUser
	if native(r.Context(), "GET", "/api/user", s.Token, nil, &users) != 200 {
		fail(w, 403, "无法获取用户，请重新登录")
		return
	}
	found := false
	for _, u := range users {
		if create && strings.EqualFold(u.Username, input.Username) {
			fail(w, 409, "用户名已存在")
			return
		}
		if u.ID == input.ID && !u.Admin && u.ID != s.ID {
			found = true
		}
	}
	if !create && !list && !found {
		fail(w, 403, "只能配置普通账号")
		return
	}
	var libs []struct {
		ID int `json:"id"`
	}
	if create && (native(r.Context(), "GET", "/api/library", s.Token, nil, &libs) != 200 || len(libs) != 1) {
		fail(w, 400, "创建用户需要一个可用曲库，请检查曲库数量和账号权限")
		return
	}

	g, err := a.loadGrants()
	if err != nil {
		fail(w, 503, "无法读取权限")
		return
	}
	if list {
		for i, u := range users {
			users[i].Permissions = g.forUser(session{ID: u.ID, Username: u.Username}).Permissions
		}
		reply(w, 200, users)
		return
	}
	var nonce [16]byte
	rand.Read(nonce[:])
	next := grant{Permissions: p, Revision: hex.EncodeToString(nonce[:])}
	if create {
		// Persist a restrictive fallback before creating the upstream user. A
		// crash or a lost response must never grant unrestricted access.
		key := pendingName(input.Username)
		if _, exists := g[key]; exists {
			// A previous interrupted request may have created the user.
			fail(w, 409, "上次创建未完成，请刷新用户列表并检查账号")
			return
		}
		g[key] = next
		if a.saveGrants(g) != nil {
			fail(w, 500, "权限保存失败，未创建账号")
			return
		}
		var created accountUser
		body := map[string]any{"userName": input.Username, "name": input.Username, "password": input.Password, "isAdmin": false, "libraries": libs}
		code := native(r.Context(), "POST", "/api/user", s.Token, body, &created)
		if code != 200 || created.ID == "" {
			if code >= 400 && code < 500 {
				delete(g, key)
				_ = a.saveGrants(g)
			}
			fail(w, codeOrBadGateway(code), "无法确认创建结果，请刷新用户列表核对")
			return
		}
		delete(g, key)
		input.ID = created.ID
	} else {
		for _, u := range users {
			if u.ID == input.ID {
				delete(g, pendingName(u.Username))
			}
		}
	}
	g[input.ID] = next
	if a.saveGrants(g) != nil {
		fail(w, 500, "权限保存未完成，请刷新核对")
		return
	}
	reply(w, 200, true)
}

func codeOrBadGateway(code int) int {
	if code == 400 || code == 409 {
		return code
	}
	return 502
}

// The environment is the default until the administrator saves an override.
// A damaged or inaccessible override must not accidentally enable the feature.
func (a app) onlineEnabled() bool {
	if a.access != "" {
		raw, err := os.ReadFile(filepath.Join(a.access, "online.json"))
		if !os.IsNotExist(err) {
			return err == nil && strings.TrimSpace(string(raw)) == "true"
		}
	}
	return os.Getenv("ONLINE_MUSIC_ENABLED") == "true"
}

func (a app) setOnline(w http.ResponseWriter, r *http.Request) {
	var input struct{ Enabled *bool }
	if !data(r, &input) || input.Enabled == nil {
		fail(w, 400, "请选择是否启用在线音乐")
		return
	}
	if err := a.writeAccess("online.json", *input.Enabled); err != nil {
		fail(w, 500, "未能保存在线音乐设置，请检查服务器磁盘和目录权限")
		return
	}
	reply(w, 200, *input.Enabled)
}
