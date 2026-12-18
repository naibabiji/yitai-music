package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
)

const onlineSongLimit = 256 << 20
const savedMusicDir = "在线音乐"

type saveMusicInput struct {
	Address, Artist, Title, Quality, Lyric string
}

// Keep track names portable. Never use a URL path or a remote filename.
func (in saveMusicInput) base() string {
	switch in.Quality {
	case "128k", "320k", "flac", "flac24bit":
	default:
		return ""
	}
	clean := func(text string) string {
		text = strings.Map(func(c rune) rune {
			if unicode.IsControl(c) || strings.ContainsRune(`/\:*?"<>|`, c) {
				return '_'
			}
			return c
		}, text)
		return strings.Trim(text, " .")
	}
	title := clean(in.Title)
	if title == "" {
		return ""
	}
	if artist := clean(in.Artist); artist != "" {
		title = artist + " - " + title
	}
	stem := title + " [" + in.Quality + "]"
	if len(stem) > 250 {
		return ""
	}
	return stem
}

func mediaURL(u *url.URL) bool {
	if u == nil || u.User != nil || u.Opaque != "" || u.Hostname() == "" || strings.ContainsAny(u.Host, "%\\") {
		return false
	}
	if ip, err := netip.ParseAddr(u.Hostname()); err == nil && !publicMusicIP(ip) {
		return false
	}
	return (u.Scheme == "https" && (u.Port() == "" || u.Port() == "443")) ||
		(u.Scheme == "http" && (u.Port() == "" || u.Port() == "80"))
}

// The transport checks the connected IP, including DNS fallbacks on every hop.
// Do not forward even the signed URL as a Referer when a CDN redirects.
var mediaClient = &http.Client{
	Transport: resolveClient.Transport.(*http.Transport).Clone(),
	Timeout:   45 * time.Second,
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 || !mediaURL(req.URL) {
			return errors.New("invalid media redirect")
		}
		req.Header.Del("Referer")
		return nil
	},
}

var savingMusic sync.Map

func (a app) savedSongExists(base string) (bool, error) {
	if _, err := a.music.Lstat(savedMusicDir); os.IsNotExist(err) {
		return false, nil
	}
	files, lyrics, ok := a.siblings(savedMusicDir + "/" + base + ".mp3")
	if !ok {
		return false, errors.New("在线音乐目录不可用")
	}
	return len(files)+len(lyrics) > 0, nil
}

var lyricTimestamp = regexp.MustCompile(`\[\d+:\d\d(?:\.\d+)?\]`)

func (a app) storeSong(names, temps []string) error {
	edits.Lock()
	defer edits.Unlock()
	if exists, err := a.savedSongExists(stem(strings.TrimPrefix(names[0], savedMusicDir+"/"))); err != nil || exists {
		return errors.New("同名歌曲或歌词已存在，或目录不可用")
	}
	if _, err := a.inspect(names); err != nil {
		return err
	}
	if err := a.music.MkdirAll(savedMusicDir, 0755); err != nil {
		return errors.New("无法创建在线音乐目录")
	}
	return a.commitFiles(names, temps, make([]bool, len(names)))
}

func (a app) saveMusic(w http.ResponseWriter, r *http.Request, s session) {
	var in saveMusicInput
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2*maxLyrics)).Decode(&in) != nil {
		fail(w, 400, "保存参数无效")
		return
	}
	if in.Lyric != "" {
		if _, err := readLyrics(strings.NewReader(in.Lyric)); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	base := in.base()
	if base == "" {
		fail(w, 400, "请检查歌曲名称、音质或生成的文件名长度")
		return
	}
	target, err := url.Parse(in.Address)
	if err != nil || !mediaURL(target) || strings.EqualFold(target.Hostname(), strings.Split(r.Host, ":")[0]) {
		fail(w, 400, "播放地址不可用，请重新播放或更换音源")
		return
	}
	if _, busy := savingMusic.LoadOrStore(base, true); busy {
		fail(w, 409, "该歌曲正在保存")
		return
	}
	defer savingMusic.Delete(base)
	if exists, err := a.savedSongExists(base); err != nil {
		fail(w, 409, err.Error())
		return
	} else if exists {
		fail(w, 409, "在线音乐目录已有同名同音质歌曲或歌词，未重复下载")
		return
	}

	// Leave time for the scan request within the player proxy's response timeout.
	ctx, cancel := context.WithTimeout(r.Context(), 55*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		fail(w, 400, "播放地址不可用")
		return
	}
	res, err := mediaClient.Do(req)
	if err != nil {
		fail(w, 502, "VPS 无法获取音频，请重新播放后再试")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Range") != "" {
		fail(w, 502, "音源未返回完整音频，请重新播放或更换音源")
		return
	}
	if res.ContentLength > onlineSongLimit {
		fail(w, 413, "在线保存单曲不能超过 256 MiB")
		return
	}
	body := http.MaxBytesReader(nil, res.Body, onlineSongLimit)
	tmp, format, err := a.stage(r.WithContext(ctx), body, true, res.ContentLength)
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		fail(w, 413, "在线保存单曲不能超过 256 MiB")
		return
	}
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	defer a.music.Remove(tmp)
	ext, _, _ := strings.Cut(format, ",")
	if ext == "mov" || ext == "mp4" {
		ext = "m4a"
	}
	name := savedMusicDir + "/" + base + "." + ext
	if !audioPath(name) {
		fail(w, 422, "音频格式不支持")
		return
	}
	if ctx.Err() != nil {
		fail(w, 408, "保存已中断")
		return
	}
	names, temps := []string{name}, []string{tmp}
	lyricPath := ""
	if in.Lyric != "" {
		words, _, err := a.stage(r.WithContext(ctx), strings.NewReader(in.Lyric), false, int64(len(in.Lyric)))
		if err != nil {
			fail(w, 500, err.Error())
			return
		}
		defer a.music.Remove(words)
		lyricPath = stem(name) + ".txt"
		if lyricTimestamp.MatchString(in.Lyric) {
			lyricPath = stem(name) + ".lrc"
		}
		names = append(names, lyricPath)
		temps = append(temps, words)
	}
	if err = a.storeSong(names, temps); err != nil {
		fail(w, 409, err.Error())
		return
	}
	_, status := s.call(ctx, "startScan")
	reply(w, 200, map[string]any{"path": name, "lyricPath": lyricPath, "scanStarted": status == 200})
}
