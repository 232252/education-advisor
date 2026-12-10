// =============================================================
// IPC 通道名定义 — 主进程和渲染进程共享
// =============================================================

// ===== AI / LLM =====
export const IPC_AI_LIST_PROVIDERS = 'ai:list-providers'
export const IPC_AI_LIST_MODELS = 'ai:list-models'
export const IPC_AI_GET_DSH_ROUTE = 'ai:get-dsh-route'
export const IPC_AI_SELECT_DSH_ROUTE = 'ai:select-dsh-route'
export const IPC_AI_TEST_CONNECTION = 'ai:test-connection'
export const IPC_AI_SET_API_KEY = 'ai:set-api-key'
export const IPC_AI_DELETE_API_KEY = 'ai:delete-api-key'
export const IPC_AI_CHAT = 'ai:chat'
export const IPC_AI_CHAT_STREAM = 'ai:chat-stream'
export const IPC_AI_OAUTH_LOGIN = 'ai:oauth-login'
export const IPC_AI_ADD_CUSTOM_MODEL = 'ai:add-custom-model'
export const IPC_AI_DEL_CUSTOM_MODEL = 'ai:del-custom-model'
export const IPC_AI_UPDATE_CUSTOM_MODEL = 'ai:update-custom-model'

// ===== 本地模型 (Ollama) =====
export const IPC_OLLAMA_DETECT = 'ollama:detect'
export const IPC_OLLAMA_START_SERVE = 'ollama:start-serve'
export const IPC_OLLAMA_STOP_SERVE = 'ollama:stop-serve'
export const IPC_OLLAMA_LIST_MODELS = 'ollama:list-models'
export const IPC_OLLAMA_PULL_MODEL = 'ollama:pull-model'
export const IPC_OLLAMA_DELETE_MODEL = 'ollama:delete-model'
// 主→渲染: 下载进度推送
export const IPC_OLLAMA_PULL_PROGRESS = 'ollama:pull-progress'

// ===== Agent =====
export const IPC_AGENT_LIST = 'agent:list'
export const IPC_AGENT_GET = 'agent:get'
export const IPC_AGENT_UPDATE = 'agent:update'
export const IPC_AGENT_TOGGLE = 'agent:toggle'
export const IPC_AGENT_SET_SOUL = 'agent:set-soul'
export const IPC_AGENT_SET_RULES = 'agent:set-rules'
export const IPC_AGENT_RUN_MANUAL = 'agent:run-manual'
export const IPC_AGENT_STATUS_UPDATE = 'agent:status-update'
export const IPC_AGENT_ABORT = 'agent:abort'

// ===== EAA 核心 =====
export const IPC_EAA_INFO = 'eaa:info'
export const IPC_EAA_SCORE = 'eaa:score'
export const IPC_EAA_RANKING = 'eaa:ranking'
export const IPC_EAA_REPLAY = 'eaa:replay'
export const IPC_EAA_ADD_EVENT = 'eaa:add-event'
export const IPC_EAA_REVERT_EVENT = 'eaa:revert-event'
export const IPC_EAA_HISTORY = 'eaa:history'
export const IPC_EAA_SEARCH = 'eaa:search'
export const IPC_EAA_RANGE = 'eaa:range'
export const IPC_EAA_TAG = 'eaa:tag'
export const IPC_EAA_STATS = 'eaa:stats'
export const IPC_EAA_VALIDATE = 'eaa:validate'
export const IPC_EAA_EXPORT = 'eaa:export'
export const IPC_EAA_LIST_STUDENTS = 'eaa:list-students'
export const IPC_EAA_ADD_STUDENT = 'eaa:add-student'
export const IPC_EAA_DELETE_STUDENT = 'eaa:delete-student'
export const IPC_EAA_SET_STUDENT_META = 'eaa:set-student-meta'
export const IPC_EAA_IMPORT = 'eaa:import'
export const IPC_EAA_CODES = 'eaa:codes'
export const IPC_EAA_DOCTOR = 'eaa:doctor'
export const IPC_EAA_SUMMARY = 'eaa:summary'
export const IPC_EAA_DASHBOARD = 'eaa:dashboard'
export const IPC_EAA_EXPORT_FORMATS = 'eaa:export-formats'
// 清空 EAA 读缓存（「刷新」按钮调用，确保下次读取重新 spawn 拉取最新数据）
export const IPC_EAA_INVALIDATE_CACHE = 'eaa:invalidate-cache'

