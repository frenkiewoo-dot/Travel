// ============================================================
// 导入预订（机票 / 车票 / 酒店）
//   - 导入文件是一个 JSON：{ app: 'noel-travel', kind: 'bookings', items: [...] }
//     由 Claude 帮你从邮件、截图里整理出来，只发给你本人，不进代码仓库
//   - 只“加进来”，不会清空或替换手机里的其他数据
//   - 交通：按「从哪个城市 → 到哪个城市」找到对应的交通段，存成车票，并把这一段标成“已订”
//           找不到对应的交通段时，车票放在票夹的「其他」里
//   - 酒店：加到那个城市的住宿里（同名的就更新），标成“已预订”，其余候选酒店收起；
//           同时存一张住宿凭证（入住 / 退房时间、订单号）
//   - 每一项都有固定的 key，同一个文件导入两次只会更新，不会重复
// ============================================================

// 引入数据库和“当前旅行”设置名
import { ACTIVE_TRIP_KEY, db } from '../db/db'
// 引入数据结构
import type { Place, Segment, Stop, Ticket, TicketFile, TransportMode, Trip } from '../db/schema'
// 引入生成 ID 的工具
import { newId } from '../db/pins'
// 引入处理车票文件的工具（PDF 每页转成图片）
import { prepareFiles } from './files'

// App 标识（和备份文件一样）
const APP_ID = 'noel-travel'
// 导入文件的类型名
const KIND = 'bookings'

// 怎么找到一个城市：先按地点 ID 找，找不到再按名字找（任一个名字对上就行）
export interface StopRef {
  // 地点 ID，例如 'stop-berlin'
  stopId?: string
  // 名字（当地名、英文名、中文名都可以）
  names?: string[]
}

// 附带的文件（PDF 或图片，内容是 data URL 文字）
export interface ImportFile {
  // 文件名
  name: string
  // 内容
  dataUrl: string
}

// 一段交通的预订
export interface TransportItem {
  // 类型
  type: 'transport'
  // 固定的 key（同一个预订每次导入都一样）
  key: string
  // 出发城市
  from: StopRef
  // 到达城市
  to: StopRef
  // 交通方式
  mode: TransportMode
  // 标题，例如 “Groningen → Berlin”
  title?: string
  // 运营商，例如 “FlixBus”
  provider?: string
  // 出发 / 到达时间 'YYYY-MM-DDTHH:mm'（当地时间）
  departAt?: string
  arriveAt?: string
  // 车次 / 航班号
  number?: string
  // 座位
  seat?: string
  // 订单号 / 预订码
  orderNo?: string
  // 备注
  note?: string
  // 附带的文件
  files?: ImportFile[]
}

// 一次住宿的预订
export interface StayItem {
  // 类型
  type: 'stay'
  // 固定的 key
  key: string
  // 住在哪个城市
  stop: StopRef
  // 酒店信息
  hotel: { name: string; nameZh?: string; address?: string; lat?: number; lng?: number; url?: string; priceNote?: string; note?: string }
  // 入住 / 退房时间 'YYYY-MM-DDTHH:mm'
  checkIn?: string
  checkOut?: string
  // 订单号 / 确认号
  orderNo?: string
  // 住宿凭证上的备注
  note?: string
  // 附带的文件
  files?: ImportFile[]
}

// 导入文件里的一项
export type BookingItem = TransportItem | StayItem

// 导入文件
export interface BookingFile {
  // App 标识
  app: string
  // 类型
  kind: string
  // 格式版本
  version: number
  // 整理时间
  createdAt?: string
  // 预订列表
  items: BookingItem[]
}

