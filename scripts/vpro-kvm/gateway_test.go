package main

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestLoginFormOriginPolicy(t *testing.T) {
	res := &http.Response{Header: make(http.Header)}
	res.Header.Set("Content-Type", "text/html; charset=utf-8")
	res.Header.Set("Referrer-Policy", "no-referrer")
	if err := meshProxy().ModifyResponse(res); err != nil || res.Header.Get("Referrer-Policy") != "same-origin" {
		t.Fatal("login form must preserve same-origin POSTs")
	}
}

func TestBoundary(t *testing.T) {
	const host = "panel.example.test"
	const origin = "https://" + host
	server := gateway(host, netip.MustParsePrefix("192.0.2.0/24"), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	for _, c := range []struct {
		path, host, method, origin, ip string
		ws                             bool
		want                           int
	}{
		{entry, host, "GET", "", "192.0.2.1:42", false, 200},
		{"/plugins/vPro-KVM", host, "GET", "", "192.0.2.1:42", false, 308},
		{"/", host, "GET", "", "192.0.2.1:42", false, 204},
		{"/", host, "GET", "", "203.0.113.1:42", false, 403},
		{"/", "untrusted.test", "GET", "", "192.0.2.1:42", false, 403},
		{"/", host, "POST", "", "192.0.2.1:42", false, 403},
		{"/", host, "POST", "null", "192.0.2.1:42", false, 403},
		{"/", host, "POST", "https://untrusted.test", "192.0.2.1:42", false, 403},
		{"/", host, "POST", origin, "192.0.2.1:42", false, 204},
		{"/control.ashx", host, "GET", "https://untrusted.test", "192.0.2.1:42", true, 403},
		{"/control.ashx", host, "GET", "", "192.0.2.1:42", true, 403},
		{"/control.ashx", host, "GET", origin, "192.0.2.1:42", true, 204},
	} {
		r := httptest.NewRequest(c.method, c.path, nil)
		r.Host = c.host
		r.RemoteAddr = c.ip
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if c.ws {
			r.Header.Set("Upgrade", "websocket")
			r.Header.Set("Connection", "Upgrade")
		}
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%+v got %d", c, w.Code)
		}
	}
}

func TestConsoleRelay(t *testing.T) {
	const host = "panel.example.test"
	server := gateway(host, netip.MustParsePrefix("192.0.2.0/24"), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/webrelay.ashx" || r.URL.Query().Get("host") != "node//a@$" || r.Header.Get("Cookie") != "sid=test" {
			t.Errorf("wrong upstream request %v", r.URL)
		}
		w.WriteHeader(204)
	}))
	const args = "?p=2&host=node//a@$&port=16995&tls=1&serverauth=1"
	for query, want := range map[string]int{args: 204, args + "&tls=0": 400, args + "&auth=x": 400, args + "&tls1only=1": 400, "?p=2&host=other&port=16995&tls=1&serverauth=1": 400, "?p=2&host=node//a&port=16994&tls=0&serverauth=1": 400} {
		r := httptest.NewRequest("GET", entry+"webrelay.ashx"+query, nil)
		r.Host = host
		r.Header.Set("Cookie", "sid=test")
		r.Header.Set("Origin", "https://"+host)
		r.Header.Set("Upgrade", "websocket")
		r.Header.Set("Connection", "Upgrade")
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("%s returned %d", query, w.Code)
		}
	}
}
