// ============================================================
// 把一份预订导入文件加密，放进网站的收件箱（public/inbox/），手机点「更新」时自动收下
//   用法：node scripts/seal-inbox.mjs <预订文件.json> [接收码]
//     - 预订文件：格式见 src/lib/bookingImport.ts（{ app: 'noel-travel', kind: 'bookings', items: [...] }）
//       里面是个人信息，必须放在仓库外面（例如临时文件夹），千万不要提交
//     - 接收码：手机「更多 → Claude 发来的预订 → 复制接收码」得到的 NOEL1-…；
//       不写就用 scripts/inbox-recipient.txt 里的
//   结果：public/inbox/<ID>.json（加密后的乱码）+ 更新 public/inbox/index.json（目录）
//   加密方式要和 src/lib/inbox.ts 一致：ECDH P-256 临时密钥 + HKDF-SHA256 + AES-256-GCM
// ============================================================

// 引入文件读写
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
// 引入路径工具
import { dirname, join, resolve } from 'node:path'
// 引入当前文件位置
import { fileURLToPath } from 'node:url'

// 仓库根目录
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// 收件箱文件夹（测试时可以用环境变量 INBOX_DIR 改到别处，例如 dist/inbox，不碰 public/）
const INBOX = process.env.INBOX_DIR ? resolve(process.env.INBOX_DIR) : join(ROOT, 'public', 'inbox')
// 派生密钥时用的标签（和 App 一致）
const INFO = new TextEncoder().encode('noel-inbox-v1')
// 接收码的开头
const CODE_PREFIX = 'NOEL1-'

// 字节 → base64url
const toB64 = (bytes) => Buffer.from(bytes).toString('base64url')
// base64url → 字节
const fromB64 = (s) => new Uint8Array(Buffer.from(s, 'base64url'))

// 读参数
const [plainPath, codeArg] = process.argv.slice(2)
if (!plainPath) {
  console.error('用法：node scripts/seal-inbox.mjs <预订文件.json> [接收码]')
  process.exit(1)
}
// 预订文件不能在仓库里（防止把明文提交上去）
if (resolve(plainPath).startsWith(ROOT + '/')) {
  console.error('预订文件是个人信息，请放在仓库外面（例如临时文件夹）')
  process.exit(1)
}
// 接收码
const code = (codeArg ?? readFileSync(join(ROOT, 'scripts', 'inbox-recipient.txt'), 'utf8')).trim()
if (!code.startsWith(CODE_PREFIX)) {
  console.error('接收码不对：应该以 NOEL1- 开头')
  process.exit(1)
}
// 手机的公钥
const pubBytes = fromB64(code.slice(CODE_PREFIX.length))

// 读并检查预订文件
const text = readFileSync(plainPath, 'utf8')
const json = JSON.parse(text)
if (json.app !== 'noel-travel' || json.kind !== 'bookings' || !Array.isArray(json.items)) {
  console.error('这不是预订导入文件（app / kind / items 不对）')
  process.exit(1)
}

// 加密
const subtle = globalThis.crypto.subtle
// 导入手机的公钥
const pub = await subtle.importKey('raw', pubBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
// 生成一次性的临时钥匙
const eph = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
const epkBytes = new Uint8Array(await subtle.exportKey('raw', eph.publicKey))
// 共同的秘密 → AES 密钥
const shared = await subtle.deriveBits({ name: 'ECDH', public: pub }, eph.privateKey, 256)
const hk = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
const aes = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epkBytes, info: INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
// 随机数
const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
// 加密内容
const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(text))

// 公钥指纹（目录里标明发给谁）
const to = toB64(new Uint8Array(await subtle.digest('SHA-256', pubBytes)).slice(0, 8))
// 这一份的 ID：日期 + 随机
const id = `${new Date().toISOString().slice(0, 10)}-${toB64(globalThis.crypto.getRandomValues(new Uint8Array(6)))}`
// 写加密文件
mkdirSync(INBOX, { recursive: true })
const file = `${id}.json`
writeFileSync(join(INBOX, file), JSON.stringify({ epk: toB64(epkBytes), iv: toB64(iv), ct: toB64(ct) }) + '\n')
// 更新目录
const indexPath = join(INBOX, 'index.json')
const index = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : { app: 'noel-travel', kind: 'inbox', version: 1, items: [] }
index.items.push({ id, to, file, createdAt: new Date().toISOString() })
writeFileSync(indexPath, JSON.stringify(index, null, 1) + '\n')
// 完成
console.log(`已加密：${join(INBOX, file)}（${json.items.length} 项，发给 ${to}）`)
