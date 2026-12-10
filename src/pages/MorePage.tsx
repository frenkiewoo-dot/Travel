// ============================================================
// 更多：使用说明、我的旅行、本次旅行、旅行手册、常用链接、备份与恢复、外观设置、数据存储状态、建设进度
// ============================================================

// 引入 React 钩子
import { useEffect, useState } from 'react'
// 引入路由链接
import { Link } from 'react-router-dom'
// 引入实时查询和数据库
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/db'
// 引入主题工具
import { setThemePref, useThemePref, type ThemePref } from '../lib/theme'
// 引入图标
import { Icon } from '../components/Icon'
// 引入备份时间
import { backupAgeText, useLastBackup } from './BackupPage'
// 引入手动更新
import { checkForUpdate, takeJustUpdated, versionText } from '../lib/appUpdate'
// 引入收件箱（Claude 发来的预订）
import { checkInbox, clearInboxNotice, receivingCode, SEEN_SETTING, useInboxNotice } from '../lib/inbox'

// 建设计划（每一步做什么）
const PLAN: { step: number; title: string; done: boolean }[] = [
  { step: 1, title: '地图首页、今日旅程、未来旅程', done: true },
  { step: 2, title: '地图：搜索、图钉、路线、App 内逐路口导航', done: true },
  { step: 3, title: '行程编辑、城市详情（酒店 / 景点）', done: true },
  { step: 4, title: '日程安排、城际与市内交通', done: true },
  { step: 5, title: '票夹（车票离线查看、全屏二维码）', done: true },
  { step: 6, title: '预算、常用链接、导出 / 导入备份', done: true },
  { step: 7, title: '推荐青旅和景点、圣诞期间开放情况', done: true },
  { step: 8, title: '使用说明、电脑上测试、交付', done: true },
  { step: 9, title: '相册、多次旅行、旅行手册', done: true },
  { step: 10, title: '天气、汇率换算、市内交通查路线、长按路线、已删除的旅行', done: true },
]

