package main

import (
	"bytes"
	"context"
	"net/http/httptest"
	"os"
	"testing"
)

func TestSharedImages(t *testing.T) {
	a := &consoleAPI{library: t.TempDir()}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &session{ctx: ctx, enrolled: true}
	a.sessions.Store("one", s)
	image := make([]byte, 20*2048)
	request := func(action, name string, body []byte, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("POST", entry+"iso-"+action, bytes.NewReader(body))
		r.Header.Set("Cookie", cookieName+"=one")
		r.Header.Set("X-ISO-Name", name)
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s expected %d got %d", action, want, w.Code)
		}
		return w
	}
	const name = "Recovery 1.iso"
	request("list", "", nil, 403)
	s.admin = true
	request("save", "../escape.iso", image, 400)
	request("save", name, image, 415)
	copy(image[16*2048+1:], "CD001")
	request("save", name, image, 204)
	request("save", name, image, 409)
	if !bytes.Contains(request("list", "", nil, 200).Body.Bytes(), []byte(name)) {
		t.Fatal("missing image")
	}
	stored, err := os.ReadFile(a.library + "/" + name)
	if err != nil || !bytes.Equal(stored, image) {
		t.Fatal("changed content")
	}
	request("read", name, nil, 404)
	a.mounts.jobs = map[string]*disc{"fixture": {direct: true, Name: name, State: "attached"}}
	request("delete", name, nil, 409)
	delete(a.mounts.jobs, "fixture")
	request("delete", name, nil, 204)
	request("read", name, nil, 404)
	files, err := os.ReadDir(a.library)
	if err != nil || len(files) != 0 {
		t.Fatal("leftover upload")
	}
	cancel()
	request("list", "", nil, 401)
}
