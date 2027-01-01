package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// The pinned IDER client uses signed 32-bit offsets.
const maxImage = 2 << 30
const libraryLimit int64 = 8 << 30

var isoName = regexp.MustCompile(`(?i)^[a-z0-9][a-z0-9._ +()-]{0,117}\.iso$`)

type imageInfo struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

func (a *consoleAPI) inventory() ([]imageInfo, int64, error) {
	files, err := os.ReadDir(a.library)
	images := []imageInfo{}
	var total int64
	for _, f := range files {
		if !isoName.MatchString(f.Name()) || !f.Type().IsRegular() {
			continue
		}
		info, e := f.Info()
		if e != nil {
			return nil, 0, e
		}
		total += info.Size()
		images = append(images, imageInfo{f.Name(), info.Size()})
	}
	return images, total, err
}

func (a *consoleAPI) iso(w http.ResponseWriter, r *http.Request, s *session, action string) {
	if a.library == "" {
		w.WriteHeader(503)
		return
	}
	switch action {
	case "iso-attach", "iso-detach", "iso-extend", "iso-status":
		a.manageDisc(w, r, s, action)
		return
	}
	if action == "iso-list" {
		files, used, err := a.inventory()
		if err != nil {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(object{"images": files, "used": used, "limit": libraryLimit})
		return
	}
	name := r.Header.Get("X-ISO-Name")
	if !isoName.MatchString(name) {
		w.WriteHeader(400)
		return
	}
	path := filepath.Join(a.library, name)
	switch action {
	case "iso-save":
		if r.ContentLength < 17*2048 || r.ContentLength >= maxImage || r.ContentLength%2048 != 0 {
			w.WriteHeader(400)
			return
		}
		if !a.upload.TryLock() {
			w.WriteHeader(409)
			return
		}
		defer a.upload.Unlock()
		_, used, err := a.inventory()
		if err != nil || used+r.ContentLength > libraryLimit {
			w.WriteHeader(507)
			return
		}
		if _, err = os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
			w.WriteHeader(409)
			return
		}
		tmp, err := os.CreateTemp(a.library, ".upload-*")
		if err != nil {
			w.WriteHeader(507)
			return
		}
		defer os.Remove(tmp.Name())
		defer tmp.Close()
		http.NewResponseController(w).SetReadDeadline(time.Now().Add(15 * time.Minute))
		done := s.ctx.Done()
		buf := make([]byte, 128<<10)
		for left := r.ContentLength; left > 0; {
			select {
			case <-done:
				w.WriteHeader(401)
				return
			default:
			}
			n, e := io.ReadFull(r.Body, buf[:min(int64(len(buf)), left)])
			if e != nil {
				w.WriteHeader(400)
				return
			}
			if _, err = tmp.Write(buf[:n]); err != nil {
				w.WriteHeader(507)
				return
			}
			left -= int64(n)
		}
		var magic [5]byte
		if _, err = tmp.ReadAt(magic[:], 16*2048+1); err != nil || string(magic[:]) != "CD001" {
			w.WriteHeader(415)
			return
		}
		if s.ctx.Err() != nil {
			w.WriteHeader(401)
			return
		}
		if tmp.Sync() != nil || tmp.Close() != nil || os.Link(tmp.Name(), path) != nil {
			w.WriteHeader(507)
			return
		}
		w.WriteHeader(204)
	case "iso-delete":
		a.mounts.Lock()
		defer a.mounts.Unlock()
		for _, d := range a.mounts.jobs {
			if d.Name == name {
				w.WriteHeader(409)
				return
			}
		}
		if err := os.Remove(path); err != nil {
			w.WriteHeader(404)
			return
		}
		w.WriteHeader(204)
	default:
		http.NotFound(w, r)
	}
}

// Only reached through the enrolled admin's installed vPro AMT page.
// The browser never supplies a relay address, filesystem path or AMT credential.
func (a *consoleAPI) directISO(w http.ResponseWriter, r *http.Request, s *session, action string) {
	if a.library == "" {
		w.WriteHeader(503)
		return
	}
	if action == "iso-list" && r.Method == "GET" {
		files, used, err := a.inventory()
		if err != nil {
			w.WriteHeader(503)
			return
		}
		m := &a.mounts
		m.Lock()
		active := map[string]disc{}
		for k, d := range m.jobs {
			if d.direct {
				active[k] = *d
			}
		}
		failures := map[string]string{}
		for k, msg := range m.failures {
			failures[k] = msg
		}
		m.Unlock()
		json.NewEncoder(w).Encode(object{"images": files, "used": used, "limit": libraryLimit, "mounts": active, "errors": failures})
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	switch action {
	case "iso-save", "iso-delete":
		a.iso(w, r, s, action)
	case "iso-attach", "iso-detach", "iso-extend":
		a.discOperation(w, r, s, action, true)
	default:
		http.NotFound(w, r)
	}
}

func knownController(ctx context.Context, slot string) bool {
	if !slotName.MatchString(slot) {
		return false
	}
	res, err := coreRequest(ctx, "GET", "/api/plugins/vpro-amt/hosts", nil)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var hosts []struct{ Slot string }
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&hosts) != nil {
		return false
	}
	for _, host := range hosts {
		if host.Slot == slot {
			return true
		}
	}
	return false
}
