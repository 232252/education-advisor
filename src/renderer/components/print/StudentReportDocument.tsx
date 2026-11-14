// =============================================================
// StudentReportDocument — 学生综合报告(打印版式)
// 纯展示组件,数据全部由调用方传入;只使用浅色显式样式,
// 不含 dark: 变体,保证任何主题下打印输出一致。
// 隐私: 身份证/手机号在报告中部分脱敏。
// =============================================================

import { maskIdCard as maskIdCardShared, maskPhone as maskPhoneShared } from '@shared/id-card'
import { useT } from '../../i18n'
import { examGradeRows, fmtDate, printStamp, SectionTitle, StatBox } from './primitives'
import type { ReportDocumentBaseProps } from './report-document-props'

// 脱敏统一走 shared/id-card 权威实现(按长度计算星号、全角归一),
// 不再本地重复(旧版硬编码 11 星,15 位旧证会输出 18 字符)。
// String() 归一防历史脏数据: 写入边界校验前的 number 电话不得让打印崩溃。
/** 手机号脱敏: 保留前3后4;空值显示 — */
function maskPhone(phone?: string): string {
  if (phone === undefined || phone === null || phone === '') return '—'
  return maskPhoneShared(String(phone)) || '—'
}

/** 身份证脱敏: 保留前4后3;空值显示 — */
function maskIdCard(id?: string): string {
  if (id === undefined || id === null || id === '') return '—'
  return maskIdCardShared(String(id)) || '—'
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex text-xs leading-6">
      <span className="text-gray-500 w-16 flex-shrink-0">{label}</span>
      <span className="text-gray-900 font-medium">{value}</span>
    </div>
  )
}

interface StudentReportDocumentProps extends ReportDocumentBaseProps {
  /** 报告展示的最近事件条数上限 */
  recentEventLimit?: number
}

