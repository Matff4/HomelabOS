package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const cookieName = "__Host-hos-kvm"
const lifetime = 30 * time.Minute

var pin = regexp.MustCompile("^[0-9]{6}$")
var clients = &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

type consoleAPI struct {
	address  string
	network  netip.Prefix
	sessions sync.Map
	mounts   mounts
	library  string
	upload   sync.Mutex
}
type session struct {
	ctx      context.Context
	cancel   context.CancelFunc
	header   http.Header
	ws       *websocket.Conn
	replies  chan reply
	mu       sync.Mutex
	allowed  map[string]bool
	enrolled bool
	username string
	admin    bool
	secret   string
}
type device struct {
	ID    string `json:"_id"`
	Name  string `json:"name"`
	Host  string `json:"host"`
	Power int    `json:"pwr"`
	AMT   *struct {
		TLS     int    `json:"tls"`
		Version string `json:"ver"`
	} `json:"intelamt"`
}
type group struct {
	ID   string `json:"_id"`
	Name string `json:"name"`
	Type int    `json:"mtype"`
}
type reply struct {
	Action   string
	Type     string
	Tag      string
	Msgid    int
	Userinfo *struct {
		Name      string
		OTPSecret int
		SiteAdmin int64
	}
	Nodes   map[string][]device
	Meshes  []group
	Secret  string
	Success bool
	Result  string
}
type object = map[string]any

func headers(r *http.Request) http.Header {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	return http.Header{"Host": {r.Host}, "Origin": {"https://" + r.Host}, "X-Forwarded-Proto": {"https"}, "X-Forwarded-For": {ip}, "X-Forwarded-Host": {r.Host}}
}

func (a *consoleAPI) backend(ctx context.Context, h http.Header, path string, form url.Values) (*http.Response, error) {
	method := http.MethodGet
	if form != nil {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://"+a.address+path, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Host = h.Get("Host")
	req.Header = h.Clone()
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	return clients.Do(req)
}

func (a *consoleAPI) dial(ctx context.Context, h http.Header, path string) (*websocket.Conn, error) {
	d := websocket.Dialer{HandshakeTimeout: 8 * time.Second}
	ws, _, err := d.DialContext(ctx, "ws://"+a.address+path, h)
	return ws, err
}

func (s *session) read() {
	defer s.cancel()
	s.ws.SetReadLimit(4 << 20)
	for {
		var m reply
		if s.ws.ReadJSON(&m) != nil {
			return
		}
		if m.Action == "msg" && m.Type == "notify" && m.Tag == "ServerNotify" && m.Msgid >= 17 && m.Msgid <= 21 {
			m.Action = "changepassword"
		}
		switch m.Action {
		case "close":
			return
		case "changepassword", "userinfo", "nodes", "meshes", "otpauth-request", "otpauth-setup", "addamtdevice", "changeDeviceMesh", "createmesh":
			select {
			case s.replies <- m:
			case <-s.ctx.Done():
				return
			}
		}
	}
}

// Serialize requests per login. Never forward a browser-provided control message.
func (s *session) call(cmd object) (reply, error) {
	expected := "userinfo"
	if cmd != nil {
		expected = cmd["action"].(string)
		s.ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if err := s.ws.WriteJSON(cmd); err != nil {
			s.cancel()
			return reply{}, err
		}
		if expected == "poweraction" {
			return reply{}, nil
		}
	}
	timeout := time.NewTimer(12 * time.Second)
	defer timeout.Stop()
	for {
		select {
		case m := <-s.replies:
			if m.Action == expected || (expected == "addamtdevice" && m.Action == "changeDeviceMesh") {
				return m, nil
			}
		case <-s.ctx.Done():
			return reply{}, errors.New("closed")
		case <-timeout.C:
			s.cancel()
			return reply{}, errors.New("timeout")
		}
	}
}

func setSession(w http.ResponseWriter, id string, seconds int) {
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: id, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: seconds})
}

