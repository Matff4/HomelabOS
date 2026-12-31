package main

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func gateway(host string, network netip.Prefix, backend http.Handler) http.Handler {
	return addresses{primary: host}.secure(network, backend)
}

func TestManagementAddresses(t *testing.T) {
	const ip, alias = "192.0.2.1", "panel.example.test"
	hosts := addresses{primary: ip, alias: alias}
	network := netip.MustParsePrefix("192.0.2.0/24")
	plain := hosts.redirect(network)
	secure := hosts.secure(network, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") != "" && r.Host != alias {
			t.Error("WebSocket host changed")
		}
		w.WriteHeader(204)
	}))
	for _, tc := range []struct {
		handler              http.Handler
		host, method, origin string
		want                 int
		location             string
	}{
		{plain, ip, "GET", "", 308, "https://" + ip + entry + "?test=1"},
		{plain, "Panel.Example.Test:80", "HEAD", "", 308, "https://" + alias + entry + "?test=1"},
		{plain, alias, "POST", "", 405, ""},
		{plain, "other.example.test", "GET", "", 403, ""},
		{plain, alias + ":8000", "GET", "", 403, ""},
		{secure, alias + ":443", "GET", "", 200, ""},
		{secure, alias, "POST", "https://" + alias, 204, ""},
		{secure, alias, "POST", "https://" + ip, 403, ""},
		{secure, ip, "POST", "https://" + alias, 403, ""},
		{secure, alias, "GET", "https://" + alias, 204, ""},
		{secure, alias, "GET", "https://" + ip, 403, ""},
	} {
		r := httptest.NewRequest(tc.method, entry+"?test=1", nil)
		r.RemoteAddr = "192.0.2.10:4956"
		r.Host = tc.host
		r.Header.Set("X-Forwarded-Host", alias)
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
			if tc.method == "GET" {
				r.Header.Set("Upgrade", "websocket")
			}
		}
		w := httptest.NewRecorder()
		tc.handler.ServeHTTP(w, r)
		if w.Code != tc.want || w.Header().Get("Location") != tc.location {
			t.Errorf("%+v => %d %q", tc, w.Code, w.Header().Get("Location"))
		}
	}
	for _, name := range []string{"", "*.example.test", "a..b", "other:8080", "host/redirect", "a\nb"} {
		if validName(name) {
			t.Errorf("accepted %q", name)
		}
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
		{"/plugins/vPro-KVM", host, "GET", "", "192.0.2.1:42", false, 303},
		{"/", host, "GET", "", "192.0.2.1:42", false, 404},
		{"/", host, "GET", "", "203.0.113.1:42", false, 403},
		{"/", "untrusted.test", "GET", "", "192.0.2.1:42", false, 403},
		{"/", host, "POST", "", "192.0.2.1:42", false, 403},
		{"/", host, "POST", "null", "192.0.2.1:42", false, 403},
		{"/", host, "POST", "https://untrusted.test", "192.0.2.1:42", false, 403},
		{"/", host, "POST", origin, "192.0.2.1:42", false, 404},
		{"/control.ashx", host, "GET", "https://untrusted.test", "192.0.2.1:42", true, 403},
		{"/control.ashx", host, "GET", "", "192.0.2.1:42", true, 403},
		{"/control.ashx", host, "GET", origin, "192.0.2.1:42", true, 404},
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
