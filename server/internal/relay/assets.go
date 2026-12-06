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

// 恢复页:连接断开后手机落在这里,凭「记住这台手机」的凭据自动重新建立会话。
//
//go:embed web/resume.html
var resumePage []byte

//go:embed web/resume.js
var resumeScript []byte

// entry.js / entry.css 是配对页与恢复页共用的脚本(签名验证、编解码)与样式。
//
//go:embed web/remote-entry.js
var entryScript []byte

//go:embed web/entry.css
var entryStyle []byte

func Assets() ([]byte, []byte) { return pairPage, pairScript }

func ApplyAssets() (page, script, style []byte) { return applyPage, applyScript, applyStyle }

func ResumeAssets() (page, script []byte) { return resumePage, resumeScript }

func EntryAssets() (script, style []byte) { return entryScript, entryStyle }
