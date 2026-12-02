package relay

import _ "embed"

//go:embed web/pair.html
var pairPage []byte

//go:embed web/pair.js
var pairScript []byte

func Assets() ([]byte, []byte) { return pairPage, pairScript }