// 预览里的一行：这一项会怎么导入
export interface PlanRow {
  // 原始的一项
  item: BookingItem
  // 第一行文字，例如 “大巴 · Groningen → Berlin”
  title: string
  // 第二行文字，例如 “12月21日 08:00 · N123”
  detail: string
  // 会怎么处理，例如 “放进「格罗宁根 → 柏林」，标记已订”
  action: string
  // 是不是有问题（对不上交通段 / 城市），用醒目颜色显示
  warn: boolean
  // 找到的城市（交通：出发、到达；住宿：住的城市）
  stops: (Stop | undefined)[]
  // 找到的交通段（只有交通有）
  segment?: Segment
  // 找到的同名酒店（只有住宿有）
  place?: Place
}

// 整个导入计划
export interface ImportPlan {
  // 导入到哪次旅行
  trip: Trip
  // 每一项
  rows: PlanRow[]
}

// 交通方式的中文名
const MODE_ZH: Record<TransportMode, string> = { train: '火车', bus: '大巴', flight: '飞机', ferry: '轮渡', car: '开车', tbd: '交通' }

// 判断一个 JSON 是不是导入预订的文件
export function isBookingFile(x: unknown): x is BookingFile {
  // 检查标识和列表
  const f = x as BookingFile
  return !!f && f.app === APP_ID && f.kind === KIND && Array.isArray(f.items)
}

// 读取导入文件（文字 → 检查过的内容）
export function parseBookingFile(json: unknown): BookingFile {
  // 不是导入文件
  if (!isBookingFile(json)) throw new Error('这不是 Noël 旅行的预订导入文件')
  // 比当前 App 新的格式不能导入
  if (json.version > 1) throw new Error('这个导入文件来自更新版本的 App，请先刷新 App 再导入')
  // 逐项检查必须有的字段
  for (const it of json.items) {
    // 每项都要有 key
    if (!it || typeof it.key !== 'string' || !it.key) throw new Error('导入文件格式不对：有一项缺少 key')
    // 交通要有出发和到达
    if (it.type === 'transport' && (!it.from || !it.to || !it.mode)) throw new Error(`导入文件格式不对：${it.key} 缺少出发、到达或交通方式`)
    // 住宿要有城市和酒店名字
    if (it.type === 'stay' && (!it.stop || !it.hotel?.name)) throw new Error(`导入文件格式不对：${it.key} 缺少城市或酒店名字`)
    // 不认识的类型
    if (it.type !== 'transport' && it.type !== 'stay') throw new Error(`导入文件格式不对：不认识的类型 ${(it as { type: string }).type}`)
  }
  // 返回
  return json
}

// 把名字变成方便比较的样子：小写、去掉重音符号（ø→o、ä→a）和标点空格
export function fold(s: string | undefined): string {
  // 没有名字
  if (!s) return ''
  // 处理
  return s
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/å/g, 'a')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9一-鿿]/g, '')
}

// 按 key 生成固定的 ID（同一个预订每次导入 ID 都一样，所以不会重复）
export function importId(prefix: string, key: string): string {
  // 只保留字母数字和横线，太长就截断
  return `${prefix}-imp-${key.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80)}`
}

// 在一次旅行的地点里找一个城市的所有可能（按 ID 找到就只有它；按名字可能有几个，例如去程和回程都经过同一个机场）
function findStops(stops: Stop[], ref: StopRef): Stop[] {
  // 先按 ID 找
  const byId = ref.stopId ? stops.find((s) => s.id === ref.stopId) : undefined
  if (byId) return [byId]
  // 再按名字找（完全一样）
  const names = (ref.names ?? []).map(fold).filter(Boolean)
  return stops.filter((s) => names.includes(fold(s.name)) || names.includes(fold(s.nameZh)))
}

// 找一个城市（有几个时取第一个）
function findStop(stops: Stop[], ref: StopRef): Stop | undefined {
  return findStops(stops, ref)[0]
}

// 两个酒店名字是不是同一家（一个包含另一个，并且不是太短）
function sameHotel(a: string, b: string): boolean {
  // 处理后的名字
  const x = fold(a)
  const y = fold(b)
  // 太短不算（避免 “hotel” 之类的误配）
  if (x.length < 5 || y.length < 5) return false
  // 互相包含
  return x.includes(y) || y.includes(x)
}

