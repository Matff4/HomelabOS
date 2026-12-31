// Each configured management address is a separate browser origin.
package main

import (
	"crypto/tls"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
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

type addresses struct{ primary, alias string }

func validName(s string) bool {
	if len(s) > 253 {
		return false
	}
	for _, label := range strings.Split(s, ".") {
		if !dnsLabel.MatchString(label) {
			return false
		}
	}
	return true
}

var dnsLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// Only the socket peer and the actual Host count. Forwarded headers are
// untrusted, including on requests that arrive through a reverse proxy.
func (a addresses) match(r *http.Request, network netip.Prefix, port string) string {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil || !network.Contains(peer.Addr()) || r.URL.IsAbs() || r.Method == "CONNECT" {
		return ""
	}
	name := strings.TrimSuffix(strings.ToLower(r.Host), ":"+port)
	if name == a.primary || name == a.alias {
		return name
	}
	return ""
}

func (a addresses) redirect(network netip.Prefix) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := a.match(r, network, "80")
		if host == "" || !strings.HasPrefix(r.URL.Path, "/") || r.Header.Get("Upgrade") != "" {
			http.Error(w, "Forbidden", 403)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "Use HTTPS", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Location", "https://"+host+r.URL.RequestURI())
		w.WriteHeader(http.StatusPermanentRedirect)
	})
}

func (a addresses) secure(network netip.Prefix, backend http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := a.match(r, network, "443")
		o := r.Header.Values("Origin")
		needsOrigin := r.Method != "GET" && r.Method != "HEAD" || r.Header.Get("Upgrade") != ""
		if host == "" || (needsOrigin || len(o) > 0) && (len(o) != 1 || o[0] != "https://"+host) {
			http.Error(w, "Forbidden", 403)
			return
		}
		// After validating the browser's origin, use the private identity
		// service's configured Host for sign-in and host enrollment. Keep
		// WebSocket handshakes and the page CSP on the browser's own host.
		r.Host = host
		if r.Method == "POST" && (r.URL.Path == "/portal/login" || r.URL.Path == entry+"login" || r.URL.Path == entry+"add") {
			r.Host = a.primary
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "same-origin")
		if r.URL.RawPath != "" || strings.Contains(r.URL.Path, "..") || strings.Contains(r.URL.Path, "//") {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == strings.TrimSuffix(entry, "/") && r.Method == "GET" {
			http.Redirect(w, r, entry, 303)
			return
		}
		if !strings.HasPrefix(r.URL.Path, entry) {
			if api, ok := backend.(*consoleAPI); ok {
				api.portal(w, r)
				return
			}
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == entry && r.Method == "GET" {
			if api, ok := backend.(*consoleAPI); ok && api.principal(r) == nil {
				http.Redirect(w, r, "/", http.StatusSeeOther)
				return
			}
		}
		if r.Method != "GET" || r.Header.Get("Upgrade") != "" {
			backend.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == entry+"appearance" {
			res, err := local.Get("http://127.0.0.1:8000/api/config")
			if err != nil {
				w.WriteHeader(503)
				return
			}
			defer res.Body.Close()
			var theme struct {
				Theme  string `json:"theme"`
				Accent string `json:"accentColor"`
			}
			palette := map[string]string{"blue": "#89b4fa", "green": "#a6e3a1", "purple": "#cba6f7", "red": "#f38ba8", "orange": "#fab387", "yellow": "#f9e2af"}
			if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&theme) != nil || palette[theme.Accent] == "" {
				w.WriteHeader(503)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(object{"light": theme.Theme == "light", "accent": palette[theme.Accent]})
			return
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
			w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'self' wss://"+host+"; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
			w.Header().Set("Referrer-Policy", "same-origin")
			w.Write(landing)
			return
		}
		switch strings.TrimPrefix(r.URL.Path, entry) {
		case "common-0.0.1.js", "amt-0.2.0.js", "zlib.js", "zlib-inflate.js", "zlib-adler32.js", "zlib-crc32.js", "amt-desktop-0.0.2.js", "amt-redir-ws-0.1.0.js", "xterm.js", "xterm-addon-fit.js", "xterm.css":
			name := strings.TrimPrefix(r.URL.Path, entry)
			folder, kind := "scripts/", "javascript"
			if name == "xterm.css" {
				folder, kind = "styles/", "css"
			}
			response, err := clients.Get("http://127.0.0.1:4430/" + folder + name)
			if err != nil {
				w.WriteHeader(503)
				return
			}
			defer response.Body.Close()
			if response.StatusCode != 200 || !strings.Contains(response.Header.Get("Content-Type"), kind) {
				w.WriteHeader(503)
				return
			}
			w.Header().Set("Content-Type", "text/"+kind+"; charset=utf-8")
			io.Copy(w, response.Body)
		default:
			http.NotFound(w, r)
		}
	})
}

func main() {
	addr := netip.MustParseAddr(os.Getenv("KVM_BIND"))
	network := netip.MustParsePrefix(os.Getenv("KVM_NETWORK"))
	hosts := addresses{primary: os.Getenv("KVM_HOST"), alias: os.Getenv("KVM_ALIAS")}
	if !addr.Is4() || !addr.IsPrivate() || !network.Contains(addr) || network.Bits() < 16 ||
		!validName(hosts.primary) || (hosts.alias != "" && !validName(hosts.alias)) {
		log.Fatal("Set private management address, host and management subnet")
	}
	// The portal remains available without the optional KVM plugin. Restart
	// on generation changes to close hijacked WebSockets and active relays.
	id := ""
	if os.Getenv("HOS_LOCAL_ADMIN") == "1" {
		if err := loadTemporaryAdmin("/etc/hos-kvm/temporary.json"); err != nil {
			log.Fatal("Cannot load temporary administrator")
		}
	} else {
		id = generation()
		go func() {
			for range time.Tick(2 * time.Second) {
				if generation() != id {
					log.Fatal("KVM plugin lease ended")
				}
			}
		}()
	}
	api := &consoleAPI{library: "/var/lib/hos-kvm", address: "127.0.0.1:4430", network: network}
	if os.Getenv("KVM_HTTP_REDIRECT") == "1" {
		plain := &http.Server{
			Addr: net.JoinHostPort(addr.String(), "80"), Handler: hosts.redirect(network),
			ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second, IdleTimeout: 15 * time.Second,
		}
		go func() { log.Printf("HTTP redirect unavailable: %v", plain.ListenAndServe()) }()
	}
	server := &http.Server{
		Addr:        net.JoinHostPort(addr.String(), "443"),
		Handler:     hosts.management(network, api, id != ""),
		TLSConfig:   &tls.Config{MinVersion: tls.VersionTLS12},
		ReadTimeout: 20 * time.Second, ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 75 * time.Second,
	}
	log.Fatal(server.ListenAndServeTLS("/etc/hos-kvm/console.crt", "/etc/hos-kvm/console.key"))
}
