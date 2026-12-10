// ============================================================
// 收件箱：Claude 把整理好的预订（机票 / 车票 / 酒店）加密后放在网站上，App 打开或点「更新」时自动收下
//   - 这台手机第一次用时生成一对钥匙：
//       私钥：只存在手机里（数据库设置里，备份文件里也有，方便换手机），永远不会发出去
//       公钥（“接收码”）：你复制发给 Claude，Claude 用它加密，只有这台手机的私钥能解开
//   - 网站上的 inbox/ 文件夹里只有加密后的乱码，别人下载了也看不懂（代码仓库里也一样）
//   - 每一份只收一次（记住收过的 ID），收下后你自己改过的内容不会再被覆盖
//   - 加密方式：ECDH P-256 临时密钥 + HKDF-SHA256 + AES-256-GCM（和 scripts/seal-inbox.mjs 一致，两边要一起改）
// ============================================================

// 引入 React 钩子
import { useEffect, useState } from 'react'
// 引入数据库
import { db } from '../db/db'
// 引入导入预订的工具（收到的内容就是一份预订导入文件）
import { applyImport, parseBookingFile, planImport } from './bookingImport'

// 设置里存钥匙的名字
const KEY_SETTING = 'inboxKey'
// 设置里存“已经收过的 ID”的名字
export const SEEN_SETTING = 'inboxSeen'
// 接收码的开头（方便认出来，也表示格式版本）
const CODE_PREFIX = 'NOEL1-'
// 派生密钥时用的标签（和加密脚本一致）
const INFO = new TextEncoder().encode('noel-inbox-v1')
// 收到新预订后要显示的提示（存在 localStorage，首页和票夹显示，关掉就清除）
const NOTICE_KEY = 'noel-inboxNotice'
// 提示变化时发出的事件
const NOTICE_EVENT = 'noel-inbox-notice'

// 存在设置里的钥匙
interface InboxKey {
  // 私钥（JWK 格式）
  priv: JsonWebKey
  // 公钥（原始字节的 base64url）
  pub: string
}

// 网站上的收件箱目录 inbox/index.json
interface InboxIndex {
  app: string
  kind: string
  version: number
  // 每一份加密的预订
  items: { id: string; to: string; file: string; createdAt?: string }[]
}

// 一份加密的预订 inbox/<id>.json
interface Envelope {
  // 加密时临时生成的公钥（base64url）
  epk: string
  // 随机数（base64url，12 字节）
  iv: string
  // 加密后的内容（base64url）
  ct: string
}

// 检查结果：收下了几项预订（来自几份），没有钥匙 / 没网 / 出错
export interface InboxResult {
  status: 'ok' | 'offline' | 'error'
  // 新收下的预订项数（机票 + 酒店）
  items: number
  // 有几份是发给别的接收码的（例如删过 App 又重新装，接收码变了）
  otherKey: number
}

// ---------- base64url 小工具 ----------

// 字节 → base64url
function toB64(bytes: ArrayBuffer | Uint8Array): string {
  // 转成字符串
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let s = ''
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i])
  // base64 → base64url（去掉 = ，+ / 换成 - _）
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// base64url → 字节
function fromB64(s: string): Uint8Array<ArrayBuffer> {
  // 换回普通 base64
  const b = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4))
  // 转成字节
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// 公钥的“指纹”：SHA-256 的前 8 个字节（收件箱目录里用它标明发给谁）
async function fingerprint(pub: string): Promise<string> {
  // 计算
  const hash = await crypto.subtle.digest('SHA-256', fromB64(pub))
  return toB64(hash.slice(0, 8))
}

// ---------- 钥匙 ----------

// 读取这台手机的钥匙；没有就生成一对新的
async function getOrCreateKey(): Promise<InboxKey> {
  // 已经有了
  const saved = (await db.settings.get(KEY_SETTING))?.value as InboxKey | undefined
  if (saved?.priv && saved.pub) return saved
  // 生成新钥匙（P-256 椭圆曲线）
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
  // 私钥存成 JWK，公钥存成原始字节
  const key: InboxKey = {
    priv: await crypto.subtle.exportKey('jwk', pair.privateKey),
    pub: toB64(await crypto.subtle.exportKey('raw', pair.publicKey)),
  }
  // 保存
  await db.settings.put({ key: KEY_SETTING, value: key })
  return key
}

// 这台手机的接收码（复制给 Claude）
export async function receivingCode(): Promise<string> {
  // 读或生成钥匙
  const key = await getOrCreateKey()
  return CODE_PREFIX + key.pub
}