// ===== 实验室台账 (eaa-lab) =====
export const IPC_LAB_GET = 'lab:get'
export const IPC_LAB_INIT = 'lab:init'
export const IPC_LAB_UPSERT_ITEM = 'lab:upsert-item'
export const IPC_LAB_ITEM_DELETE = 'lab:item-delete'
export const IPC_LAB_CHECK_EXPERIMENT = 'lab:check-experiment'
export const IPC_LAB_IMPORT_PREVIEW = 'lab:import-preview'
export const IPC_LAB_IMPORT_APPLY = 'lab:import-apply'
export const IPC_LAB_CHANGES = 'lab:changes'
export const IPC_LAB_UNDO = 'lab:undo'
export const IPC_LAB_EXPORT = 'lab:export'
// 实验申请(台账之外的流程数据;apply-share 要经中继签发一次性链接,仅桌面端)
export const IPC_LAB_APPLICATIONS = 'lab:applications'
export const IPC_LAB_APPLICATION_DECIDE = 'lab:application-decide'
export const IPC_LAB_APPLICATION_DELETE = 'lab:application-delete'
export const IPC_LAB_APPLY_SHARE = 'lab:apply-share'
/** 主 → 渲染层推送:申请有新提交 / 审批 / 删除 */
export const IPC_LAB_APPLICATIONS_CHANGED = 'lab:applications:changed'

// ===== 隐私引擎 =====
export const IPC_PRIVACY_INIT = 'privacy:init'
export const IPC_PRIVACY_LOAD = 'privacy:load'
export const IPC_PRIVACY_LIST = 'privacy:list'
export const IPC_PRIVACY_ADD = 'privacy:add'
export const IPC_PRIVACY_DRYRUN = 'privacy:dryrun'
export const IPC_PRIVACY_BACKUP = 'privacy:backup'
export const IPC_PRIVACY_LOCK = 'privacy:lock'
export const IPC_PRIVACY_STATUS = 'privacy:status'

// ===== 定时任务 =====
export const IPC_CRON_LIST = 'cron:list'
export const IPC_CRON_ADD = 'cron:add'
export const IPC_CRON_UPDATE = 'cron:update'
export const IPC_CRON_REMOVE = 'cron:remove'
export const IPC_CRON_TOGGLE = 'cron:toggle'
export const IPC_CRON_RUN_NOW = 'cron:run-now'
export const IPC_CRON_GET_LOGS = 'cron:get-logs'
export const IPC_CRON_STATUS_UPDATE = 'cron:status-update'

// ===== 技能 =====
export const IPC_SKILL_LIST = 'skill:list'
export const IPC_SKILL_GET = 'skill:get'
export const IPC_SKILL_SAVE = 'skill:save'
export const IPC_SKILL_DELETE = 'skill:delete'

// ===== MCP (Model Context Protocol) =====
export const IPC_MCP_LIST = 'mcp:list'
export const IPC_MCP_CONNECT = 'mcp:connect'
export const IPC_MCP_DISCONNECT = 'mcp:disconnect'
export const IPC_MCP_LIST_TOOLS = 'mcp:list-tools'
export const IPC_MCP_TEST = 'mcp:test'
export const IPC_MCP_ADD = 'mcp:add'
export const IPC_MCP_UPDATE = 'mcp:update'
export const IPC_MCP_REMOVE = 'mcp:remove'

// ===== 设置 =====
export const IPC_SETTINGS_GET = 'settings:get'
export const IPC_SETTINGS_SET = 'settings:set'
export const IPC_SETTINGS_RESET = 'settings:reset'

// ===== 系统 =====
// ── 记忆管理(memory:*): 查看/删除各 agent 长期记忆(R2+ 记忆透明化) ──
export const IPC_MEMORY_LIST = 'memory:list'
export const IPC_MEMORY_DELETE_ENTRY = 'memory:delete-entry'
export const IPC_MEMORY_CLEAR = 'memory:clear'

