package relay

import _ "embed"

//go:embed web/pair.html
var pairPage []byte

//go:embed web/pair.js
var pairScript []byte

// 实验申请页:由中继提供的独立页面(零框架),靠一次性申请码授权。
//
//go:embed web/apply.html
var applyPage []byte

//go:embed web/apply.js
var applyScript []byte

//go:embed web/apply.css
var applyStyle []byte

func Assets() ([]byte, []byte) { return pairPage, pairScript }

func ApplyAssets() (page, script, style []byte) { return applyPage, applyScript, applyStyle }