func (a *consoleAPI) login(w http.ResponseWriter, r *http.Request) {
	user, pass, code := r.PostForm.Get("username"), r.PostForm.Get("password"), r.PostForm.Get("token")
	if user == "" || pass == "" || len(user) > 128 || len(pass) > 1024 || len(code) > 32 {
		w.WriteHeader(400)
		return
	}
	form := url.Values{"action": {"login"}, "username": {user}, "password": {pass}}
	if code != "" {
		form.Set("token", code)
	}
	h := headers(r)
	res, err := a.backend(r.Context(), h, "/", form)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	res.Body.Close()
	var cookies []string
	for _, c := range res.Cookies() {
		if (c.Name == "xid" || c.Name == "xid.sig") && c.Value != "" {
			cookies = append(cookies, c.Name+"="+c.Value)
		}
	}
	if len(cookies) != 2 {
		w.WriteHeader(401)
		return
	}
	h.Set("Cookie", strings.Join(cookies, "; "))
	ws, err := a.dial(r.Context(), h, "/control.ashx")
	if err != nil {
		w.WriteHeader(503)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), lifetime)
	s := &session{ctx: ctx, cancel: cancel, header: h, ws: ws, replies: make(chan reply, 8)}
	context.AfterFunc(ctx, func() { ws.Close() })
	go s.read()
	m, err := s.call(nil)
	if err != nil || m.Userinfo == nil || m.Userinfo.Name == "" {
		cancel()
		w.WriteHeader(401)
		return
	}
	s.username = m.Userinfo.Name
	s.admin = m.Userinfo.SiteAdmin == 4294967295
	s.enrolled = m.Userinfo.OTPSecret == 1
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		cancel()
		w.WriteHeader(503)
		return
	}
	id := hex.EncodeToString(buf[:])
	a.sessions.Store(id, s)
	context.AfterFunc(ctx, func() {
		a.sessions.Delete(id)
		if res, e := a.backend(context.Background(), h, "/logout", nil); e == nil {
			res.Body.Close()
		}
	})
	setSession(w, id, int(lifetime.Seconds()))
	w.WriteHeader(204)
}

