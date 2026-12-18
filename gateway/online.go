package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Public catalog metadata only. Never forward the incoming URL, cookies or
// request headers. A redirect must not turn this into a general HTTP proxy.
var catalogClient = &http.Client{
	Timeout:       12 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

const catalogPageSize = 20

type catalogQuery struct {
	Source string
	Kind   string
	Query  string
	Page   int
	ID     string
}

func (q catalogQuery) endpoint() string {
	if q.Source == "wy" {
		if q.Kind != "songs" || strings.TrimSpace(q.Query) == "" || q.Page < 1 || q.Page > int(^uint(0)>>1)/catalogPageSize {
			return ""
		}
		params := url.Values{"s": {strings.TrimSpace(q.Query)}, "type": {"1"}, "offset": {strconv.Itoa((q.Page - 1) * catalogPageSize)}, "limit": {strconv.Itoa(catalogPageSize)}}
		return "https://music.163.com/api/search/get?" + params.Encode()
	}
	if q.Source == "kw" {
		if q.Kind != "songs" || strings.TrimSpace(q.Query) == "" || q.Page < 1 {
			return ""
		}
		params := url.Values{"all": {strings.TrimSpace(q.Query)}, "pn": {strconv.Itoa(q.Page - 1)}, "rn": {strconv.Itoa(catalogPageSize)}}
		return "https://search.kuwo.cn/r.s?" + params.Encode() + "&ft=music&client=kt&newver=1&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1&show_copyright_off=1&vipver=1&cluster=0&strategy=2012"
	}
	if q.Source != "" && q.Source != "kg" {
		return ""
	}
	if q.Kind == "detail" {
		n, err := strconv.ParseUint(q.ID, 10, 64)
		if err != nil || n == 0 {
			return ""
		}
		return "https://www.kugou.com/yy/special/single/" + strconv.FormatUint(n, 10) + ".html"
	}
	keyword := strings.TrimSpace(q.Query)
	if keyword == "" || q.Page < 1 {
		return ""
	}
	params := url.Values{"keyword": {keyword}, "page": {strconv.Itoa(q.Page)}, "pagesize": {strconv.Itoa(catalogPageSize)}}
	switch q.Kind {
	case "songs":
		return "https://songsearch.kugou.com/song_search_v2?" + params.Encode()
	case "lists":
		return "https://msearchretry.kugou.com/api/v3/search/special?" + params.Encode() + "&showtype=10&filter=0&version=7910&sver=2"
	}
	return ""
}

type onlineQuality struct {
	Type string `json:"type"`
	Hash string `json:"hash,omitempty"`
}
type onlineSong struct {
	Source   string          `json:"source"`
	AudioID  string          `json:"audioId,omitempty"`
	ID       string          `json:"id,omitempty"`
	MusicRID string          `json:"musicRid,omitempty"`
	AlbumID  string          `json:"albumId,omitempty"`
	Name     string          `json:"name"`
	Singer   string          `json:"singer"`
	Album    string          `json:"albumName"`
	Duration int             `json:"duration"`
	Types    []onlineQuality `json:"types,omitempty"`
}
type onlineList struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}
type catalogPage struct {
	Songs []onlineSong `json:"songs"`
	Lists []onlineList `json:"lists"`
	More  bool         `json:"more"`
}

func (p *catalogPage) song(id json.Number, title, artist, album string, seconds int, hashes ...string) {
	if id == "" || id == "0" || title == "" {
		return
	}
	types := []onlineQuality{}
	for i, hash := range hashes {
		if hash != "" {
			types = append(types, onlineQuality{[]string{"128k", "320k", "flac", "flac24bit"}[i], hash})
		}
	}
	p.Songs = append(p.Songs, onlineSong{Source: "kg", AudioID: id.String(), Name: html.UnescapeString(title), Singer: html.UnescapeString(artist), Album: html.UnescapeString(album), Duration: seconds, Types: types})
}

var errCatalog = errors.New("unexpected catalog response")

