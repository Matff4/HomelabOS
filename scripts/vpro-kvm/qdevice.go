package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"time"
)

// This socket is only accessible to the gateway user. Never forward a key
// through the unauthenticated kiosk API or accept a caller-supplied path.
var accessSocket = "/run/hos-qdevice-access.sock"

func setupAccess(ctx context.Context, w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	var req map[string]string
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4095))
	if err != nil || json.Unmarshal(data, &req) != nil {
		w.WriteHeader(400)
		return
	}
	switch req["action"] {
	case "status", "preview", "grant", "revoke":
	default:
		w.WriteHeader(400)
		return
	}
	payload, err := json.Marshal(req)
	if err != nil || len(payload) > 4095 {
		w.WriteHeader(400)
		return
	}
	reply, err := accessExchange(ctx, payload)
	if err != nil {
		w.WriteHeader(503)
		json.NewEncoder(w).Encode(object{"detail": "SSH setup is unavailable. Check the Pi access helper."})
		return
	}
	if reply["detail"] != nil {
		w.WriteHeader(400)
	}
	json.NewEncoder(w).Encode(reply)
}

var accessExchange = func(ctx context.Context, payload []byte) (object, error) {
	d := net.Dialer{Timeout: 2 * time.Second}
	socket, err := d.DialContext(ctx, "unix", accessSocket)
	if err != nil {
		return nil, err
	}
	defer socket.Close()
	socket.SetDeadline(time.Now().Add(8 * time.Second))
	if _, err = socket.Write(append(payload, '\n')); err != nil {
		return nil, err
	}
	var reply object
	err = json.NewDecoder(io.LimitReader(socket, 8192)).Decode(&reply)
	if err == nil && reply == nil {
		return nil, io.ErrUnexpectedEOF
	}
	return reply, err
}
