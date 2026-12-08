// ============================================================
// 手动更新 App（「更多」右上角的更新按钮）
//   - App 平时会在打开时自己检查新版本；这里是“现在就检查、有就马上换上”
//   - 只更新 App 本身（功能、页面、推荐内容），手机里的数据（行程、车票、照片……）完全不动
//   - 不需要、也千万不要删掉主屏幕图标重新添加（那样会把 App 里的数据一起删掉）
// ============================================================

// 当前版本：打包时间（ISO 时间，打包时由 vite.config.ts 写进来）
declare const __BUILD_TIME__: string

// 刚更新完、重新载入后要显示“已更新”的记号（存在这次打开的会话里）
const JUST_UPDATED_KEY = 'noel-justUpdated'

// 检查结果：updated = 有新版本，正在换上（马上会重新载入）；latest = 已经是最新；offline = 没网；error = 出错
export type UpdateResult = 'updated' | 'latest' | 'offline' | 'error'

// 当前版本的文字，例如 “12月8日 10:05”
export function versionText(): string {
  // 打包时间
  const d = new Date(__BUILD_TIME__)
  // 时间不对（不会发生，保险起见）
  if (Number.isNaN(d.getTime())) return __BUILD_TIME__
  // 两位数
  const p = (n: number) => String(n).padStart(2, '0')
  // 拼成中文（手机的当地时间）
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 重新载入页面，并记下“刚更新完”
function reloadAsUpdated() {
  try {
    // 记下（重新载入后显示“已更新到最新版本”）
    sessionStorage.setItem(JUST_UPDATED_KEY, '1')
  } catch {
    // 记不了就算了
  }
  // 重新载入
  window.location.reload()
}

// 读出并清掉“刚更新完”的记号（只显示一次）
export function takeJustUpdated(): boolean {
  try {
    // 有没有
    const v = sessionStorage.getItem(JUST_UPDATED_KEY) === '1'
    // 清掉
    sessionStorage.removeItem(JUST_UPDATED_KEY)
    return v
  } catch {
    // 读不了
    return false
  }
}

// 现在检查新版本；有就下载并换上（页面会重新载入）。onStatus 用来显示进度文字
export async function checkForUpdate(onStatus?: (msg: string) => void): Promise<UpdateResult> {
  // 没网
  if (!navigator.onLine) return 'offline'
  // 离线缓存（service worker）的注册信息
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
  // 没有离线缓存（例如电脑上的开发模式）：直接重新载入就是最新的
  if (!reg) {
    reloadAsUpdated()
    return 'updated'
  }
  // 新版本接管页面时重新载入
  const onControllerChange = () => reloadAsUpdated()
  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange, { once: true })
  // 检查时有没有发现新版本
  let found = false
  const onFound = () => {
    found = true
  }
  reg.addEventListener('updatefound', onFound)
  try {
    // 去网站上检查（不走手机缓存）
    onStatus?.('正在检查更新…')
    await reg.update()
  } catch {
    // 检查失败：多半是网络问题
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    reg.removeEventListener('updatefound', onFound)
    return navigator.onLine ? 'error' : 'offline'
  }
  // 不再需要监听
  reg.removeEventListener('updatefound', onFound)
  // 正在下载或已经下载好的新版本
  const next = reg.installing ?? reg.waiting
  // 没有新版本
  if (!found && !next) {
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    return 'latest'
  }
  // 有新版本：等它下载完、接管页面（接管时会自动重新载入）
  onStatus?.('发现新版本，正在下载…')
  // 已经下载好、在等待的：让它马上接管
  reg.waiting?.postMessage({ type: 'SKIP_WAITING' })
  // 最多等 60 秒；还没接管就直接重新载入（下次打开也会是新版本）
  setTimeout(() => reloadAsUpdated(), 60000)
  // 返回
  return 'updated'
}
