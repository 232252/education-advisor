// scripts/lib/im-panel-probe-electron.cjs
// 连接中心面板探针用的最小 Electron 应用(scripts/lib/im-panel-probe.mjs 起它):
// 一个隐藏窗口打开 EA_PROBE_URL,其余由 CDP 驱动。截图走 webContents.capturePage(隐藏窗口也算可见):
// 驱动那头放一个 <outDir>/capture.request(内容 JSON { name }),这里写出 panel-<name>.png 与
// capture-done-<name>。不加载应用的任何代码,只打开本机的 dsh web 地址。
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const OUT = process.env.EA_PROBE_OUT
const url = process.env.EA_PROBE_URL || 'about:blank'
const log = (...a) => {
  try {
    fs.appendFileSync(
      path.join(OUT, 'electron.log'),
      `${a.map((x) => (x instanceof Error ? x.stack || x.message : String(x))).join(' ')}\n`,
    )
  } catch {
    // 日志写不进去不影响探针
  }
}

app.whenReady().then(async () => {
  if (!OUT) {
    log('EA_PROBE_OUT 没给')
    app.quit()
    return
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  })
  win.webContents.on('did-fail-load', (_e, code, desc, u) => log('did-fail-load', code, desc, u))
  win.webContents.on('render-process-gone', (_e, d) => log('render-process-gone', JSON.stringify(d)))
  try {
    await win.loadURL(url)
  } catch (e) {
    log('loadURL 失败', e)
  }
  const request = path.join(OUT, 'capture.request')
  let busy = false
  setInterval(() => {
    if (busy || !fs.existsSync(request)) return
    busy = true
    let name = 'panel'
    try {
      name = JSON.parse(fs.readFileSync(request, 'utf8')).name || 'panel'
      fs.rmSync(request, { force: true })
      win.webContents
        .capturePage()
        .then((img) => {
          fs.writeFileSync(path.join(OUT, `panel-${name}.png`), img.toPNG())
          log('capture done', name)
        })
        .catch((e) => log('capture failed', name, e))
        .finally(() => {
          fs.writeFileSync(path.join(OUT, `capture-done-${name}`), '1')
          busy = false
        })
    } catch (e) {
      log('capture request 坏了', e)
      fs.rmSync(request, { force: true })
      busy = false
    }
  }, 300)
})
app.on('window-all-closed', () => app.quit())
