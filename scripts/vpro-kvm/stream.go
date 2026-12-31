package main

import (
	"context"
	"net/http"
	"regexp"
	"time"

	"github.com/gorilla/websocket"
)

var slotName = regexp.MustCompile("^[a-z0-9-]{1,32}$")

func (a *consoleAPI) stream(w http.ResponseWriter, r *http.Request) {
	s := a.principal(r)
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
	slot := r.URL.Query().Get("slot")
	if !slotName.MatchString(slot) || r.URL.RawQuery != "slot="+slot || !websocket.IsWebSocketUpgrade(r) {
		w.WriteHeader(400)
		return
	}
	up := websocket.Upgrader{}
	browser, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer browser.Close()
	stop := context.AfterFunc(s.ctx, func() { browser.Close() })
	defer stop()
	browser.SetReadLimit(512)
	dial := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	peer, _, err := dial.DialContext(s.ctx, "ws://127.0.0.1:8000/api/plugins/vpro-amt/screen/"+slot, http.Header{"X-HomelabOS": {"console"}})
	if err != nil {
		return
	}
	defer peer.Close()
	peer.SetReadLimit(16 << 20)
	relay := func(to, from *websocket.Conn) {
		for {
			kind, data, err := from.ReadMessage()
			if err != nil {
				return
			}
			to.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if to.WriteMessage(kind, data) != nil {
				return
			}
		}
	}
	go func() { defer peer.Close(); relay(peer, browser) }()
	relay(browser, peer)
}
