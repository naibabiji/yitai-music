package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

// Check the actual address selected by Dial, including every DNS fallback.
// No environment proxy, cookie jar, redirects or connection to local services.
func publicMusicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.Zone() != "" {
		return false
	}
	if ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return false
	}
	for _, block := range []string{
		"0.0.0.0/8", "100.64.0.0/10", "169.254.0.0/16", "168.63.129.16/32",
		"192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15",
		"198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
		"2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
	} {
		if netip.MustParsePrefix(block).Contains(ip) {
			return false
		}
	}
	return true
}

func checkMusicPeer(_ context.Context, _, addr string, _ syscall.RawConn) error {
	peer, err := netip.ParseAddrPort(addr)
	if err != nil || !publicMusicIP(peer.Addr()) {
		return errors.New("invalid music destination")
	}
	return nil
}

var resolveClient = &http.Client{
	Timeout:       7 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport: &http.Transport{
		DialContext:            (&net.Dialer{Timeout: 4 * time.Second, ControlContext: checkMusicPeer}).DialContext,
		MaxResponseHeaderBytes: 32 << 10,
		MaxConnsPerHost:        8,
		IdleConnTimeout:        30 * time.Second,
	},
}

// Construct a fresh request. Neither the caller's session nor script-supplied
// cookies, authorization, forwarding or routing headers reach the provider.
type resolveInput struct {
	SourceID string
	Address  string
	Headers  map[string]string
}

func fetchResolution(w http.ResponseWriter, r *http.Request, target *url.URL, fields map[string]string) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target.String(), nil)
	if err != nil {
		fail(w, 400, "取址请求无效")
		return
	}
	for k, v := range fields {
		switch http.CanonicalHeaderKey(k) {
		case "X-Client", "X-Token":
			if target.Scheme == "https" && (http.CanonicalHeaderKey(k) == "X-Client" || target.Path == "/lx/api/") {
				req.Header.Set(k, v)
			}
		case "Accept", "User-Agent":
			req.Header.Set(k, v)
		case "Ver", "Source-Ver", "Tag", "X-Request-Key":
			if target.Scheme == "http" {
				req.Header.Set(k, v)
			}
		}
	}
	res, err := resolveClient.Do(req)
	if err != nil {
		fail(w, 502, "服务器无法连接音源接口")
		return
	}
	defer res.Body.Close()
	if res.StatusCode/100 == 3 {
		fail(w, 502, "音源要求跳转，无法取址")
		return
	}
	kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if kind != "" && kind != "application/json" && !strings.HasSuffix(kind, "+json") && kind != "text/plain" {
		fail(w, 502, "音源未返回取址信息")
		return
	}
	const maxSize = 256 << 10
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxSize+1))
	if err != nil || len(raw) > maxSize || !utf8.Valid(raw) {
		fail(w, 502, "音源响应无效或过大")
		return
	}
	// Preserve JSON numbers for parsing in the worker. No upstream response
	// headers (including Set-Cookie and Location) are applied to this origin.
	var body any = string(raw)
	if json.Valid(raw) {
		body = json.RawMessage(raw)
	}
	reply(w, 200, map[string]any{"statusCode": res.StatusCode, "statusMessage": http.StatusText(res.StatusCode), "body": body, "headers": map[string]string{"content-type": kind}})
}

// Bind the administrator's observed URL pattern, not a provider hostname.
// Only the 32-hex-digit KG track identifier may change between tracks.
var songHash = regexp.MustCompile(`[a-fA-F0-9]{32}`)

func resolutionKey(address string) string {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "http" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.Opaque != "" ||
		strings.ContainsAny(u.Host, "%\\") || u.Port() != "" && u.Port() != "80" {
		return ""
	}
	pattern := u.Scheme + "://" + u.Host + songHash.ReplaceAllString(u.RequestURI(), "{hash}")
	digest := sha256.Sum256([]byte(pattern))
	return hex.EncodeToString(digest[:])
}

func (a app) resolveMusic(w http.ResponseWriter, r *http.Request) {
	var input resolveInput
	if !data(r, &input) || len(input.Address) > 8192 {
		fail(w, 400, "无效的取址请求")
		return
	}
	if target := sourceHTTPS(input.Address); target != nil {
		if !a.allowsSourceAPI(input.SourceID, target) {
			fail(w, 403, "未允许此音源取址")
			return
		}
		fetchResolution(w, r, target, input.Headers)
		return
	}
	key := resolutionKey(input.Address)
	if key == "" {
		fail(w, 400, "取址接口无效")
		return
	}
	sources, err := listSources(filepath.Join(a.sources, "shared"))
	if err != nil {
		fail(w, 500, "共享音源读取失败")
		return
	}
	for _, source := range sources {
		if source.Shared && source.Resolver == key {
			target, _ := url.Parse(input.Address)
			fetchResolution(w, r, target, input.Headers)
			return
		}
	}
	fail(w, 403, "未允许此音源取址")
}
