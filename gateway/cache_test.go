package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAssetValidation(t *testing.T) {
	request := httptest.NewRequest("POST", "/", nil)
	for _, test := range []struct {
		body   string
		status int
	}{
		{"first", 200}, {"first", 204}, {"other", 200}, {strings.Repeat("a", (4<<20)+1), 200},
	} {
		w := httptest.NewRecorder()
		sendAsset(w, request, strings.NewReader(test.body))
		if w.Code != test.status || (test.status == 204 && w.Body.Len() != 0) || (test.status == 200 && w.Body.String() != test.body) {
			t.Fatal("unexpected asset response", w.Code, w.Body.Len())
		}
		if len(test.body) > 4<<20 && w.Header().Get(mediaVersion) != "" {
			t.Fatal("oversized response cached")
		}
		request.Header.Set(mediaVersion, w.Header().Get(mediaVersion))
	}
}