func (a *consoleAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, entry)
	w.Header().Set("Cache-Control", "no-store")
	var s *session
	if c, err := r.Cookie(cookieName); err == nil {
		if v, ok := a.sessions.Load(c.Value); ok {
			s = v.(*session)
			if s.ctx.Err() != nil {
				s = nil
			}
		}
	}
	if path == "webrelay.ashx" && r.Method == "GET" {
		if s == nil {
			w.WriteHeader(401)
			return
		}
		a.relay(w, r, s)
		return
	}
	if r.Method != "POST" || r.URL.RawQuery != "" || r.Header.Get("Upgrade") != "" {
		http.NotFound(w, r)
		return
	}
	if strings.HasPrefix(path, "iso-") {
		if s == nil {
			w.WriteHeader(401)
			return
		}
		s.mu.Lock()
		ok := s.enrolled && s.admin
		s.mu.Unlock()
		if !ok {
			w.WriteHeader(403)
			return
		}
		a.iso(w, r, s, path)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	if r.ParseForm() != nil {
		w.WriteHeader(400)
		return
	}
	if path == "logout" {
		if s != nil {
			s.cancel()
		}
		setSession(w, "", -1)
		w.WriteHeader(204)
		return
	}
	if path == "login" {
		if s != nil {
			s.cancel()
		}
		a.login(w, r)
		return
	}
	if s == nil {
		w.WriteHeader(401)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		w.WriteHeader(401)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	out := json.NewEncoder(w)
	if !s.enrolled && path == "hosts" {
		out.Encode(object{"enroll": true})
		return
	}
	if !s.enrolled && path != "authenticator" && path != "verify" {
		w.WriteHeader(403)
		return
	}
	get := r.PostForm.Get
	var cmd object
	switch path {
	case "hosts":
		cmd = object{"action": "nodes", "skip": 0}
	case "groups":
		cmd = object{"action": "meshes"}
	case "new-group":
		if get("name") == "" || len(get("name")) > 128 {
			w.WriteHeader(400)
			return
		}
		cmd = object{"action": "createmesh", "meshname": get("name"), "meshtype": 1, "desc": "", "responseid": "group"}
	case "add":
		ip, err := netip.ParseAddr(get("host"))
		if err != nil || !a.network.Contains(ip) || ip.IsLoopback() || ip.String() == strings.Split(r.Host, ":")[0] || !strings.HasPrefix(get("group"), "mesh//") || get("name") == "" || get("password") == "" || len(get("password")) > 16 {
			w.WriteHeader(400)
			return
		}
		cmd = object{"action": "addamtdevice", "meshid": get("group"), "devicename": get("name"), "hostname": ip.String(), "amtusername": "admin", "amtpassword": get("password"), "amttls": 1, "responseid": "add"}
	case "password":
		if get("current") == "" || len(get("current")) > 256 || len([]rune(get("new"))) < 14 || len(get("new")) > 256 || get("current") == get("new") {
			w.WriteHeader(400)
			return
		}
		cmd = object{"action": "changepassword", "oldpass": get("current"), "newpass": get("new")}
	case "power":
		// MeshCentral 1.3.2 poweraction 311/312 request one-time BIOS setup
		// followed by power-on/reset. Keep unrelated boot overrides closed.
		op := map[string]int{"302": 302, "308": 308, "310": 310, "311": 311, "312": 312}[get("op")]
		if op == 0 || !s.allowed[get("id")] {
			w.WriteHeader(403)
			return
		}
		cmd = object{"action": "poweraction", "actiontype": op, "nodeids": []string{get("id")}}
	case "authenticator":
		if s.enrolled {
			w.WriteHeader(403)
			return
		}
		cmd = object{"action": "otpauth-request"}
	case "verify":
		if s.enrolled || s.secret == "" || !pin.MatchString(get("code")) {
			w.WriteHeader(400)
			return
		}
		cmd = object{"action": "otpauth-setup", "secret": s.secret, "token": get("code")}
	default:
		http.NotFound(w, r)
		return
	}
	m, err := s.call(cmd)
	if err != nil {
		w.WriteHeader(401)
		return
	}
	switch path {
	case "password":
		if m.Msgid != 20 {
			w.WriteHeader(400)
			return
		}
		a.sessions.Range(func(_, v any) bool {
			other := v.(*session)
			if other.username == s.username {
				other.cancel()
			}
			return true
		})
		setSession(w, "", -1)
		w.WriteHeader(204)
	case "hosts":
		s.allowed = make(map[string]bool)
		list := []device{}
		for _, devices := range m.Nodes {
			for _, d := range devices {
				if d.AMT != nil && nodeID.MatchString(d.ID) {
					s.allowed[d.ID] = d.AMT.TLS == 1
					list = append(list, d)
				}
			}
		}
		out.Encode(object{"hosts": list, "library": s.admin, "account": s.username})
	case "groups":
		groups := []group{}
		for _, g := range m.Meshes {
			if g.Type == 1 {
				groups = append(groups, g)
			}
		}
		out.Encode(object{"groups": groups})
	case "authenticator":
		if m.Secret == "" {
			w.WriteHeader(403)
			return
		}
		s.secret = m.Secret
		out.Encode(object{"secret": s.secret})
	case "verify":
		if !m.Success {
			w.WriteHeader(400)
			return
		}
		s.enrolled = true
		s.secret = ""
		w.WriteHeader(204)
	case "power":
		w.WriteHeader(202)
	default:
		if m.Result != "ok" {
			w.WriteHeader(403)
			return
		}
		w.WriteHeader(204)
	}
}

func (a *consoleAPI) relay(w http.ResponseWriter, r *http.Request, s *session) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	id := q.Get("host")
	params := url.Values{"p": {"2"}, "port": {"16995"}, "tls": {"1"}, "serverauth": {"1"}, "host": {id}}
	if err != nil || !websocket.IsWebSocketUpgrade(r) || q.Encode() != params.Encode() {
		w.WriteHeader(400)
		return
	}
	s.mu.Lock()
	allowed := s.allowed[id]
	s.mu.Unlock()
	if !allowed {
		w.WriteHeader(403)
		return
	}
	remote, err := a.dial(s.ctx, s.header, "/webrelay.ashx?"+params.Encode())
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer remote.Close()
	up := websocket.Upgrader{}
	browser, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer browser.Close()
	stop := context.AfterFunc(s.ctx, func() { browser.Close(); remote.Close() })
	defer stop()
	go func() { defer remote.Close(); pipe(browser, remote) }()
	pipe(remote, browser)
}
func pipe(src, dst *websocket.Conn) {
	src.SetReadLimit(16 << 20)
	for {
		kind, reader, err := src.NextReader()
		if err != nil || kind != websocket.BinaryMessage {
			return
		}
		dst.SetWriteDeadline(time.Now().Add(15 * time.Second))
		writer, err := dst.NextWriter(kind)
		if err != nil {
			return
		}
		if _, err = io.Copy(writer, reader); err != nil {
			return
		}
		if writer.Close() != nil {
			return
		}
	}
}