export const IPC_REPORTS_LIST = 'reports:list'
export const IPC_REPORTS_READ = 'reports:read'
export const IPC_REPORTS_DOWNLOAD = 'reports:download'
export const IPC_SYS_OPEN_DIALOG = 'sys:open-dialog'
export const IPC_SYS_SAVE_DIALOG = 'sys:save-dialog'
export const IPC_SYS_GET_PATH = 'sys:get-path'
/** R2-16: 版本号单一来源(About 页不再硬编码,发版零漂移) */
export const IPC_SYS_GET_VERSION = 'sys:get-version'
/** 底层运行时版本(dsh/dsh-im/electron)，About 页从主进程单一来源读取 */
export const IPC_SYS_GET_RUNTIME_VERSIONS = 'sys:get-runtime-versions'
export const IPC_SYS_CHECK_UPDATE = 'sys:check-update'
export const IPC_SYS_READ_FILE = 'sys:read-file'
// 重启应用(备份恢复后数据文件已替换,需重启进程重新加载)
export const IPC_SYS_RESTART_APP = 'sys:restart-app'
/** 出厂重置：清空班级/学生/对话/设置/密钥，调用后应 relaunch */
export const IPC_SYS_FACTORY_RESET = 'sys:factory-reset'
// ===== 自动更新 (M31, electron-updater) =====
// 触发下载新版本安装包(sha512 校验由 electron-updater 内置)
export const IPC_SYS_DOWNLOAD_UPDATE = 'sys:download-update'
// 下载完成后退出并运行安装器(NSIS)
export const IPC_SYS_INSTALL_UPDATE = 'sys:install-update'
// 主→渲染: 下载进度/完成/错误推送
export const IPC_SYS_UPDATE_PROGRESS = 'sys:update-progress'

// ===== 数据备份/恢复 =====
// 弹保存对话框 → 打包核心数据为 zip 写到用户选择的位置
export const IPC_BACKUP_CREATE_DIALOG = 'backup:create-dialog'
// 弹选择 zip 对话框 → 校验 manifest → 恢复前安全备份 → 替换数据文件(danger)
export const IPC_BACKUP_RESTORE_DIALOG = 'backup:restore-dialog'
// 列出 {userData}/backups/ 下的自动备份
export const IPC_BACKUP_LIST_AUTO = 'backup:list-auto'
// 删除一个自动备份文件
export const IPC_BACKUP_DELETE_AUTO = 'backup:delete-auto'

// ===== 学生档案 =====
export const IPC_PROFILE_GET = 'profile:get'
export const IPC_PROFILE_SET = 'profile:set'

// ===== 学业管理 (Academics) =====
export const IPC_ACADEMIC_GET_CONFIG = 'academic:get-config'
export const IPC_ACADEMIC_LIST_EXAMS = 'academic:list-exams'
export const IPC_ACADEMIC_CREATE_EXAM = 'academic:create-exam'
export const IPC_ACADEMIC_DELETE_EXAM = 'academic:delete-exam'
export const IPC_ACADEMIC_GET_GRADES = 'academic:get-grades'
export const IPC_ACADEMIC_REMOVE_GRADES = 'academic:remove-grades'
export const IPC_ACADEMIC_BATCH_SET_GRADES = 'academic:batch-set-grades'
export const IPC_ACADEMIC_GET_CLASS_GRADES = 'academic:get-class-grades'

// ===== 学生 Excel 批量导入（M30，主进程解析不给 renderer 加 xlsx） =====
// 解析 Excel 返回预览行数据 + 冲突检测（重名/已存在学生）
export const IPC_STUDENTS_PARSE_EXCEL = 'students:parse-excel'
// 确认后逐条 add-student 导入（class_name 解析为 class_id 时联动 set-student-meta）
export const IPC_STUDENTS_IMPORT_EXCEL = 'students:import-excel'
// 导入进度事件（主进程 -> 渲染进程，串行 spawn 较慢时实时推送）
export const IPC_STUDENTS_IMPORT_PROGRESS = 'students:import-progress'
// 生成 Excel 导入模板（xlsx 在 main 侧动态构造，路径来自已有保存对话框 IPC）
export const IPC_STUDENTS_IMPORT_TEMPLATE = 'students:import-template'