func (q catalogQuery) parse(body []byte) (catalogPage, error) {
	p := catalogPage{Songs: []onlineSong{}, Lists: []onlineList{}}
	if q.Source == "wy" {
		err := q.parseNetease(body, &p)
		return p, err
	}
	if q.Source == "kw" {
		err := q.parseKuwo(body, &p)
		return p, err
	}
	if q.Kind == "detail" {
		// The public page embeds the displayed tracks in a JSON array. Parse only
		// the array, never evaluate remote HTML or script.
		_, raw, ok := bytes.Cut(body, []byte("var data="))
		var rows []struct {
			ID         json.Number `json:"audio_id"`
			Name       string      `json:"audio_name"`
			Artist     string      `json:"author_name"`
			Album      string      `json:"album_name"`
			TimeLength int
			Hash       string `json:"hash_128"`
			Base       string `json:"hash,omitempty"`
			High       string `json:"hash_320"`
			Lossless   string `json:"hash_flac"`
			HiRes      string `json:"hash_high"`
		}
		if !ok || json.NewDecoder(bytes.NewReader(raw)).Decode(&rows) != nil || rows == nil {
			return p, errCatalog
		}
		for _, s := range rows {
			if s.Hash == "" {
				s.Hash = s.Base
			}
			p.song(s.ID, s.Name, s.Artist, s.Album, s.TimeLength/1000, s.Hash, s.High, s.Lossless, s.HiRes)
		}
		if len(rows) > 0 && len(p.Songs) == 0 {
			return p, errCatalog
		}
		return p, nil
	}
	var result struct {
		Status int
		Data   struct {
			Total int
			Lists []struct {
				AudioID                                       json.Number
				SongName, OriSongName, SingerName, AlbumName  string
				Duration                                      int
				FileHash, HQFileHash, SQFileHash, ResFileHash string
			}
			Info []struct {
				SpecialID   json.Number
				SpecialName string
				SongCount   int
			}
		}
	}
	if json.Unmarshal(body, &result) != nil || result.Status != 1 {
		return p, errCatalog
	}
	d := result.Data
	if q.Kind == "songs" {
		if d.Lists == nil {
			return p, errCatalog
		}
		for _, s := range d.Lists {
			if s.SongName == "" {
				s.SongName = s.OriSongName
			}
			p.song(s.AudioID, s.SongName, s.SingerName, s.AlbumName, s.Duration, s.FileHash, s.HQFileHash, s.SQFileHash, s.ResFileHash)
		}
		if len(d.Lists) > 0 && len(p.Songs) == 0 {
			return p, errCatalog
		}
	} else {
		if d.Info == nil {
			return p, errCatalog
		}
		for _, s := range d.Info {
			if s.SpecialID != "" && s.SpecialName != "" {
				p.Lists = append(p.Lists, onlineList{s.SpecialID.String(), html.UnescapeString(s.SpecialName), s.SongCount})
			}
		}
		if len(d.Info) > 0 && len(p.Lists) == 0 {
			return p, errCatalog
		}
	}
	p.More = (len(p.Lists)+len(p.Songs) > 0) && q.Page <= (d.Total-1)/catalogPageSize
	return p, nil
}

func onlineCatalog(w http.ResponseWriter, r *http.Request) {
	var q catalogQuery
	if !data(r, &q) || q.endpoint() == "" {
		fail(w, 400, "请检查搜索词或歌单编号")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, q.endpoint(), nil)
	if err != nil {
		fail(w, 400, "查询参数无效")
		return
	}
	platform := "酷狗"
	if q.Source == "kw" {
		platform = "酷我"
	} else if q.Source == "wy" {
		platform = "网易云"
	}
	req.Header.Set("User-Agent", "YitaiMusic/1.1")
	res, err := catalogClient.Do(req)
	if err != nil {
		fail(w, 502, platform+"目录暂时无法连接，请稍后重试")
		return
	}
	defer res.Body.Close()
	if res.StatusCode == 403 {
		fail(w, 502, platform+"拒绝了本次目录查询，请稍后再试")
		return
	}
	if res.StatusCode == 429 {
		fail(w, 429, platform+"查询频率过高，请稍后重试")
		return
	}
	if res.StatusCode != 200 {
		fail(w, 502, platform+"目录暂不可用")
		return
	}
	const limit = 8 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(body) > limit {
		fail(w, 502, "目录读取失败")
		return
	}
	page, err := q.parse(body)
	if err != nil {
		fail(w, 502, "无法读取"+platform+"目录，返回格式可能已变更")
		return
	}
	reply(w, 200, page)
}

