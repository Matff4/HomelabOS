package main

import (
	"context"
	"encoding/json"
	"github.com/gorilla/websocket"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func testClient(t *testing.T, addr string) func(string, url.Values) *httptest.ResponseRecorder {
	t.Helper()
	subnet := netip.MustParsePrefix("192.0.2.0/24")
	api := &consoleAPI{address: addr, network: subnet}
	server := gateway("192.0.2.1", subnet, api)
	var cookie *http.Cookie
	return func(path string, data url.Values) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", entry+path, strings.NewReader(data.Encode()))
		r.Host = "192.0.2.1"
		r.RemoteAddr = "192.0.2.3:1234"
		r.Header.Set("Origin", "https://192.0.2.1")
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)
		for _, c := range w.Result().Cookies() {
			if c.Name != cookieName || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode {
				t.Fatal("unsafe cookie")
			}
			cookie = c
		}
		return w
	}
}

func TestPrivateSession(t *testing.T) {
	powers := make(chan object, 2)
	up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			if r.FormValue("action") != "login" || r.FormValue("token") != "123456" {
				w.WriteHeader(401)
				return
			}
			w.Header().Add("Set-Cookie", "xid=private")
			w.Header().Add("Set-Cookie", "xid.sig=private")
			w.Write([]byte("private admin UI"))
		case "/control.ashx":
			if !strings.Contains(r.Header.Get("Cookie"), "xid=private") {
				t.Error("missing backend cookie")
				return
			}
			c, err := up.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer c.Close()
			c.WriteJSON(object{"action": "userinfo", "userinfo": object{"name": "test", "otpsecret": 1}})
			for {
				var m object
				if c.ReadJSON(&m) != nil {
					return
				}
				if m["action"] == "poweraction" {
					powers <- m
					continue
				}
				if m["action"] != "nodes" {
					t.Errorf("unexpected command")
					return
				}
				c.WriteJSON(object{"action": "nodes", "nodes": object{"group": []object{{"_id": "node//a", "name": "host", "intelamt": object{"tls": 1, "pass": "private"}}}}})
			}
		case "/logout":
			w.WriteHeader(204)
		default:
			t.Error("unexpected route")
		}
	}))
	defer upstream.Close()
	post := testClient(t, strings.TrimPrefix(upstream.URL, "http://"))
	if post("hosts", nil).Code != 401 {
		t.Fatal("unauthenticated")
	}
	creds := url.Values{"username": {"test"}, "password": {"example"}}
	if post("login", creds).Code != 401 {
		t.Fatal("missing token")
	}
	creds.Set("token", "123456")
	if w := post("login", creds); w.Code != 204 || w.Body.Len() != 0 || strings.Contains(w.Header().Get("Set-Cookie"), "private") {
		t.Fatal("login", w.Code)
	}
	if w := post("hosts", nil); w.Code != 200 || strings.Contains(w.Body.String(), "private") || !strings.Contains(w.Body.String(), "node//a") || !strings.Contains(w.Body.String(), `"account":"test"`) {
		t.Fatal("devices", w.Code)
	}
	if post("power", url.Values{"op": {"313"}, "id": {"node//a"}}).Code != 403 {
		t.Fatal("unexpected override allowed")
	}
	for op, code := range map[string]float64{"311": 311, "312": 312} {
		if post("power", url.Values{"op": {op}, "id": {"node//a"}}).Code != 202 {
			t.Fatal("boot request rejected", op)
		}
		select {
		case msg := <-powers:
			ids, ok := msg["nodeids"].([]any)
			if !ok || len(ids) != 1 || ids[0] != "node//a" || msg["actiontype"] != code {
				t.Fatal("incorrect power command", msg)
			}
		case <-time.After(time.Second):
			t.Fatal("missing power command")
		}
	}
	if post("power", url.Values{"op": {"311"}, "id": {"node//other"}}).Code != 403 {
		t.Fatal("wrong host")
	}
	if post("authenticator", nil).Code != 403 {
		t.Fatal("MFA replacement")
	}
	if post("logout", nil).Code != 204 || post("hosts", nil).Code != 401 {
		t.Fatal("logout")
	}
}

