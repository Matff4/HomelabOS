package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
)

type fakeCore struct{ pages string }

func (f fakeCore) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != "127.0.0.1:8000" {
		return http.DefaultTransport.RoundTrip(r)
	}
	w := httptest.NewRecorder()
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.URL.Path == "/api/config":
		w.WriteString(`{"accentColor":"green","theme":"light"}`)
	case r.Header.Get("Cookie") != "" || r.Header.Get("X-HomelabOS") != "console" || r.Header.Get("Origin") != coreOrigin:
		w.WriteHeader(403)
	case r.URL.Path == "/api/portal":
		w.WriteString(`[{"id":"pve","name":"Proxmox VE","page":"src/web.html","routes":{"connection":["GET","PUT","DELETE"]}},{"id":"qdevice","name":"QDevice","page":"src/web.html","routes":{"witness":["GET","PUT"]}},{"id":"vpro-kvm","name":"KVM"},{"id":"vpro-amt","name":"Direct","page":"src/web.html","routes":{"hosts":["GET"],"status":["POST"],"boot":["POST"],"inventory":["POST"]}}]`)
	case r.URL.Path == "/api/plugins/vpro-amt/hosts":
		w.WriteString(`[{"slot":"fixture","ip":"192.0.2.1"}]`)
	case strings.HasPrefix(r.URL.Path, "/api/plugins/vpro-amt/"):
		w.WriteString(`{"power":"On"}`)
	case r.URL.Path == "/apps/vpro-amt/src/web.html" || r.URL.Path == "/apps/pve/src/web.html" || r.URL.Path == "/apps/qdevice/src/web.html":
		raw, err := os.ReadFile(filepath.Join(f.pages, strings.TrimPrefix(r.URL.Path, "/apps/")))
		if err != nil {
			return nil, err
		}
		w.Header().Set("Content-Type", "text/html")
		w.Write(raw)
	case r.URL.Path == "/api/plugins/pve/connection":
		if r.Method == "PUT" {
			var cfg object
			if json.NewDecoder(r.Body).Decode(&cfg) != nil || cfg["secret"] != "example" {
				w.WriteHeader(400)
			}
			w.WriteString(`{"nodes":2,"guests":12}`)
		} else {
			w.WriteString(`{"configured":false}`)
		}
	case r.URL.Path == "/api/plugins/qdevice/witness":
		var watch object
		if r.Method == "PUT" {
			json.NewDecoder(r.Body).Decode(&watch)
		}
		json.NewEncoder(w).Encode(object{"watch": watch, "status": object{"clients": 1, "clusters": 1, "address": "192.0.2.3", "peers": []string{"192.0.2.1"}}})
	default:
		w.WriteHeader(404)
	}
	return w.Result(), nil
}

func mockPortal(t *testing.T) *consoleAPI {
	old, previous := clients.Transport, local.Transport
	clients.Transport = fakeCore{os.Getenv("PLUGIN_ROOT")}
	local.Transport = clients.Transport
	t.Cleanup(func() { clients.Transport = old; local.Transport = previous })
	return &consoleAPI{network: netip.MustParsePrefix("127.0.0.0/8")}
}

