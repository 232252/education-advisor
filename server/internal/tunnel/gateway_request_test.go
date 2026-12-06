package tunnel

import (
	"bufio"
	"bytes"
	"net"
	"net/http"
	"strconv"
	"strings"
	"testing"
)

// recordingConn 记录每一次 Write 的内容:网关一次 Read 能读到多少,取决于这里分了几次写。
type recordingConn struct {
	net.Conn
	writes [][]byte
}

func (c *recordingConn) Write(p []byte) (int, error) {
	c.writes = append(c.writes, bytes.Clone(p))
	return len(p), nil
}

// gatewayRequest 造一条 Agent 从隧道里读出来的请求(与 DialGateway 拿到的形状一致)。
func gatewayRequest(t *testing.T, method, target, body string) *http.Request {
	t.Helper()
	raw := method + " " + target + " HTTP/1.1\r\nHost: 127.0.0.1:9\r\n"
	if body != "" {
		raw += "Content-Type: application/json\r\nContent-Length: " + strconv.Itoa(len(body)) + "\r\n"
	}
	raw += "\r\n" + body
	req, err := http.ReadRequest(bufio.NewReader(strings.NewReader(raw)))
	if err != nil {
		t.Fatal(err)
	}
	req.URL.Scheme = "http"
	req.URL.Host = "127.0.0.1:9"
	return req
}

func TestSmallGatewayRequestIsWrittenInOneGo(t *testing.T) {
	// 网关读到请求头就可能应答并关闭连接;晚一步才到的正文留在内核接收缓冲里,
	// Windows 关闭这种连接时发的是 RST 而不是 FIN,已经发回来的响应会被丢掉。
	conn := &recordingConn{}
	req := gatewayRequest(t, http.MethodPost, "/api/save", `{"a":1}`)
	if err := writeGatewayRequest(conn, req); err != nil {
		t.Fatal(err)
	}
	if len(conn.writes) != 1 {
		t.Fatalf("small request took %d writes: the body can land after the gateway has already replied and closed", len(conn.writes))
	}
	wire := string(conn.writes[0])
	if !strings.HasPrefix(wire, "POST /api/save HTTP/1.1\r\n") || !strings.HasSuffix(wire, "\r\n\r\n{\"a\":1}") {
		t.Fatalf("unexpected request on the wire:\n%q", wire)
	}
}

func TestBodylessGatewayRequestIsWrittenInOneGo(t *testing.T) {
	conn := &recordingConn{}
	req := gatewayRequest(t, http.MethodGet, "/api/students", "")
	if err := writeGatewayRequest(conn, req); err != nil {
		t.Fatal(err)
	}
	if len(conn.writes) != 1 || !strings.HasSuffix(string(conn.writes[0]), "\r\n\r\n") {
		t.Fatalf("unexpected writes: %q", conn.writes)
	}
}

func TestLargeGatewayRequestStillDeliversItsWholeBody(t *testing.T) {
	body := strings.Repeat("x", maxBufferedRequestBytes+1)
	conn := &recordingConn{}
	req := gatewayRequest(t, http.MethodPost, "/upload", body)
	if err := writeGatewayRequest(conn, req); err != nil {
		t.Fatal(err)
	}
	var got bytes.Buffer
	for _, w := range conn.writes {
		got.Write(w)
	}
	wire := got.String()
	if !strings.HasPrefix(wire, "POST /upload HTTP/1.1\r\n") || !strings.HasSuffix(wire, body) || strings.Count(wire, "x") != len(body) {
		t.Fatalf("body not delivered intact (%d wire bytes, %d body bytes)", len(wire), len(body))
	}
}