// 'YYYY-MM-DDTHH:mm' → “12月21日 08:00”
function whenText(s: string | undefined): string {
  // 没有时间
  if (!s) return ''
  // 拆开
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/.exec(s)
  if (!m) return s
  // 拼成中文
  return `${Number(m[2])}月${Number(m[3])}日${m[4] ? ` ${m[4]}` : ''}`
}

// 城市的显示名（中文名优先）
const stopName = (s: Stop | undefined, ref: StopRef) => s?.nameZh || s?.name || ref.names?.[0] || ref.stopId || '?'

// 算出导入计划（还没有写进数据库），给预览用
export async function planImport(file: BookingFile): Promise<ImportPlan> {
  // 所有没删除的旅行
  const trips = (await db.trips.toArray()).filter((t) => !t.deletedAt)
  // 一个旅行都没有
  if (trips.length === 0) throw new Error('App 里还没有旅行，请先新建一次旅行再导入')
  // 当前旅行
  const active = (await db.settings.get(ACTIVE_TRIP_KEY))?.value as string | undefined
  // 给每次旅行打分：导入文件里有多少个城市能在这次旅行里找到（当前旅行同分时优先）
  let best: { trip: Trip; stops: Stop[]; score: number } | null = null
  for (const trip of trips) {
    // 这次旅行的地点
    const stops = await db.stops.where('tripId').equals(trip.id).toArray()
    // 能找到的城市个数
    const refs = file.items.flatMap((it) => (it.type === 'transport' ? [it.from, it.to] : [it.stop]))
    const score = refs.filter((r) => findStop(stops, r)).length + (trip.id === active ? 0.5 : 0)
    // 记下最高分
    if (!best || score > best.score) best = { trip, stops, score }
  }
  // 选中的旅行
  const { trip, stops } = best!
  // 这次旅行的交通段和酒店
  const segments = await db.segments.where('tripId').equals(trip.id).toArray()
  const places = await db.places.where('tripId').equals(trip.id).toArray()
  // 已经存在的车票（判断是不是导入过）
  const tickets = await db.tickets.where('tripId').equals(trip.id).toArray()
  const imported = (key: string) => tickets.some((t) => t.id === importId('tk', key))

  // 逐项算
  const rows: PlanRow[] = file.items.map((it) => {
    // 交通
    if (it.type === 'transport') {
      // 出发、到达城市的所有可能
      const froms = findStops(stops, it.from)
      const tos = findStops(stops, it.to)
      // 对应的交通段：从所有组合里找一段“从 A 到 B”
      const segment = segments.find((s) => froms.some((f) => f.id === s.fromStopId) && tos.some((t) => t.id === s.toStopId))
      // 出发、到达城市（找到交通段时用它两头的城市）
      const from = segment ? froms.find((f) => f.id === segment.fromStopId) : froms[0]
      const to = segment ? tos.find((t) => t.id === segment.toStopId) : tos[0]
      // 路线文字
      const route = `${stopName(from, it.from)} → ${stopName(to, it.to)}`
      // 导入过：更新
      const again = imported(it.key) ? '（导入过，会更新）' : ''
      // 处理方式
      const action = segment ? `放进「${route}」，标记已订${again}` : `行程里没有「${route}」这段交通，车票放在「其他」里${again}`
      // 一行
      return {
        item: it,
        title: `${MODE_ZH[it.mode] ?? '交通'} · ${it.title ?? route}`,
        detail: [whenText(it.departAt) + (it.arriveAt ? ` – ${it.arriveAt.slice(11, 16)}` : ''), it.number, it.files?.length ? `${it.files.length} 个文件` : ''].filter(Boolean).join(' · '),
        action,
        warn: !segment,
        stops: [from, to],
        segment,
      }
    }
    // 住宿：住的城市
    const stop = findStop(stops, it.stop)
    // 已经有的同一家酒店（导入过的，或者名字对得上的）
    const place = stop ? (places.find((p) => p.id === importId('pl', it.key)) ?? places.find((p) => p.stopId === stop.id && p.category === 'hotel' && sameHotel(p.name, it.hotel.name))) : undefined
    // 导入过：更新
    const again = imported(it.key) ? '（导入过，会更新）' : ''
    // 处理方式
    const action = !stop
      ? `行程里没有「${stopName(undefined, it.stop)}」，只存住宿凭证（放在「其他」里）${again}`
      : place
        ? `「${stopName(stop, it.stop)}」里已经有这家，标记已预订${again}`
        : `加到「${stopName(stop, it.stop)}」的住宿，标记已预订${again}`
    // 一行
    return {
      item: it,
      title: `住宿 · ${it.hotel.name}`,
      detail: [it.checkIn || it.checkOut ? `${whenText(it.checkIn?.slice(0, 10))} – ${whenText(it.checkOut?.slice(0, 10))}` : '', it.files?.length ? `${it.files.length} 个文件` : ''].filter(Boolean).join(' · '),
      action,
      warn: !stop,
      stops: [stop],
      place,
    }
  })
  // 返回
  return { trip, rows }
}

