// =============================================================
// Keystore Service — API Key 安全存储
// 技术方向：Electron safeStorage (Windows DPAPI) 加密存储
// 修复：
//   P1-21: save() 改为异步写盘，不阻塞主进程
//   P1-22: 解密失败时记录 lastError，调用方可查询提示用户重新输入
//   P1-23: 启动时改为异步 load，不再阻塞主进程 50-200ms
// =============================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import { atomicWrite } from '../utils/atomic-write'
import { errText } from '../utils/err-text'

class KeystoreService {
  private keyStorePath: string
  private cache: Map<string, string> = new Map()
  /** 异步加载完成的 promise，调用方在 getApiKey 前可 await */
  private _ready: Promise<void>
  /** 最近的解密/读写错误 */
  private _lastError: string | null = null
  /** 是否有未完成的写入（用于 graceful shutdown） */
  private _pendingWrites = 0
  /** RISK 修复: 是否正在写盘(防止并发 save 写同一 tmp 文件导致数据丢失) */
  private _writing = false
  /** RISK 修复: 写盘期间有新修改,需要再写一次 */
  private _needsResave = false
  /** clearAll 递增,使在途 save 的旧快照放弃落盘 */
  private _writeEpoch = 0
  /**
   * batch75: load 完成前被删除的键(tombstone)。deleteApiKey/deleteSecret
   * 在 load 未完成时缓存尚空,删除为空操作;若不记录,load 会按
   * !cache.has(key) 把磁盘旧键补回 → 已删除的泄露密钥复活。
   * load 补键时跳过 tombstone;写入同键(set)时清除对应 tombstone。
   */
  private _deletedBeforeLoad = new Set<string>()
  /**
   * batch250:初始加载是否已落定(同步可查)。加载落定前缓存是空的,getSecret / getApiKey
   * 读到 undefined 只说明「还没读到」,不说明「没有」——调用方据此决定要不要等 ready()。
   */
  private _loaded = false

  constructor() {
    this.keyStorePath = path.join(app.getPath('userData'), 'keystore.enc')
    // 异步启动加载，不阻塞主进程（P1-23）
    this._ready = this.load()
  }

  /** 初始加载是否已落定(文件不存在、解密失败也算落定) */
  get loaded(): boolean {
    return this._loaded
  }

  /** 初始加载:无论成败都算落定(loaded 置真),之后的 get 才可信 */
  private async load(): Promise<void> {
    try {
      await this.loadFromDisk()
    } finally {
      this._loaded = true
    }
  }

