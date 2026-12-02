package tunnel

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestNodeChunkedGatewayThroughTunnel(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node.js is required for the chunked gateway regression")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "testdata/chunked-gateway.cjs")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	scanner := bufio.NewScanner(stdout)
	if !scanner.Scan() {
		t.Fatalf("Node gateway did not start: %v", scanner.Err())
	}
	gatewayURL := "http://127.0.0.1:" + strings.TrimSpace(scanner.Text())

	server, client := smuxPair(t)
	go HandleConnection(server, "bridge-token", gatewayURL)
	transport := &Transport{Provider: staticProvider{client}}
	tests := []struct {
		name, method, path, body, want string
		chunked                        bool
	}{
		{name: "GET chunked", method: http.MethodGet, path: "/chunked", want: "hello-world", chunked: true},
		{name: "POST chunked", method: http.MethodPost, path: "/chunked", body: "payload", want: "post:payload", chunked: true},
		{name: "GET fixed length", method: http.MethodGet, path: "/fixed", want: "fixed"},
		{name: "POST fixed length", method: http.MethodPost, path: "/fixed", body: "payload", want: "payload"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req, err := http.NewRequest(tt.method, gatewayURL+tt.path, strings.NewReader(tt.body))
			if err != nil {
				t.Fatal(err)
			}
			resp, err := transport.RoundTrip(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			body, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != http.StatusOK || string(body) != tt.want {
				t.Fatalf("status=%d body=%q want=%q", resp.StatusCode, body, tt.want)
			}
			if tt.chunked {
				if resp.ContentLength != -1 || strings.Join(resp.TransferEncoding, ",") != "chunked" {
					t.Fatalf("chunked metadata lost: length=%d transfer=%v", resp.ContentLength, resp.TransferEncoding)
				}
			} else if resp.ContentLength != int64(len(tt.want)) || len(resp.TransferEncoding) != 0 {
				t.Fatalf("fixed metadata lost: length=%d transfer=%v", resp.ContentLength, resp.TransferEncoding)
			}
		})
	}
}
