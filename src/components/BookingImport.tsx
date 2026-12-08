// ============================================================
// 导入预订的预览面板
//   选好导入文件后弹出：列出每一项会怎么处理（放进哪段交通、加到哪个城市的住宿），
//   确认后才写进手机。只会加进来，不会删除或替换其他数据。
// ============================================================

// 引入 React 钩子
import { useEffect, useState } from 'react'
// 引入导入工具
import { applyImport, planImport, type BookingFile, type ImportPlan } from '../lib/bookingImport'
// 引入交通方式图标
import { MODE_ICON } from '../pages/SegmentPage'
// 引入组件
import { Icon } from './Icon'
import { Sheet } from './Sheet'

// 读一个 JSON 文件（读不了就报错）
export async function readJsonFile(file: File): Promise<unknown> {
  try {
    // 读文字并解析
    return JSON.parse(await file.text())
  } catch {
    // 不是 JSON
    throw new Error('这个文件读不了，请选择 .json 文件')
  }
}

// 预览面板
export function BookingImport({ file, onClose, onDone }: { file: BookingFile; onClose: () => void; onDone: (count: number) => void }) {
  // 导入计划（加载中是 null）
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  // 出错提示
  const [error, setError] = useState<string | null>(null)
  // 正在导入时的进度文字
  const [busy, setBusy] = useState<string | null>(null)

  // 打开时算出计划
  useEffect(() => {
    // 防止关掉后还写状态
    let alive = true
    planImport(file)
      .then((p) => alive && setPlan(p))
      .catch((e: Error) => alive && setError(e.message))
    // 关掉时
    return () => {
      alive = false
    }
  }, [file])

  // 确认导入
  const onConfirm = async () => {
    // 还没算好
    if (!plan) return
    // 开始
    setBusy('正在导入…')
    setError(null)
    try {
      // 写入
      const n = await applyImport(plan, setBusy)
      // 完成
      onDone(n)
    } catch (e) {
      // 出错（事务会整体撤销，手机里的数据不变）
      setError(`导入失败，手机里的数据没有改动：${(e as Error).message}`)
      setBusy(null)
    }
  }

  // 面板
  return (
    <Sheet
      title="导入预订"
      onClose={busy ? () => {} : onClose}
      footer={
        <button onClick={onConfirm} disabled={!plan || !!busy || plan.rows.length === 0} className="flex h-12 w-full items-center justify-center rounded-2xl bg-ink text-[15px] text-paper disabled:opacity-50">
          {busy ?? (plan ? `导入 ${plan.rows.length} 项` : '正在读取…')}
        </button>
      }
    >
      {/* 说明 */}
      {plan && (
        <p className="rounded-xl bg-oat px-3 py-2 text-[12px] leading-relaxed text-muted">
          导入到「{plan.trip.name}」。只会把下面这些加进来，不会删除或替换手机里的其他数据；同一个文件导入两次也不会重复。
        </p>
      )}
      {/* 出错 */}
      {error && <p className="mt-3 rounded-xl bg-accent-soft px-3 py-2 text-[13px] leading-relaxed text-accent">{error}</p>}
      {/* 每一项 */}
      <ul className="mt-3 flex flex-col gap-2">
        {plan?.rows.map((r) => (
          <li key={r.item.key} className="flex gap-3 rounded-2xl border border-line p-3">
            {/* 图标 */}
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-oat">
              <Icon name={r.item.type === 'stay' ? 'bed' : MODE_ICON[r.item.mode]} size={15} />
            </span>
            {/* 文字 */}
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-medium break-words">{r.title}</span>
              {r.detail && <span className="block text-[12px] text-muted">{r.detail}</span>}
              <span className={`mt-1 block text-[12px] leading-relaxed ${r.warn ? 'text-accent' : 'text-sage'}`}>{r.action}</span>
            </span>
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
