// Схема раскладки стеновых панелей — SVG-визуализация с поворотами при угловых узлах.
// Текстовые подписи (название, размеры) всегда горизонтальные (counter-rotate).
// Размеры панелей перенесены внутрь полосы, чтобы не выходить за пределы.

import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import type { JointType } from '../api'

// ── Типы ────────────────────────────────────────────────────────────────────

interface W {
  id: string; name: string
  wallLength: number; wallHeight: number
  numPanels: number; connType: string
  leftNode: string; rightNode: string; copies: number
  wallFacing?: 'front' | 'back'
}

interface D {
  id: string; label: string; doorRef: string
  openingW: number; openingH: number
  mountType: string; openingDir: string; hingeDir: string
  leftNode: string; rightNode: string; copies: number
  wallDepth?: number
  hasTrim?: boolean
  trimLeftNode?: string; trimLeftW?: number
  trimRightNode?: string; trimRightW?: number
  trimTopLeftNode?: string; trimTopRightNode?: string; trimTopH?: number
  topEdge?: string; bottomEdge?: string
}

interface P {
  wallName: string; width: number; height: number; panelLabel: string
}

interface OrderItem {
  type: 'wall' | 'door'
  id: string
}

interface Props {
  walls: W[]
  doors: D[]
  panels: P[]
  itemOrder: OrderItem[]
  jointTypes?: JointType[]
  compact?: boolean   // мини-схема в карточке стены: без легенды, меньше отступы
}

// ── Углы, вызывающие поворот ─────────────────────────────────────────────────

// Лицевая сторона полосы — снизу (синяя кромка, туда же открывается дверь
// «наружу»). Наружный угол D — панели огибают выступ, следующая стена
// поворачивает ОТ лица (против часовой, вверх). Внутренний угол DG/DH — панели
// вдоль стен комнаты, следующая стена поворачивает К лицу (по часовой, вниз).
// Раньше было наоборот, и D на схеме читался как внутренний угол
// (замечание Виталия Габбасова 02.09.2026).
const CORNER_OUTER = new Set(['D'])         // −90° (против часовой) — наружный угол
const CORNER_INNER = new Set(['DG', 'DH'])  // +90° (по часовой) — внутренний угол
// G и H — просто профили, НЕ вызывают поворот схемы

// ── Цвета узлов ──────────────────────────────────────────────────────────────

// Заказы, сохранённые прежними версиями конфигуратора, могут не содержать части
// полей — схема не должна из-за этого падать (белый экран вместо заказа).
const low = (s?: string) => (s ?? '').toLowerCase()

const NAME_MAX = 26   // максимум символов в подписи участка на чертеже

function nodeColor(code: string): string {
  if (['A', 'FL-15', 'FL-26', 'FR-15', 'FR-26', 'E'].includes(code)) return '#3b82f6'
  if (code === 'B') return '#f97316'
  if (code === 'C') return '#22c55e'
  if (['D', 'DG', 'DH'].includes(code)) return '#a855f7'
  if (['G', 'H'].includes(code)) return '#ef4444'
  return '#64748b'
}

// Грубая оценка ширины строки в пикселях: цифры и кириллица в system-ui дают
// около 0,58 кегля на символ. Нужна, чтобы прятать подпись по её фактической
// длине, а не по угаданному порогу вроде «px < 52».
const textW = (s: string, fs: number) => s.length * fs * 0.58

// Имя участка вводит пользователь — длинную строку усекаем, иначе она вылезает
// за расчётный bbox и обрезается вьюпортом.
const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

// ── Компонент ────────────────────────────────────────────────────────────────

interface HoverState { code: string; jt: JointType | null; x: number; y: number }

