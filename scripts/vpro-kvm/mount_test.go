package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Hold the relay handshake open so the test needs neither AMT nor Node.
func TestDiscLifetime(t *testing.T) {
	for _, hours := range []string{"8", "48"} {
		t.Run(hours, func(t *testing.T) {
			ready, done := make(chan struct{}), make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				q := r.URL.Query()
				if q.Get("port") != "16995" || q.Get("tls") != "1" || q.Get("host") != "node" {
					t.Error("wrong relay target")
				}
				close(ready)
				<-done
			}))
			defer server.Close()
			defer close(done)
			a := consoleAPI{address: server.Listener.Addr().String(), library: t.TempDir()}
			if err := os.WriteFile(filepath.Join(a.library, "live.iso"), make([]byte, 40960), 0600); err != nil {
				t.Fatal(err)
			}
			login := func() *session {
				ctx, cancel := context.WithCancel(context.Background())
				t.Cleanup(cancel)
				return &session{ctx: ctx, cancel: cancel, allowed: map[string]bool{"node": true}}
			}
			s := login()
			call := func(action string, code int) *httptest.ResponseRecorder {
				t.Helper()
				r := httptest.NewRequest("POST", "/", strings.NewReader("id=node&name=live.iso&hours="+hours))
				r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				w := httptest.NewRecorder()
				a.manageDisc(w, r, s, action)
				if w.Code != code {
					t.Fatalf("%s got %d want %d", action, w.Code, code)
				}
				return w
			}
			check := func(duration time.Duration) {
				t.Helper()
				var status struct{ Mount *disc }
				if json.Unmarshal(call("iso-status", 200).Body.Bytes(), &status) != nil || status.Mount == nil || status.Mount.Name != "live.iso" || time.Until(status.Mount.Expires.Round(0)) < duration-time.Minute || time.Until(status.Mount.Expires) > duration {
					t.Fatal("unexpected mount or deadline")
				}
			}
			call("iso-attach", 202)
			select {
			case <-ready:
			case <-time.After(3 * time.Second):
				t.Fatal("no relay")
			}
			s.cancel()
			call("iso-status", 403)
			s = login()
			call("iso-attach", 409)
			if hours == "8" {
				check(8 * time.Hour)
				call("iso-extend", 204)
			}
			check(48 * time.Hour)
			m := &a.mounts
			m.Lock()
			d := m.jobs["node"]
			m.Unlock()
			m.expire("node", d) // stale expiry callback must honor new deadline
			check(48 * time.Hour)
			if hours == "8" {
				m.Lock()
				d.Expires = time.Now().Add(-time.Second)
				m.Unlock()
				m.expire("node", d)
			} else {
				call("iso-detach", 204)
			}
			m.Lock()
			defer m.Unlock()
			if d.State != "detaching" {
				t.Fatal("disc still active")
			}
		})
	}
}