// 主题选项
const THEMES: { value: ThemePref; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

// 页面组件
export default function MorePage() {
  // 当前主题偏好
  const pref = useThemePref()
  // 上次备份时间
  const lastBackup = useLastBackup()
  // 已删除的旅行数量
  const trashCount = useLiveQuery(async () => (await db.trips.toArray()).filter((t) => t.deletedAt).length)
  // 是否已获得持久存储
  const [persisted, setPersisted] = useState<boolean | null>(null)
  // 正在检查 / 下载更新
  const [updating, setUpdating] = useState(false)
  // 更新结果提示（刚更新完重新载入时，显示“已更新”）
  const [updateMsg, setUpdateMsg] = useState<{ ok: boolean; text: string } | null>(() =>
    takeJustUpdated() ? { ok: true, text: `已更新到最新版本（${versionText()}）。你的行程、车票、照片都还在。` } : null,
  )

  // 这台手机的接收码（打开页面时先准备好，点「复制」时马上能复制）
  const [code, setCode] = useState<string | null>(null)
  // 复制结果：ok = 复制好了；fail = 复制不了，显示出来让你自己选
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null)
  // 已经收到过几份
  const received = useLiveQuery(async () => (((await db.settings.get(SEEN_SETTING))?.value as string[] | undefined) ?? []).length)
  // 刚收到的新预订（几项）
  const inboxNotice = useInboxNotice()

  // 打开页面时准备接收码
  useEffect(() => {
    receivingCode()
      .then(setCode)
      .catch(() => setCode(null))
  }, [])

  // 复制接收码
  const onCopy = async () => {
    // 还没准备好
    if (!code) return
    try {
      // 复制到剪贴板
      await navigator.clipboard.writeText(code)
      setCopied('ok')
    } catch {
      // 复制不了：显示出来，长按自己复制
      setCopied('fail')
    }
  }

  // 点更新按钮
  const onUpdate = async () => {
    // 正在更新时不重复点
    if (updating) return
    setUpdating(true)
    setUpdateMsg({ ok: true, text: '正在检查更新…' })
    // 检查并更新
    const r = await checkForUpdate((text) => setUpdateMsg({ ok: true, text }))
    // 有新版本：页面马上会重新载入，保持“正在下载”的状态
    if (r === 'updated') return
    // 其他结果
    if (r === 'latest') {
      // App 已经是最新：再看看有没有 Claude 发来的新预订
      setUpdateMsg({ ok: true, text: '正在检查有没有新的预订…' })
      const inbox = await checkInbox()
      setUpdating(false)
      // 结果文字
      const extra =
        inbox.items > 0
          ? `收到 ${inbox.items} 项新预订，已经加进票夹。`
          : inbox.otherKey > 0
            ? '有发给旧接收码的预订，这台手机解不开：请把下面的接收码重新发给 Claude。'
            : '没有新的预订。'
      setUpdateMsg({ ok: inbox.status === 'ok' && inbox.otherKey === 0, text: `已经是最新版本（${versionText()}）。${inbox.status === 'error' ? '检查预订时出错了，过一会儿再试。' : extra}` })
      return
    }
    setUpdating(false)
    if (r === 'offline') setUpdateMsg({ ok: false, text: '没有网络，连上网再点一次。' })
    else setUpdateMsg({ ok: false, text: '检查更新失败，过一会儿再试。' })
  }

  // 打开页面时查询存储状态
  useEffect(() => {
    // 浏览器支持才查询
    navigator.storage?.persisted?.().then(setPersisted)
  }, [])

  // 页面内容
  return (
    <div className="h-full overflow-y-auto bg-paper px-5 pt-[max(env(safe-area-inset-top),24px)] pb-8">
      {/* 标题 + 右上角更新按钮 */}
      <div className="flex items-end justify-between">
        <div>
          {/* 斜体小标题 */}
          <div className="font-serif text-[16px] italic text-muted">Réglages</div>
          {/* 标题 */}
          <h1 className="mt-1 text-[28px] font-semibold">更多</h1>
        </div>
        {/* 更新 App：拿到最新的功能，数据不动 */}
        <button
          onClick={onUpdate}
          disabled={updating}
          aria-label="更新 App"
          className="mb-0.5 flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[14px] disabled:opacity-60"
        >
          <Icon name="refresh" size={17} className={updating ? 'animate-spin' : ''} />
          更新
        </button>
      </div>
      {/* 更新结果 */}
      {updateMsg && (
        <p role="status" className={`mt-3 rounded-xl px-3 py-2 text-[13px] leading-relaxed ${updateMsg.ok ? 'bg-sage-soft text-sage' : 'bg-accent-soft text-accent'}`}>
          {updateMsg.text}
        </p>
      )}
      {/* 刚收到 Claude 发来的预订 */}
      {inboxNotice && (
        <Link to="/tickets" onClick={() => clearInboxNotice()} className="mt-3 flex items-center gap-2 rounded-xl bg-sage-soft px-3 py-2.5 text-[13px] text-sage">
          <Icon name="ticket" size={16} className="shrink-0" />
          <span className="flex-1">Claude 发来的 {inboxNotice} 项预订已经加进票夹</span>
          <span className="shrink-0 underline underline-offset-2">去看看</span>
        </Link>
      )}

      {/* Claude 发来的预订：接收码 */}
      <section className="mt-3 rounded-2xl border border-line bg-card p-4">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="ticket" size={17} />
          Claude 发来的预订
        </h2>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
          把机票、订房截图发给 Claude，它整理好后加密放到网站上，只有这台手机能解开。你点右上角「更新」，就会自动加进票夹和城市的住宿里。
          {received ? ` 已经收到过 ${received} 次。` : ' 第一次用：点下面的按钮复制接收码，粘贴发给 Claude。'}
        </p>
        <button onClick={onCopy} disabled={!code} className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-line-strong text-[14px] disabled:opacity-50">
          {copied === 'ok' ? '已复制接收码' : '复制接收码'}
        </button>
        {copied === 'ok' && <p className="mt-2 text-[12px] leading-relaxed text-sage">已复制。到和 Claude 的对话里粘贴发给它就行（接收码不是密码，发出去没关系）。</p>}
        {copied === 'fail' && code && (
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            复制不了，请长按下面的文字全选复制：
            <span className="mt-1 block rounded-lg bg-oat px-2 py-1.5 font-mono text-[11px] break-all text-ink select-all">{code}</span>
          </p>
        )}
      </section>

      {/* 使用说明（放在最上面，第一次用先看这个） */}
      <Link to="/guide" className="mt-5 flex items-center gap-3 rounded-2xl bg-ink p-4 text-paper">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-paper/15">
          <Icon name="question" size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">使用说明</span>
          <span className="block text-[12px] opacity-75">每个功能怎么用 · 都配了例子</span>
        </span>
        <Icon name="chevronRight" size={16} className="shrink-0 opacity-75" />
      </Link>

      {/* 我的旅行 */}
      <Link to="/trips" className="mt-3 flex items-center justify-between rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="plane" size={17} />
          我的旅行
        </span>
        <span className="flex items-center gap-1 text-[12px] text-muted">
          新建 · 切换 · 以前的旅行
          <Icon name="chevronRight" size={15} />
        </span>
      </Link>

      {/* 本次旅行入口 */}
      <Link to="/trip" className="mt-3 flex items-center justify-between rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="trip" size={17} />
          本次旅行
        </span>
        <span className="flex items-center gap-1 text-[12px] text-muted">
          目的地 · 机票 · 住宿
          <Icon name="chevronRight" size={15} />
        </span>
      </Link>

      {/* 旅行手册 */}
      <Link to="/carnet" className="mt-3 flex items-center justify-between rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="book" size={17} />
          旅行手册
        </span>
        <span className="flex items-center gap-1 text-[12px] text-muted">
          一页看完 · 可打印
          <Icon name="chevronRight" size={15} />
        </span>
      </Link>

      {/* 常用链接 */}
      <Link to="/links" className="mt-3 flex items-center justify-between rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="link" size={17} />
          常用链接
        </span>
        <span className="flex items-center gap-1 text-[12px] text-muted">
          交通 · 地图 · 订房
          <Icon name="chevronRight" size={15} />
        </span>
      </Link>

      {/* 备份与恢复 */}
      <Link to="/backup" className="mt-3 flex items-center justify-between rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="download" size={17} />
          备份与恢复
        </span>
        <span className={`flex items-center gap-1 text-[12px] ${!lastBackup || Date.now() - lastBackup > 7 * 86400000 ? 'text-accent' : 'text-muted'}`}>
          {backupAgeText(lastBackup)}
          <Icon name="chevronRight" size={15} />
        </span>
      </Link>

      {/* 已删除的旅行 */}
      <Link to="/trash" className="mt-3 flex items-center justify-between rounded-2xl border border-line bg-card p-4">
        <span className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="trash" size={17} />
          已删除的旅行
        </span>
        <span className="flex items-center gap-1 text-[12px] text-muted">
          {trashCount ? `${trashCount} 次旅行 · 可恢复` : '没有'}
          <Icon name="chevronRight" size={15} />
        </span>
      </Link>

      {/* 外观 */}
      <section className="mt-3 rounded-2xl border border-line bg-card p-4">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon name="moon" size={17} />
          外观
        </h2>
        {/* 三选一的分段按钮 */}
        <div role="radiogroup" aria-label="外观" className="mt-3 flex gap-1 rounded-xl bg-oat p-1">
          {THEMES.map((t) => (
            <button
              key={t.value}
              role="radio"
              aria-checked={pref === t.value}
              onClick={() => setThemePref(t.value)}
              className={`h-10 flex-1 rounded-lg text-[13px] ${pref === t.value ? 'bg-card font-medium shadow-sm' : 'text-muted'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </section>

      {/* 数据存储 */}
      <section className="mt-3 rounded-2xl border border-line bg-card p-4">
        <h2 className="text-[15px] font-semibold">数据存储</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-muted">
          所有数据只存在这台设备的浏览器里，不会上传。
          {persisted === true && ' 已开启持久存储，系统不会自动清理。'}
          {persisted === false && ' 建议定期在「备份与恢复」里导出备份。'}
        </p>
      </section>

      {/* 建设进度 */}
      <section className="mt-3 rounded-2xl border border-line bg-card p-4">
        <h2 className="text-[15px] font-semibold">建设进度</h2>
        <ol className="mt-3 flex flex-col gap-2.5">
          {PLAN.map((p) => (
            <li key={p.step} className="flex items-start gap-3 text-[14px]">
              {/* 步骤编号：完成的用绿色 */}
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold ${p.done ? 'bg-sage-soft text-sage' : 'bg-oat text-muted'}`}
              >
                {p.step}
              </span>
              {/* 步骤内容 */}
              <span className={p.done ? '' : 'text-muted'}>{p.title}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* 当前版本 */}
      <p className="mt-5 text-center text-[11px] leading-relaxed text-muted">
        当前版本：{versionText()} · 点右上角「更新」拿到最新功能，手机里的数据不会动
      </p>

      {/* 版权说明 */}
      <p className="mt-2 text-center text-[11px] leading-relaxed text-muted">
        地图数据 © OpenStreetMap 贡献者 · 地图服务 OpenFreeMap
        <br />
        步行路线 OSRM / FOSSGIS · 地点搜索 Photon / komoot
        <br />
        公交时间 Transitous（MOTIS，社区运营）
      </p>
    </div>
  )
}
