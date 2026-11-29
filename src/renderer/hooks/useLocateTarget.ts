// =============================================================
// useLocateTarget — 从查询参数定位一条记录(全局搜索 / 通知 / 排行榜跳转)
//
// 收口 useAgentsData / ClassesPage / useStudentList 三处手写的同一段 effect
// (batch262:三份拷贝带着同一个毛病 —— 「没在加载 + 空列表」时把参数清掉)。
//
// ?<param>=<id> 只在列表成功拿到之后才被消费:
//   - 还在加载、或列表还没成功拿到过(ready 为假):参数原样留着,等下一次成功。
//     拉取失败(数据引擎没起来 / IPC 抛错 / 失败信封)之后的那份空列表,
//     与「真的没有数据」长得一样 —— 这时候清掉参数,用户点刷新拿到列表后
//     就不会再选中,这次跳转静默丢失。
//   - 拿到了:找得到 → onLocate;找不到(包括列表为空)→ onMissing;两种情况都清掉
//     全部查询参数(与原来三处的行为一致)
// 回调与匹配函数经 ref 读最新的一份:调用点每次渲染传新函数,不该让 effect 重跑。
// =============================================================

import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'

export interface LocateTargetOptions<T> {
  /** 查询参数名,如 entity_id */
  param: string
  /** 列表还在加载 */
  loading: boolean
  /** 列表成功拿到过(为假时不消费参数) */
  ready: boolean
  items: T[]
  /** 这一条是不是参数指的那一条 */
  match: (item: T, targetId: string) => boolean
  /** 找到了:交出那一条;第二个参数是定位那一刻的查询参数(比如同行的 tab) */
  onLocate: (item: T, searchParams: URLSearchParams) => void
  /** 列表拿到了却没有这一条;不传就不出声 */
  onMissing?: (targetId: string) => void
}

export function useLocateTarget<T>(options: LocateTargetOptions<T>): void {
  const { param, loading, ready, items } = options
  const [searchParams, setSearchParams] = useSearchParams()
  const targetId = searchParams.get(param)

  const latest = useRef(options)
  latest.current = options

  useEffect(() => {
    if (!targetId || loading || !ready) return
    const { match, onLocate, onMissing } = latest.current
    const found = items.find((item) => match(item, targetId))
    setSearchParams({}, { replace: true })
    if (found) onLocate(found, searchParams)
    else onMissing?.(targetId)
  }, [targetId, loading, ready, items, searchParams, setSearchParams])
}
