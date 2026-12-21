package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const upstream = "http://navidrome:4533"
const cookieName = "yitai_session"
const lifetime = 30 * 24 * time.Hour

type session struct {
	Revision                                         string
	rights                                           permissions
	ID, Username, SubsonicSalt, SubsonicToken, Token string
	Until                                            time.Time
	Remember                                         bool
}
type response struct {
	Status     string
	User       struct{ AdminRole bool }
	ScanStatus struct {
		Scanning bool
		Count    int
	}
}
type app struct {
	updates     string
	access      string
	music       *os.Root
	sessions    string
	sources     string
	onlineDir   string
	netcheckDir string
}

var client = &http.Client{Timeout: 15 * time.Second}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}
func fail(w http.ResponseWriter, status int, reason string) {
	reply(w, status, map[string]string{"error": reason})
}
func data(r *http.Request, v any) bool {
	return json.NewDecoder(io.LimitReader(r.Body, 65536)).Decode(v) == nil
}

func native(ctx context.Context, method, path, token string, in, out any) int {
	b, _ := json.Marshal(in)
	req, err := http.NewRequestWithContext(ctx, method, upstream+path, bytes.NewReader(b))
	if err != nil {
		return 502
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("X-ND-Authorization", "Bearer "+token)
	}
	res, err := client.Do(req)
	if err != nil {
		return 502
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return res.StatusCode
	}
	if out != nil && json.NewDecoder(res.Body).Decode(out) != nil {
		return 502
	}
	return 200
}
func login(ctx context.Context, user, password string) (session, int) {
	var s session
	code := native(ctx, "POST", "/auth/login", "", map[string]string{"username": user, "password": password}, &s)
	if code == 200 && (s.ID == "" || s.SubsonicToken == "" || s.Token == "") {
		return session{}, 502
	}
	return s, code
}
func (s session) request(ctx context.Context, method string, p url.Values) (*http.Request, error) {
	p.Set("u", s.Username)
	p.Set("s", s.SubsonicSalt)
	p.Set("t", s.SubsonicToken)
	p.Set("v", "1.16.1")
	p.Set("c", "yitai")
	p.Set("f", "json")
	req, err := http.NewRequestWithContext(ctx, "POST", upstream+"/rest/"+method, strings.NewReader(p.Encode()))
	if err == nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	return req, err
}
func (s session) call(ctx context.Context, method string) (response, int) {
	var body struct {
		R response `json:"subsonic-response"`
	}
	p := url.Values{}
	if method == "getUser" {
		p.Set("username", s.Username)
	}
	req, err := s.request(ctx, method, p)
	if err != nil {
		return response{}, 502
	}
	res, err := client.Do(req)
	if err != nil {
		return response{}, 502
	}
	defer res.Body.Close()
	if json.NewDecoder(res.Body).Decode(&body) != nil {
		return response{}, 502
	}
	if body.R.Status != "ok" {
		return response{}, 401
	}
	return body.R, 200
}
func (a app) filename(secret string) string {
	return filepath.Join(a.sessions, fmt.Sprintf("%x.json", sha256.Sum256([]byte(secret))))
}

// A single gateway owns the session directory. Never hold this lock over
// upstream authentication, request reads or network writes.
var sessionFiles sync.Mutex

func (a app) read(file string) (session, bool) {
	sessionFiles.Lock()
	defer sessionFiles.Unlock()
	return readSession(file)
}
func readSession(file string) (session, bool) {
	b, err := os.ReadFile(file)
	var s session
	if err != nil {
		return s, false
	}
	if json.Unmarshal(b, &s) != nil || !time.Now().Before(s.Until) {
		os.Remove(file)
		return s, false
	}
	return s, true
}
func (a app) clean(user string) {
	sessionFiles.Lock()
	defer sessionFiles.Unlock()
	files, _ := filepath.Glob(filepath.Join(a.sessions, "*.json"))
	for _, file := range files {
		if s, ok := readSession(file); ok && user != "" && s.ID == user {
			os.Remove(file)
		}
	}
}
func setCookie(w http.ResponseWriter, r *http.Request, value string, age int) {
	host := strings.Split(r.Host, ":")[0]
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: value, Path: "/", MaxAge: age, HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: host != "localhost" && host != "127.0.0.1"})
}
func (a app) authenticate(w http.ResponseWriter, r *http.Request, old string) {
	var input struct {
		Username, Password string
		Remember           bool
	}
	if !data(r, &input) || input.Username == "" || input.Password == "" {
		fail(w, 400, "请输入账号和密码")
		return
	}
	s, code := login(r.Context(), input.Username, input.Password)
	if code != 200 {
		if code == 401 {
			fail(w, 401, "用户名或密码错误，请重试。")
		} else if code == 429 {
			fail(w, 429, "登录过于频繁，请稍后重试。")
		} else {
			fail(w, 502, "暂时无法连接曲库")
		}
		return
	}
	info, code := s.call(r.Context(), "getUser")
	if code != 200 {
		fail(w, code, "无法获取账号信息")
		return
	}
	if code := a.applyPermissions(&s, true); code != 200 {
		fail(w, code, "无法读取权限")
		return
	}
	a.issue(w, r, s, info, old, input.Remember)
}
func (a app) issue(w http.ResponseWriter, r *http.Request, s session, info response, old string, remember bool) {
	age := 0
	s.Remember = remember
	s.Until = time.Now().Add(lifetime)
	if remember {
		age = int(lifetime.Seconds())
	}
	var raw [32]byte
	rand.Read(raw[:])
	secret := hex.EncodeToString(raw[:])
	b, _ := json.Marshal(s)
	sessionFiles.Lock()
	err := os.WriteFile(a.filename(secret), b, 0600)
	if err == nil && old != "" {
		os.Remove(a.filename(old))
	}
	sessionFiles.Unlock()
	if err != nil {
		fail(w, 500, "登录状态保存失败")
		return
	}
	setCookie(w, r, secret, age)
	a.identity(w, r, s, info)
}