// ===== AI 批改 (Grading) =====
export const IPC_GRADING_LIST = 'grading:list'
export const IPC_GRADING_GET = 'grading:get'
export const IPC_GRADING_CREATE = 'grading:create'
export const IPC_GRADING_UPDATE = 'grading:update'
export const IPC_GRADING_DELETE = 'grading:delete'
// 导入试卷扫描件(批次→拷贝进 files/<taskId>/,预览归组后 assign)
export const IPC_GRADING_IMPORT_PAPERS = 'grading:import-papers'
export const IPC_GRADING_ASSIGN_PAPER = 'grading:assign-paper'
export const IPC_GRADING_REMOVE_PAPER = 'grading:remove-paper'
// 多页归组人工合并(把 source 卷页面并入 anchor 卷;自动识别兜不住时教师指路)
export const IPC_GRADING_MERGE_PAPERS = 'grading:merge-papers'
// 教师复核结果落库
export const IPC_GRADING_SAVE_REVIEW = 'grading:save-review'
export const IPC_GRADING_SET_STATUS = 'grading:set-status'
// 启动 AI 批改(异步作业:立即返回,进度经 grading:progress 推送)
export const IPC_GRADING_RUN = 'grading:run'
// 重改指定试卷(覆盖上次 AI 结果与复核;异步作业,进度同上)
export const IPC_GRADING_REGRADE = 'grading:regrade'
// 中止进行中的批改
export const IPC_GRADING_ABORT = 'grading:abort'
// 主→渲染: 批改进度(每份试卷开始/完成/失败 + 整批 done)
export const IPC_GRADING_PROGRESS = 'grading:progress'
// 主→渲染: 批完汇报(收尾、定下任务状态、决定发不发布之后才发;ADR 0021)
export const IPC_GRADING_COMPLETED = 'grading:completed'
// 一键全包: 建任务 → 评分标准 → 导入 → 认人 → 开批(异步作业;ADR 0021)
export const IPC_GRADING_AUTOPILOT = 'grading:autopilot'
// 复核工作台读取试卷扫描件(base64 预览)
export const IPC_GRADING_READ_FILE = 'grading:read-paper-file'
// 发布批改结果进学业管线(ExamDef+GradeRecord,幂等)
export const IPC_GRADING_PUBLISH = 'grading:publish'
// 样卷识别→量规草稿(视觉模型,无状态:图片只读不拷贝,结果不落盘)
export const IPC_GRADING_EXTRACT_RUBRIC = 'grading:extract-rubric'
// 评分标准自动细化: 参考答案→逐题扣分点(纯文本模型,无状态不落盘)
export const IPC_GRADING_REFINE_RUBRIC = 'grading:refine-rubric'
// 日常作业换标准重批: 量规换成新的一份,清掉已有批改结果与复核,任务回到就绪
export const IPC_GRADING_REPLACE_RUBRIC = 'grading:replace-rubric'
// 从卷面手写姓名/编号识别归属(视觉模型;唯一命中才自动指派)
export const IPC_GRADING_IDENTIFY_PAPERS = 'grading:identify-papers'
// 套打回写: 全任务定位四点检测(CV→AI 自动链,结果落库)
export const IPC_GRADING_DETECT_QUADS = 'grading:detect-quads'
// 套打回写: 保存单份试卷四点(人工四点校正/复检结果)
export const IPC_GRADING_SAVE_QUADS = 'grading:save-quads'
// 套打回写: 保存纸张规格与试打校准
export const IPC_GRADING_SAVE_OVERLAY_PRINT = 'grading:save-overlay-print'
// 套打回写: 静默连打(参数写死 100%/无边距,根除驱动缩放风险)
export const IPC_GRADING_OVERLAY_SILENT_PRINT = 'grading:overlay-silent-print'
// 套打回写: 母版标定(样卷留档+模板逐题定位,Tier B)
export const IPC_GRADING_CALIBRATE_TEMPLATE = 'grading:calibrate-overlay-template'
// 成绩汇总 CSV 导出(渲染层保存对话框拿路径,主进程 builder+写盘)
export const IPC_GRADING_EXPORT_SUMMARY_CSV = 'grading:export-summary-csv'
// 逐页批注 PDF 直出(当前窗口 printToPDF;B5/8K/16K 走英寸自定义纸)
export const IPC_GRADING_EXPORT_ANNOTATED_PDF = 'grading:export-annotated-pdf'

