package main

import (
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestTrialAdmin(t *testing.T) {
	key := []byte("12345678901234567890")
	if codeAt(key, 1) != "287082" {
		t.Fatal("RFC 6238 test vector failed")
	}
	sum := sha256.Sum256([]byte("test-secret"))
	temporary = &trialAccount{Digest: hex.EncodeToString(sum[:]), Seed: base32.StdEncoding.EncodeToString(key)}
	defer func() { temporary = nil }()
	a := mockPortal(t)
	g := addresses{primary: "localhost"}.management(a.network, a, false)
	code := codeAt(key, time.Now().Unix()/30)
	cookie := ""
	check := func(path, body string, want int) {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:2345"
		req.Host = "localhost"
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Origin", "https://localhost")
		req.Header.Set("Cookie", cookie)
		w := httptest.NewRecorder()
		g.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s gave %d", path, w.Code)
		}
		if path == "/portal/session" && want == 200 && (strings.Contains(w.Body.String(), "vpro-kvm") || !strings.Contains(w.Body.String(), "test-admin")) {
			t.Fatal("wrong catalog")
		}
		if cs := w.Result().Cookies(); len(cs) > 0 && cs[0].MaxAge > 0 {
			cookie = cs[0].String()
		}
	}
	body := "username=test-admin&password=test-secret&token="
	check("/portal/session", "", 401)
	check("/portal/login", body, 401)
	check("/portal/login", body+code, 204)
	check("/portal/session", "", 200)
	check(entry, "", 404)
	check("/portal/logout", "x=1", 204)
	check("/portal/session", "", 401)
	check("/portal/login", body+code, 401)
}
