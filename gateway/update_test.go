package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"testing"
)

func TestCheckUpdate(t *testing.T) {
	original := playerVersion
	defer func() { playerVersion = original }()
	playerVersion = "v1.0.9"
	digest := strings.Repeat("a", 64)
	name := "yitai-music-v1.0.10-linux-" + runtime.GOARCH + "-0123456789abcdef.tar.gz"
	asset := fmt.Sprintf(`{"name":"%s","digest":"sha256:%s","state":"uploaded"}`, name, digest)
	for _, tc := range []struct {
		body          string
		code          int
		available, ok bool
	}{
		{`{"tag_name":"v1.0.10","assets":[` + asset + `]}`, 200, true, true},
		{`{"tag_name":"v1.0.9"}`, 200, false, true},
		{`{"tag_name":"v1.0.0"}`, 200, false, true},
		{`{"tag_name":"v1.0.10","draft":true}`, 200, false, false},
		{`{"tag_name":"v1.0.10","prerelease":true}`, 200, false, false},
		{`{"tag_name":"v1.0.10-rc1"}`, 200, false, false},
		{`{"tag_name":"v1.0.10","assets":[` + strings.Replace(asset, digest, "bad", 1) + `]}`, 200, false, false},
		{`{"tag_name":"v1.0.10","assets":[` + asset + "," + asset + `]}`, 200, false, false},
		{`{"tag_name":"v1.0.10","assets":[` + strings.Replace(asset, runtime.GOARCH, "other", 1) + `]}`, 200, false, false},
		{"", 429, false, false},
		{"", 503, false, false},
	} {
		c := &http.Client{Transport: catalogRoundTrip(func(req *http.Request) (*http.Response, error) {
			if req.URL.String() != latestURL || req.Method != "GET" || req.Header.Get("Cookie") != "" {
				t.Fatal("unexpected request")
			}
			return &http.Response{StatusCode: tc.code, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})}
		info, err := checkUpdate(context.Background(), c)
		if (err == nil) != tc.ok || info.Available != tc.available || (tc.available && (info.Asset != name || info.Digest != digest)) {
			t.Fatal(tc, info, err)
		}
	}
}
