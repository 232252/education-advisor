// Package wsjson provides small, size-limited JSON helpers for coder/websocket.
package wsjson

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/coder/websocket"
)

// ErrNoPong 表示对端在心跳超时之前没有回应 ping。
var ErrNoPong = errors.New("websocket peer stopped answering pings")

// Heartbeat 每隔 interval ping 对端一次,直到 ctx 结束,或者对端没有在超时内回 pong。
//
// coder/websocket 的 Ping 自己不读连接:pong 要靠并发的 Reader 读回来。把它和 Read
// 放进同一个循环会互相等待——处理完手里那条消息之后就停在 Ping 里,再不读任何东西。
// 所以心跳必须在独立的 goroutine 里跑,调用方的读循环只管读。超时后直接 CloseNow:
// Close 要先等对方回关闭帧,读循环还占着读锁时要白等 5 秒。
// ctx 结束时返回 nil;对端没有回 pong 时连接已被关闭,返回包裹 ErrNoPong 的错误。
func Heartbeat(ctx context.Context, conn *websocket.Conn, interval time.Duration) error {
	if interval <= 0 {
		interval = 25 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(ctx, 2*interval)
			err := conn.Ping(pingCtx)
			cancel()
			if ctx.Err() != nil {
				return nil
			}
			if err != nil {
				_ = conn.CloseNow()
				return fmt.Errorf("%w: %v", ErrNoPong, err)
			}
		}
	}
}

func ReadJSON(ctx context.Context, conn *websocket.Conn, v any) error {
	typ, data, err := conn.Read(ctx)
	if err != nil {
		return err
	}
	if typ != websocket.MessageText {
		return errors.New("JSON text frame required")
	}
	dec := json.NewDecoder(bytesReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return errors.New("trailing JSON")
	}
	return nil
}

func WriteJSON(ctx context.Context, conn *websocket.Conn, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, data)
}

// ReadRaw is used for opaque secure frames so Relay never parses inner data.
func ReadRaw(ctx context.Context, conn *websocket.Conn) (websocket.MessageType, []byte, error) {
	return conn.Read(ctx)
}

type byteReader struct {
	data []byte
	at   int
}

func bytesReader(data []byte) *byteReader { return &byteReader{data: data} }
func (r *byteReader) Read(p []byte) (int, error) {
	if r.at >= len(r.data) {
		return 0, io.EOF
	}
	n := copy(p, r.data[r.at:])
	r.at += n
	return n, nil
}
