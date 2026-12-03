import { eaaBridge } from '../../services/eaa-bridge'

/** 密码状态在执行期间发生变化时，禁止返回或缓存隐私数据。 */
export function privacyPasswordStateChanged(epoch: number, password?: string): boolean {
  if (eaaBridge.getPrivacyPasswordEpoch() === epoch) return false
  return !(password !== undefined && eaaBridge.hasPrivacyPassword(password))
}
