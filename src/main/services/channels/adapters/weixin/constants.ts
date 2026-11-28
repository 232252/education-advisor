// =============================================================
// adapters/weixin/constants — 微信 iLink Bot 常量
// 协议真源: https://ilinkai.weixin.qq.com (官方 HTTP/JSON,无第三方 SDK)
// =============================================================

export const WEIXIN_MANIFEST_ID = 'weixin'

/** 默认 iLink API 基址 */
export const WEIXIN_DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com'

/** CDN 基址(媒体 up/download) */
export const WEIXIN_CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c'

/** 扫码页回退(官方 liteapp;qrcode 参数来自 get_bot_qrcode) */
export const WEIXIN_QR_SCAN_FALLBACK = 'https://liteapp.weixin.qq.com/q/7GiQu1'

/** bot_type=3: ClawBot / iLink 个人微信 Bot */
export const WEIXIN_BOT_TYPE = 3

/** 渠道版本串(getupdates/sendmessage base_info) */
export const WEIXIN_CHANNEL_VERSION = '2.0.1'

/** 长轮询客户端超时(服务端 hold ~35s) */
export const WEIXIN_GETUPDATES_TIMEOUT_MS = 45_000

/** 普通 HTTP 超时 */
export const WEIXIN_DEFAULT_TIMEOUT_MS = 15_000

/** QR 状态轮询超时(服务端可 hold ~30s) */
export const WEIXIN_QR_STATUS_TIMEOUT_MS = 60_000

/** 用户→Bot 消息类型 */
export const WEIXIN_MSG_TYPE_USER = 1
/** Bot→用户 消息类型 */
export const WEIXIN_MSG_TYPE_BOT = 2
/** 消息完成态 */
export const WEIXIN_MSG_STATE_FINISH = 2

/** item_list.type */
export const WEIXIN_ITEM_TYPE_TEXT = 1
export const WEIXIN_ITEM_TYPE_IMAGE = 2
export const WEIXIN_ITEM_TYPE_VOICE = 3
export const WEIXIN_ITEM_TYPE_FILE = 4
export const WEIXIN_ITEM_TYPE_VIDEO = 5

/** getuploadurl media_type */
export const WEIXIN_MEDIA_TYPE_IMAGE = 1
export const WEIXIN_MEDIA_TYPE_VIDEO = 2
export const WEIXIN_MEDIA_TYPE_FILE = 3
export const WEIXIN_MEDIA_TYPE_VOICE = 4

/** 长轮询失败退避 */
export const WEIXIN_POLL_BACKOFF_MS = [
  1_000, 2_000, 5_000, 10_000, 30_000, 60_000, 120_000,
] as const

export const RECEIVED_FILES_DIR_NAME = 'channels/weixin/files'
export const STATE_DIR_NAME = 'channels/weixin/state'

/**
 * 单次媒体下载/上传字节上限(100MB,与飞书 adapters/feishu/constants 的
 * MAX_DOWNLOAD_BYTES 同口径)。
 * 原 weixin/media 没有任何上限:CDN 返回多大就 `arrayBuffer()` 进内存,
 * 一段超大视频/恶意响应可直接把主进程内存打满(教师端表现为整窗卡死或
 * 被系统杀掉);上传侧同理,`readFileSync` 整文件入内存。
 */
export const WEIXIN_MAX_MEDIA_BYTES = 100 * 1024 * 1024