export function StudentReportDocument({
  studentName,
  classId,
  score,
  profileData,
  events,
  grades,
  exams,
  subjects,
  recentEventLimit = 20,
  generatedAt = new Date(),
}: StudentReportDocumentProps) {
  const { t } = useT()
  const stamp = printStamp(generatedAt)

  // 近期事件: 有效的优先,按时间倒序,截取上限
  const recentEvents = [...events]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, recentEventLimit)

  // 成绩: 按考试日期倒序;AI 批改发布的考试(scope=ai-grading)科目是题目名,
  // 映射不进固定科目矩阵,整行会全是「—」,不在本报告展示(档案「学业」页可见)
  const examRows = examGradeRows(grades, exams).filter((r) => r.exam.scope !== 'ai-grading')

  return (
    <div className="text-gray-900">
      {/* 报告头 */}
      <div className="flex items-end justify-between border-b-2 border-gray-900 pb-3">
        <div>
          <h1 className="text-xl font-bold tracking-wide">
            {t('print.studentReport.title', '学生综合报告')}
          </h1>
          <p className="text-xs text-gray-500 mt-1">
            {t('print.studentReport.subtitle', '操行表现与学业成绩汇总')}
          </p>
        </div>
        <div className="text-right text-[10px] text-gray-500 leading-4">
          <div>
            {t('print.generatedAt', '生成日期')}: {stamp}
          </div>
          <div>Education Advisor</div>
        </div>
      </div>

      {/* 一、基本信息 */}
      <SectionTitle>{t('print.studentReport.basicInfo', '基本信息')}</SectionTitle>
      <div className="grid grid-cols-2 gap-x-10">
        <InfoItem label={t('print.studentReport.name', '姓名')} value={studentName} />
        <InfoItem label={t('print.studentReport.class', '班级')} value={classId || '—'} />
        <InfoItem
          label={t('print.studentReport.gender', '性别')}
          value={profileData.gender || '—'}
        />
        <InfoItem
          label={t('print.studentReport.birthDate', '出生日期')}
          value={profileData.birthDate || '—'}
        />
        <InfoItem
          label={t('print.studentReport.parent', '家长')}
          value={profileData.parentName || '—'}
        />
        <InfoItem
          label={t('print.studentReport.parentPhone', '家长电话')}
          value={maskPhone(profileData.parentPhone)}
        />
        <InfoItem
          label={t('print.studentReport.idCard', '身份证号')}
          value={maskIdCard(profileData.idCard)}
        />
        <InfoItem
          label={t('print.studentReport.enrollment', '入学日期')}
          value={profileData.enrollmentDate || '—'}
        />
      </div>

      {/* 二、操行分概览 */}
      <SectionTitle>{t('print.studentReport.conduct', '操行分概览')}</SectionTitle>
      <div className="flex gap-3">
        <StatBox
          label={t('print.studentReport.currentScore', '当前分数')}
          value={score ? String(score.score) : '—'}
          accent
        />
        <StatBox
          label={t('print.studentReport.riskLevel', '风险等级')}
          value={score?.risk ?? '—'}
        />
        <StatBox
          label={t('print.studentReport.scoreChange', '近期变化')}
          value={score ? `${score.delta >= 0 ? '+' : ''}${score.delta}` : '—'}
        />
        <StatBox
          label={t('print.studentReport.eventCount', '事件总数')}
          value={score ? String(score.events_count) : String(events.length)}
        />
      </div>

      {/* 三、近期操行事件 */}
      <SectionTitle>
        {t('print.studentReport.recentEvents', '近期操行事件')}
        {recentEvents.length > 0 && (
          <span className="text-[10px] font-normal text-gray-500 ml-2">
            ({t('print.studentReport.latest', '最近')} {recentEvents.length}{' '}
            {t('print.studentReport.items', '条')})
          </span>
        )}
      </SectionTitle>
      {recentEvents.length === 0 ? (
        <p className="text-xs text-gray-400">{t('print.studentReport.noEvents', '暂无事件记录')}</p>
      ) : (
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-gray-100 text-gray-700">
              <th className="border border-gray-300 px-2 py-1.5 text-left font-medium w-[90px]">
                {t('print.studentReport.date', '日期')}
              </th>
              <th className="border border-gray-300 px-2 py-1.5 text-left font-medium w-[70px]">
                {t('print.studentReport.type', '类型')}
              </th>
              <th className="border border-gray-300 px-2 py-1.5 text-left font-medium">
                {t('print.studentReport.reason', '原因')}
              </th>
              <th className="border border-gray-300 px-2 py-1.5 text-right font-medium w-[60px]">
                {t('print.studentReport.delta', '分数变化')}
              </th>
              <th className="border border-gray-300 px-2 py-1.5 text-left font-medium">
                {t('print.studentReport.note', '备注')}
              </th>
            </tr>
          </thead>
          <tbody>
            {recentEvents.map((e) => (
              <tr key={e.event_id}>
                <td className="border border-gray-300 px-2 py-1 text-gray-600">
                  {fmtDate(e.timestamp)}
                </td>
                <td className="border border-gray-300 px-2 py-1 text-gray-600">
                  {e.event_type === 'ConductBonus'
                    ? t('print.studentReport.bonus', '加分')
                    : t('print.studentReport.deduct', '扣分')}
                </td>
                <td className="border border-gray-300 px-2 py-1">
                  <span className="text-gray-800">{e.reason_code}</span>
                  {e.reverted && (
                    <span className="ml-1 text-[10px] text-gray-400">
                      ({t('print.studentReport.reverted', '已撤销')})
                    </span>
                  )}
                </td>
                <td
                  className={`border border-gray-300 px-2 py-1 text-right font-mono ${
                    e.score_delta >= 0 ? 'text-green-700' : 'text-red-700'
                  }`}
                >
                  {e.score_delta >= 0 ? '+' : ''}
                  {e.score_delta}
                </td>
                <td className="border border-gray-300 px-2 py-1 text-gray-600">{e.note || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* 四、学业成绩 */}
      <SectionTitle>{t('print.studentReport.grades', '学业成绩')}</SectionTitle>
      {examRows.length === 0 ? (
        <p className="text-xs text-gray-400">{t('print.studentReport.noGrades', '暂无成绩记录')}</p>
      ) : (
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-gray-100 text-gray-700">
              <th className="border border-gray-300 px-2 py-1.5 text-left font-medium">
                {t('print.studentReport.exam', '考试')}
              </th>
              <th className="border border-gray-300 px-2 py-1.5 text-left font-medium w-[85px]">
                {t('print.studentReport.examDate', '日期')}
              </th>
              {subjects.map((s) => (
                <th
                  key={s.id}
                  className="border border-gray-300 px-2 py-1.5 text-center font-medium"
                >
                  {s.name}
                </th>
              ))}
              <th className="border border-gray-300 px-2 py-1.5 text-center font-medium w-[60px]">
                {t('print.studentReport.classRank', '班级排名')}
              </th>
            </tr>
          </thead>
          <tbody>
            {examRows.map(({ exam, records }) => {
              const bySubject = new Map(records.map((r) => [r.subjectId, r]))
              const firstRank = records.find((r) => r.classRank != null)?.classRank
              return (
                <tr key={exam.id}>
                  <td className="border border-gray-300 px-2 py-1 font-medium">{exam.name}</td>
                  <td className="border border-gray-300 px-2 py-1 text-gray-600">{exam.date}</td>
                  {subjects.map((s) => {
                    const g = bySubject.get(s.id)
                    return (
                      <td
                        key={s.id}
                        className="border border-gray-300 px-2 py-1 text-center font-mono"
                      >
                        {g?.score != null ? g.score : '—'}
                      </td>
                    )
                  })}
                  <td className="border border-gray-300 px-2 py-1 text-center font-mono">
                    {firstRank ?? '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      {/* 页脚 */}
      <div className="mt-8 pt-3 border-t border-gray-300 flex justify-between text-[10px] text-gray-400">
        <span>
          {t('print.studentReport.footer', '本报告由 Education Advisor 在本地生成，数据不出本机')}
        </span>
        <span>
          {studentName} · {stamp}
        </span>
      </div>
    </div>
  )
}
