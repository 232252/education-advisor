package agent

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"education-advisor/server/internal/protocol"
)

// testAccessKey 生成一份访问钥匙材料:与 Electron 主进程同样的做法(32 字节的码 + 一对主机密钥)。
func testAccessKey(t *testing.T) (protocol.AccessKeyConfig, *ecdhPrivateKey) {
	t.Helper()
	host, err := protocol.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(host)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := protocol.RandomBytes(protocol.AccessKeyBytes)
	if err != nil {
		t.Fatal(err)
	}
	return protocol.AccessKeyConfig{Code: protocol.EncodeBytes(raw), HostPrivateKey: protocol.EncodeBytes(pkcs8)}, host
}

// 凭钥匙连上的控制者:会话密钥的派生材料是主机公钥(码不回给手机),而且钥匙不消耗——
// 同一把钥匙可以一次又一次地配对。
func TestActivateViaKeyKeepsTheKeyAndBindsToHostKey(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	key, host := testAccessKey(t)
	_, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: "https://relay.example", GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private, AccessKey: &key}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	// 手机端:每次配对新的一把临时密钥,凭中继送回的「主机公钥」派生会话密钥。
	for epoch := uint64(1); epoch <= 2; epoch++ {
		viewer, err := protocol.GenerateKey()
		if err != nil {
			t.Fatal(err)
		}
		if err := a.activate(epoch, protocol.PublicKey(viewer), true); err != nil {
			t.Fatalf("activate via key (epoch %d): %v", epoch, err)
		}
		a.mu.RLock()
		cipher, kept, viaKey, usedAt := a.cipher, a.accessKey, a.controllerViaKey, a.accessKeyUsed
		a.mu.RUnlock()
		if cipher == nil || kept == nil {
			t.Fatalf("epoch %d: cipher=%v key=%v", epoch, cipher, kept)
		}
		if !viaKey || usedAt == 0 {
			t.Fatalf("epoch %d: controllerViaKey=%v lastUsedAt=%d", epoch, viaKey, usedAt)
		}
		phoneKey, err := protocol.DeriveKey(viewer, protocol.PublicKey(host), deviceID, epoch, protocol.PublicKey(host))
		if err != nil {
			t.Fatal(err)
		}
		phone, err := protocol.NewSecureCipher(phoneKey, epoch, protocol.C2D, 4096)
		if err != nil {
			t.Fatal(err)
		}
		frame, err := phone.Seal([]byte(`{"kind":"rpc","payload":"ping"}`))
		if err != nil {
			t.Fatal(err)
		}
		plain, err := cipher.Open(frame)
		if err != nil || !strings.Contains(string(plain), "ping") {
			t.Fatalf("epoch %d: phone and agent derived different session keys: %v", epoch, err)
		}
		// 用码做派生材料的旧算法派生不出同一把钥匙(码不参与)。
		wrong, err := protocol.DeriveKey(viewer, protocol.PublicKey(host), deviceID, epoch, key.Code)
		if err != nil {
			t.Fatal(err)
		}
		if string(wrong) == string(phoneKey) {
			t.Fatal("session key unexpectedly bound to the access key code")
		}
	}
	a.deactivate()
	a.mu.RLock()
	viaKey, epoch := a.controllerViaKey, a.epoch
	a.mu.RUnlock()
	if viaKey || epoch != 0 {
		t.Fatalf("deactivate left controllerViaKey=%v epoch=%d", viaKey, epoch)
	}
}

