// =============================================================
// 设置类型 — 统一设置结构 (UnifiedSettings)
// =============================================================

export interface UnifiedSettings {
  general: {
    /** 当前 EAA 数据目录(供展示;启动时若为空自动填默认值,解析统一走 paths.ts) */
    dataDir: string
    theme: 'dark' | 'light' | 'system'
    language: 'zh-CN' | 'en-US'
    autoUpdate: boolean
    updateUrl: string
    logLevel: 'debug' | 'info' | 'warn' | 'error' | 'off'
    autoStart: boolean
    minimizeToTray: boolean
    closeBehavior: 'ask' | 'tray' | 'exit'
    /** H-4 修复: cron 调度时区(IANA 标识符,如 Asia/Shanghai) */
    timezone: string
    /** R57-3 H2: agent 执行超时(分钟),-1 表示不限,默认 5 */
    agentTimeoutMins: number
    /** R57-3 H3: cron 任务最大并发数,默认 5 */
    maxConcurrentCronTasks: number
    /**
     * 定时任务总开关。false 时所有 cron 触发跳过(手动「立即执行」仍可用)。
     * 默认 true 兼容旧用户;引导仪可把它关掉以免一上来就烧 Token。
     */
    schedulerEnabled: boolean
    /**
     * 实验室管理总开关。false 时侧栏、全局搜索和插件页都不再出现实验室,主进程拒绝台账读写
     * (局域网 / 远程面也调不动 lab:*)。只隐藏入口,台账数据保留。默认 true 兼容旧用户。
     */
    labEnabled: boolean
    /**
     * 本机 WebUI: off 关闭 / always 长开 / scheduled 定时开。
     */
    webUiMode: 'off' | 'always' | 'scheduled'
    /** WebUI 端口(实际占用时顺延) */
    webUiPort: number
    /** 定时开: 开始时刻 HH:mm */
    webUiScheduleStart: string
    /** 定时开: 结束时刻 HH:mm(小于开始则跨午夜) */
    webUiScheduleEnd: string
    /** 定时开: 星期几, 0=周日 … 6=周六 */
    webUiScheduleDays: number[]
    /** http 明文 或 https（默认 https，TLS 1.2+） */
    webUiProtocol: 'http' | 'https'
    /** 仅本机 / 局域网私网+同前缀 IPv6 / 全部接口 */
    webUiBind: 'loopback' | 'lan' | 'all'
    /** 是否同时监听 IPv6 */
    webUiIpv6: boolean
    /** 高级: 局域网 HTTPS 用的证书路径(空则自签) */
    webUiTlsCertPath: string
    /** 高级: 局域网 HTTPS 用的私钥路径 */
    webUiTlsKeyPath: string
    /** 远程访问默认关闭；与局域网 WebUI 完全独立 */
    remoteAccessEnabled?: boolean
    /** 自部署中继：关闭时一律用官方中继；打开后才采用下面自填的地址 */
    remoteRelaySelfHosted?: boolean
    /** 远程中继地址，仅允许 HTTPS（仅在 remoteRelaySelfHosted 打开时生效） */
    remoteRelayUrl?: string
    /**
     * 是否允许经 WSS 中继连接。开着时扫码后立即经中继可用,P2P/TURN 打通后自动切换;
     * 关闭时不走中继,只有 P2P/TURN 可用时才能连接。
     */
    remoteAccessAllowRelay?: boolean
  }
  models: {
    defaultProvider: string
    defaultModel: string
    highQualityModel: string
    lowCostModel: string
    enabledModels: string[]
    transport: 'sse' | 'websocket' | 'auto'
    cacheRetention: 'none' | 'short' | 'long'
    /**
     * 旧设置里可能还写着 'pi'。对话、批改和连接中心都走 dsh，不再按这个字段切回去。
     * 打开模型页时，存成 'pi' 的值会改回 'dsh'。缺这个键时同样走 dsh。
     */
    agentRuntime?: 'pi' | 'dsh'
    /**
     * dsh 后端的模型路由名映射：pi 的 provider id → dsh 侧配置的路由 key。
     * dsh 的 provider 路由不是内置枚举，而是用户在 dsh 自己的 settings 里声明的
     * providers 字典的键（dsh-llm-pi-ai config.ts:90「the providers dict key IS the route」；
     * 未声明任何 profile 时该适配器不注册任何路由）。因此这里只做改名，不做可用性猜测；
     * 缺省按同名直通。未配置的路由由 dsh 报 no adapter registered。
     * 可选字段：旧 settings.json 无此键时按空映射处理。
     */
    dshRoutes?: Record<string, string>
    retry: {
      enabled: boolean
      maxRetries: number
      baseDelayMs: number
      providerTimeoutMs: number
    }
    providerBlacklist: string[]
    customModels: Record<
      string,
      Array<{
        id: string
        name: string
        contextWindow: number
        maxOutputTokens: number
        supportsReasoning: boolean
        /** 教师声明该模型接受图片输入（自建网关视觉模型）；缺省按纯文本。 */
        supportsImage?: boolean
        costPerInputToken: number
        costPerOutputToken: number
        api?: string
        baseUrl?: string
      }>
    >
  }
  chat: {
    compaction: {
      enabled: boolean
      reserveTokens: number
      keepRecentTokens: number
    }
    steeringMode: 'all' | 'one-at-a-time'
    followUpMode: 'all' | 'one-at-a-time'
    showImages: boolean
    maxTokens: number
    conversationLogging: boolean
    thinkingLevel: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    /** 对话模式（DSH 行开关预设）：standard 普通 / plan 计划评审 / ptc 代码编排。缺省 standard。 */
    mode?: 'standard' | 'plan' | 'ptc'
  }
  privacy: {
    enabled: boolean
    autoAnonymize: boolean
  }
  // AI 批改作业子系统的模型配置(需视觉能力;空 = 跟随当前模型,即 dsh 的 agent-default-model)
  grading: {
    provider: string
    model: string
    /** 双评第二模型(双评批改模式用;空 = 未配置,启动双评时同步报错) */
    provider2: string
    model2: string
  }
  feishu: {
    /** 域名版本: 'feishu' 国内版(open.feishu.cn) / 'lark' 国际版(open.larksuite.com) */
    domain: 'feishu' | 'lark'
    appId: string
    appSecret: string
    userOpenId: string
    bitableAppToken: string
    bitableTableId: string
    bitableSync: {
      enabled: boolean
      syncInterval: string
    }
    /** 定时任务(周报/风险预警等)完成后把结果推送给教师,默认关闭 */
    agentPushEnabled: boolean
  }
  /**
   * 消息频道(阶段 1 频道化):每渠道一段,键 = 渠道 manifest.id。
   * 凭证协议:secret 类字段只存 keystore,settings.json 里恒为空串,
   * settings:get 响应用 '__keystore__' 占位符回显。
   * appId/domain 与 feishu.*(出站集成共用凭证)保持镜像(见 settings:set)。
   */
  channels: {
    feishu: {
      /** 连接开关(与运行状态正交) */
      enabled: boolean
      domain: 'feishu' | 'lark'
      appId: string
      /** 恒为空串或 '__keystore__' 占位符(真实值在 keystore 'feishu-app-secret') */
      appSecret: string
      /** 群聊响应(需 @机器人);关闭后只处理私聊 */
      allowGroups: boolean
      /** 该频道的消息交给哪个 Agent 处理(避免多渠道抢占 main 队列) */
      agentId: string
      /** QwenPaw ACL / debounce(可选;缺省 open + requireMention) */
      allowFrom?: string
      aclDm?: string
      aclGroup?: string
      requireMention?: boolean
      debounceMs?: number
      /** 表情提示(Typing / DONE):按需开启,默认关 */
      typingReaction?: boolean
    }
    dingtalk: {
      /** 连接开关(与运行状态正交) */
      enabled: boolean
      clientId: string
      /** 恒为空串或 '__keystore__' 占位符(真实值在 keystore 'dingtalk-client-secret') */
      clientSecret: string
      /** 群聊响应(群内需 @机器人);关闭后只处理私聊 */
      allowGroups: boolean
      /** 该频道的消息交给哪个 Agent 处理(避免多渠道抢占 main 队列) */
      agentId: string
      /** AI 卡片模板 ID;空 = 官方公共模板 */
      cardTemplateId: string
    }
    wecom: {
      /** 连接开关(与运行状态正交) */
      enabled: boolean
      /** 智能机器人 bot_id(管理端可见) */
      botId: string
      /** 恒为空串或 '__keystore__' 占位符(真实值在 keystore 'wecom-secret') */
      secret: string
      /** 群聊响应;关闭后只处理单聊 */
      allowGroups: boolean
      /** 该频道的消息交给哪个 Agent 处理(避免多渠道抢占 main 队列) */
      agentId: string
    }
    weixin: {
      enabled: boolean
      /** iLink API 基址(扫码后可能覆盖) */
      baseUrl: string
      /** 恒为空串或 '__keystore__'(真实值在 keystore 'weixin-bot-token') */
      botToken: string
      agentId: string
    }
    qq: {
      enabled: boolean
      appId: string
      /** 恒为空串或 '__keystore__'(真实值在 keystore 'qq-client-secret') */
      clientSecret: string
      allowGroups: boolean
      agentId: string
    }
    /** 插件没有的本机渠道。secret 字段只留空串或 '__keystore__'。 */
    mqtt: {
      enabled: boolean
      host: string
      port: number
      username: string
      password: string
      subscribeTopic: string
      publishTopic: string
      tls: boolean
    }
    yuanbao: {
      enabled: boolean
      appId: string
      appSecret: string
      apiDomain: string
      routeEnv: string
    }
    xiaoyi: {
      enabled: boolean
      accessKey: string
      secretKey: string
      agentId: string
      publicEndpoint: string
    }
    mattermost: {
      enabled: boolean
      baseUrl: string
      botToken: string
      proxyUrl: string
    }
  }
  // R2-03 清理:原 advanced.shellPath/sessionDir/httpIdleTimeoutMs 为死配置(全仓无消费方),已删除
  mcp: {
    /** MCP 集成 feature flag (默认 false,关闭时 McpService 进入 no-op 模式) */
    enabled: boolean
  }
  backup: {
    /** 定时自动备份开关(默认 false) */
    autoEnabled: boolean
    /** 自动备份间隔(小时,默认 24) */
    intervalHours: number
    /** 自动备份保留份数(超出自动清理最旧的,默认 7) */
    keep: number
    /** M33: cron 驱动的定时自动备份开关(默认 false) */
    autoBackupEnabled: boolean
    /** M33: 定时自动备份 cron 表达式(默认 '0 3 * * *' 每日 03:00) */
    autoBackupCron: string
    /** 上次自动备份时间(epoch ms,从未备份为 undefined) */
    lastAutoAt?: number
  }
  shortcuts: Record<string, string>
}
