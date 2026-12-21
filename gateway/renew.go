package main

import (
	"io"
	"net/http"
	"path/filepath"
	"time"
)

// Navidrome 0.65 issues 48-hour tokens. Keep the library available even
// when the browser is closed. The player's absolute expiry never moves.
func (a app) renewLoop() {
	for {
		a.renewSessions()
		time.Sleep(12 * time.Hour)
	}
}

func (a app) renewSessions() {
	files, _ := filepath.Glob(filepath.Join(a.sessions, "*.json"))
	for _, file := range files {
		s, ok := a.read(file)
		if !ok || s.Token == "" || a.applyPermissions(&s, false) != 200 {
			continue
		}
		req, err := http.NewRequest("GET", upstream+"/api/keepalive/", nil)
		if err != nil {
			continue
		}
		req.Header.Set("X-ND-Authorization", "Bearer "+s.Token)
		res, err := client.Do(req)
		if err != nil {
			continue
		}
		io.Copy(io.Discard, res.Body)
		res.Body.Close()
		token := res.Header.Get("X-ND-Authorization")
		if res.StatusCode != 200 || token == "" || token == s.Token {
			continue
		}
		// Logout, password changes and preference writes can race the network.
		sessionFiles.Lock()
		current, ok := readSession(file)
		if ok && current.ID == s.ID && current.Token == s.Token && current.Revision == s.Revision {
			current.Token = token
			replaceSession(file, current)
		}
		sessionFiles.Unlock()
	}
}