func (q catalogQuery) parseKuwo(body []byte, p *catalogPage) error {
	var result struct {
		Total   json.Number
		Abslist []struct {
			MusicRID, SongName, Name, Artist, Album, AlbumID, Duration, MInfo string
			Quality                                                           string `json:"N_MINFO"`
		}
	}
	if json.Unmarshal(body, &result) != nil || result.Abslist == nil {
		return errCatalog
	}
	total, err := strconv.Atoi(result.Total.String())
	if err != nil || total < 0 {
		return errCatalog
	}
	for _, s := range result.Abslist {
		rid, ok := strings.CutPrefix(s.MusicRID, "MUSIC_")
		n, err := strconv.ParseUint(rid, 10, 64)
		if !ok || err != nil || n == 0 {
			continue
		}
		if s.SongName == "" {
			s.SongName = s.Name
		}
		if s.SongName == "" {
			continue
		}
		seconds, _ := strconv.Atoi(s.Duration)
		if s.Quality == "" {
			s.Quality = s.MInfo
		}
		types := []onlineQuality{}
		for _, q := range []struct{ bitrate, quality string }{{"128", "128k"}, {"320", "320k"}, {"2000", "flac"}, {"4000", "flac24bit"}} {
			if strings.Contains(s.Quality, ",bitrate:"+q.bitrate+",") {
				types = append(types, onlineQuality{Type: q.quality})
			}
		}
		p.Songs = append(p.Songs, onlineSong{Source: "kw", MusicRID: s.MusicRID, Name: html.UnescapeString(s.SongName), Singer: html.UnescapeString(s.Artist), Album: html.UnescapeString(s.Album), AlbumID: s.AlbumID, Duration: seconds, Types: types})
	}
	if len(result.Abslist) > 0 && len(p.Songs) == 0 {
		return errCatalog
	}
	p.More = len(p.Songs) > 0 && q.Page <= (total-1)/catalogPageSize
	return nil
}

// The public search service provides track metadata, not guaranteed bitrates.
// Leave Types empty so the browser consults the imported script's capabilities.
func (q catalogQuery) parseNetease(body []byte, page *catalogPage) error {
	var reply struct {
		Code   int
		Result *struct {
			SongCount *int
			Songs     []struct {
				ID       int64
				Name     string
				Duration int
				Album    struct {
					Name string
					ID   json.Number
				}
				Artists []struct{ Name string }
			}
		}
	}
	if json.Unmarshal(body, &reply) != nil || reply.Code != 200 || reply.Result == nil || reply.Result.SongCount == nil {
		return errCatalog
	}
	result := reply.Result
	for _, s := range result.Songs {
		if s.ID <= 0 || s.Name == "" || s.Duration <= 0 {
			continue
		}
		var singers []string
		for _, artist := range s.Artists {
			if artist.Name != "" {
				singers = append(singers, artist.Name)
			}
		}
		page.Songs = append(page.Songs, onlineSong{Source: "wy", ID: strconv.FormatInt(s.ID, 10), Name: s.Name, Singer: strings.Join(singers, "、"), Album: s.Album.Name, AlbumID: s.Album.ID.String(), Duration: (s.Duration + 500) / 1000})
	}
	if len(result.Songs) > 0 && len(page.Songs) == 0 {
		return errCatalog
	}
	page.More = len(page.Songs) > 0 && q.Page*catalogPageSize < *result.SongCount
	return nil
}
