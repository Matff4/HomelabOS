package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const workerRoot = "/usr/local/lib/hos-kvm"

type disc struct {
	Name    string    `json:"name"`
	Expires time.Time `json:"expires"`
	State   string    `json:"state"`
	cancel  context.CancelFunc
	timer   *time.Timer
	direct  bool
}
type mounts struct {
	sync.Mutex
	jobs     map[string]*disc
	failures map[string]string
}

func (m *mounts) expire(id string, d *disc) {
	m.Lock()
	defer m.Unlock()
	if m.jobs[id] != d {
		return
	}
	if left := time.Until(d.Expires); left > 0 {
		d.timer.Reset(left)
		return
	}
	d.State = "detaching"
	d.cancel()
}

func (a *consoleAPI) manageDisc(w http.ResponseWriter, r *http.Request, s *session, action string) {
	a.discOperation(w, r, s, action, false)
}

func (a *consoleAPI) discOperation(w http.ResponseWriter, r *http.Request, s *session, action string, direct bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	if r.ParseForm() != nil {
		w.WriteHeader(400)
		return
	}
	id := r.PostForm.Get("id")
	var allowed bool
	if direct {
		allowed = knownController(r.Context(), id)
	} else {
		s.mu.Lock()
		allowed = s.allowed[id]
		s.mu.Unlock()
	}
	if !allowed || s.ctx.Err() != nil {
		w.WriteHeader(403)
		return
	}
	m := &a.mounts
	m.Lock()
	defer m.Unlock()
	d := m.jobs[id]
	if d != nil && d.direct != direct {
		w.WriteHeader(409)
		return
	}
	if action == "iso-status" {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(object{"mount": d})
		return
	}
	if action == "iso-detach" || action == "iso-extend" {
		if d == nil || d.State == "detaching" || d.Name != r.PostForm.Get("name") {
			w.WriteHeader(409)
			return
		}
		if action == "iso-detach" {
			d.State = "detaching"
			d.cancel()
		} else {
			d.Expires = time.Now().Add(48 * time.Hour)
			d.timer.Reset(time.Until(d.Expires))
		}
		w.WriteHeader(204)
		return
	}
	name := r.PostForm.Get("name")
	hours := r.PostForm.Get("hours")
	if direct && hours == "" {
		hours = "8"
	}
	if !isoName.MatchString(name) || (hours != "8" && hours != "48") {
		w.WriteHeader(400)
		return
	}
	if d != nil {
		w.WriteHeader(409)
		return
	}
	path := filepath.Join(a.library, name)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 17*2048 || info.Size() >= maxImage || info.Size()%2048 != 0 {
		w.WriteHeader(404)
		return
	}
	duration := 8 * time.Hour
	if hours == "48" {
		duration = 48 * time.Hour
	}
	ctx, cancel := context.WithCancel(context.Background())
	d = &disc{direct: direct, Name: name, Expires: time.Now().Add(duration), State: "connecting", cancel: cancel}
	if m.jobs == nil {
		m.jobs = make(map[string]*disc)
	}
	m.jobs[id] = d
	if direct {
		delete(m.failures, id)
	}
	d.timer = time.AfterFunc(duration, func() { m.expire(id, d) })
	// Authenticate exactly one outbound relay now. Do not retain the web
	// credential for retries or extend the operator's login lifetime.
	var header http.Header
	if !direct {
		header = s.header.Clone()
	}
	go a.serveDisc(ctx, id, d, path, header)
	w.WriteHeader(202)
}

func (a *consoleAPI) serveDisc(ctx context.Context, id string, d *disc, path string, h http.Header) {
	m := &a.mounts
	defer func() {
		m.Lock()
		defer m.Unlock()
		d.timer.Stop()
		d.cancel()
		if d.direct && d.State != "detaching" {
			if m.failures == nil {
				m.failures = map[string]string{}
			}
			if d.State == "attached" {
				m.failures[id] = "The virtual drive disconnected. Attach the ISO again."
			} else {
				m.failures[id] = "Could not attach the ISO. Check AMT storage redirection and the Pi disc worker."
			}
		}
		delete(m.jobs, id)
	}()
	var remote *websocket.Conn
	var err error
	if d.direct {
		dial := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
		remote, _, err = dial.DialContext(ctx, "ws://127.0.0.1:8000/api/plugins/vpro-amt/ider/"+id, http.Header{"X-HomelabOS": {"console"}})
	} else {
		params := url.Values{"p": {"2"}, "port": {"16995"}, "tls": {"1"}, "serverauth": {"1"}, "host": {id}}
		remote, err = a.dial(ctx, h, "/webrelay.ashx?"+params.Encode())
		h.Del("Cookie")
	}
	if err != nil {
		return
	}
	defer remote.Close()
	stop := context.AfterFunc(ctx, func() { remote.Close() })
	defer stop()
	timeout := time.AfterFunc(120*time.Second, d.cancel)
	defer timeout.Stop()
	args := []string{workerRoot + "/ider.cjs", path}
	if d.direct {
		args = append(args, "--direct")
	}
	cmd := exec.CommandContext(ctx, workerRoot+"/ider/node", args...)
	cmd.Env = []string{"LANG=C"}
	in, err := cmd.StdinPipe()
	if err != nil {
		return
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	if cmd.Start() != nil {
		return
	}
	defer func() { d.cancel(); in.Close(); cmd.Wait() }()
	go func() {
		defer d.cancel()
		remote.SetReadLimit(1 << 20)
		for {
			kind, b, e := remote.ReadMessage()
			if e != nil || kind != websocket.BinaryMessage {
				return
			}
			if binary.Write(in, binary.BigEndian, uint32(len(b))) != nil {
				return
			}
			if _, e = in.Write(b); e != nil {
				return
			}
		}
	}()
	for {
		var n uint32
		if binary.Read(out, binary.BigEndian, &n) != nil || n > 1<<20 {
			return
		}
		if n == 0 {
			timeout.Stop()
			m.Lock()
			if d.State == "connecting" {
				d.State = "attached"
			}
			m.Unlock()
			continue
		}
		data := make([]byte, n)
		if _, err = io.ReadFull(out, data); err != nil {
			return
		}
		remote.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if remote.WriteMessage(websocket.BinaryMessage, data) != nil {
			return
		}
	}
}