func revoke(file string) error {
	sessionFiles.Lock()
	defer sessionFiles.Unlock()
	return os.Remove(file)
}

// Preference changes never mint a credential. A concurrent logout using
// either tab's cookie therefore invalidates even a late preference response.
func updatePreference(file string, expected session, remember bool) (session, int) {
	sessionFiles.Lock()
	defer sessionFiles.Unlock()
	s, ok := readSession(file)
	if !ok || s.ID != expected.ID {
		return session{}, 401
	}
	s.Remember = remember
	if !replaceSession(file, s) {
		return session{}, 500
	}
	return s, 200
}

// Caller holds sessionFiles and has re-read the current session.
func replaceSession(file string, s session) bool {
	tmp, err := os.CreateTemp(filepath.Dir(file), ".session-*")
	if err != nil {
		return false
	}
	defer os.Remove(tmp.Name())
	err = json.NewEncoder(tmp).Encode(s)
	if tmp.Close() != nil || err != nil || os.Rename(tmp.Name(), file) != nil {
		return false
	}
	return true
}

// A public account marker prevents a stale tab using another account's cookie.
// It is not a credential. Authentication and permissions still come from the session.
func (s session) scope() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte("yitai-account:"+s.ID)))
}

// The optional link never forwards credentials or exposes an internal port.
func adminURL(raw, requestHost string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.Contains(raw, "\\") {
		return ""
	}
	switch u.Hostname() {
	case "127.0.0.1", "localhost", "::1":
		if u.Hostname() != (&url.URL{Host: requestHost}).Hostname() {
			return ""
		}
		if u.Scheme == "http" {
			return u.String()
		}
	}
	if u.Scheme != "https" {
		return ""
	}
	return u.String()
}

func (a app) identity(w http.ResponseWriter, r *http.Request, s session, info response) {
	if s.Revision == "" {
		s.rights = defaultPermissions()
	}
	enabled := a.onlineEnabled()
	account := map[string]any{"permissions": s.rights, "online": enabled && s.rights.Online, "scope": s.browserScope(), "id": s.ID, "username": s.Username, "admin": info.User.AdminRole, "remember": s.Remember}
	if info.User.AdminRole {
		account["onlineEnabled"] = enabled
		account["playerVersion"] = playerVersion
		if link := adminURL(os.Getenv("YITAI_ADMIN_URL"), r.Host); link != "" {
			account["adminURL"] = link
		}
	}
	reply(w, 200, account)
}