// 没有钥匙时拒绝「凭钥匙」的激活;配置里的钥匙材料不合法时 Agent 起不来。
func TestActivateViaKeyNeedsAKayAndConfigIsValidated(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	viewer := viewerPublicKey(t)
	_, out := newEventFeed(t)
	bare, err := New(protocol.AgentConfig{RelayURL: "https://relay.example", GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := bare.activate(1, viewer, true); err == nil {
		t.Fatal("via-key activation accepted without an access key")
	}
	if bare.currentEpoch() != 0 {
		t.Fatal("a refused activation still changed the epoch")
	}
	_ = deviceID
	for name, bad := range map[string]protocol.AccessKeyConfig{
		"short code":   {Code: protocol.EncodeBytes([]byte("0123456789abcdef")), HostPrivateKey: "x"},
		"bad host key": {Code: protocol.EncodeBytes(make([]byte, protocol.AccessKeyBytes)), HostPrivateKey: "not-a-key"},
	} {
		_, out := newEventFeed(t)
		if _, err := New(protocol.AgentConfig{RelayURL: "https://relay.example", GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private, AccessKey: &bad}, out, nil); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}

// 每次注册后都把钥匙状态同步给中继(中继重启后靠它恢复):有钥匙发 key.register,
// 载荷签名可验;没有钥匙发 key.revoke。register 里申报 access-key 能力。
func TestAccessKeySyncedAfterEveryRegistration(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	key, _ := testAccessKey(t)
	relay := newSessionRelay(t, deviceID, 40*time.Millisecond, false)
	feed, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private, AccessKey: &key}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	// 启动时带着钥匙:先把载荷回给 Electron(二维码内容),再注册。
	booted := feed.key(t)
	var bootPayload protocol.RemotePairingPayload
	if json.Unmarshal(booted.Key, &bootPayload) != nil || bootPayload.Kind != protocol.AccessKeyKind || bootPayload.Code != key.Code {
		t.Fatalf("startup key event: %+v", booted)
	}
	// 启动时就带着钥匙:注册完成的那份状态里就该有它(上次使用时间为空)。
	registered := feed.status(t, "registered", func(s protocol.AccessStatus) bool { return s.State == "online" && s.ConnectionMode == "relay" })
	reg := relay.register.Load()
	if reg == nil || !slices.Contains(reg.Features, protocol.FeatureAccessKey) {
		t.Fatalf("register must announce the access-key feature: %+v", reg)
	}
	msg := relay.awaitControl(t, "key.register")
	var payload protocol.RemotePairingPayload
	if err := json.Unmarshal(msg.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Kind != protocol.AccessKeyKind || payload.Device != deviceID || payload.Code != key.Code || payload.Expires != 0 {
		t.Fatalf("unexpected key payload: %+v", payload)
	}
	if string(msg.Payload) != string(booted.Key) {
		t.Fatal("the payload registered with the relay differs from the one shown in the QR code")
	}
	if err := protocol.VerifyPayload(payload.Pub, payload); err != nil {
		t.Fatalf("key payload signature rejected: %v", err)
	}
	if registered.AccessKey == nil || registered.AccessKey.LastUsedAt != 0 {
		t.Fatalf("status must report the key without a last-used time: %+v", registered.AccessKey)
	}
}

func TestAgentWithoutKeyAsksRelayToClearIt(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	relay := newSessionRelay(t, deviceID, 40*time.Millisecond, false)
	feed, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	online := feed.status(t, "registered", func(s protocol.AccessStatus) bool { return s.State == "online" && s.ConnectionMode == "relay" })
	relay.awaitControl(t, "key.revoke")
	if online.AccessKey != nil {
		t.Fatalf("status reports a key that was never set: %+v", online.AccessKey)
	}
}

// key.set / key.revoke 指令:载荷(二维码内容)经 key 事件回给 Electron;作废后回 null,
// 凭钥匙连着的控制者随之断开,中继收到 key.revoke。
func TestSetAndRevokeAccessKeyCommands(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	relay := newSessionRelay(t, deviceID, 40*time.Millisecond, false)
	feed, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	commands, commandOut := io.Pipe()
	defer commands.Close()
	defer commandOut.Close()
	go a.Commands(ctx, commands)
	feed.status(t, "registered", func(s protocol.AccessStatus) bool { return s.State == "online" && s.ConnectionMode == "relay" })

	key, _ := testAccessKey(t)
	command, _ := json.Marshal(protocol.AgentCommand{Type: "key.set", RequestID: "k1", AccessKey: &key})
	if _, err := commandOut.Write(append(command, '\n')); err != nil {
		t.Fatal(err)
	}
	set := feed.key(t)
	var payload protocol.RemotePairingPayload
	if set.RequestID != "k1" || json.Unmarshal(set.Key, &payload) != nil || payload.Kind != protocol.AccessKeyKind || payload.Code != key.Code {
		t.Fatalf("unexpected key event: %+v", set)
	}
	if err := protocol.VerifyPayload(payload.Pub, payload); err != nil {
		t.Fatalf("key event payload signature rejected: %v", err)
	}
	registered := relay.awaitControl(t, "key.register")
	if string(registered.Payload) != string(set.Key) {
		t.Fatalf("relay got a different payload than the UI: %s vs %s", registered.Payload, set.Key)
	}
	feed.status(t, "status carries key info", func(s protocol.AccessStatus) bool { return s.AccessKey != nil })

	relay.down <- mustRaw(protocol.ControlMessage{Type: "controller.claimed", Epoch: 1, ViewerPublicKey: viewerPublicKey(t), ViaKey: true})
	controlled := feed.status(t, "controlled via key", func(s protocol.AccessStatus) bool { return s.State == "controlled" })
	if !controlled.ControllerViaKey || controlled.AccessKey == nil || controlled.AccessKey.LastUsedAt == 0 {
		t.Fatalf("status must show a key-based controller: %+v", controlled)
	}

	revoke, _ := json.Marshal(protocol.AgentCommand{Type: "key.revoke", RequestID: "k2"})
	if _, err := commandOut.Write(append(revoke, '\n')); err != nil {
		t.Fatal(err)
	}
	if ev := feed.key(t); ev.RequestID != "k2" || string(ev.Key) != "null" {
		t.Fatalf("revoke must answer with a null key: %+v", ev)
	}
	relay.awaitControl(t, "key.revoke")
	online := feed.status(t, "back online after revoke", func(s protocol.AccessStatus) bool { return s.State == "online" })
	if online.ControllerViaKey || online.AccessKey != nil {
		t.Fatalf("status after revoke: %+v", online)
	}
	if err := a.activate(2, viewerPublicKey(t), true); err == nil {
		t.Fatal("a revoked key still activates controllers")
	}
}

// 电脑端「一键断开」后,中继以 key-revoked 断开凭钥匙连着的控制者:Agent 要照 owner 那样收尾。
func TestKeyRevokedNoticeDeactivatesTheController(t *testing.T) {
	deviceID, private := agentDeviceID(t)
	key, _ := testAccessKey(t)
	relay := newSessionRelay(t, deviceID, 40*time.Millisecond, false)
	feed, out := newEventFeed(t)
	a, err := New(protocol.AgentConfig{RelayURL: relay.url, GatewayURL: "http://127.0.0.1:9", BridgeToken: "bridge", DevicePrivateKey: private, AccessKey: &key}, out, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)
	feed.status(t, "registered", func(s protocol.AccessStatus) bool { return s.State == "online" && s.ConnectionMode == "relay" })
	relay.down <- mustRaw(protocol.ControlMessage{Type: "controller.claimed", Epoch: 1, ViewerPublicKey: viewerPublicKey(t), ViaKey: true})
	feed.status(t, "controlled", func(s protocol.AccessStatus) bool { return s.State == "controlled" })
	relay.down <- mustRaw(protocol.ControlMessage{Type: "controller.revoked", Epoch: 1, Reason: "key-revoked"})
	if st := feed.status(t, "online after key-revoked", func(s protocol.AccessStatus) bool { return s.State == "online" }); st.ControllerViaKey || st.ControllerEpoch != 0 {
		t.Fatalf("controller lingered after key-revoked: %+v", st)
	}
}
