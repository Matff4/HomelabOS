package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"sync"
	"time"
)

// Temporary machine-generated access only. Never hash human passwords this way.
// The provisioning tool generates a random 256-bit bearer secret plus TOTP.
type trialAccount struct {
	Digest   string
	Seed     string
	mu       sync.Mutex
	last     int64
	failures int
	reset    time.Time
}

var temporary *trialAccount

func loadTemporaryAdmin(file string) error {
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	var a trialAccount
	if err = json.Unmarshal(data, &a); err != nil {
		return err
	}
	key, err := base32.StdEncoding.DecodeString(a.Seed)
	hash, e := hex.DecodeString(a.Digest)
	if err != nil || e != nil || len(key) != 20 || len(hash) != 32 {
		return os.ErrInvalid
	}
	temporary = &a
	return nil
}

// RFC 6238, SHA-1, 30 second steps, six digits.
func codeAt(key []byte, step int64) string {
	mac := hmac.New(sha1.New, key)
	binary.Write(mac, binary.BigEndian, step)
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 15
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[offset:])&0x7fffffff)%1000000)
}

func (a *trialAccount) accepts(user, password, code string, now time.Time) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if now.After(a.reset) {
		a.reset = now.Add(time.Minute)
		a.failures = 0
	}
	if a.failures >= 10 {
		return false
	}
	a.failures++
	hash := sha256.Sum256([]byte(password))
	if user != "test-admin" || !hmac.Equal([]byte(hex.EncodeToString(hash[:])), []byte(a.Digest)) {
		return false
	}
	key, err := base32.StdEncoding.DecodeString(a.Seed)
	if err != nil {
		return false
	}
	step := now.Unix() / 30
	for n := step - 1; n <= step+1; n++ {
		if n > a.last && hmac.Equal([]byte(code), []byte(codeAt(key, n))) {
			a.last = n
			a.failures = 0
			return true
		}
	}
	return false
}

func (a *consoleAPI) localSession(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/portal/logout":
		if s := a.principal(r); s != nil {
			s.cancel()
		}
		setSession(w, "", -1)
	case "/portal/login":
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		if r.ParseForm() != nil || !temporary.accepts(r.PostForm.Get("username"), r.PostForm.Get("password"), r.PostForm.Get("token"), time.Now()) {
			w.WriteHeader(401)
			return
		}
		if old := a.principal(r); old != nil {
			old.cancel()
		}
		var buf [32]byte
		rand.Read(buf[:])
		id := hex.EncodeToString(buf[:])
		ctx, cancel := context.WithTimeout(context.Background(), lifetime)
		a.sessions.Store(id, &session{ctx: ctx, cancel: cancel, admin: true, enrolled: true, username: "test-admin"})
		context.AfterFunc(ctx, func() { a.sessions.Delete(id) })
		setSession(w, id, int(lifetime.Seconds()))
	default:
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(204)
}