export default function WallScheme({ walls, doors, panels, itemOrder, jointTypes = [], compact = false }: Props) {
  // useState — до любых ранних возвратов: раньше выход по «стен нет» стоял выше
  // хука, и удаление последней стены роняло рендер («rendered fewer hooks»).
  const [hover, setHover] = useState<HoverState | null>(null)
  const noWalls = walls.length === 0

  // Карта код → узел справочника (для превью фото при наведении)
  const jtByCode = new Map(jointTypes.map(j => [j.code, j]))

  // Бейдж узла — кликабельный, при наведении показывает превью фото.
  // Определён внутри компонента: замыкает jtByCode и setHover, поэтому
  // места вызова <Badge .../> остаются без изменений.
  function Badge({ x, y, code, angle = 0 }: { x: number; y: number; code?: string; angle?: number }) {
    if (!code) return null
    const fill = nodeColor(code)
    const r  = code.length > 2 ? 13 : 10
    const fs = code.length > 2 ? 7  : 9
    return (
      <g style={{ cursor: 'pointer' }}
        onMouseEnter={e => setHover({ code, jt: jtByCode.get(code) ?? null, x: e.clientX, y: e.clientY })}
        onMouseLeave={() => setHover(null)}>
        <circle cx={x} cy={y} r={r} fill={fill} opacity={0.92} />
        {/* Counter-rotate текст внутри бейджа — всегда читаемый */}
        <text x={x} y={y + 0.5} textAnchor="middle" dominantBaseline="central"
          fontSize={fs} fontWeight="700" fill="#fff" fontFamily="monospace"
          transform={`rotate(${-angle}, ${x}, ${y + 0.5})`}>
          {code}
        </text>
      </g>
    )
  }

  const PAD      = compact ? 18 : 34    // отступ вокруг схемы
  const ITEM_GAP = 52    // px между элементами — достаточно чтобы значки не касались
  const BAR_H    = 44    // высота полосы (две строки внутри)

  // ── Масштаб ─────────────────────────────────────────────────────────────────
  const totalMm = itemOrder.reduce((s, item) => {
    if (item.type === 'wall') return s + (walls.find(w => w.id === item.id)?.wallLength ?? 0)
    return s + (doors.find(d => d.id === item.id)?.openingW ?? 0)
  }, 0)
  const scale = totalMm > 0 && Number.isFinite(totalMm) ? Math.min(0.22, 700 / totalMm) : 0.15

  // ── Сегменты: начальная точка + угол направления ──────────────────────────
  // angle: 0 = вправо, 90 = вниз, 180 = влево, 270 = вверх
  interface Seg {
    type: 'wall' | 'door'
    id: string
    x: number
    y: number
    angle: number
    pxLen: number
  }

  const segs: Seg[] = []
  let cx = 0, cy = 0, curAngle = 0

  for (const item of itemOrder) {
    if (item.type === 'wall') {
      const wall = walls.find(w => w.id === item.id)
      if (!wall) continue
      const pxLen = wall.wallLength * scale
      segs.push({ type: 'wall', id: wall.id, x: cx, y: cy, angle: curAngle, pxLen })

      const rad = curAngle * Math.PI / 180
      cx += Math.cos(rad) * (pxLen + ITEM_GAP)
      cy += Math.sin(rad) * (pxLen + ITEM_GAP)

      if (CORNER_OUTER.has(wall.rightNode))      curAngle = (curAngle - 90 + 360) % 360
      else if (CORNER_INNER.has(wall.rightNode)) curAngle = (curAngle + 90) % 360

    } else {
      const door = doors.find(d => d.id === item.id)
      if (!door) continue
      const pxLen = door.openingW * scale
      segs.push({ type: 'door', id: door.id, x: cx, y: cy, angle: curAngle, pxLen })

      const rad = curAngle * Math.PI / 180
      cx += Math.cos(rad) * (pxLen + ITEM_GAP)
      cy += Math.sin(rad) * (pxLen + ITEM_GAP)

      if (CORNER_OUTER.has(door.rightNode))      curAngle = (curAngle - 90 + 360) % 360
      else if (CORNER_INNER.has(door.rightNode)) curAngle = (curAngle + 90) % 360
    }
  }

  // ── Вычисление bounding box ──────────────────────────────────────────────
  // Ни один id из itemOrder не нашёлся — рисовать нечего. Без этой проверки
  // Math.min(...[]) даёт Infinity и viewBox получается «Infinity Infinity NaN NaN».
  if (noWalls || segs.length === 0) return null

  const textReserve = Math.max(60, ...[
    ...walls.map(w => textW(trunc(w.name, NAME_MAX), 11) / 2 + 12),
    ...doors.map(d => textW(trunc(d.label, NAME_MAX), 10) / 2 + 12),
  ])

  // Сколько места занимает подписанное вокруг полосы — отдельно с каждой
  // стороны. Раньше во все стороны резервировалась одна величина по самому
  // широкому проёму, и схема из одних стен тонула в пустом поле.
  //   стена: название с габаритами — с одной стороны, размерная цепочка — с другой;
  //   проём: название над дугой и доборами, «Монтаж …» — под дугой.
  const WALL_NAME_EXT  = BAR_H / 2 + 52 + 26
  const WALL_CHAIN_EXT = BAR_H / 2 + 52 + 12
  const allPts: [number, number][] = []

  for (const seg of segs) {
    const rad   = seg.angle * Math.PI / 180
    const fwdX  = Math.cos(rad), fwdY  = Math.sin(rad)
    const perpX = -Math.sin(rad), perpY = Math.cos(rad)
    const ex = seg.x + fwdX * seg.pxLen
    const ey = seg.y + fwdY * seg.pxLen

    // upSign — тот же, что при отрисовке: куда в локальных координатах
    // смотрит «верх экрана» (см. блоки стены и двери ниже).
    const upSign = seg.angle > 90 && seg.angle < 270 ? 1 : -1
    let upExt: number, downExt: number
    if (seg.type === 'wall') {
      upExt = WALL_NAME_EXT
      downExt = WALL_CHAIN_EXT
    } else {
      const d = doors.find(x => x.id === seg.id)
      const opensOut = d?.openingDir === 'НАРУЖУ'
      const L = seg.pxLen
      const upBase   = !opensOut ? Math.max(BAR_H / 2, L - BAR_H / 2 + 10) : BAR_H / 2
      const downBase = opensOut  ? BAR_H / 2 + L + 10 : BAR_H / 2
      upExt   = upBase + 58 + 20
      downExt = downBase + 38 + 20
    }
    // Локальная +Y направлена по perp; «вверх экрана» — это upSign * (локальная Y).
    const plusExt  = upSign > 0 ? upExt : downExt
    const minusExt = upSign > 0 ? downExt : upExt

    for (const [px, py] of [[seg.x, seg.y], [ex, ey]] as [number, number][]) {
      allPts.push([px + perpX * plusExt,  py + perpY * plusExt])
      allPts.push([px - perpX * minusExt, py - perpY * minusExt])
      // Горизонтальный текст занимает дополнительное место вдоль оси X/Y.
      // Резерв считаем по самой длинной подписи, а не по фиксированным 100 px:
      // длинное имя участка иначе уезжает за край схемы.
      allPts.push([px + textReserve, py + 20])
      allPts.push([px - textReserve, py - 20])
    }
  }

  const minX = Math.min(...allPts.map(p => p[0])) - PAD
  const minY = Math.min(...allPts.map(p => p[1])) - PAD
  const maxX = Math.max(...allPts.map(p => p[0])) + PAD
  const maxY = Math.max(...allPts.map(p => p[1])) + PAD
  // Легенда — 4 элемента с шагом 90 px; на короткой схеме она вылезала вправо.
  const svgW = Math.max(maxX - minX, compact ? 0 : 2 * PAD + 4 * 90)
  const svgH = maxY - minY

  // ── Вспомогательный компонент: горизонтальный текст в локальных coords ────
  // Применяет counter-rotate, чтобы текст всегда был горизонтальным,
  // даже если родительская группа повёрнута.
  function HText({
    lx, ly, angle, children, ...props
  }: {
    lx: number; ly: number; angle: number; children: ReactNode
    textAnchor?: React.SVGProps<SVGTextElement>['textAnchor']
    fontSize?: string | number; fill?: string; fontWeight?: string | number
    dominantBaseline?: React.SVGProps<SVGTextElement>['dominantBaseline']
  }) {
    return (
      <text
        x={lx} y={ly}
        transform={`rotate(${-angle}, ${lx}, ${ly})`}
        {...props}
      >
        {children}
      </text>
    )
  }

  return (
    <div style={{ overflowX: 'auto', overflowY: 'auto' }}>
      <svg
        width={svgW} height={svgH}
        viewBox={`${minX} ${minY} ${svgW} ${svgH}`}
        style={{ display: 'block', fontFamily: 'system-ui, sans-serif' }}
      >
        {/* ── Легенда ── */}
        {!compact && [
          { code: 'A', label: 'Торцевой',  fill: '#3b82f6' },
          { code: 'C', label: 'Соединит.', fill: '#22c55e' },
          { code: 'B', label: 'Ламель',    fill: '#f97316' },
          { code: 'D', label: 'Угол',      fill: '#a855f7' },
        ].map((li, i) => (
          <g key={li.code}>
            <circle cx={minX + PAD + i * 90} cy={maxY - PAD / 2} r={5} fill={li.fill} opacity={0.85} />
            <text x={minX + PAD + i * 90 + 8} y={maxY - PAD / 2}
              dominantBaseline="central" fontSize="8" fill="#94a3b8">
              {li.code} — {li.label}
            </text>
          </g>
        ))}

        {/* ── Сегменты ──────────────────────────────────────────────────────── */}
        {/* transform = translate(x,y) rotate(angle)                            */}
        {/* Все элементы в локальных координатах: от (0,0) вправо.              */}
        {/* Текстовые подписи counter-rotate'd → всегда горизонтальные.        */}

        {segs.map(seg => {
          const transform = `translate(${seg.x}, ${seg.y}) rotate(${seg.angle})`
          const a = seg.angle  // для counter-rotate

          // Подписи участка рисуем ВНЕ повёрнутой группы, в координатах экрана:
          // внутри неё строки расходились вдоль локальной оси Y, из-за чего на
          // повороте 180° название и габариты менялись местами, а на 90°/270°
          // печатались бок о бок и наезжали друг на друга.
          const segRad = a * Math.PI / 180
          const fX = Math.cos(segRad), fY = Math.sin(segRad)
          const pX = -Math.sin(segRad), pY = Math.cos(segRad)
          const toGlobal = (lx: number, ly: number): [number, number] =>
            [seg.x + fX * lx + pX * ly, seg.y + fY * lx + pY * ly]

          // ── Стена ──────────────────────────────────────────────────────────
          if (seg.type === 'wall') {
            const w = walls.find(w => w.id === seg.id)
            if (!w) return null
            // numPanels из старого заказа может быть 0/undefined — без этого
            // px становится Infinity/NaN и весь сегмент рисуется в никуда.
            const N = Math.max(1, Math.round(w.numPanels) || 1)
            const wPanels = panels.filter(p => p.wallName === w.name)

            // План рисуем по ФАКТИЧЕСКИМ панелям верхнего ряда, а не делением
            // полосы на numPanels равных долей: при объединении панелей и при
            // ручных ширинах столбцов схема показывала лишние швы, равные
            // ячейки и повторяющиеся номера.
            // Верхний ряд — панели с меткой «стена.колонка» либо
            // «стена.1.колонка» (у многорядной стены ряд стоит в середине).
            const topRow = wPanels.filter(p => {
              const parts = (p.panelLabel ?? '').split('.')
              return parts.length < 3 || parts[1] === '1'
            })
            const sumW = topRow.reduce((s, p) => s + (p.width || 0), 0)
            // Ширины панелей известны — раскладываем полосу пропорционально им;
            // если панелей ещё нет, делим поровну, как раньше.
            const cellsPx = sumW > 0
              ? (() => {
                  let cx = 0
                  return topRow.map(p => {
                    const cw = seg.pxLen * (p.width || 0) / sumW
                    const cell = { x: cx, w: cw, p: p as P | undefined }
                    cx += cw
                    return cell
                  })
                })()
              : Array.from({ length: N }, (_, i) => ({
                  x: (seg.pxLen / N) * i, w: seg.pxLen / N, p: undefined as P | undefined,
                }))
            // Самая узкая ячейка задаёт пороги видимости подписей и стыков.
            const px = Math.min(...cellsPx.map(c => c.w))

            // Блок из двух строк (номер панели и её размер) внутри полосы
            // BAR_H = 44: якорь первой строки поднят так, чтобы обе строки
            // легли симметрично относительно центра полосы.
            const topY = -6

            // Бейдж стыка стоит на границе ячеек, номер панели — в её центре,
            // то есть между ними px/2. Показываем стыки только когда круг
            // радиуса badgeR туда влезает.
            const badgeR = (w.connType ?? '').length > 2 ? 13 : 10
            const showBadges = px >= 2 * badgeR + 6

            // Куда «вверх» на экране в локальных координатах сегмента. При
            // повороте на 180° локальная ось Y смотрит вниз экрана: раньше
            // название стены флипалось, а размерная цепочка — нет, и текст
            // ложился прямо на неё.
            const upSign = seg.angle > 90 && seg.angle < 270 ? 1 : -1

            // Повёрнутый на 90°/270° участок идёт по экрану вертикально, а
            // подписи остаются горизонтальными (counter-rotate). Значит вдоль
            // полосы у текста высота строки, а поперёк — её длина: с прежними
            // порогами «по px» номер панели и её размер печатались бок о бок и
            // налезали друг на друга.
            const vertical = seg.angle === 90 || seg.angle === 270
            const across = BAR_H - 6

            // Точка подписи участка: середина полосы, отступ наружу от неё.
            const [nameX, nameY] = toGlobal(seg.pxLen / 2, upSign * (BAR_H / 2 + 52))

            return (
              <g key={seg.id}>
              <g transform={transform}>
                {/* Полоса стены */}
                <rect x={0} y={-BAR_H / 2} width={seg.pxLen} height={BAR_H}
                  fill="#dbeafe" stroke="#93c5fd" strokeWidth="1.5" rx="2" />
                {/* Акцентная полоска — всегда снизу (лицевая сторона) */}
                <rect x={0} y={BAR_H / 2 - 4} width={seg.pxLen} height={4}
                  fill="#3b82f6" opacity={0.7} rx="1" />

                {/* Разделители панелей — по фактическим швам */}
                {cellsPx.slice(1).map((c, i) => (
                  <line key={i}
                    x1={c.x} y1={-BAR_H / 2}
                    x2={c.x} y2={BAR_H / 2}
                    stroke="#60a5fa" strokeWidth="1" />
                ))}

                {/* Метки панелей с HText (counter-rotate) — всегда читаемые при любом угле.
                    Скрываем при px < 24 (ячейка слишком узкая). */}
                {cellsPx.map((c, i) => {
                  const p = c.p
                  const label = p?.panelLabel ?? `${walls.indexOf(w) + 1}.${i + 1}`
                  const cellX = c.x + c.w / 2
                  // Размер панели пишем «высота × ширина» — тот же порядок, что
                  // в форме ввода и в спецификации.
                  const size = p?.width ? `${p.height} × ${p.width}` : ''
                  // Пороги — по фактической длине строки: номер вида «10.3.12»
                  // шире, чем «1.1», и на узком столбце наезжал на соседний.
                  const labelW = textW(label, 9)
                  const sizeW = textW(size, 7)
                  // Порог считаем по ЭТОЙ ячейке: узкая панель рядом с широкой
                  // больше не прячет подписи у соседки.
                  const cAlong = c.w - (showBadges ? 2 * badgeR : 6)
                  const fitLabel = vertical
                    ? cAlong >= 13 && across >= labelW
                    : cAlong >= labelW && across >= 13
                  const fitSize = size !== '' && (vertical
                    ? cAlong >= 26 && across >= Math.max(labelW, sizeW)
                    : cAlong >= Math.max(labelW, sizeW) && across >= 26)
                  if (!fitLabel) return null
                  // Обе строки — в одном тексте: tspan с dy кладёт их одна под
                  // другой на ЭКРАНЕ при любом повороте участка, тогда как две
                  // отдельные подписи со своими ly расходились вдоль локальной
                  // оси Y, то есть вбок на повёрнутом участке.
                  return (
                    <g key={i}>
                      <HText lx={cellX} ly={fitSize ? topY : 0} angle={a}
                        textAnchor="middle" dominantBaseline="central">
                        <tspan x={cellX} fontSize="9" fill="#1e40af" fontWeight="600">{label}</tspan>
                        {fitSize && <tspan x={cellX} dy={13} fontSize="7" fill="#3b5bdb">{size}</tspan>}
                      </HText>
                    </g>
                  )
                })}

                {/* Размерная цепочка по низу полосы: ширина каждой панели и общая
                    длина участка — как на планах СП. */}
                {(() => {
                  // Цепочка всегда на стороне, противоположной названию участка.
                  const yChain = -upSign * (BAR_H / 2 + 16)
                  // На вертикальном участке подписи цепочки и итоговой линии
                  // стоят рядом по горизонтали и при зазоре 18 px наезжали
                  // друг на друга — разводим их шире.
                  const yTotal = -upSign * (BAR_H / 2 + (vertical ? 52 : 34))
                  const tick = (x: number, y: number) => (
                    <line x1={x} y1={y - 3} x2={x} y2={y + 3} stroke="#94a3b8" strokeWidth="0.8" />
                  )
                  return (
                    <g>
                      <line x1={0} y1={yChain} x2={seg.pxLen} y2={yChain} stroke="#94a3b8" strokeWidth="0.8" />
                      {[...cellsPx.map(c => c.x), seg.pxLen].map((cx, i) => (
                        <g key={i}>{tick(cx, yChain)}</g>
                      ))}
                      {cellsPx.map((c, i) => {
                        const v = c.p?.width
                        // На вертикальном участке соседние подписи цепочки
                        // расходятся по экрану вверх-вниз, а не вбок.
                        if (!v || c.w < (vertical ? 12 : textW(String(v), 7) + 6)) return null
                        return (
                          <HText key={i} lx={c.x + c.w / 2} ly={yChain + 5 * upSign} angle={a}
                            textAnchor="middle" fontSize="7" fill="#64748b">
                            {v}
                          </HText>
                        )
                      })}
                      <line x1={0} y1={yTotal} x2={seg.pxLen} y2={yTotal} stroke="#cbd5e1" strokeWidth="0.8" />
                      {tick(0, yTotal)}{tick(seg.pxLen, yTotal)}
                      <HText lx={seg.pxLen / 2} ly={yTotal + 5 * upSign} angle={a}
                        textAnchor="middle" fontSize="7.5" fill="#94a3b8">
                        {w.wallLength}
                      </HText>
                    </g>
                  )
                })()}

                {/* Значки узлов — connType скрываем если ячейка < 28px (значки бы накладывались) */}
                <Badge x={0}         y={0} code={w.leftNode}  angle={a} />
                {showBadges && cellsPx.slice(1).map((c, i) => (
                  <Badge key={i} x={c.x} y={0} code={w.connType} angle={a} />
                ))}
                <Badge x={seg.pxLen} y={0} code={w.rightNode} angle={a} />

              </g>

              {/* Название + габариты участка — в координатах экрана */}
              <text x={nameX} y={nameY} textAnchor="middle">
                <tspan x={nameX} fontSize="11" fill="#1e293b" fontWeight="600">
                  {trunc(w.name, NAME_MAX)}{w.copies > 1 ? ` ×${w.copies}` : ''}
                </tspan>
                <tspan x={nameX} dy={13} fontSize="9" fill="#64748b">
                  В {w.wallHeight} × Д {w.wallLength} мм
                </tspan>
              </text>
              </g>
            )
          }

          // ── Дверной проём ──────────────────────────────────────────────────
          const d = doors.find(d => d.id === seg.id)
          if (!d) return null

          // opensOut — открывание НАРУЖУ (к лицевой стороне, дуга вниз).
          // openingDir хранит ВНУТРЬ/НАРУЖУ; mountType (В ПРОЕМ/В ПОТОЛОК) — это
          // монтаж коробки по высоте и к направлению открывания отношения не имеет.
          const opensOut = d.openingDir === 'НАРУЖУ'
          const isLeft   = d.hingeDir !== 'СПРАВА'
          const L        = seg.pxLen  // радиус дуги = полная ширина проёма

          // faceY — лицевая сторона стены (совпадает с синей полоской акцента снизу)
          const faceY = BAR_H / 2

          let arcPath: string
          let hingeX: number
          let openEndY: number  // конец вертикальной линии открытой двери

          if (isLeft && opensOut) {
            arcPath = `M ${L} ${faceY} A ${L} ${L} 0 0 1 0 ${faceY + L}`
            hingeX = 0; openEndY = faceY + L
          } else if (isLeft && !opensOut) {
            arcPath = `M ${L} ${faceY} A ${L} ${L} 0 0 0 0 ${faceY - L}`
            hingeX = 0; openEndY = faceY - L
          } else if (!isLeft && opensOut) {
            arcPath = `M 0 ${faceY} A ${L} ${L} 0 0 0 ${L} ${faceY + L}`
            hingeX = L; openEndY = faceY + L
          } else {
            arcPath = `M 0 ${faceY} A ${L} ${L} 0 0 1 ${L} ${faceY - L}`
            hingeX = L; openEndY = faceY - L
          }

          // ── Доборы: размерные линии + узлы (без отрисовки панелей) ──────────────
          const TRIM_GAP    = 4
          // Добор рисуем только когда он реально посчитан в спецификации
          // (buildSpec создаёт панели добора при hasTrim === true).
          const trimEnabled = d.hasTrim === true
          const trimMm = (v?: number) => (Number.isFinite(v) && (v as number) > 0 ? (v as number) : (d.wallDepth || 200))
          const leftTrimMm  = trimMm(d.trimLeftW)
          const rightTrimMm = trimMm(d.trimRightW)
          const leftTrimPx  = trimEnabled ? Math.max(10, Math.min(70, leftTrimMm  * scale)) : 0
          const rightTrimPx = trimEnabled ? Math.max(10, Math.min(70, rightTrimMm * scale)) : 0
          const showTopTrim = trimEnabled && d.mountType !== 'В ПОТОЛОК'

          // Куда «вверх» на экране в локальных координатах (см. блок стены).
          const upSign = seg.angle > 90 && seg.angle < 270 ? 1 : -1
          const BADGE_R = 10

          // Дуга открывания уходит от лицевой стороны на всю ширину проёма.
          // Раньше подписи и доборы считали свой отступ независимо от неё, и на
          // широком проёме дуга резала линию верхнего добора, его подпись и
          // строку «Монтаж …». Теперь всё, что рисуется снаружи полосы,
          // отсчитывается от фактического выноса дуги в свою сторону.
          const upBase   = !opensOut ? Math.max(BAR_H / 2, L - BAR_H / 2 + 10) : BAR_H / 2
          const downBase = opensOut  ? BAR_H / 2 + L + 10 : BAR_H / 2
          // Верхний добор и подписи над проёмом
          const trimLineOff  = upBase + TRIM_GAP
          const trimTextOff  = trimLineOff + 13
          const trimBadgeOff = trimLineOff + 28
          const labelOff     = (showTopTrim ? trimBadgeOff + 26 : upBase + 34)
          // Узлы двери и «Монтаж …» — на противоположной стороне
          const doorBadgeOff = downBase + 16
          const mountOff     = showTopTrim ? doorBadgeOff + 22 : downBase + 18

          const [dLabX, dLabY] = toGlobal(seg.pxLen / 2, upSign * labelOff)
          const [dMntX, dMntY] = toGlobal(seg.pxLen / 2, -upSign * mountOff)

          return (
            <g key={seg.id}>
            <g transform={transform}>
              {/* ── Левый добор: штриховая линия + метка + узел к коробке (авто O) */}
              {trimEnabled && <>
                <line x1={-leftTrimPx} y1={0} x2={0} y2={0}
                  stroke="#94a3b8" strokeWidth="1" strokeDasharray="4 3" />
                {leftTrimPx >= textW(`${leftTrimMm}мм`, 7) + 4 && (
                  <HText lx={-leftTrimPx / 2} ly={upSign * (BAR_H / 2 + 13)} angle={a}
                    textAnchor="middle" fontSize="7" fill="#64748b">
                    {leftTrimMm}мм
                  </HText>
                )}
                <Badge x={-12} y={0} code={'O'} angle={a} />
              </>}

              {/* ── Правый добор: штриховая линия + метка + узел к коробке (авто O) */}
              {trimEnabled && <>
                <line x1={seg.pxLen} y1={0} x2={seg.pxLen + rightTrimPx} y2={0}
                  stroke="#94a3b8" strokeWidth="1" strokeDasharray="4 3" />
                {rightTrimPx >= textW(`${rightTrimMm}мм`, 7) + 4 && (
                  <HText lx={seg.pxLen + rightTrimPx / 2} ly={upSign * (BAR_H / 2 + 13)} angle={a}
                    textAnchor="middle" fontSize="7" fill="#64748b">
                    {rightTrimMm}мм
                  </HText>
                )}
                <Badge x={seg.pxLen + 12} y={0} code={'O'} angle={a} />
              </>}

              {/* ── Верхний добор (только В ПРОЕМ): СВЕРХУ проёма — штриховая линия + метка + узлы краёв.
                  Панель над дверью физически выше проёма, поэтому узлы рисуем над полосой. */}
              {showTopTrim && (
                <g>
                  <line x1={0} y1={upSign * trimLineOff} x2={seg.pxLen} y2={upSign * trimLineOff}
                    stroke="#94a3b8" strokeWidth="1" strokeDasharray="4 3" />
                  <HText lx={seg.pxLen / 2} ly={upSign * trimTextOff} angle={a}
                    textAnchor="middle" fontSize="7" fill="#64748b">
                    верх {trimMm(d.trimTopH)}мм
                  </HText>
                  {d.trimTopLeftNode && (
                    <Badge x={-12} y={upSign * trimBadgeOff} code={d.trimTopLeftNode} angle={a} />
                  )}
                  {d.trimTopRightNode && (
                    <Badge x={seg.pxLen + 12} y={upSign * trimBadgeOff} code={d.trimTopRightNode} angle={a} />
                  )}
                </g>
              )}

              {/* ── Тело проёма — светло-серый прямоугольник (пустота/воздух) */}
              <rect x={0} y={-BAR_H / 2} width={seg.pxLen} height={BAR_H}
                fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1" />

              {/* Порог (линия пола) */}
              <line x1={0} y1={BAR_H / 2 - 1} x2={seg.pxLen} y2={BAR_H / 2 - 1}
                stroke="#64748b" strokeWidth="2" />

              {/* Полотно двери — полная ширина проёма (закрытое положение) */}
              <line x1={0} y1={faceY} x2={seg.pxLen} y2={faceY}
                stroke="#16a34a" strokeWidth="1.5" strokeDasharray="5 3" />

              {/* Дуга хода двери */}
              <path d={arcPath} fill="none" stroke="#16a34a" strokeWidth="1.5" />

              {/* Линия открытой двери — вертикаль от петли */}
              <line x1={hingeX} y1={faceY} x2={hingeX} y2={openEndY}
                stroke="#16a34a" strokeWidth="1.5" strokeDasharray="5 3" />

              {/* Точка петли */}
              <circle cx={hingeX} cy={faceY} r={3.5} fill="#16a34a" />

              {/* Направление открывания: Н — наружу (дуга вниз), В — внутрь (вверх) */}
              <text x={isLeft ? L * 0.4 : seg.pxLen - L * 0.4}
                y={faceY + (opensOut ? 1 : -1) * L * 0.4}
                textAnchor="middle" dominantBaseline="central"
                fontSize="8" fill="#15803d" opacity={0.9}>
                {opensOut ? '↓ Н' : '↑ В'}
              </text>

              {/* Узлы двери (leftNode/rightNode). В ПРОЕМ — на нижних углах проёма
                  (бывшее место верхнего добора); иначе — по бокам за доборами. */}
              {showTopTrim ? (
                <>
                  <Badge x={-12}            y={-upSign * doorBadgeOff} code={d.leftNode}  angle={a} />
                  <Badge x={seg.pxLen + 12} y={-upSign * doorBadgeOff} code={d.rightNode} angle={a} />
                </>
              ) : (
                <>
                  {/* Отступ не меньше двух радиусов бейджа: на мелком масштабе
                      добор сжимается до 10 px и узел двери налезал на «O». */}
                  <Badge x={-(Math.max(leftTrimPx, trimEnabled ? 2 * BADGE_R + 4 : 0) + 14)}
                    y={0} code={d.leftNode} angle={a} />
                  <Badge x={seg.pxLen + Math.max(rightTrimPx, trimEnabled ? 2 * BADGE_R + 4 : 0) + 14}
                    y={0} code={d.rightNode} angle={a} />
                </>
              )}
            </g>

            {/* Название и размеры проёма — в координатах экрана */}
            <text x={dLabX} y={dLabY} textAnchor="middle">
              <tspan x={dLabX} fontSize="10" fill="#1e293b" fontWeight="600">
                {trunc(d.label, NAME_MAX)}{d.doorRef ? ` (${d.doorRef})` : ''}{d.copies > 1 ? ` ×${d.copies}` : ''}
              </tspan>
              <tspan x={dLabX} dy={13} fontSize="9" fill="#64748b">
                В {d.openingH} × Ш {d.openingW} мм
              </tspan>
            </text>

            {/* Монтаж коробки и направление открывания — с противоположной
                стороны полосы, за дугой открывания. */}
            <text x={dMntX} y={dMntY} textAnchor="middle" fontSize="8" fill="#94a3b8">
              <tspan x={dMntX}>Монтаж {low(d.mountType)}</tspan>
              <tspan x={dMntX} dy={11}>
                Открывание {low(d.openingDir)} {low(d.hingeDir)}
              </tspan>
            </text>
            </g>
          )
        })}
      </svg>

      {/* Превью узла при наведении — портал к body, рядом с курсором */}
      {hover && createPortal(
        <div style={{
          position: 'fixed',
          top: Math.min(hover.y + 16, window.innerHeight - 232),
          left: Math.min(hover.x + 16, window.innerWidth - 248),
          zIndex: 99999,
          pointerEvents: 'none',
          background: '#fff',
          border: '1.5px solid #d0d7e3',
          borderRadius: 12,
          overflow: 'hidden',
          boxShadow: '0 8px 32px rgba(0,0,0,.16)',
          width: 230,
        }}>
          {hover.jt?.image_url ? (
            <img src={hover.jt.image_url} alt={hover.code}
              style={{ display: 'block', width: 230, height: 172, objectFit: 'contain' }} />
          ) : (
            <div style={{
              width: 230, height: 172,
              background: 'linear-gradient(135deg, #e8f0fe 0%, #d0dcf5 100%)',
              display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center', gap: 8,
            }}>
              <span style={{ fontSize: 48, fontWeight: 900, color: '#1a4d8a', opacity: .25, lineHeight: 1 }}>
                {hover.code}
              </span>
              <span style={{ fontSize: 11, color: '#888' }}>фото не загружено</span>
            </div>
          )}
          <div style={{
            padding: '8px 12px', background: '#f4f8ff',
            borderTop: '1px solid #e0e8f5',
            display: 'flex', alignItems: 'baseline', gap: 8,
          }}>
            <span style={{ fontWeight: 800, fontSize: 14, color: '#1a4d8a' }}>{hover.code}</span>
            {hover.jt?.name && <span style={{ fontSize: 12, color: '#666' }}>{hover.jt.name}</span>}
            {hover.jt && hover.jt.offset_mm !== 0 && (
              <span style={{ fontSize: 11, color: '#999', marginLeft: 'auto' }}>
                {hover.jt.offset_mm > 0 ? '+' : ''}{hover.jt.offset_mm} мм
              </span>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