// ===== 班级管理（本地：存档/删除） =====
export const IPC_CLASS_LIST = 'class:list'
export const IPC_CLASS_CREATE = 'class:create'
export const IPC_CLASS_UPDATE = 'class:update'
export const IPC_CLASS_ARCHIVE = 'class:archive'
export const IPC_CLASS_RESTORE = 'class:restore'
export const IPC_CLASS_DELETE = 'class:delete'
// 调班：批量把学生分入班级（联动 EAA set-student-meta）
export const IPC_CLASS_ASSIGN = 'class:assign'
// 调班进度事件（主进程 -> 渲染进程，串行 spawn 较慢时实时推送）
export const IPC_CLASS_ASSIGN_PROGRESS = 'class:assign-progress'

// ===== 对话持久化 =====
export const IPC_CHAT_SAVE_MESSAGE = 'chat:save-message'
export const IPC_CHAT_LOAD_MESSAGES = 'chat:load-messages'
export const IPC_CHAT_DELETE_SESSION = 'chat:delete-session'
export const IPC_CHAT_LIST_SESSIONS = 'chat:list-sessions'
// R2+: 会话重命名(自动起名用 — 首条消息派生标题)
export const IPC_CHAT_RENAME_SESSION = 'chat:rename-session'

// ===== 飞书 =====
// arch-P0-1 修复：原硬编码字符串，迁入共享常量
export const IPC_FEISHU_TEST = 'feishu:test'
export const IPC_FEISHU_BITABLE = 'feishu:bitable'
export const IPC_FEISHU_STATUS = 'feishu:status'
// 飞书长连接机器人:启动/停止/状态查询 + 状态推送(主→渲染)
// 网络诊断:排查飞书远程访问连接问题
export const IPC_FEISHU_DIAGNOSE = 'feishu:diagnose'
// ===== 消息频道(连接中心,阶段 1 频道化) =====
// 渠道目录/启停/测试连接 + 状态推送(主→渲染,renderer 与 WebUI 共用)
export const IPC_CHANNELS_LIST = 'channels:list'
export const IPC_CHANNELS_START = 'channels:start'
export const IPC_CHANNELS_STOP = 'channels:stop'
export const IPC_CHANNELS_TEST = 'channels:test'
export const IPC_CHANNELS_STATUS_UPDATE = 'channels:status-update'
export const IPC_CHANNELS_BEGIN_LOGIN = 'channels:begin-login'
export const IPC_CHANNELS_POLL_LOGIN = 'channels:poll-login'
export const IPC_CHANNELS_CANCEL_LOGIN = 'channels:cancel-login'
// 连接中心嵌入 dsh-im：拉起 web profile 并返回带 token 的根 URL
export const IPC_DSH_IM_OPEN = 'dsh-im:open'
export const IPC_DSH_IM_STATUS = 'dsh-im:status'
export const IPC_DSH_IM_STOP = 'dsh-im:stop'
export const IPC_DSH_IM_SHOW = 'dsh-im:show'
export const IPC_DSH_IM_HIDE = 'dsh-im:hide'
// 主进程里按了 Esc，让渲染层把连接中心面板收起来
export const IPC_DSH_IM_CLOSED = 'dsh-im:closed'
export const IPC_DSH_IM_PLUGIN_INSTALL = 'dsh-im:plugin-install'
export const IPC_DSH_IM_INSTALL = 'dsh-im:install'
// 连接中心启动阶段进度（依赖在线下载/插件安装/web 起动），面板显示状态用
export const IPC_DSH_IM_PROGRESS = 'dsh-im:progress'
// office 转 PDF 组件（libreoffice-kit 平台二进制 178MB，不随安装包分发）：
// 状态查询与手动安装（按需从 Release 资产下载补齐）
export const IPC_OFFICE_KIT_STATUS = 'office-kit:status'
export const IPC_OFFICE_KIT_INSTALL = 'office-kit:install'