// Only run with a disposable loopback instance, never production credentials.
func TestDisposableLogin(t *testing.T) {
	if os.Getenv("HOS_FIXTURE") != "1" {
		t.Skip()
	}
	post := testClient(t, "127.0.0.1:14430")
	var pass string
	if json.NewDecoder(os.Stdin).Decode(&pass) != nil {
		t.Fatal("fixture password required")
	}
	if w := post("login", url.Values{"username": {"fixture"}, "password": {pass}}); w.Code != 204 {
		t.Fatal("login", w.Code)
	}
	if w := post("hosts", nil); !strings.Contains(w.Body.String(), "enroll") {
		t.Fatal("expected MFA", w.Code)
	}
	w := post("authenticator", nil)
	var challenge struct{ Secret string }
	if json.Unmarshal(w.Body.Bytes(), &challenge) != nil || challenge.Secret == "" {
		t.Fatal("MFA challenge", w.Code)
	}
	otp := func() string {
		cmd := exec.Command("node_modules/node-linux-arm64/bin/node", "-e", "process.stdout.write(require('otplib').generateSync({secret:require('fs').readFileSync(0,'utf8')}))")
		cmd.Stdin = strings.NewReader(challenge.Secret)
		out, err := cmd.Output()
		if err != nil {
			t.Fatal("TOTP fixture failed")
		}
		return string(out)
	}
	if w := post("verify", url.Values{"code": {otp()}}); w.Code != 204 {
		t.Fatal("verify", w.Code)
	}
	if post("logout", nil).Code != 204 {
		t.Fatal("logout")
	}
	if w := post("login", url.Values{"username": {"fixture"}, "password": {pass}, "token": {otp()}}); w.Code != 204 {
		t.Fatal("second login", w.Code)
	}
	if w := post("new-group", url.Values{"name": {"demo"}}); w.Code != 204 {
		t.Fatal("group creation", w.Code)
	}
	w = post("groups", nil)
	var g struct{ Groups []group }
	if json.Unmarshal(w.Body.Bytes(), &g) != nil || len(g.Groups) != 1 {
		t.Fatal("group list", w.Code)
	}
	if w := post("add", url.Values{"group": {g.Groups[0].ID}, "name": {"fixture-node"}, "host": {"192.0.2.55"}, "password": {"Fixture1!"}}); w.Code != 204 {
		t.Fatal("host enrollment", w.Code)
	}
	if w := post("hosts", nil); !strings.Contains(w.Body.String(), "fixture-node") {
		t.Fatal("host list", w.Code)
	}
	next := pass + "Changed1!"
	if w := post("password", url.Values{"current": {pass}, "new": {next}}); w.Code != 204 {
		t.Fatal("change password", w.Code)
	}
	if post("hosts", nil).Code != 401 {
		t.Fatal("old session remained valid")
	}
	if w := post("login", url.Values{"username": {"fixture"}, "password": {next}, "token": {otp()}}); w.Code != 204 {
		t.Fatal("new password login", w.Code)
	}
	post("logout", nil)
}

func TestRelayLifetime(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/webrelay.ashx" || r.URL.Query().Get("host") != "node//a" || r.Header.Get("Cookie") != "xid=private" {
			t.Error("wrong upstream")
		}
		up := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
		conn, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		for {
			kind, b, err := conn.ReadMessage()
			if err != nil {
				return
			}
			conn.WriteMessage(kind, b)
		}
	}))
	defer backend.Close()
	api := &consoleAPI{address: strings.TrimPrefix(backend.URL, "http://")}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	api.sessions.Store("test", &session{ctx: ctx, cancel: cancel, allowed: map[string]bool{"node//a": true}, header: http.Header{"Cookie": {"xid=private"}}})
	server := httptest.NewServer(api)
	defer server.Close()
	target := "ws" + strings.TrimPrefix(server.URL, "http") + entry + "webrelay.ashx?p=2&host=node//a&port=16995&tls=1&serverauth=1"
	h := http.Header{"Cookie": {cookieName + "=test"}}
	for _, bad := range []string{target + "&tls=0", strings.Replace(target, "16995", "16994", 1), strings.Replace(target, "node//a", "node//b", 1)} {
		if c, _, e := websocket.DefaultDialer.Dial(bad, h); e == nil {
			c.Close()
			t.Fatal("invalid relay accepted")
		}
	}
	c, _, e := websocket.DefaultDialer.Dial(target, h)
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	c.WriteMessage(websocket.BinaryMessage, []byte("frame"))
	_, b, err := c.ReadMessage()
	if err != nil || string(b) != "frame" {
		t.Fatal("binary relay", err)
	}
	req, _ := http.NewRequest("POST", server.URL+entry+"logout", nil)
	req.Header = h
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	_, _, err = c.ReadMessage()
	if err == nil || ctx.Err() == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatal("logout did not close video")
	}
}
