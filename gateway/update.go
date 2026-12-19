package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Set by build-api.sh. A development build cannot decide whether to upgrade.
var playerVersion string

const latestURL = "https://api.github.com/repos/naibabiji/yitai-music/releases/latest"

type updateInfo struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Available bool   `json:"available"`
	Notes     string `json:"notes"`
	Asset     string `json:"asset,omitempty"`
	Digest    string `json:"digest,omitempty"`
}

var stableVersion = regexp.MustCompile(`^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)
var assetSuffix = regexp.MustCompile(`^[0-9a-f]{16}\.tar\.gz$`)
var assetDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func newerVersion(current, latest string) bool {
	a, b := stableVersion.FindStringSubmatch(current), stableVersion.FindStringSubmatch(latest)
	if a == nil || b == nil {
		return false
	}
	for i := 1; i <= 3; i++ {
		x, _ := strconv.Atoi(a[i])
		y, _ := strconv.Atoi(b[i])
		if x != y {
			return y > x
		}
	}
	return false
}

func checkUpdate(ctx context.Context, c *http.Client) (updateInfo, error) {
	var result updateInfo
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, latestURL, nil)
	if err != nil {
		return result, err
	}
	res, err := c.Do(req)
	if err != nil {
		return result, errors.New("无法连接 GitHub，请检查服务器网络后重试")
	}
	defer res.Body.Close()
	if res.StatusCode == 403 || res.StatusCode == 429 {
		return result, errors.New("GitHub 暂时限制请求，请稍后再试")
	}
	if res.StatusCode != 200 {
		return result, errors.New("无法获取正式版本，请稍后再试")
	}
	var release struct {
		Tag               string `json:"tag_name"`
		Draft, Prerelease bool
		Body              string
		Assets            []struct{ Name, Digest, State string }
	}
	if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&release) != nil || release.Draft || release.Prerelease || !stableVersion.MatchString(release.Tag) || !stableVersion.MatchString(playerVersion) {
		return result, errors.New("无法确认正式版本，请检查安装来源")
	}
	result = updateInfo{Current: playerVersion, Latest: release.Tag, Notes: release.Body, Available: newerVersion(playerVersion, release.Tag)}
	if !result.Available {
		return result, nil
	}
	prefix := "yitai-music-" + release.Tag + "-linux-" + runtime.GOARCH + "-"
	for _, file := range release.Assets {
		if file.State != "uploaded" || !strings.HasPrefix(file.Name, prefix) || !assetSuffix.MatchString(strings.TrimPrefix(file.Name, prefix)) {
			continue
		}
		if result.Asset != "" || !assetDigest.MatchString(file.Digest) {
			return updateInfo{}, errors.New("无法确认唯一的正式包及校验值")
		}
		result.Asset = file.Name
		result.Digest = strings.TrimPrefix(file.Digest, "sha256:")
	}
	if result.Asset == "" {
		return updateInfo{}, errors.New("新版暂无适合当前处理器的安装包")
	}
	return result, nil
}

// The gateway can only send a version to the local per-instance activator.
// It has no Docker access or write access to host status and program files.
func (a app) updateRequest(w http.ResponseWriter, r *http.Request) {
	socket := filepath.Join(a.updates, "trigger.sock")
	if r.URL.Path == "/api/updateStatus" {
		state := map[string]any{}
		b, err := os.ReadFile(filepath.Join(a.updates, "status.json"))
		if err == nil {
			if json.Unmarshal(b, &state) != nil || state == nil {
				fail(w, 503, "更新状态无法读取")
				return
			}
		} else if !os.IsNotExist(err) {
			fail(w, 503, "更新状态暂不可用")
			return
		}
		st, err := os.Stat(socket)
		if started, ok := state["time"].(float64); ok && state["state"] == "running" && time.Since(time.Unix(int64(started), 0)) > 30*time.Minute {
			state["state"] = "error"
			state["message"] = "更新任务已超时，请重新检查版本及服务状态"
		}
		state["supported"] = err == nil && st.Mode()&os.ModeSocket != 0
		state["current"] = playerVersion
		reply(w, 200, state)
		return
	}
	var input struct{ Version string }
	if !data(r, &input) || !newerVersion(playerVersion, input.Version) {
		fail(w, 400, "请选择更高的正式版本")
		return
	}
	conn, err := net.DialTimeout("unix", socket, 3*time.Second)
	if err != nil {
		fail(w, 503, "主机更新服务不可用，未开始更新")
		return
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(8 * time.Second))
	if _, err = io.WriteString(conn, input.Version+"\n"); err == nil {
		line, _ := bufio.NewReader(io.LimitReader(conn, 64)).ReadString('\n')
		if line == "accepted\n" {
			reply(w, 202, true)
			return
		}
		if line == "busy\n" {
			fail(w, 409, "实例正在维护，请稍后重试")
			return
		}
	}
	fail(w, 503, "无法确认更新状态，请稍后查看")
}