// ===== 日志 =====
// arch-P0-1 修复：原硬编码字符串，迁入共享常量
export const IPC_LOG_LIST = 'log:list'
export const IPC_LOG_READ = 'log:read'
export const IPC_LOG_CLEAR = 'log:clear'
export const IPC_LOG_FILTER = 'log:filter'
export const IPC_LOG_SEARCH = 'log:search'
export const IPC_LOG_EXPORT_DIALOG = 'log:export-dialog'
// renderer→main 单向通知（ipcRenderer.send），不需要 ipcMain.handle
export const IPC_LOG_WRITE_RENDERER = 'log:write-renderer'

// ===== 系统（更新对话框扩展） =====
// 此前已被 sys-handlers.ts 引用但未在常量表中，补齐
export const IPC_SYS_SHOW_UPDATE_DIALOG = 'sys:show-update-dialog'
export const IPC_SYS_LIST_PRINTERS = 'sys:list-printers'
export const IPC_SYS_WEBUI_STATUS = 'sys:webui-status'
export const IPC_SYS_WEBUI_OPEN = 'sys:webui-open'
export const IPC_SYS_WEBUI_REGEN_TOKEN = 'sys:webui-regen-token'

// ===== 远程访问（仅桌面壳可用，remote-web 默认拒绝） =====
export const IPC_REMOTE_ACCESS_STATUS = 'remote:status'
export const IPC_REMOTE_ACCESS_START = 'remote:start'
export const IPC_REMOTE_ACCESS_STOP = 'remote:stop'
export const IPC_REMOTE_ACCESS_PAIR = 'remote:pair'
export const IPC_REMOTE_ACCESS_REVOKE = 'remote:revoke'
/** 中继账号登录(账号密码经 keystore 加密保存,token 只留主进程内存) */
export const IPC_REMOTE_ACCESS_LOGIN = 'remote:login'
export const IPC_REMOTE_ACCESS_LOGOUT = 'remote:logout'
/** 访问钥匙:生成(已有则不换)/ 取二维码内容 / 作废 */
export const IPC_REMOTE_ACCESS_KEY_CREATE = 'remote:key-create'
export const IPC_REMOTE_ACCESS_KEY_SHOW = 'remote:key-show'
export const IPC_REMOTE_ACCESS_KEY_REVOKE = 'remote:key-revoke'
/** 主 → 桌面端事件：对话工具触发了配对 / 生成访问钥匙，请电脑端弹出「远程控制」面板出示二维码 */
export const IPC_REMOTE_ACCESS_SHOW_PANEL = 'remote:show-panel'

/** 对话工具等待教师点击确认（主→渲染） */
export const IPC_TEACHER_CONFIRM_REQUEST = 'teacher-confirm:request'
/** 教师点了确认或取消（渲染→主）；第三个参数 true 是同时点了「这次剩下的也交给你」 */
export const IPC_TEACHER_CONFIRM_RESPOND = 'teacher-confirm:respond'
/** 列出这个连接在这个对话里已经交给 AI 的确认类型（渲染→主） */
export const IPC_TEACHER_CONFIRM_LIST_DELEGATIONS = 'teacher-confirm:list-delegations'
/** 收回这个连接在这个对话里的委托（渲染→主） */
export const IPC_TEACHER_CONFIRM_REVOKE = 'teacher-confirm:revoke-delegation'

/** dsh 运行时向教师提问（主→渲染，澄清类，非危险工具审批） */
export const IPC_AGENT_QUESTION_REQUEST = 'agent-question:request'
/** 教师作答或取消（渲染→主） */
export const IPC_AGENT_QUESTION_RESPOND = 'agent-question:respond'

/** 列出会话工作目录的产出文件 */
export const IPC_WORKSPACE_LIST = 'workspace:list-files'
/** 把会话产出文件另存为（教师选路径） */
export const IPC_WORKSPACE_SAVE_AS = 'workspace:save-as'
