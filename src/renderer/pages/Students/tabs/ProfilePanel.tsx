// =============================================================
// 档案选项卡的外壳 — 档案没加载成功时不进编辑表单
//
// batch253:profile.get 失败(或还没落定)时 useStudentProfileData 给出的 profileData 是 {}。
// 以前 StudentProfile 照样渲染 ProfileTab,表单用 {} 播种:教师改一个字段保存,表单里的班级
// 为空 → 同步成「清掉 EAA 班级」,学生从班里消失;而加载失败这件事页面上没有任何提示。
// =============================================================

import type { EAAStudent, StudentProfileData } from '@shared/types'
import { Button } from '../../../components/Button'
import { useT } from '../../../i18n'
import type { ProfileLoadState } from '../hooks/useStudentProfileData'
import { ProfileTab } from './ProfileTab'

export function ProfilePanel({
  student,
  profileData,
  state,
  error,
  onRetry,
  onUpdate,
}: {
  student: EAAStudent
  profileData: StudentProfileData
  state: ProfileLoadState
  error?: Error
  onRetry: () => void
  onUpdate: () => void
}) {
  const { t } = useT()
  if (state === 'error') {
    return (
      <div className="space-y-2" role="alert">
        <p className="text-sm text-red-500">
          {t('page.students.profile.loadFailed', '档案加载失败，为避免误保存已暂停编辑。请重试。')}
        </p>
        {error?.message && <p className="text-xs text-gray-400">{error.message}</p>}
        <Button variant="secondary" onClick={onRetry}>
          {t('common.retry', '重试')}
        </Button>
      </div>
    )
  }
  if (state === 'loading') {
    return <p className="text-sm text-gray-400">{t('common.loading', '加载中...')}</p>
  }
  return <ProfileTab student={student} profileData={profileData} onUpdate={onUpdate} />
}