func TestPortalAccess(t *testing.T) {
	a := mockPortal(t)
	g := addresses{primary: "localhost"}.management(a.network, a, false)
	s := &session{ctx: context.Background()}
	a.sessions.Store("test", s)
	check := func(method, path string, cookie, origin bool, status int) {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader("{}"))
		r.Host = "localhost"
		r.RemoteAddr = "127.0.0.1:4201"
		if cookie {
			r.AddCookie(&http.Cookie{Name: cookieName, Value: "test"})
		}
		if origin {
			r.Header.Set("Origin", "https://localhost")
		}
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s => %d, want %d", method, path, w.Code, status)
		}
	}
	const url = "/plugins/pve/api/connection"
	check("GET", "/", false, false, 200)
	check("GET", entry, true, false, 404)
	const setup = "/plugins/qdevice/api/setup-access"
	check("POST", setup, false, true, 401)
	check("POST", setup, true, true, 403)
	check("GET", url, false, false, 401)
	check("GET", url, true, false, 403)
	const list = "/plugins/vpro-amt/api/iso-list"
	a.library = t.TempDir()
	check("GET", list, false, false, 401)
	check("GET", list, true, false, 403)
	s.enrolled = true
	check("GET", list, true, false, 404)
	check("GET", url, true, false, 404)
	check("POST", setup, true, true, 404)
	s.admin = true
	check("GET", setup, true, false, 405)
	check("POST", setup, true, false, 403)
	check("POST", setup, true, true, 400)
	check("POST", "/plugins/pve/api/setup-access", true, true, 404)
	check("GET", list, true, false, 200)
	check("GET", "/plugins/vpro-amt/api/iso-delete", true, false, 405)
	check("POST", "/plugins/vpro-amt/api/iso-save", true, false, 403)
	check("POST", "/plugins/vpro-amt/api/iso-attach", true, true, 403)
	check("GET", "/plugins/vpro-amt/ider/fixture", true, false, 404)
	check("GET", url, true, false, 200)
	check("PUT", url, true, false, 403)
	check("POST", url, true, true, 404)
	check("GET", url+"?x=1", true, false, 404)
	check("GET", "/plugins/pve/api/other", true, false, 404)
	check("GET", "/plugins/pve/api/%2E%2E/config", true, false, 404)
	s.ctx, s.cancel = context.WithCancel(s.ctx)
	s.cancel()
	check("GET", url, true, false, 401)
}

func TestPortalBrowser(t *testing.T) {
	previous := accessExchange
	t.Cleanup(func() { accessExchange = previous })
	accessExchange = func(ctx context.Context, data []byte) (object, error) {
		var input map[string]string
		if err := json.Unmarshal(data, &input); err != nil {
			return nil, err
		}
		node := object{"name": "fixture", "fingerprint": "SHA256:fixture", "ip": "192.0.2.1"}
		result := object{"hostFingerprint": "SHA256:pi", "nodes": []object{node}}
		switch input["action"] {
		case "preview":
			if input["key"] != "ssh-rsa AAAA" {
				return object{"detail": "Unapproved key"}, nil
			}
			result["preview"] = node
		case "grant":
			if input["confirm"] != "SHA256:fixture" || input["ip"] != "192.0.2.1" || input["key"] != "ssh-rsa AAAA" {
				t.Error("wrong confirmation")
			}
			result["active"] = object{"id": "grant1", "expires": 2000000000, "ip": "192.0.2.1"}
		case "revoke":
			if input["id"] != "grant1" {
				t.Error("wrong grant revoked")
			}
		}
		return result, nil
	}

	if os.Getenv("PLUGIN_ROOT") == "" {
		t.Skip("Set PLUGIN_ROOT to marketplace plugins and install Playwright")
	}
	a := mockPortal(t)
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	mesh := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "192.0.2.1" || r.Header.Get("Origin") != "https://192.0.2.1" {
			w.WriteHeader(403)
			return
		}
		switch r.URL.Path {
		case "/":
			if r.FormValue("username") == "demo" && r.FormValue("password") == "example" && r.FormValue("token") == "123456" {
				for _, key := range []string{"xid", "xid.sig"} {
					http.SetCookie(w, &http.Cookie{Name: key, Value: "private"})
				}
			}
		case "/control.ashx":
			ws, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer ws.Close()
			ws.WriteJSON(object{"action": "userinfo", "userinfo": object{"name": "demo", "otpsecret": 1, "siteadmin": 4294967295}})
			ws.ReadMessage()
		}
	}))
	defer mesh.Close()
	a.library = t.TempDir()
	a.address = mesh.Listener.Addr().String()
	srv := httptest.NewUnstartedServer(nil)
	srv.Config.Handler = addresses{primary: "192.0.2.1", alias: srv.Listener.Addr().String()}.management(a.network, a, true)
	srv.StartTLS()
	defer srv.Close()
	cmd := exec.Command("node", "portal.test.cjs", srv.URL)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %s", err, out)
	}
}
