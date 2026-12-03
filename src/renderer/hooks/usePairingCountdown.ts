// =============================================================
// usePairingCountdown — 配对二维码的倒计时时钟
// 远程访问分区与手机图标弹层共用:有未过期的配对载荷时每秒走一步,
// 过期或没有载荷时不留定时器。
// =============================================================

import { useEffect, useState } from 'react'
import { pairingSecondsLeft } from '../lib/remote-pairing'

export function usePairingCountdown(status: unknown): {
  /** 时钟当前值(毫秒);配合 pairingQrValue(status, now) 判断是否过期 */
  now: number
  /** 二维码剩余有效秒数;没有有效期信息时为 null */
  secondsLeft: number | null
} {
  const [now, setNow] = useState(() => Date.now())
  const secondsLeft = pairingSecondsLeft(status, now)
  const counting = secondsLeft !== null
  useEffect(() => {
    if (!counting) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [counting])
  return { now, secondsLeft }
}