func (a app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	path := r.URL.Path
	if strings.HasPrefix(path, "/online/") {
		if !a.onlineEnabled() || (r.Method != "GET" && r.Method != "HEAD") {
			http.NotFound(w, r)
			return
		}
		// Keep the entry and its scoped worker behind the same switch.
		switch path {
		case "/online/":
			http.ServeFile(w, r, filepath.Join(a.onlineDir, "index.html"))
		case "/online/audio-worker.js":
			// A secure playback URL may redirect to HTTP. Upgrade inside the
			// media worker without changing script, catalog or library requests.
			w.Header().Set("Content-Security-Policy", "upgrade-insecure-requests")
			http.ServeFile(w, r, filepath.Join(a.onlineDir, "audio-worker.js"))
		default:
			http.NotFound(w, r)
		}
		return
	}
	onlineRequest := false
	switch path {
	case "/api/saveMusic", "/api/resolveMusic", "/api/onlineCatalog", "/api/sources", "/api/sourceScript", "/api/downloadSource", "/api/addSource", "/api/removeSource":
		onlineRequest = true
		if !a.onlineEnabled() {
			fail(w, 404, "在线音乐已关闭")
			return
		}
	}
	if path == "/api/health" {
		_, code := (session{}).call(r.Context(), "ping")
		if code == 502 {
			fail(w, 502, "曲库未就绪")
			return
		}
		reply(w, 200, true)
		return
	}
	// Navigations and audio elements cannot send the account header.
	// Only these read-only resources use the current session directly.
	diagnostic := path == "/netcheck/" || path == "/netcheck/sample.wav"
	if diagnostic {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}
	} else if path != "/rest/stream" && (r.Method != "POST" || r.Header.Get("X-Yitai") != "1") {
		fail(w, 403, "请求无效")
		return
	}
	var secret string
	if c, err := r.Cookie(cookieName); err == nil {
		secret = c.Value
	}
	if path == "/api/login" {
		a.authenticate(w, r, secret)
		return
	}
	file := a.filename(secret)
	s, ok := a.read(file)
	if !ok {
		fail(w, 401, "请重新登录")
		return
	}
	if code := a.applyPermissions(&s, false); code != 200 {
		fail(w, code, "权限已变更或不可用，请重新登录")
		return
	}
	scope := r.Header.Get("X-Yitai-Account")
	if path == "/rest/stream" {
		scope = r.URL.Query().Get("scope")
	}
	if !diagnostic && path != "/api/session" && scope != s.browserScope() {
		fail(w, 401, "账号已切换，请刷新页面")
		return
	}
	if !s.rights.permits(path, onlineRequest) {
		fail(w, 403, "此账号未获授权")
		return
	}
	if path == "/api/logout" {
		if err := revoke(file); err != nil && !os.IsNotExist(err) {
			fail(w, 500, "退出失败")
			return
		}
		setCookie(w, r, "", -1)
		reply(w, 200, true)
		return
	}
	if strings.HasPrefix(path, "/rest/") {
		a.proxy(w, r, s)
		return
	}
	info, code := s.call(r.Context(), "getUser")
	if code != 200 {
		if code == 401 {
			revoke(file)
		}
		fail(w, code, "账号验证失败，请重试")
		return
	}
	if diagnostic {
		name := "index.html"
		if path == "/netcheck/sample.wav" {
			name = "sample.wav"
			w.Header().Set("Content-Type", "audio/wav")
		}
		http.ServeFile(w, r, filepath.Join(a.netcheckDir, name))
		return
	}
	switch path {
	case "/api/resolveMusic":
		a.resolveMusic(w, r)
	case "/api/onlineCatalog":
		onlineCatalog(w, r)
	case "/api/sources", "/api/sourceScript", "/api/downloadSource", "/api/addSource", "/api/removeSource":
		a.sourceRequest(w, r, s, info.User.AdminRole)
	case "/api/songIndex":
		a.songIndex(w, r, s)
	case "/api/browseFolders":
		a.browseFolders(w, r, s)
	case "/api/session":
		a.identity(w, r, s, info)
	case "/api/remember":
		var preference struct{ Remember bool }
		if !data(r, &preference) {
			fail(w, 400, "请求无效")
			return
		}
		updated, status := updatePreference(file, s, preference.Remember)
		if status != 200 {
			fail(w, status, "登录状态已失效或保存失败，请重新登录")
			return
		}
		age := 0
		if updated.Remember {
			age = max(1, int(time.Until(updated.Until).Seconds()))
		}
		setCookie(w, r, secret, age)
		updated.rights = s.rights
		a.identity(w, r, updated, info)
	case "/api/password":
		a.password(w, r, s)
	default:
		if !info.User.AdminRole {
			fail(w, 403, "仅管理员可操作")
			return
		}
		a.admin(w, r, s)
	}
}

func (a app) password(w http.ResponseWriter, r *http.Request, s session) {
	var input struct{ Current, Password string }
	if !data(r, &input) || input.Current == "" || input.Password == "" || input.Current == input.Password {
		fail(w, 400, "请输入不同的新密码")
		return
	}
	path := "/api/user/" + url.PathEscape(s.ID)
	var profile map[string]any
	if native(r.Context(), "GET", path, s.Token, nil, &profile) != 200 || profile == nil {
		fail(w, 502, "账号授权已过期，请重新登录")
		return
	}
	profile["password"] = input.Password
	profile["currentPassword"] = input.Current
	if native(r.Context(), "PUT", path, s.Token, profile, nil) != 200 {
		fail(w, 400, "未能修改密码，请检查当前密码和账号权限")
		return
	}
	a.clean(s.ID)
	setCookie(w, r, "", -1)
	reply(w, 200, true)
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "version" {
		fmt.Println(playerVersion)
		return
	}
	if len(os.Args) == 2 && (os.Args[1] == "check-update" || os.Args[1] == "release-info") {
		info, err := checkUpdate(context.Background(), client)
		if err != nil {
			log.Fatal(err)
		}
		if os.Args[1] == "release-info" {
			json.NewEncoder(os.Stdout).Encode(info)
			return
		}
		fmt.Printf("当前版本  %s\n最新正式版  %s\n", info.Current, info.Latest)
		if info.Available {
			fmt.Printf("发现更新，查看说明 https://github.com/naibabiji/yitai-music/releases/tag/%s\n", info.Latest)
		} else {
			fmt.Println("暂无更高版本。")
		}
		return
	}
	root, err := os.OpenRoot("/music")
	if err != nil {
		log.Fatal(err)
	}
	a := app{updates: "/updates", access: "/access", music: root, sessions: "/sessions", sources: "/sources", onlineDir: "/online", netcheckDir: "/netcheck"}
	a.clean("")
	go a.renewLoop()
	go func() {
		for range time.Tick(time.Hour) {
			a.clean("")
		}
	}()
	srv := http.Server{Addr: ":8081", Handler: a, ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