// data URL 文字 → File
function dataUrlToFile(f: ImportFile): File {
  // 拆成 “头部” 和 “内容”
  const [head, body] = f.dataUrl.split(',')
  // 文件类型
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'application/octet-stream'
  // base64 解码
  const bin = atob(body ?? '')
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  // 生成文件
  return new File([bytes], f.name, { type: mime })
}

// 备注合并：原来没有就用新的；原来已经包含新的就不变；否则接在后面
function mergeNote(old: string | undefined, add: string | undefined): string | undefined {
  // 没有新的
  if (!add) return old
  // 原来没有 / 已经包含
  if (!old) return add
  if (old.includes(add)) return old
  // 接在后面
  return `${old}\n\n${add}`
}

// 按计划写进数据库；onProgress 显示进度文字。返回导入了几项
export async function applyImport(plan: ImportPlan, onProgress?: (msg: string) => void): Promise<number> {
  // 先把附带的文件处理好（PDF 每页转成图片，这一步比较慢，放在写数据库之前）
  // 每一项处理好的文件
  const prepared = new Map<string, Awaited<ReturnType<typeof prepareFiles>>>()
  for (const row of plan.rows) {
    // 没有文件
    if (!row.item.files?.length) continue
    // 处理
    prepared.set(row.item.key, await prepareFiles(row.item.files.map(dataUrlToFile), onProgress))
  }
  // 写数据库
  onProgress?.('正在保存…')
  // 一次性完成：要么全部成功，要么不改
  await db.transaction('rw', [db.tickets, db.ticketFiles, db.segments, db.places], async () => {
    // 逐项写入
    for (const row of plan.rows) {
      // 这一项
      const it = row.item
      // 车票 ID（固定）
      const ticketId = importId('tk', it.key)
      // 原来的车票（导入过时保留创建时间、座位等你自己填的东西）
      const old = await db.tickets.get(ticketId)
      // 交通
      if (it.type === 'transport') {
        // 车票
        const t: Ticket = {
          ...old,
          id: ticketId,
          tripId: plan.trip.id,
          segmentId: row.segment?.id,
          title: it.title ?? `${row.stops[0]?.name ?? it.from.names?.[0] ?? ''} → ${row.stops[1]?.name ?? it.to.names?.[0] ?? ''}`,
          mode: it.mode,
          provider: it.provider ?? old?.provider,
          departAt: it.departAt ?? old?.departAt,
          arriveAt: it.arriveAt ?? old?.arriveAt,
          number: it.number ?? old?.number,
          seat: it.seat ?? old?.seat,
          orderNo: it.orderNo ?? old?.orderNo,
          note: old ? mergeNote(old.note, it.note) : it.note,
          createdAt: old?.createdAt ?? Date.now(),
        }
        // 保存
        await db.tickets.put(t)
        // 交通段标成已订，交通方式按预订的来
        if (row.segment) await db.segments.update(row.segment.id, { booked: true, mode: it.mode })
      } else {
        // 住宿：城市
        const stop = row.stops[0]
        // 酒店 ID：已有的就沿用，否则用固定 ID 新建
        let placeId: string | undefined
        if (stop) {
          // 已有的（预览之后可能有变化，重新读一次）
          const existing = row.place ? await db.places.get(row.place.id) : undefined
          if (existing) {
            // 更新：预订里的信息为准，备注接在后面
            placeId = existing.id
            await db.places.update(existing.id, {
              name: it.hotel.name,
              nameZh: it.hotel.nameZh ?? existing.nameZh,
              address: it.hotel.address ?? existing.address,
              lat: it.hotel.lat ?? existing.lat,
              lng: it.hotel.lng ?? existing.lng,
              url: it.hotel.url ?? existing.url,
              priceNote: it.hotel.priceNote ?? existing.priceNote,
              note: mergeNote(existing.note, it.hotel.note),
              status: 'booked',
              hidden: false,
            })
          } else {
            // 新建（没有坐标就先放在城市中心，之后可以在地图上拖）
            placeId = importId('pl', it.key)
            const p: Place = {
              id: placeId,
              tripId: plan.trip.id,
              stopId: stop.id,
              category: 'hotel',
              name: it.hotel.name,
              nameZh: it.hotel.nameZh,
              address: it.hotel.address,
              lat: it.hotel.lat ?? stop.lat,
              lng: it.hotel.lng ?? stop.lng,
              status: 'booked',
              source: 'user',
              url: it.hotel.url,
              priceNote: it.hotel.priceNote,
              note: it.hotel.note,
              createdAt: Date.now(),
            }
            await db.places.put(p)
          }
          // 这个城市其余的候选酒店收起来（之后可以在城市页展开）
          await db.places
            .where('stopId')
            .equals(stop.id)
            .filter((p) => p.category === 'hotel' && p.status === 'candidate' && p.id !== placeId)
            .modify({ hidden: true })
        }
        // 住宿凭证（入住 / 退房、订单号）
        const t: Ticket = {
          ...old,
          id: ticketId,
          tripId: plan.trip.id,
          placeId,
          segmentId: undefined,
          title: it.hotel.name,
          mode: 'tbd',
          departAt: it.checkIn ?? old?.departAt,
          arriveAt: it.checkOut ?? old?.arriveAt,
          orderNo: it.orderNo ?? old?.orderNo,
          note: old ? mergeNote(old.note, it.note) : it.note,
          createdAt: old?.createdAt ?? Date.now(),
        }
        await db.tickets.put(t)
      }
      // 附带的文件：同名的旧文件（上次导入的）先删掉，再加新的
      const files = prepared.get(it.key)
      if (files?.length) {
        // 这次的文件名
        const names = new Set(files.filter((f) => !f.pdfKey).map((f) => f.name))
        // 删掉同名的旧文件和它转出来的图片
        const existing = await db.ticketFiles.where('ticketId').equals(ticketId).toArray()
        const drop = existing.filter((f) => names.has(f.name) || [...names].some((n) => f.name.startsWith(`${n} 第 `)))
        await db.ticketFiles.bulkDelete(drop.map((f) => f.id))
        // 顺序号接在剩下的后面
        let order = existing.filter((f) => !drop.includes(f)).reduce((m, f) => Math.max(m, f.order), -1) + 1
        // 临时 key → 正式 ID
        const idOf = new Map(files.map((f) => [f.key, newId('file')]))
        // 写入
        await db.ticketFiles.bulkAdd(
          files.map((f): TicketFile => ({ id: idOf.get(f.key)!, ticketId, name: f.name, mime: f.mime, blob: f.blob, pdfId: f.pdfKey ? idOf.get(f.pdfKey) : undefined, page: f.page, order: order++ })),
        )
      }
    }
  })
  // 返回导入了几项
  return plan.rows.length
}