  private async loadFromDisk(): Promise<void> {
    console.log(`[Keystore] Loading from: ${this.keyStorePath}`)
    try {
      await fsp.access(this.keyStorePath, fs.constants.F_OK)
    } catch {
      // 文件不存在，缓存保持空
      console.log('[Keystore] No keystore file found — starting with empty cache')
      return
    }
    try {
      const encrypted = await fsp.readFile(this.keyStorePath)
      if (!safeStorage.isEncryptionAvailable()) {
        // safeStorage 不可用（Linux 无 keyring 等）——读不到也写不进去
        this._lastError = 'Encryption backend not available on this platform'
        console.warn(`[Keystore] ${this._lastError}`)
        return
      }
      const decrypted = safeStorage.decryptString(encrypted)
      const parsed = JSON.parse(decrypted) as Record<string, string>
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          // 防呆: load 完成前用户可能已 setApiKey — 磁盘旧值不得覆盖
          // 缓存中已有的新值,只补磁盘有而缓存没有的键。
          // batch75: 加载期已删除的键(tombstone)不得补回(防泄露密钥复活)。
          if (
            typeof key === 'string' &&
            typeof value === 'string' &&
            !this.cache.has(key) &&
            !this._deletedBeforeLoad.has(key)
          ) {
            this.cache.set(key, value)
          }
        }
        console.log(`[Keystore] Loaded ${this.cache.size} API key(s) from keystore`)
      }
    } catch (err) {
      // 解密失败（可能换了机器 / 重装系统 / DPAPI key 已失效）
      // 提示用户重新输入（P1-22）。防呆: 不清缓存 — load 完成前
      // 用户刚写入的新 key 不能被抹掉(旧文件本就解不开,无有效旧值可保)。
      const msg = errText(err)
      this._lastError = `Keystore decryption failed (${msg}). Please re-enter your API keys.`
      console.warn('[Keystore] Failed to decrypt keystore (cache kept for pending writes):', msg)
    }
  }

  /** 加密后异步保存到磁盘，不阻塞调用方（P1-21）
   *  RISK 修复: 加 _writing + _needsResave 机制,防止并发 save 写同一 tmp 文件导致数据丢失
   *  之前两个并发 save() 各自读 cache 快照后都写同一个 .tmp 文件,
   *  后写入者会覆盖前者的修改,且 rename 后另一个 save 找不到 tmp 文件
   *  现在采用与 settings-service 一致的 do-while 模式 */
  private async save(): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) {
      this._lastError = 'Cannot save: encryption backend not available'
      console.warn(`[Keystore] ${this._lastError}`)
      return
    }
    // 如果正在写盘,标记需要再写一次,本次直接返回
    if (this._writing) {
      this._needsResave = true
      return
    }
    this._writing = true
    this._pendingWrites++
    try {
      do {
        this._needsResave = false
        const epoch = this._writeEpoch
        const obj = Object.fromEntries(this.cache)
        const json = JSON.stringify(obj)
        const encrypted = safeStorage.encryptString(json)
        if (epoch === this._writeEpoch) {
          // M17b 收敛: 原子写入(fd+fsync+rename,带 EPERM/EACCES/EBUSY 重试)
          // 统一走 utils/atomic-write,与 settings/persistence 共享同一实现
          await atomicWrite(this.keyStorePath, encrypted)
        }
      } while (this._needsResave)
    } catch (err) {
      const msg = errText(err)
      this._lastError = `Failed to save keystore: ${msg}`
      console.error('[Keystore] Save failed:', msg)
    } finally {
      this._writing = false
      this._pendingWrites--
    }
  }

  /**
   * 等待初始加载完成。在调用 getApiKey 前可 await 此方法以保证拿到最新数据。
   */
  async ready(): Promise<void> {
    return this._ready
  }

  /** 获取最近一次错误信息（启动解密失败 / 平台不支持 / 写盘失败） */
  getLastError(): string | null {
    return this._lastError
  }

  /** 清除最近一次错误（用户重新输入 key 后可调用） */
  clearLastError(): void {
    this._lastError = null
  }

  getApiKey(provider: string): string | undefined {
    return this.cache.get(provider)
  }

  /**
   * 设置 API key。setApiKey 是同步返回（写入磁盘是异步 fire-and-forget），
   * 这样调用方不用 await，但数据丢失风险已被原子 rename 缓解。
   *
   * 竞态修复: 如果 load() 尚未完成,先写入 cache 但延迟 save(),
   * 等 load() 完成后再 save()——避免 load() 的 cache.clear()/reload
   * 覆盖刚写入的 key。立即 +1 _pendingWrites 让 flush() 能正确等待。
   */
  setApiKey(provider: string, apiKey: string): void {
    if (typeof provider !== 'string' || provider.length === 0) {
      throw new Error('provider must be a non-empty string')
    }
    if (typeof apiKey !== 'string') {
      throw new Error('apiKey must be a string')
    }
    this.cache.set(provider, apiKey)
    // batch75: 重新写入同键清除墓碑(删除后再写的新值应生效)
    this._deletedBeforeLoad.delete(provider)
    this._lastError = null
    // 立即标记有待写入,让 flush() 能等到完成
    this._pendingWrites++
    void this._ready.then(() => {
      this.save().finally(() => {
        this._pendingWrites--
      })
    })
  }

  deleteApiKey(provider: string): void {
    this.cache.delete(provider)
    // batch75: load 未完成时记 tombstone,防 load 把磁盘旧键补回复活
    this._deletedBeforeLoad.add(provider)
    this._pendingWrites++
    void this._ready.then(() => {
      this.save().finally(() => {
        this._pendingWrites--
      })
    })
  }

  /** 列出已保存的 provider 名称（不含 key 内容，排除内部 secret） */
  listProviders(): string[] {
    return Array.from(this.cache.keys()).filter((k) => !k.startsWith('__secret__:'))
  }

  /** 获取通用密钥（非 API key 的敏感信息，如飞书 appSecret） */
  getSecret(key: string): string | undefined {
    return this.cache.get(`__secret__:${key}`)
  }

  /** 设置通用密钥 */
  setSecret(key: string, value: string): void {
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error('key must be a non-empty string')
    }
    const fullKey = `__secret__:${key}`
    this.cache.set(fullKey, value)
    // batch75: 重新写入同键清除墓碑
    this._deletedBeforeLoad.delete(fullKey)
    this._lastError = null
    this._pendingWrites++
    void this._ready.then(() => {
      this.save().finally(() => {
        this._pendingWrites--
      })
    })
  }

  /** 删除通用密钥 */
  deleteSecret(key: string): void {
    const fullKey = `__secret__:${key}`
    this.cache.delete(fullKey)
    // batch75: load 未完成时记 tombstone,防 load 把磁盘旧键补回复活
    this._deletedBeforeLoad.add(fullKey)
    this._pendingWrites++
    void this._ready.then(() => {
      this.save().finally(() => {
        this._pendingWrites--
      })
    })
  }

  /** 检查 DPAPI / 平台安全存储是否可用 */
  isAvailable(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  /** 出厂重置：清空内存缓存并删除 keystore.enc（含 API Key 与飞书密钥） */
  async clearAll(): Promise<void> {
    await this._ready
    this._writeEpoch++
    this.cache.clear()
    this._lastError = null
    this._needsResave = false
    await this.flush()
    try {
      await fsp.unlink(this.keyStorePath)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') throw err
    }
  }

  /** 优雅关闭：等待所有待写入完成 */
  async flush(): Promise<void> {
    while (this._pendingWrites > 0) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}

export const keystoreService = new KeystoreService()
