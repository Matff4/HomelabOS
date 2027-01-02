package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"
)

//go:embed portal.html
var home []byte

//go:embed portal.js
var portalScript []byte

//go:embed bridge.js
var bridge []byte

const coreOrigin = "http://127.0.0.1:8000"

var webPath = regexp.MustCompile(`^/plugins/([a-z][a-z0-9-]*)/(view|api/[a-z][a-z0-9-]*)?$`)
var pageFile = regexp.MustCompile(`^src/[a-zA-Z0-9_-]+\.html$`)
var appID = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

type webApp struct {
	ID          string              `json:"id"`
	Name        string              `json:"name"`
	Icon        string              `json:"icon"`
	Description string              `json:"description"`
	Page        string              `json:"page,omitempty"`
	Routes      map[string][]string `json:"routes,omitempty"`
}

func (hosts addresses) management(network netip.Prefix, a *consoleAPI, kvm bool) http.Handler {
	inner := hosts.secure(network, a)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !kvm && (r.URL.Path == strings.TrimSuffix(entry, "/") || strings.HasPrefix(r.URL.Path, entry)) {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == "/portal/appearance" {
			r.URL.Path = entry + "appearance"
		}
		inner.ServeHTTP(w, r)
	})
}

func (a *consoleAPI) principal(r *http.Request) *session {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return nil
	}
	v, ok := a.sessions.Load(c.Value)
	if !ok {
		return nil
	}
	s := v.(*session)
	if s.ctx.Err() != nil {
		return nil
	}
	return s
}

// Never pass through caller-supplied headers, origins, paths, redirects or cookies.
func coreRequest(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, coreOrigin+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-HomelabOS", "console")
	req.Header.Set("Origin", coreOrigin)
	req.Header.Set("Content-Type", "application/json")
	return clients.Do(req)
}

func catalog(ctx context.Context, admin bool) ([]webApp, error) {
	res, err := coreRequest(ctx, "GET", "/api/portal", nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, http.ErrNotSupported
	}
	var apps []webApp
	if err = json.NewDecoder(io.LimitReader(res.Body, 256<<10)).Decode(&apps); err != nil {
		return nil, err
	}
	allowed := []webApp{}
	for _, app := range apps {
		if temporary != nil && app.ID == "vpro-kvm" {
			continue
		}
		if app.ID == "vpro-kvm" || (admin && appID.MatchString(app.ID) && pageFile.MatchString(app.Page)) {
			if app.ID == "qdevice" && admin {
				if app.Routes == nil {
					app.Routes = make(map[string][]string)
				}
				app.Routes["setup-access"] = []string{"POST"}
			}
			allowed = append(allowed, app)
		}
	}
	return allowed, nil
}

func (a *consoleAPI) portal(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	if path == "/plugins/vpro-amt/screen" && r.Method == "GET" && r.Header.Get("Upgrade") != "" {
		a.stream(w, r)
		return
	}
	if r.URL.RawQuery != "" || r.Header.Get("Upgrade") != "" {
		http.NotFound(w, r)
		return
	}
	matched := webPath.FindStringSubmatch(path)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src 'self'; connect-src 'self' wss://"+r.Host+"; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	if r.Method == "GET" {
		if path == "/" || (matched != nil && matched[2] == "") {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write(home)
			return
		}
		if path == "/portal.js" {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Write(portalScript)
			return
		}
	}
	switch path {
	case "/portal/login", "/portal/logout", "/portal/authenticator", "/portal/verify":
		if r.Method != "POST" {
			http.NotFound(w, r)
			return
		}
		if temporary != nil {
			a.localSession(w, r)
			return
		}
		r.URL.Path = entry + strings.TrimPrefix(path, "/portal/")
		a.ServeHTTP(w, r)
		return
	}
	if (path != "/portal/session" || r.Method != "GET") && matched == nil {
		http.NotFound(w, r)
		return
	}
	s := a.principal(r)
	if s == nil {
		w.WriteHeader(401)
		return
	}
	s.mu.Lock()
	enrolled, admin, username := s.enrolled, s.admin, s.username
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if !enrolled {
		if path == "/portal/session" {
			json.NewEncoder(w).Encode(object{"enroll": true})
		} else {
			w.WriteHeader(403)
		}
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	defer context.AfterFunc(s.ctx, cancel)()
	if s.ctx.Err() != nil {
		w.WriteHeader(401)
		return
	}
	apps, err := catalog(ctx, admin)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if path == "/portal/session" {
		json.NewEncoder(w).Encode(object{"account": username, "apps": apps})
		return
	}
	for _, app := range apps {
		if app.ID != matched[1] || app.ID == "vpro-kvm" {
			continue
		}
		if app.ID == "qdevice" && admin && matched[2] == "api/setup-access" {
			setupAccess(ctx, w, r)
			return
		}
		if app.ID == "vpro-amt" && admin && strings.HasPrefix(matched[2], "api/iso-") {
			a.directISO(w, r, s, strings.TrimPrefix(matched[2], "api/"))
			return
		}
		serveWebApp(ctx, w, r, app, matched[2])
		return
	}
	http.NotFound(w, r)
}

func serveWebApp(ctx context.Context, w http.ResponseWriter, r *http.Request, app webApp, route string) {
	view := route == "view" && r.Method == "GET"
	path := "/apps/" + app.ID + "/" + app.Page
	var data []byte
	if !view {
		key, ok := strings.CutPrefix(route, "api/")
		if !ok || !slices.Contains(app.Routes[key], r.Method) {
			http.NotFound(w, r)
			return
		}
		path = "/api/plugins/" + app.ID + "/" + key
		if r.Method == "PUT" || r.Method == "POST" {
			var err error
			data, err = io.ReadAll(http.MaxBytesReader(w, r.Body, 8192))
			if err != nil {
				w.WriteHeader(413)
				return
			}
			if !json.Valid(data) {
				w.WriteHeader(400)
				return
			}
		}
	}
	res, err := coreRequest(ctx, r.Method, path, data)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20+1))
	if err != nil || len(raw) > 1<<20 || ctx.Err() != nil {
		w.WriteHeader(502)
		return
	}
	if view {
		if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/html") {
			w.WriteHeader(502)
			return
		}
		// The bytecode in an installed plugin is trusted on the Pi. Browser pages
		// are isolated from the login, session cookies, KVM and other apps.
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><script>")
		w.Write(bridge)
		io.WriteString(w, "</script>")
		w.Write(raw)
		return
	}
	if res.StatusCode == 204 {
		w.WriteHeader(204)
		return
	}
	if (res.StatusCode != 200 && res.StatusCode != 400 && res.StatusCode != 409) ||
		!strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") || !json.Valid(raw) {
		w.WriteHeader(502)
		return
	}
	w.WriteHeader(res.StatusCode)
	w.Write(raw)
}
