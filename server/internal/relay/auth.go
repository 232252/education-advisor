package relay

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"sync"
	"time"

	"education-advisor/server/internal/protocol"
)

var (
	ErrCredentials = errors.New("invalid account credentials")
	ErrLocked      = errors.New("account login locked")
)

const (
	// OWASP 2023 推荐的 PBKDF2-HMAC-SHA256 下限;只用标准库,不给 go.mod 加依赖。
	accountPBKDF2Iterations = 600_000
	accountKeyBytes         = 32
	accountTokenBytes       = 32
	accountMinPasswordBytes = 8
	accountMaxTokenEntries  = 256
	// 失败退避:一个窗口内每累计 accountLockSteps 次失败锁一次,锁时长逐次翻倍。
	accountLockSteps  = 5
	accountFailWindow = 15 * time.Minute
	accountLockBase   = 30 * time.Second
	accountLockMax    = 15 * time.Minute
)

// AccountTokenTTL is how long a login token stays valid. It is only checked
// when a device (re)connects, so a long TTL does not extend any session.
const AccountTokenTTL = 30 * 24 * time.Hour

// accountAuth 实现「必须登录才能用」:只有一个运维账号,登录后拿到 token 的桌面端
// 才能注册设备、生成配对码与申请码。手机端仍由一次性二维码授权,不需要账号。
// 口令只以 PBKDF2 派生键的形式留在内存;token 只存散列。
type accountAuth struct {
	username string
	salt     []byte
	key      []byte
	ttl      time.Duration
	// iterations 默认 accountPBKDF2Iterations;测试调低以换取速度,不影响被验证的逻辑。
	iterations int

	mu        sync.Mutex
	tokens    map[[32]byte]time.Time
	fails     int
	locks     int
	lastFail  time.Time
	lockUntil time.Time
}

func newAccountAuth(username, password string, ttl time.Duration, iterations int) (*accountAuth, error) {
	if username == "" {
		return nil, errors.New("account login requires a username")
	}
	if len(username) > 128 {
		return nil, errors.New("account username must be at most 128 bytes")
	}
	if len(password) < accountMinPasswordBytes {
		return nil, errors.New("account password must be at least 8 bytes")
	}
	if len(password) > 1024 {
		return nil, errors.New("account password must be at most 1024 bytes")
	}
	if iterations <= 0 {
		iterations = accountPBKDF2Iterations
	}
	salt, err := protocol.RandomBytes(16)
	if err != nil {
		return nil, err
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, iterations, accountKeyBytes)
	if err != nil {
		return nil, err
	}
	if ttl <= 0 {
		ttl = AccountTokenTTL
	}
	return &accountAuth{username: username, salt: salt, key: key, ttl: ttl, iterations: iterations, tokens: map[[32]byte]time.Time{}}, nil
}

// Enabled reports whether the relay requires a login before devices register.
func (a *accountAuth) Enabled() bool { return a != nil }

func (a *accountAuth) derive(password string) []byte {
	if len(password) > 1024 {
		// 与启动时的长度上限一致:超长输入不进 KDF,直接与错误键比较以保持常数时间。
		password = ""
	}
	key, err := pbkdf2.Key(sha256.New, password, a.salt, a.iterations, accountKeyBytes)
	if err != nil {
		return nil
	}
	return key
}

// Login verifies the account and issues a token. KDF 在锁外算:一次约百毫秒,
// 本身就是暴力猜解的减速带;计数与发 token 在锁内,登录之间串行。
func (a *accountAuth) Login(username, password string, now time.Time) (string, time.Time, error) {
	userOK := len(username) == len(a.username) && subtle.ConstantTimeCompare([]byte(username), []byte(a.username)) == 1
	derived := a.derive(password)
	passOK := len(derived) == len(a.key) && subtle.ConstantTimeCompare(derived, a.key) == 1
	a.mu.Lock()
	defer a.mu.Unlock()
	if !now.Before(a.lockUntil) {
		a.lockUntil = time.Time{}
	}
	if !a.lockUntil.IsZero() {
		return "", time.Time{}, ErrLocked
	}
	if !userOK || !passOK {
		if now.Sub(a.lastFail) > accountFailWindow {
			a.fails, a.locks = 0, 0
		}
		a.fails++
		a.lastFail = now
		if a.fails%accountLockSteps == 0 {
			lock := accountLockBase
			for i := 0; i < a.locks && lock < accountLockMax; i++ {
				lock *= 2
			}
			if lock > accountLockMax {
				lock = accountLockMax
			}
			a.locks++
			a.lockUntil = now.Add(lock)
		}
		return "", time.Time{}, ErrCredentials
	}
	a.fails, a.locks, a.lastFail = 0, 0, time.Time{}
	raw, err := protocol.RandomBytes(accountTokenBytes)
	if err != nil {
		return "", time.Time{}, err
	}
	token := protocol.EncodeBytes(raw)
	expires := now.Add(a.ttl)
	a.pruneLocked(now)
	for len(a.tokens) >= accountMaxTokenEntries {
		var oldestKey [32]byte
		var oldest time.Time
		for k, exp := range a.tokens {
			if oldest.IsZero() || exp.Before(oldest) {
				oldestKey, oldest = k, exp
			}
		}
		delete(a.tokens, oldestKey)
	}
	a.tokens[hashToken(token)] = expires
	return token, expires, nil
}

// Verify reports whether token was issued by Login and has not expired.
func (a *accountAuth) Verify(token string, now time.Time) bool {
	if a == nil || token == "" {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	key := hashToken(token)
	expires, ok := a.tokens[key]
	if !ok {
		return false
	}
	if !now.Before(expires) {
		delete(a.tokens, key)
		return false
	}
	return true
}

func (a *accountAuth) pruneLocked(now time.Time) {
	for k, exp := range a.tokens {
		if !now.Before(exp) {
			delete(a.tokens, k)
		}
	}
}
