// The only upstream is the loopback MeshCentral service. The dashboard can
// withdraw availability but cannot supply proxy destinations, HTML or secrets.
package main

import (
	"crypto/tls"
	_ "embed"
	"encoding/hex"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

//go:embed index.html
var landing []byte

//go:embed console.js
var script []byte

var nodeID = regexp.MustCompile(`^node//[a-zA-Z0-9_@$-]+$`)

const entry = "/plugins/vPro-KVM/"
const activation = "http://127.0.0.1:8000/api/plugins/vpro-kvm/generation"

var local = &http.Client{
	Timeout: 2 * time.Second, Transport: &http.Transport{},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func generation() string {
	res, err := local.Get(activation)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return ""
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 33))
	if err != nil || len(data) != 32 {
		return ""
	}
	if _, err := hex.DecodeString(string(data)); err != nil {
		return ""
	}
	return string(data)
}

func gateway(host string, network netip.Prefix, backend http.Handler) http.Handler {
	origin := "https://" + host
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip, _, _ := net.SplitHostPort(r.RemoteAddr)
		client, err := netip.ParseAddr(ip)
		o := r.Header.Values("Origin")
		needsOrigin := r.Method != "GET" && r.Method != "HEAD" || r.Header.Get("Upgrade") != ""
		if err != nil || !network.Contains(client) || r.Host != host ||
			r.URL.IsAbs() || r.Method == "CONNECT" ||
			(needsOrigin || len(o) > 0) && (len(o) != 1 || o[0] != origin) {
			http.Error(w, "Forbidden", 403)
			return
		}
		if r.URL.Path == strings.TrimSuffix(entry, "/") {
			http.Redirect(w, r, entry, 308)
			return
		}
		// The upstream AMT browser client opens webrelay relative to the page.
		// Keep its cookie-based authentication and only admit TLS KVM here.
		if r.URL.Path == entry+"webrelay.ashx" {
			q, err := url.ParseQuery(r.URL.RawQuery)
			if err != nil || r.Method != "GET" || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
				len(q) != 5 || q.Get("p") != "2" || q.Get("port") != "16995" ||
				q.Get("tls") != "1" || q.Get("serverauth") != "1" || !nodeID.MatchString(q.Get("host")) || len(q["host"]) != 1 || len(q["tls"]) != 1 || len(q["p"]) != 1 || len(q["port"]) != 1 || len(q["serverauth"]) != 1 {
				http.Error(w, "Invalid console request", 400)
				return
			}
			r.URL.Path, r.URL.RawPath = "/webrelay.ashx", ""
			r.URL.RawQuery = url.Values{"p": {"2"}, "port": {"16995"}, "tls": {"1"}, "serverauth": {"1"}, "host": {q.Get("host")}}.Encode()
		}
		if r.URL.Path == entry+"console.js" {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Cache-Control", "no-store")
			w.Write(script)
			return
		}
		if r.URL.Path == entry {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src wss://"+host+"; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.Write(landing)
			return
		}
		backend.ServeHTTP(w, r)
	})
}

func meshProxy() *httputil.ReverseProxy {
	target, _ := url.Parse("http://127.0.0.1:4430")
	return &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(target)
			p.Out.Host = p.In.Host
			p.Out.Header.Del("X-Real-IP")
			p.Out.Header.Del("X-Forwarded-Port")
			p.SetXForwarded()
		},
		// MeshCentral sends no-referrer, which makes browsers serialize the
		// Origin of a form POST as "null". Keep cross-site referrers private
		// and require the real origin on every POST and WebSocket upgrade.
		ModifyResponse: func(res *http.Response) error {
			if strings.HasPrefix(res.Header.Get("Content-Type"), "text/html") {
				res.Header.Set("Referrer-Policy", "same-origin")
			}
			return nil
		},
		Transport: &http.Transport{ResponseHeaderTimeout: 30 * time.Second},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "Console service unavailable", 503)
		},
	}
}

func main() {
	addr := netip.MustParseAddr(os.Getenv("KVM_BIND"))
	network := netip.MustParsePrefix(os.Getenv("KVM_NETWORK"))
	host := os.Getenv("KVM_HOST")
	if !addr.Is4() || !addr.IsPrivate() || !network.Contains(addr) || network.Bits() < 16 || host == "" {
		log.Fatal("Set private management address, host and management subnet")
	}
	// Fail closed on uninstall, core failure or a new plugin generation.
	// Process exit also closes hijacked WebSockets that HTTP shutdown skips.
	id := generation()
	for id == "" {
		time.Sleep(3 * time.Second)
		id = generation()
	}
	go func() {
		for range time.Tick(2 * time.Second) {
			if generation() != id {
				log.Fatal("KVM plugin lease ended")
			}
		}
	}()
	server := &http.Server{
		Addr:              net.JoinHostPort(addr.String(), "443"),
		Handler:           gateway(host, network, meshProxy()),
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
		ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 75 * time.Second,
	}
	log.Fatal(server.ListenAndServeTLS("/etc/hos-kvm/console.crt", "/etc/hos-kvm/console.key"))
}