// 解开一份加密的预订，得到里面的文字
async function openEnvelope(key: InboxKey, env: Envelope): Promise<string> {
  // 导入私钥
  const priv = await crypto.subtle.importKey('jwk', key.priv, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  // 导入对方的临时公钥
  const epkBytes = fromB64(env.epk)
  const epk = await crypto.subtle.importKey('raw', epkBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  // 算出共同的秘密
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: epk }, priv, 256)
  // 用 HKDF 派生出 AES 密钥
  const hk = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epkBytes, info: INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  // 解密
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(env.iv) }, aes, fromB64(env.ct))
  return new TextDecoder().decode(plain)
}

// ---------- 收件 ----------

// 正在检查时的那一次（App 打开和点「更新」同时触发时，只跑一次）
let running: Promise<InboxResult> | null = null

// 检查网站上有没有发给这台手机的新预订；有就解开、加进票夹
export function checkInbox(): Promise<InboxResult> {
  // 已经在检查了：等同一个结果
  if (!running) running = doCheck().finally(() => (running = null))
  return running
}

// 真正的检查
async function doCheck(): Promise<InboxResult> {
  // 没网
  if (!navigator.onLine) return { status: 'offline', items: 0, otherKey: 0 }
  try {
    // 读目录（加时间参数，拿到最新的，不用缓存）
    const res = await fetch(`./inbox/index.json?t=${Date.now()}`, { cache: 'no-store' })
    // 网站上还没有收件箱
    if (!res.ok) return { status: 'ok', items: 0, otherKey: 0 }
    const index = (await res.json().catch(() => null)) as InboxIndex | null
    // 不认识的格式
    if (index?.app !== 'noel-travel' || index.kind !== 'inbox' || !Array.isArray(index.items)) return { status: 'ok', items: 0, otherKey: 0 }
    // 这台手机的钥匙和指纹
    const key = await getOrCreateKey()
    const mine = await fingerprint(key.pub)
    // 收过的
    const seen = new Set(((await db.settings.get(SEEN_SETTING))?.value as string[] | undefined) ?? [])
    // 还没收过的
    const fresh = index.items.filter((it) => !seen.has(it.id))
    // 发给别的接收码的
    const otherKey = fresh.filter((it) => it.to !== mine).length
    // 逐份收下
    let items = 0
    for (const it of fresh.filter((x) => x.to === mine)) {
      // 下载这一份（文件名只允许字母数字，防止乱来的路径）
      if (!/^[A-Za-z0-9_-]+\.json$/.test(it.file)) continue
      const r = await fetch(`./inbox/${it.file}?t=${Date.now()}`, { cache: 'no-store' })
      if (!r.ok) continue
      // 解开
      const text = await openEnvelope(key, (await r.json()) as Envelope)
      // 按预订导入的方式加进来
      const file = parseBookingFile(JSON.parse(text))
      const plan = await planImport(file)
      items += await applyImport(plan)
      // 记下收过了
      seen.add(it.id)
      await db.settings.put({ key: SEEN_SETTING, value: [...seen] })
    }
    // 收到了新的：显示提示
    if (items > 0) setInboxNotice(items)
    return { status: 'ok', items, otherKey }
  } catch (e) {
    // 出错（下次再试）
    console.error('收件箱检查失败', e)
    return { status: 'error', items: 0, otherKey: 0 }
  }
}

// ---------- 收到新预订的提示 ----------

// 记下提示（几项）
function setInboxNotice(count: number) {
  try {
    // 和还没关掉的提示合起来
    const old = getInboxNotice()
    localStorage.setItem(NOTICE_KEY, String((old ?? 0) + count))
  } catch {
    // 记不了就算了
  }
  // 通知页面
  window.dispatchEvent(new Event(NOTICE_EVENT))
}

// 读提示（没有就是 null）
export function getInboxNotice(): number | null {
  try {
    const n = Number(localStorage.getItem(NOTICE_KEY))
    return n > 0 ? n : null
  } catch {
    return null
  }
}

// 关掉提示
export function clearInboxNotice() {
  try {
    localStorage.removeItem(NOTICE_KEY)
  } catch {
    // 忽略
  }
  window.dispatchEvent(new Event(NOTICE_EVENT))
}

// 提示变化时调用 fn（返回取消监听的函数）
export function onInboxNotice(fn: () => void): () => void {
  window.addEventListener(NOTICE_EVENT, fn)
  return () => window.removeEventListener(NOTICE_EVENT, fn)
}

// 实时读取提示（几项新预订；null = 没有）
export function useInboxNotice(): number | null {
  // 当前值
  const [n, setN] = useState(() => getInboxNotice())
  // 跟着事件刷新（开始监听时先重新读一次：上一个页面可能刚刚清掉了提示）
  useEffect(() => {
    setN(getInboxNotice())
    return onInboxNotice(() => setN(getInboxNotice()))
  }, [])
  return n
}
