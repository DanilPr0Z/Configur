import { useState, useMemo, useEffect, useRef } from 'react'
import { useNavigate, useSearchParams, useBlocker } from 'react-router-dom'
import { fetchAluminumProfiles, fetchProfileColors, fetchJointTypes, fetchFinishGroups, fetchOrder, createOrder, updateOrder, createPanel, deletePanel, isCascateLoggedIn, LOGIN_REQUIRED_MSG } from '../api'
import type { AluminumProfile, ProfileColor, JointType, FinishGroup, Finish, Order, Series } from '../api'
import { visibleFinishGroups } from '../api'
import { JointSelectCode, StringSelect } from '../components/JointSelect'
import WallScheme from '../components/WallScheme'
import WallElevation, { ElevationTable } from '../components/WallElevation'
import Drawing, { availableViews } from '../components/Drawing'
import type { DrawView } from '../components/Drawing'
import type { ElevItem } from '../components/WallElevation'
import FinishBreakdown, { groupByFinish } from '../components/FinishBreakdown'
import { printSpec } from '../components/FinalSpec'

// ─── Types ────────────────────────────────────────────────────────────────────

type ConnType = 'B' | 'C'

export interface WallSeg {
  id: string
  name: string
  // Обозначение участка на чертеже, как в СП («П50»). Пусто — панели этой стены
  // нумеруются сквозной чертёжной нумерацией А1, А2…
  drawCode: string
  wallHeight: number
  wallLength: number
  leftNode: string
  rightNode: string
  topEdge: string
  bottomEdge: string
  numPanels: number
  connType: ConnType
  // Ширины панелей: авто — поровну от длины по узлам; вручную — свои значения
  // (например 664 / 597 / 597 / 664 или наличник 796,2 между узлами DG).
  widthMode: 'auto' | 'manual'
  panelWidths: number[]
  // Зазоры сверху/снизу (по умолчанию 7 и 5 мм) — вычитаются из высоты стены.
  gapTop: number
  gapBottom: number
  // Ряды по высоте: панели одна над другой (лист до 3000 мм, стена выше).
  numRows: number
  rowConn: string          // узел горизонтального стыка рядов (S/B/C/T…)
  heightMode: 'auto' | 'manual'
  rowHeights: number[]
  // Столбец со своей разбивкой по рядам (как П52/П53 в СП): [столбец] → высоты
  // рядов сверху вниз. Пустой элемент — столбец режется общими rowHeights.
  colRowHeights: number[][]
  // Объединение соседних панелей: прямоугольник от (row, col) на span столбцов
  // и rowSpan рядов — швы внутри убираются, панель становится одной.
  merges: { row: number; col: number; span: number; rowSpan?: number }[]
  // Отделка берётся с первого участка раскладки и держится синхронной
  finishFromFirst: boolean
  finishGroup: string
  finishName: string
  veneerDirection: string
  decor3d: string
  copies: number
  aluminumVertical: number
  aluminumHorizontal: number
  aluminumColor: string
  markup: number
  notes: string
  wallFacing: 'front' | 'back'
  // Отдельная панель вне стены: одна панель, размер задаётся прямо (высота × ширина),
  // зазоров, рядов и столбцов нет. Остальные настройки те же, что у стены.
  standalone?: boolean
}

export interface DoorSeg {
  id: string
  label: string
  doorRef: string
  openingW: number
  openingH: number
  ceilingH: number
  // Зазор сверху — такой же, как у стеновой панели: надпроёмная панель не
  // доходит до потолка. Снизу зазора НЕТ: там панель заходит в узел коробки.
  gapTop: number
  mountType: 'В ПОТОЛОК' | 'В ПРОЕМ'
  openingDir: 'ВНУТРЬ' | 'НАРУЖУ'
  hingeDir: 'СЛЕВА' | 'СПРАВА'
  leftNode: string
  rightNode: string
  topEdge: string
  bottomEdge: string
  // Добор обрамления
  wallDepth: number
  trimLeftNode: string
  trimLeftW: number    // ширина левого добора (= wallDepth по умолч.)
  trimLeftH: number    // высота/длина левого добора (= openingH по умолч.)
  trimRightNode: string
  trimRightW: number   // ширина правого добора
  trimRightH: number   // высота/длина правого добора
  trimTopLeftNode: string  // узел левой стороны верхнего добора
  trimTopRightNode: string // узел правой стороны верхнего добора
  trimTopW: number     // ширина верхнего добора (= openingW по умолч.)
  trimTopH: number     // высота верхнего добора (= wallDepth по умолч.)
  trimLeftWallNode: string   // узел внешнего (к стене) края левого добора
  trimRightWallNode: string  // узел внешнего (к стене) края правого добора
  // Отделка берётся с первого участка раскладки и держится синхронной
  finishFromFirst: boolean
  finishGroup: string
  finishName: string
  veneerDirection: string
  decor3d: string
  copies: number
  hasTrim: boolean
  notes: string
}

type ItemOrder = { type: 'wall' | 'door'; id: string }[]

interface PanelSpec {
  panelLabel: string
  wallName: string
  height: number
  width: number
  leftNode: string
  rightNode: string
  topEdge: string
  bottomEdge: string
  quantity: number
  finishGroup: string
  finishName: string
  veneerDirection: string
  decor3d: string
  aluminumVertical: number
  aluminumHorizontal: number
  aluminumColor: string
  markup: number
  notes: string
}

interface ProfileSpec {
  article: string
  name: string
  length: number
  quantity: number
  note: string
  price_per_piece: number
  total_cost: number
}

// ─── Static node data (для расчётов смещений) ─────────────────────────────────

interface NodeDef {
  code: string
  label: string
  offset: number
  heightOffset?: number  // смещение высоты панели (для верхней/нижней кромки)
  article: string | null
  ppe: number
}

const NODES: NodeDef[] = [
  { code: 'A',  label: 'A — Торцевой (финиш)',   offset: -15,   article: '104.256', ppe: 1   },
  { code: 'B',  label: 'B — Ламель',              offset: 0,     article: 'lamelle', ppe: 0.5 },
  { code: 'C',  label: 'C — Соединительный',      offset: -4,    article: '104.259', ppe: 0.5 },
  { code: 'D',  label: 'D — Угол нар. 90°',       offset: 19.4,  article: '104.270', ppe: 0.5 },
  { code: 'DG', label: 'DG — Угол вн. G',         offset: 51.9,  article: '104.270', ppe: 0.5 },
  { code: 'DH', label: 'DH — Угол вн. H',         offset: 43.5,  article: '104.270', ppe: 0.5 },
  { code: 'E',  label: 'E — Торцевой (+26 мм)',   offset: 26,    article: null,      ppe: 0   },
  // Внутренний угол — два узла, по одному на каждую из сходящихся панелей:
  // одна не доходит до стены на 15 мм, вторая — на 26 мм.
  { code: 'FL-15', label: 'FL-15 — Финишный лев.', offset: -15,   article: null,      ppe: 0   },
  { code: 'FL-26', label: 'FL-26 — Финишный лев.', offset: -26,   article: null,      ppe: 0   },
  { code: 'FR-15', label: 'FR-15 — Финишный пр.',  offset: -15,   article: null,      ppe: 0   },
  { code: 'FR-26', label: 'FR-26 — Финишный пр.',  offset: -26,   article: null,      ppe: 0   },
  { code: 'G',  label: 'G — Стык с коробкой (НАРУЖУ)',  offset: 50.1, article: null, ppe: 0 },
  { code: 'H',  label: 'H — Стык с коробкой (ВНУТРЬ)', offset: 58.5, article: null, ppe: 0 },
  { code: 'O',  label: 'O — Без профиля',          offset: -27.1, article: null,      ppe: 0   },
  { code: 'P',  label: 'P — Профиль-декор П-обр 6×6', offset: 0,  article: null,      ppe: 0   },
  { code: 'R',  label: 'R — Профиль П-обр 6×6 (зазор 6 мм)', offset: -6, article: null, ppe: 0 },
  { code: 'S',  label: 'S — Стык',                offset: 0,     article: null,      ppe: 0   },
  // Полка Step врезается в панель пазом 3,5 мм (подтверждено Виталием Габбасовым
  // 09.09.2026) — отдельный код, чтобы не путать со стыком рядов S.
  { code: 'STEP', label: 'S — Полка Step',        offset: -3.5,  article: null,      ppe: 0   },
  { code: 'T',  label: 'T — Тип T',               offset: 0,     article: null,      ppe: 0   },
  // Торец панели в финишном профиле 104.256, как у A. В Excel у I пустая
  // колонка «сколько добавляется шт», и профиль не начислялся (27.09.2026).
  { code: 'I',  label: 'I — Тип I',               offset: -1.2,  article: '104.256', ppe: 1   },
  // Теневой профиль: уменьшает высоту панели на 12 мм при установке сверху или снизу
  { code: 'TC', label: 'C — Теневой профиль',      offset: 0,     heightOffset: -12,  article: null, ppe: 0 },
]

const NODE_MAP = new Map<string, NodeDef>(NODES.map(n => [n.code, n]))

// Поправки узлов (offset) у NUOVO 50 и 60 РАЗНЫЕ (DG, DH, G, H), поэтому берём
// их из справочника серии, а NODES оставляем как fallback и для heightOffset
// узла TC, которого в справочнике нет.
type OffsetMap = Map<string, number>

export function offsetsOf(jointTypes: JointType[]): OffsetMap {
  return new Map(jointTypes.map(j => [j.code, j.offset_mm]))
}

function offsetOf(off: OffsetMap, code: string): number {
  return off.get(code) ?? NODE_MAP.get(code)?.offset ?? 0
}

// Панель над дверью, лист «Ввод данных к заказу» Excel:
//   высота = Н потолка − H проёма + (узел G ? hG : hH)
//   ширина = L проёма − (открывание/узел соединения)
// Константы у 50 и 60 разные — в 60 это K119/L119 (43 / 51,5 и 100,5…125,5),
// в 50 те же ячейки дают 33 / 46 и 80…115.
interface DoorGeom { hG: number; hH: number; wOutB: number; wOutC: number; wInB: number; wInC: number }

const DOOR_GEOM: Record<Series, DoorGeom> = {
  '60': { hG: 43, hH: 51.5, wOutB: 100.5, wOutC: 108.5, wInB: 117.5, wInC: 125.5 },
  '50': { hG: 33, hH: 46,   wOutB: 80,    wOutC: 88,    wInB: 107,   wInC: 115   },
}
// Лист «Ограничения и особенности» Excel NUOVO 60/50: лист 1200 × 3000 мм,
// минимальная панель 150 × 400 (шпон с 3D-фрезеровкой — 200 × 400), при
// стыковке по высоте каждая часть не меньше 400 мм, площадь < 0,5 кв.м
// считается как 0,5 кв.м.
const LIMITS = { maxW: 1200, maxH: 3000, minW: 150, minW3d: 200, minH: 400, minRowH: 400 }
const DEFAULT_GAP_TOP = 7
const DEFAULT_GAP_BOTTOM = 5
// Узлы, доступные в полях выбора, берутся из справочника серии: раньше это были
// захардкоженные списки, из-за чего заведённые в каталоге узлы (J — теневая
// коробка Complanar, K — теневой плинтус, у NUOVO 50 ещё L, M, N и угол Z) не
// предлагались вовсе, а фантомный TC предлагался, но не сохранялся.
// Порядок — как в каталоге, но самые ходовые узлы подняты наверх.
const NODE_ORDER = ['A', 'B', 'C', 'D', 'DG', 'DH', 'R', 'P', 'S', 'STEP']

// Тот же запасной справочник для превью в списке: без него поле показывало бы
// пустой список, даже когда коды известны.
const NODE_FALLBACK = NODES.map(n => ({ code: n.code, name: n.label }))

function codesOf(jointTypes: JointType[]): string[] {
  // Справочник не загрузился (нет сети, 403) — оставляем хардкод NODES, иначе
  // все поля выбора узлов оказываются пустыми и заказ не набрать.
  const src = jointTypes.length ? jointTypes.map(j => j.code) : NODES.map(n => n.code)
  return [...src]
    .sort((x, y) => {
      const ix = NODE_ORDER.indexOf(x), iy = NODE_ORDER.indexOf(y)
      if (ix >= 0 || iy >= 0) return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy)
      return x.localeCompare(y)
    })
}

// У двери ширина панели над проёмом посчитана только для ламели и соединительного
// профиля (лист «Ввод данных к заказу»), поэтому выбор здесь уже — остальные узлы
// дали бы неверный размер, а не просто другую картинку.
const DOOR_CONN_CODES = ['B', 'C']
const VENEER_DIRECTIONS = ['Вертикальное', 'Горизонтальное']

const DECORS_SHPON_15: string[] = [
  'American walnut 1,5 мм','Walnut Flamed 1,5 мм','Walnut Striped 1,5 мм',
  'Vienna Oak Flamed 1,5 мм','Breeze Oak 1,5 мм','Dark Gray Oak 1,5 мм',
  'Oak moka 1,5 мм','Oak thermo 1,5 мм','Noce Canaletto 1,5 мм','Noce Ondulato 1,5 мм',
  'Rovere Chiaro 1,5 мм','Rovere Fume 1,5 мм','Makassar 1,5 мм','Chok Ebano 1,5 мм','Teak 1,5 мм',
]
const DECORS_SHPON_25: string[] = [
  'American walnut 2,5 мм','Walnut Flamed 2,5 мм','Walnut Striped 2,5 мм',
  'Vienna Oak Flamed 2,5 мм','Breeze Oak 2,5 мм','Dark Gray Oak 2,5 мм',
  'Oak moka 2,5 мм','Oak thermo 2,5 мм','Noce Canaletto 2,5 мм','Noce Ondulato 2,5 мм',
  'Rovere Chiaro 2,5 мм','Rovere Fume 2,5 мм','Makassar 2,5 мм','Chok Ebano 2,5 мм',
  'Teak 2,5 мм','Dark Gey Lati 2,5 мм','Fondo',
]
const DECORS_SHPON_5: string[] = [
  'American walnut 5 мм','Walnut Flamed 5 мм','Walnut Striped 5 мм',
  'Vienna Oak Flamed 5 мм','Breeze Oak 5 мм','Dark Grey Oak 5 мм',
  'Oak moka 5 мм','Oak thermo 5 мм','Noce Canaletto 5 мм','Noce Ondulato 5 мм',
  'Rovere Chiaro 5 мм','Rovere Fume 5 мм','Makassar 5 мм','Chok Ebano 5 мм',
  'Teak 5 мм','Dark Gey Lati 5 мм',
]
const DECORS_LACATO: string[] = [
  'Nero 2,5 mm','Bianco 2,5 mm','Bianco Night 2,5 mm','Grigio 2,5 mm',
  'Grigio Chiaro 2,5 mm','Cioccolato 2,5 mm','Cappuccino 2,5 mm','Avorio 2,5 mm',
  'Rose 2,5 mm','Rocca 2,5 mm','Sabbia 2,5 mm','Viola 2,5 mm','Grigio Seta 2,5 mm',
  'Silver 2,5 mm','Ombra 2,5 mm','Grigio Fume 2,5 mm','Grafite 2,5 mm',
  'Pesco 2,5 mm','Tortora 2,5 mm','Corda 2,5 mm','Bruno 2,5 mm','RAL 2,5 mm',
]
// Группа КОЖА в Excel — только Pele; артикулы «(PELLE)» и «(WOOD)» входят
// в КОМПОЗИТ и выбираются там как отделка, отдельного декора им не нужно.
const DECORS_KOZHA: string[] = [
  'Pele Grigio','Pele Fumoso','Pele Marone','Pele Salar','Pele Black',
]

// Извлекает базовое имя декора без суффикса толщины ("Breeze Oak 1,5 мм" → "Breeze Oak")
function getDecorBaseName(decor: string): string {
  return decor.replace(/ ?(?:1[,.]5|2[,.]5|5) ?(?:мм|mm)$/i, '').trim()
}

// Уникальные базовые названия шпоновых декоров ("Breeze Oak", "American walnut", …)
// — это и есть список «Отделка» для группы ШПОН.
const SHPON_BASE_NAMES: string[] = [...new Set(
  [...DECORS_SHPON_15, ...DECORS_SHPON_25, ...DECORS_SHPON_5].map(getDecorBaseName)
)]

// Возвращает варианты декора для КОНКРЕТНОЙ отделки (не для группы)
function getDecorOptions(finishName: string, groupName: string): { group: string; items: string[] }[] {
  const g = groupName.toUpperCase()

  if (g.startsWith('ШПО')) {
    const byThickness = [
      { group: 'ШПОН 1,5 мм', src: DECORS_SHPON_15 },
      { group: 'ШПОН 2,5 мм', src: DECORS_SHPON_25 },
      // Фрезеровки 5 мм нет — из выбора убрана (07.10.2026). Список
      // DECORS_SHPON_5 и прайс «ШПОН 5 ММ» оставлены: по ним считаются старые заказы.
    ]
    // Отделка (базовое имя, напр. «Breeze Oak») выбрана — показываем только её
    // варианты по толщине: Breeze Oak 1,5 / 2,5 / 5 мм.
    if (finishName) {
      const result: { group: string; items: string[] }[] = []
      for (const { group, src } of byThickness) {
        const items = src.filter(d => getDecorBaseName(d) === finishName)
        if (items.length > 0) result.push({ group, items })
      }
      return result
    }
    // Отделка ещё не выбрана — показываем все декоры всех толщин.
    return byThickness.map(({ group, src }) => ({ group, items: src }))
  }

  if (g === 'LACATO' || g === 'LACATO 2,5 ММ') {
    if (finishName) {
      const items = DECORS_LACATO.filter(d => getDecorBaseName(d) === finishName)
      if (items.length > 0) return [{ group: 'LACATO 2,5 мм', items }]
    }
    return [{ group: 'LACATO 2,5 мм', items: DECORS_LACATO }]
  }

  if (g === 'КОЖА') return [{ group: 'КОЖА (Pele)', items: DECORS_KOZHA }]
  return []
}

// ─── ID generator ─────────────────────────────────────────────────────────────

let _seq = 0
const uid = () => `id${++_seq}`

// ─── Factories ────────────────────────────────────────────────────────────────

export function makeWall(n: number): WallSeg {
  return {
    id: uid(), name: `Стена ${n}`, drawCode: '', finishFromFirst: false,
    wallHeight: 2700, wallLength: 3000,
    leftNode: 'A', rightNode: 'A',
    topEdge: '', bottomEdge: '',
    numPanels: 0, connType: 'C',
    widthMode: 'auto', panelWidths: [],
    gapTop: DEFAULT_GAP_TOP, gapBottom: DEFAULT_GAP_BOTTOM,
    numRows: 1, rowConn: 'S', heightMode: 'auto', rowHeights: [], colRowHeights: [], merges: [],
    finishGroup: '', finishName: '',
    veneerDirection: '', decor3d: '',
    copies: 1,
    aluminumVertical: 0, aluminumHorizontal: 0, aluminumColor: '',
    markup: 0, notes: '',
    wallFacing: 'front' as const,
  }
}

export function makePanel(n: number): WallSeg {
  return {
    ...makeWall(n), name: `Панель ${n}`, standalone: true,
    wallHeight: 2700, wallLength: 600, numPanels: 1,
    gapTop: 0, gapBottom: 0,
  }
}

export function makeDoor(n: number): DoorSeg {
  return {
    id: uid(), label: `Дверной проём ${n}`,
    doorRef: '', openingW: 900, openingH: 2100, ceilingH: 2700,
    gapTop: DEFAULT_GAP_TOP,
    mountType: 'В ПРОЕМ', openingDir: 'ВНУТРЬ', hingeDir: 'СЛЕВА',
    leftNode: 'B', rightNode: 'B',
    topEdge: '', bottomEdge: '',
    wallDepth: 200, trimLeftNode: 'A', trimLeftW: 200, trimLeftH: 2100,
    trimRightNode: 'A', trimRightW: 200, trimRightH: 2100,
    trimTopLeftNode: 'A', trimTopRightNode: 'A', trimTopW: 900, trimTopH: 200,
    trimLeftWallNode: 'A', trimRightWallNode: 'A',
    finishFromFirst: false,
    finishGroup: '', finishName: '',
    veneerDirection: '', decor3d: '',
    copies: 1, hasTrim: false, notes: '',
  }
}

// Конфигуратор всегда открывается с чистого листа: черновик в localStorage больше
// не восстанавливается (иначе панели от NUOVO 60 «протекали» в NUOVO 50 и наоборот).
// Чистим ключ старых версий, чтобы он не висел в браузерах агентов.
try { localStorage.removeItem('nuovo60_config') } catch { /* приватный режим */ }

// Мигрируем стены (wallFacing) — восстановленные из localStorage и из заказа
function migrateWalls(raw: any[]): WallSeg[] {
  return (raw ?? []).filter(Boolean).map((wa: any) => ({
    ...wa,
    id: wa.id ?? uid(),
    name: wa.name ?? 'Стена',
    drawCode: wa.drawCode ?? '',
    wallHeight: wa.wallHeight ?? 2700,
    wallLength: wa.wallLength ?? 3000,
    numPanels: wa.numPanels ?? 0,
    connType: wa.connType ?? 'C',
    widthMode: wa.widthMode === 'manual' ? 'manual' : 'auto',
    panelWidths: Array.isArray(wa.panelWidths) ? wa.panelWidths : [],
    gapTop: wa.gapTop ?? DEFAULT_GAP_TOP,
    gapBottom: wa.gapBottom ?? DEFAULT_GAP_BOTTOM,
    numRows: Math.max(1, wa.numRows ?? 1),
    rowConn: wa.rowConn ?? 'S',
    heightMode: wa.heightMode === 'manual' ? 'manual' : 'auto',
    rowHeights: Array.isArray(wa.rowHeights) ? wa.rowHeights : [],
    colRowHeights: Array.isArray(wa.colRowHeights) ? wa.colRowHeights : [],
    merges: Array.isArray(wa.merges) ? wa.merges : [],
    finishFromFirst: wa.finishFromFirst === true,
    leftNode: wa.leftNode ?? 'A',
    rightNode: wa.rightNode ?? 'A',
    topEdge: wa.topEdge ?? '',
    bottomEdge: wa.bottomEdge ?? '',
    copies: wa.copies ?? 1,
    finishGroup: wa.finishGroup ?? '',
    finishName: wa.finishName ?? '',
    veneerDirection: wa.veneerDirection ?? '',
    decor3d: wa.decor3d ?? '',
    aluminumVertical: wa.aluminumVertical ?? 0,
    aluminumHorizontal: wa.aluminumHorizontal ?? 0,
    aluminumColor: wa.aluminumColor ?? '',
    markup: wa.markup ?? 0,
    notes: wa.notes ?? '',
    wallFacing: (wa.wallFacing ?? 'front') as 'front' | 'back',
  }))
}

// Мигрируем старые DoorSeg без новых полей добора обрамления
function migrateDoors(raw: any[]): DoorSeg[] {
  return (raw ?? []).filter(Boolean).map((da: any) => ({
    ...da,
    id: da.id ?? uid(),
    label: da.label ?? 'Дверной проём',
    doorRef: da.doorRef ?? '',
    openingW: da.openingW ?? 900,
    openingH: da.openingH ?? 2100,
    ceilingH: da.ceilingH ?? 2700,
    gapTop: da.gapTop ?? DEFAULT_GAP_TOP,
    mountType: da.mountType ?? 'В ПРОЕМ',
    openingDir: da.openingDir ?? 'ВНУТРЬ',
    hingeDir: da.hingeDir ?? 'СЛЕВА',
    topEdge: da.topEdge ?? '',
    bottomEdge: da.bottomEdge ?? '',
    finishFromFirst: da.finishFromFirst === true,
    finishGroup: da.finishGroup ?? '',
    finishName: da.finishName ?? '',
    veneerDirection: da.veneerDirection ?? '',
    decor3d: da.decor3d ?? '',
    copies: da.copies ?? 1,
    notes: da.notes ?? '',
    wallDepth: da.wallDepth ?? 200,
    trimLeftNode: da.trimLeftNode ?? 'A',
    trimLeftW: da.trimLeftW ?? da.wallDepth ?? 200,
    trimLeftH: da.trimLeftH ?? da.openingH ?? 2100,
    trimRightNode: da.trimRightNode ?? 'A',
    trimRightW: da.trimRightW ?? da.wallDepth ?? 200,
    trimRightH: da.trimRightH ?? da.openingH ?? 2100,
    trimTopLeftNode: da.trimTopLeftNode ?? 'A',
    trimTopRightNode: da.trimTopRightNode ?? 'A',
    trimTopW: da.trimTopW ?? da.openingW ?? 900,
    trimTopH: da.trimTopH ?? da.wallDepth ?? 200,
    trimLeftWallNode: da.trimLeftWallNode ?? 'A',
    trimRightWallNode: da.trimRightWallNode ?? 'A',
    hasTrim: da.hasTrim ?? false,
    leftNode: ['B', 'C'].includes(da.leftNode) ? da.leftNode : 'B',
    rightNode: ['B', 'C'].includes(da.rightNode) ? da.rightNode : 'B',
  }))
}

// ─── Calculations ─────────────────────────────────────────────────────────────

const half = (n: number) => Math.round(n * 2) / 2

interface WallCalc {
  valid: boolean
  wallLengthByPanels: number   // длина по узлам (с поправками краёв и стыков)
  panelHeight: number          // высота панели целиком (все ряды)
  panelWidth: number           // ширина при авто-раскладке (поровну)
  widths: number[]             // ширина каждой панели (авто или вручную)
  widthsSum: number            // сумма ширин (в ручном режиме сверяем с длиной по узлам)
  rowHeights: number[]         // высота каждого ряда (авто поровну или вручную)
  rowHeightsSum: number
  colRows: number[][]          // [столбец][ряд] — фактическая разбивка столбца
  cells: WallCell[]            // панели стены с учётом объединений
}

// Одна панель стены. span > 1 — объединённая: занимает несколько столбцов,
// её ширина включает убранные швы.
export interface WallCell {
  row: number
  col: number
  span: number      // столбцов
  rowSpan: number   // рядов
  width: number
  height: number
}

const EMPTY_CALC: WallCalc = {
  valid: false, wallLengthByPanels: 0, panelHeight: 0, panelWidth: 0,
  widths: [], widthsSum: 0, rowHeights: [], rowHeightsSum: 0, colRows: [], cells: [],
}

export function calcWall(w: WallSeg, off: OffsetMap): WallCalc {
  if (!w.wallHeight || !w.wallLength || !w.numPanels || w.numPanels < 1) return EMPTY_CALC
  const N = w.numPanels
  const R = Math.max(1, w.numRows || 1)
  // Отдельная панель: введённые высота и ширина — это размер самой панели,
  // поправки узлов и зазоры к ней не применяются.
  const lOff = w.standalone ? 0 : offsetOf(off, w.leftNode)
  const rOff = w.standalone ? 0 : offsetOf(off, w.rightNode)
  const connAdj = w.connType === 'C' ? (N - 1) * 4 : 0
  const wlbp = w.wallLength + lOff + rOff - connAdj
  const topOff = w.standalone ? 0 : NODE_MAP.get(w.topEdge)?.heightOffset ?? 0
  const botOff = w.standalone ? 0 : NODE_MAP.get(w.bottomEdge)?.heightOffset ?? 0
  // Зазоры 7 + 5 мм по умолчанию; их можно изменить или обнулить в карточке стены.
  const gapTop = w.gapTop ?? DEFAULT_GAP_TOP
  const gapBottom = w.gapBottom ?? DEFAULT_GAP_BOTTOM
  const ph = w.wallHeight + topOff + botOff - gapTop - gapBottom
  const pw = half(wlbp / N)

  const widths = w.widthMode === 'manual'
    ? Array.from({ length: N }, (_, i) => w.panelWidths[i] || 0)
    : Array.from({ length: N }, () => pw)
  const widthsSum = Math.round(widths.reduce((s, x) => s + x, 0) * 10) / 10

  // Ряды по высоте: соединительный профиль C съедает 4 мм на стык, как и по ширине.
  const rowAdj = w.rowConn === 'C' ? (R - 1) * 4 : 0
  const rh = half((ph - rowAdj) / R)
  const rowHeights = w.heightMode === 'manual' && R > 1
    ? Array.from({ length: R }, (_, i) => w.rowHeights[i] || 0)
    : Array.from({ length: R }, () => R === 1 ? ph : rh)
  const rowHeightsSum = Math.round(rowHeights.reduce((s, x) => s + x, 0) * 10) / 10

  // Столбец с собственной разбивкой перекрывает общую (верхний ряд-добор и т.п.)
  const colRows = widths.map((_, i) => {
    const own = w.colRowHeights?.[i]
    return own && own.length ? own.map(v => v || 0) : rowHeights
  })

  // Панели с учётом объединений. Объединять можно только соседние столбцы, у
  // которых этот ряд лежит на той же высоте и той же толщины — иначе шов убрать
  // нельзя. Ширина объединённой панели включает убранные швы: соединительный
  // профиль C съедал 4 мм на стык, П-образный R — 6 мм.
  const seam = Math.max(0, -offsetOf(off, w.connType))
  const rowSeam = Math.max(0, -offsetOf(off, w.rowConn || 'S'))
  const rowTop = (col: number, row: number) =>
    (colRows[col] ?? []).slice(0, row).reduce((s, v) => s + v, 0)

  const cellWidth = (col: number, span: number) =>
    Math.round((widths.slice(col, col + span).reduce((s, v) => s + v, 0) + (span - 1) * seam) * 10) / 10
  const cellHeight = (col: number, row: number, rowSpan: number) =>
    Math.round(((colRows[col] ?? []).slice(row, row + rowSpan).reduce((s, v) => s + v, 0)
      + (rowSpan - 1) * rowSeam) * 10) / 10

  // Принимаем объединение, только если его прямоугольник целиком существует,
  // ряды в задетых столбцах лежат одинаково и он не пересекает уже принятые.
  const taken = new Set<string>()
  const accepted: { row: number; col: number; span: number; rowSpan: number }[] = []
  for (const m of w.merges ?? []) {
    const span = Math.max(1, Math.round(m.span ?? 1))
    const rowSpan = Math.max(1, Math.round(m.rowSpan ?? 1))
    if (span === 1 && rowSpan === 1) continue
    if (m.col < 0 || m.col + span > widths.length || m.row < 0) continue
    const base = colRows[m.col] ?? []
    if (m.row + rowSpan > base.length) continue
    let ok = true
    for (let ci = m.col; ci < m.col + span && ok; ci++) {
      const rs = colRows[ci] ?? []
      if (m.row + rowSpan > rs.length || rowTop(ci, m.row) !== rowTop(m.col, m.row)) { ok = false; break }
      for (let ri = m.row; ri < m.row + rowSpan; ri++) {
        if (rs[ri] !== base[ri] || taken.has(`${ri}:${ci}`)) { ok = false; break }
      }
    }
    if (!ok) continue
    for (let ci = m.col; ci < m.col + span; ci++)
      for (let ri = m.row; ri < m.row + rowSpan; ri++) taken.add(`${ri}:${ci}`)
    accepted.push({ row: m.row, col: m.col, span, rowSpan })
  }
  const mergeAt = new Map(accepted.map(a => [`${a.row}:${a.col}`, a]))

  const cells: WallCell[] = []
  const maxRows = Math.max(...colRows.map(rs => rs.length), 0)
  for (let r = 0; r < maxRows; r++) {
    for (let i = 0; i < widths.length; i++) {
      const rows = colRows[i] ?? []
      if (r >= rows.length) continue
      const m = mergeAt.get(`${r}:${i}`)
      if (!m && taken.has(`${r}:${i}`)) continue     // поглощена объединением
      const span = m?.span ?? 1
      const rowSpan = m?.rowSpan ?? 1
      cells.push({
        row: r, col: i, span, rowSpan,
        width: cellWidth(i, span),
        height: cellHeight(i, r, rowSpan),
      })
    }
  }

  return {
    valid: true,
    wallLengthByPanels: Math.round(wlbp * 10) / 10,
    panelHeight: ph, panelWidth: pw,
    widths, widthsSum, rowHeights, rowHeightsSum, colRows, cells,
  }
}

// Ширина/высота панели вне лимитов листа — текст предупреждения или null.
function panelLimitWarning(width: number, height: number, is3d: boolean): string | null {
  const problems: string[] = []
  if (width > LIMITS.maxW) problems.push(`ширина ${width} > ${LIMITS.maxW} мм`)
  if (height > LIMITS.maxH) problems.push(`высота ${height} > ${LIMITS.maxH} мм`)
  const minW = is3d ? LIMITS.minW3d : LIMITS.minW
  if (width > 0 && width < minW) problems.push(`ширина ${width} < ${minW} мм`)
  if (height > 0 && height < LIMITS.minH) problems.push(`высота ${height} < ${LIMITS.minH} мм`)
  return problems.length ? problems.join(', ') : null
}

function calcDoorPanelWidth(d: DoorSeg, g: DoorGeom): number {
  const node = d.leftNode
  const adj = (d.openingDir === 'НАРУЖУ' && node === 'B') ? g.wOutB
            : (d.openingDir === 'НАРУЖУ')                  ? g.wOutC
            : (node === 'B')                               ? g.wInB
            :                                                g.wInC
  return Math.round((d.openingW - adj) * 2) / 2
}

// Высота панели над проёмом: просвет над проёмом плюс заход в узел коробки
// (у 60-й +43 мм для G и +51,5 мм для H) МИНУС зазор сверху — панель не
// доходит до потолка ровно так же, как стеновая. Снизу зазора нет: там панель
// прячется в коробку двери.
function calcDoorPanelHeight(d: DoorSeg, dtype: 'G' | 'H', g: DoorGeom): number {
  return d.ceilingH - d.openingH + (dtype === 'G' ? g.hG : g.hH) - (d.gapTop ?? DEFAULT_GAP_TOP)
}

function suggestPanels(w: WallSeg, off: OffsetMap, maxW = 1200): number {
  const lOff = offsetOf(off, w.leftNode)
  const rOff = offsetOf(off, w.rightNode)
  const est = w.wallLength + lOff + rOff
  let n = Math.max(1, Math.ceil(est / maxW))
  if (w.connType === 'C') {
    const refined = est - (n - 1) * 4
    n = Math.max(1, Math.ceil(refined / maxW))
  }
  return n
}

export function buildSpec(
  walls: WallSeg[],
  doors: DoorSeg[],
  off: OffsetMap,
  geom: DoorGeom,
  priceMap: Record<string, number> = {},
  itemOrder?: ItemOrder,
  jointTypes: JointType[] = [],
): { panels: PanelSpec[]; profiles: ProfileSpec[] } {
  const panels: PanelSpec[] = []
  const pc: Record<string, number> = {
    '104.256': 0, '104.259': 0, '104.270': 0,
    'lamelle': 0, 'hanger': 0, 'al_decor': 0,
  }
  let totalPanels = 0

  // Артикул и расход профиля на кромку: сначала справочник серии (там заведены
  // и узлы, которых нет в NODES — J, K, L, M, N, Z), потом хардкод как запасной.
  const catalog = new Map(jointTypes.map(j => [j.code, j]))

  function addEdge(code: string, mult: number) {
    const jt = catalog.get(code)
    let article = jt?.profile_article || null
    let ppe = jt?.profile_count ?? 0
    if (!article || ppe === 0) {
      const info = NODE_MAP.get(code)
      if (!info || info.ppe === 0 || info.article === null) return
      article = info.article
      ppe = info.ppe
    }
    // В справочнике ламель записана как «ламель», в счётчике ключ — 'lamelle'.
    const key = article === 'ламель' ? 'lamelle' : article
    if (key in pc) pc[key] += ppe * mult
  }

  const addWallPanels = (w: WallSeg) => {
    const wi = walls.indexOf(w)
    const c = calcWall(w, off)
    if (!c.valid) return
    const copies = Math.max(1, w.copies)
    const N = w.numPanels
    const maxR = Math.max(...c.colRows.map(rs => rs.length), 1)
    totalPanels += c.cells.length * copies
    // Ряды сверху вниз, в ряду слева направо: схема раскладки берёт первые N
    // панелей стены как верхний ряд. Столбцы могут делиться по-разному,
    // соседние панели ряда — объединяться.
    {
      for (const cell of c.cells) {
        const r = cell.row, i = cell.col
        const colRows = c.colRows[i] ?? []
        const last = i + cell.span - 1
        panels.push({
          panelLabel: maxR > 1 ? `${wi + 1}.${r + 1}.${i + 1}` : `${wi + 1}.${i + 1}`,
          wallName: w.name,
          height: cell.height,
          width: cell.width,
          leftNode:  i === 0        ? w.leftNode  : w.connType,
          rightNode: last === N - 1 ? w.rightNode : w.connType,
          topEdge:    r === 0     ? w.topEdge    : w.rowConn,
          bottomEdge: r + cell.rowSpan === colRows.length ? w.bottomEdge : w.rowConn,
          quantity: copies,
          finishGroup: w.finishGroup,
          finishName: w.finishName,
          veneerDirection: w.veneerDirection,
          decor3d: w.decor3d,
          aluminumVertical: w.aluminumVertical,
          aluminumHorizontal: w.aluminumHorizontal,
          aluminumColor: w.aluminumColor,
          markup: w.markup,
          notes: w.notes,
        })
      }
    }
    // Профили считаем по кромкам каждой панели: у общей раскладки результат тот
    // же, но столбцы с разным числом рядов и объединённые панели (шов убран,
    // профиля на нём нет) учитываются верно.
    for (const cell of c.cells) {
      const last = cell.col + cell.span - 1
      addEdge(cell.col === 0 ? w.leftNode : w.connType, copies)
      addEdge(last === N - 1 ? w.rightNode : w.connType, copies)
      const rows = c.colRows[cell.col] ?? []
      if (cell.row > 0) addEdge(w.rowConn, copies)
      if (cell.row + cell.rowSpan < rows.length) addEdge(w.rowConn, copies)
    }
    if (w.aluminumVertical > 0 || w.aluminumHorizontal > 0) {
      const alV = Math.ceil(c.panelHeight / 2995) * w.aluminumVertical
      const alH = Math.ceil(c.panelWidth / 2995) * w.aluminumHorizontal
      pc['al_decor'] += (alV + alH) * N * copies
    }
  }

  const addDoorPanels = (d: DoorSeg) => {
    const di = doors.indexOf(d)
    const copies = Math.max(1, d.copies)
    const doorLabel = `Д${di + 1}`
    const doorName = d.label + (d.doorRef ? ` (${d.doorRef})` : '')
    const trimBase = {
      topEdge: '', bottomEdge: '',
      quantity: copies,
      finishGroup: d.finishGroup, finishName: d.finishName,
      veneerDirection: d.veneerDirection, decor3d: d.decor3d,
      aluminumVertical: 0, aluminumHorizontal: 0, aluminumColor: '',
      markup: 0, notes: '',
    }

    // Панель НАД проёмом (только В ПРОЕМ)
    if (d.mountType !== 'В ПОТОЛОК') {
      const dtype = d.openingDir === 'НАРУЖУ' ? 'G' : 'H'
      const ph = Math.round(calcDoorPanelHeight(d, dtype, geom) * 2) / 2
      const pw = calcDoorPanelWidth(d, geom)
      panels.push({
        panelLabel: doorLabel,
        wallName: doorName + ' — Надпроёмная',
        height: ph, width: pw,
        leftNode: d.leftNode, rightNode: d.rightNode,
        topEdge: d.topEdge, bottomEdge: dtype,
        quantity: copies,
        finishGroup: d.finishGroup, finishName: d.finishName,
        veneerDirection: d.veneerDirection, decor3d: d.decor3d,
        aluminumVertical: 0, aluminumHorizontal: 0, aluminumColor: '',
        markup: 0, notes: d.notes,
      })
      totalPanels += copies
      addEdge(d.leftNode, copies)
      addEdge(d.rightNode, copies)
      // Отдельная ламель на узлы G и H не начисляется: их обработка уже
      // оплачена ценой узла (800 руб/пм), а строка ламели давала вторую
      // оплату того же. Подтверждено Виталием Габбасовым 01.09.2026.
    }

    // Панели добора обрамления (только если hasTrim)
    if (d.hasTrim === true) {
      let trimN = 1

      if (d.mountType !== 'В ПОТОЛОК') {
        const tw = d.trimTopW || d.openingW
        const th = d.trimTopH || d.wallDepth
        panels.push({
          ...trimBase,
          panelLabel: `${doorLabel}.${trimN++}`,
          wallName: `${doorName} — Верхнее`,
          height: th, width: tw,
          leftNode: d.trimTopLeftNode || 'A', rightNode: d.trimTopRightNode || 'A',
        })
        totalPanels += copies
        // Раньше здесь стояло жёсткое «A» — выбранные узлы торцов верхнего
        // добора в расход профиля не попадали.
        addEdge(d.trimTopLeftNode || 'A', copies)
        addEdge(d.trimTopRightNode || 'A', copies)
      }

      const lw = d.trimLeftW || d.wallDepth
      const lh = d.trimLeftH || d.openingH
      panels.push({
        ...trimBase,
        panelLabel: `${doorLabel}.${trimN++}`,
        wallName: `${doorName} — Левое`,
        height: lh, width: lw,
        leftNode: d.trimLeftWallNode || 'A', rightNode: 'O',
      })
      totalPanels += copies
      addEdge(d.trimLeftWallNode || 'A', copies)

      const rw = d.trimRightW || d.wallDepth
      const rh = d.trimRightH || d.openingH
      panels.push({
        ...trimBase,
        panelLabel: `${doorLabel}.${trimN++}`,
        wallName: `${doorName} — Правое`,
        height: rh, width: rw,
        leftNode: 'O', rightNode: d.trimRightWallNode || 'A',
      })
      totalPanels += copies
      addEdge(d.trimRightWallNode || 'A', copies)
    }
  }

  // Панели идут в порядке карточек на экране: дверной проём, вставленный
  // после «Стены 1», в спецификации стоит сразу за ней, а не в самом низу.
  const order: ItemOrder = itemOrder?.length
    ? itemOrder
    : [...walls.map(w => ({ type: 'wall' as const, id: w.id })), ...doors.map(d => ({ type: 'door' as const, id: d.id }))]
  for (const item of order) {
    if (item.type === 'wall') {
      const w = walls.find(w => w.id === item.id)
      if (w) addWallPanels(w)
    } else {
      const d = doors.find(d => d.id === item.id)
      if (d) addDoorPanels(d)
    }
  }

  pc['hanger'] = totalPanels * 4

  const profiles: ProfileSpec[] = []
  const push = (article: string, name: string, length: number, qty: number, note: string) => {
    const price = priceMap[article] ?? 0
    profiles.push({ article, name, length, quantity: qty, note, price_per_piece: price, total_cost: price * qty })
  }
  if (pc['104.256'] > 0)  push('104.256',    'Торцевой финишный профиль',              2995, Math.ceil(pc['104.256']),  'Считается поштучно')
  if (pc['104.259'] > 0)  push('104.259',    'Соединительный профиль',                 2995, Math.ceil(pc['104.259']),  '')
  if (pc['104.270'] > 0)  push('104.270',    'Угловой профиль',                        2995, Math.ceil(pc['104.270']),  '')
  if (pc['lamelle'] > 0)  push('ламель',   'Ламель соединительная (тип B)',          2995, Math.ceil(pc['lamelle']),   '')
  if (pc['hanger'] > 0)   push('МДФ 10',  'Навес стеновой панели',                 900,  pc['hanger'],              '4 шт на каждую панель')
  if (pc['al_decor'] > 0) push('П 6x6',      'Алюминиевый декоративный профиль П 6×6', 2995, Math.ceil(pc['al_decor']), 'Декоративный алюминий')

  return { panels, profiles }
}

// Развёртка (вид спереди): участки идут слева направо в порядке карточек,
// углы разворачиваются в одну плоскость. Панели те же, что в спецификации.
function buildElevation(
  walls: WallSeg[], doors: DoorSeg[], itemOrder: ItemOrder,
  off: OffsetMap, geom: DoorGeom,
): ElevItem[] {
  const items: ElevItem[] = []
  // Обозначения панелей на чертеже — сквозные А1, А2, … слева направо, как в
  // чертеже развёртки Зотова А.М. («Стеновые панели, Выставка, стена 1»):
  // панель над проёмом получает свой номер в этой же последовательности.
  let drawSeq = 0
  const nextDraw = () => `А${++drawSeq}`
  const order: ItemOrder = itemOrder.length
    ? itemOrder
    : [...walls.map(w => ({ type: 'wall' as const, id: w.id })), ...doors.map(d => ({ type: 'door' as const, id: d.id }))]

  for (const item of order) {
    if (item.type === 'wall') {
      const w = walls.find(x => x.id === item.id)
      if (!w) continue
      const c = calcWall(w, off)
      if (!c.valid) continue
      const wi = walls.indexOf(w)
      const maxR = Math.max(...c.colRows.map(rs => rs.length), 1)
      // Обозначения на чертеже идут в том же порядке, что и строки спецификации:
      // ряд сверху вниз, в ряду слева направо (объединённая панель — одна).
      // С обозначением участка панели нумеруются внутри него как в СП (п.1, п.2…),
      // без него — сквозной чертёжной нумерацией по всей развёртке (А1, А2…).
      const cells = c.cells.map((cl, k) => ({
        ...cl,
        label: maxR > 1 ? `${wi + 1}.${cl.row + 1}.${cl.col + 1}` : `${wi + 1}.${cl.col + 1}`,
        drawLabel: w.drawCode ? `п.${k + 1}` : nextDraw(),
      }))
      items.push({
        kind: 'wall', id: w.id, name: w.drawCode ? `${w.drawCode} · ${w.name}` : w.name,
        wallLength: w.wallLength, wallHeight: w.wallHeight,
        lengthByNodes: c.wallLengthByPanels,
        gapTop: w.gapTop ?? DEFAULT_GAP_TOP, gapBottom: w.gapBottom ?? DEFAULT_GAP_BOTTOM,
        widths: c.widths, colRows: c.colRows, cells,
        leftNode: w.leftNode, rightNode: w.rightNode,
        topEdge: w.topEdge, bottomEdge: w.bottomEdge,
        connType: w.connType, rowConn: w.rowConn || 'S',
        copies: Math.max(1, w.copies),
        spec: {
          finishGroup: w.finishGroup, finishName: w.finishName,
          veneerDirection: w.veneerDirection, decor3d: w.decor3d,
          aluminumVertical: w.aluminumVertical, aluminumHorizontal: w.aluminumHorizontal,
          aluminumColor: w.aluminumColor,
          wallFacing: w.wallFacing, notes: w.notes,
        },
      })
    } else {
      const d = doors.find(x => x.id === item.id)
      if (!d) continue
      const di = doors.indexOf(d)
      const inOpening = d.mountType !== 'В ПОТОЛОК'
      const dtype = inOpening ? (d.openingDir === 'НАРУЖУ' ? 'G' : 'H') : null
      items.push({
        kind: 'door', id: d.id,
        label: d.label + (d.doorRef ? ` (${d.doorRef})` : ''),
        openingW: d.openingW, openingH: d.openingH, ceilingH: d.ceilingH,
        gapTop: d.gapTop ?? DEFAULT_GAP_TOP,
        panelLabel: `Д${di + 1}`,
        panelDrawLabel: dtype ? nextDraw() : '',
        doorLabel: d.doorRef ? `Д-${d.doorRef}` : `Дверь ${di + 1}`,
        panelW: dtype ? calcDoorPanelWidth(d, geom) : null,
        panelH: dtype ? half(calcDoorPanelHeight(d, dtype, geom)) : null,
        leftNode: d.leftNode, rightNode: d.rightNode,
        topEdge: d.topEdge, bottomEdge: dtype ?? '',
        hingeLeft: d.hingeDir !== 'СПРАВА',
        opensOut: d.openingDir === 'НАРУЖУ',
        copies: Math.max(1, d.copies),
        spec: {
          finishGroup: d.finishGroup, finishName: d.finishName,
          veneerDirection: d.veneerDirection, decor3d: d.decor3d,
          mountType: d.mountType, wallDepth: d.wallDepth, notes: d.notes,
        },
        trim: d.hasTrim === true ? {
          label: `Д${di + 1}`,
          drawLabels: [
            inOpening ? nextDraw() : '',   // верхний добор только при монтаже в проём
            nextDraw(), nextDraw(),
          ],
          top: inOpening ? {
            w: d.trimTopW || d.openingW,
            h: d.trimTopH || d.wallDepth,
            leftNode: d.trimTopLeftNode || 'A',
            rightNode: d.trimTopRightNode || 'A',
          } : null,
          left: {
            w: d.trimLeftW || d.wallDepth,
            h: d.trimLeftH || d.openingH,
            wallNode: d.trimLeftWallNode || 'A',
          },
          right: {
            w: d.trimRightW || d.wallDepth,
            h: d.trimRightH || d.openingH,
            wallNode: d.trimRightWallNode || 'A',
          },
        } : null,
      })
    }
  }
  return items
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isVeneerGroup(name: string) {
  return name.startsWith('ШПО')
}

function getJointPrice(jointTypes: JointType[], code: string): number {
  return jointTypes.find(j => j.code === code)?.price_per_meter ?? 0
}

// Нормализует имя декора для сопоставления с прайсом в БД
// ("Breeze Oak 1,5 мм" / "Noce Ondulato 1,5мм" → "breeze oak 1.5мм")
function normDecor(s: string): string {
  return s.toLowerCase().replace('ё', 'е').replace(',', '.').replace(/\s*(мм|mm)/, 'мм').replace(/\s+/g, ' ').trim()
}

// Отделка, по которой считается цена панели. Шпон: цена зависит от выбранного
// декора с толщиной (напр. «Breeze Oak 5 мм»), который лежит в группах
// ШПОН 1,5/2,5/5 ММ. Та же отделка сохраняется в панель заказа — по ней
// бэкенд считает total_cost для выгрузки в Cascate.
function findPricedFinish(finishGroups: FinishGroup[], groupName: string, finishName: string, decor3d?: string): Finish | undefined {
  if (isVeneerGroup(groupName) && decor3d) {
    const target = normDecor(decor3d)
    for (const g of finishGroups) {
      const f = (g.finishes as Finish[]).find(f => normDecor(f.name) === target)
      if (f) return f
    }
    // Декора с толщиной в прайсе нет — у NUOVO 50 групп ШПОН 1,5/2,5/5 ММ нет
    // вовсе, и Excel 50-й считает цену по самой отделке (VLOOKUP по колонке
    // «ОТДЕЛКА»), декор на неё не влияет. Без этого отката отделка стоила 0 ₽
    // и в итог шли одни узлы (06.10.2026).
  }
  const g = finishGroups.find(g => g.name === groupName)
  return (g?.finishes as Finish[] | undefined)?.find(f => f.name === finishName)
}

export function getFinishPrice(finishGroups: FinishGroup[], groupName: string, finishName: string, decor3d?: string): number {
  return findPricedFinish(finishGroups, groupName, finishName, decor3d)?.price_sqm ?? 0
}

function calcPanelCosts(
  p: PanelSpec,
  jointTypes: JointType[],
  finishGroups: FinishGroup[],
) {
  const lp = getJointPrice(jointTypes, p.leftNode)
  const rp = getJointPrice(jointTypes, p.rightNode)
  const tp = getJointPrice(jointTypes, p.topEdge)
  const bp = getJointPrice(jointTypes, p.bottomEdge)
  const sideCost = (lp + rp) * p.height * 0.001 * p.quantity
  const topBotCost = (tp + bp) * p.width * 0.001 * p.quantity
  // Excel: R = ЕСЛИ(AN<0,5;"0,5"; В×Ш×Кол/1000000) — минимум 0,5 кв.м
  // применяется к строке целиком (с количеством), а не к каждой панели.
  const areaSqm = Math.max(p.height * p.width / 1_000_000 * p.quantity, 0.5)
  const finishPrice = getFinishPrice(finishGroups, p.finishGroup, p.finishName, p.decor3d)
  const finishCost = finishPrice * areaSqm * (1 + p.markup / 100)
  // Алюминиевый декор П 6×6 в стоимость панели не входит — он идёт отдельной
  // строкой в спецификации профилей (как T145 и L198 в Excel-шаблоне).
  const total = sideCost + topBotCost + finishCost
  return { sideCost, topBotCost, areaSqm, finishCost, total }
}

const fmt = (n: number) => n > 0 ? n.toLocaleString('ru-RU', { maximumFractionDigits: 0 }) : '—'

// ─── StepNav ─────────────────────────────────────────────────────────────────

// Чертёжные виды (Drawing.tsx) временно скрыты со страницы: графика ещё сырая,
// раскладку ведём по прежним схемам. Код, стили и тесты на месте — поставить
// true, и вкладки «Развёртка / План / Разрезы / Узлы / Кромки» вернутся.
const SHOW_DRAWING: boolean = false

const STEP_LABELS = ['Стены и узлы', 'Отделки', 'Спецификация', 'Оформление']

function StepNav({ step, onStep }: { step: number; onStep: (s: number) => void }) {
  return (
    <div className="no-print" style={{
      display: 'flex', borderRadius: 10, overflow: 'hidden',
      border: '1.5px solid #e2e8f0', marginBottom: 24,
    }}>
      {STEP_LABELS.map((label, i) => {
        const n = i + 1
        const active = step === n
        const done = step > n
        return (
          <button key={n} type="button"
            onClick={() => onStep(n)}
            style={{
              flex: 1, padding: '11px 6px', border: 'none',
              borderRight: n < 4 ? '1px solid #e2e8f0' : 'none',
              cursor: 'pointer', textAlign: 'center', transition: 'all .15s',
              background: active ? '#4c6ef5' : done ? '#eef2ff' : '#fafafa',
              color: active ? '#fff' : done ? '#4c6ef5' : '#94a3b8',
            }}
          >
            <span style={{ display: 'block', fontSize: '0.62rem', opacity: active ? 0.85 : 0.7, marginBottom: 3, fontWeight: 600, letterSpacing: '.03em' }}>
              {done ? '✓ готово' : `ШАГ ${n}`}
            </span>
            <span style={{ display: 'block', fontSize: '0.82rem', fontWeight: active ? 700 : done ? 600 : 400 }}>
              {label}
            </span>
          </button>
        )
      })}
    </div>
  )
}

// ─── WallCard ─────────────────────────────────────────────────────────────────

interface WallCardProps {
  wall: WallSeg
  panels?: PanelSpec[]   // панели этой стены из спецификации — для мини-схемы
  jointTypes: JointType[]
  finishGroups: FinishGroup[]
  profileColors: ProfileColor[]
  onChange: (u: Partial<WallSeg>) => void
  onRemove: () => void
  canRemove: boolean
  phase?: 'geometry' | 'finish'
  isFirst?: boolean      // первый участок раскладки — образец отделки для остальных
}

function WallCard({ wall, panels = [], jointTypes, finishGroups, profileColors, onChange, onRemove, canRemove, phase, isFirst }: WallCardProps) {
  const wallOffsets = useMemo(() => offsetsOf(jointTypes), [jointTypes])
  const allCodes = useMemo(() => codesOf(jointTypes), [jointTypes])
  const calc = calcWall(wall, wallOffsets)
  const is3d = isVeneerGroup(wall.finishGroup) && !!wall.decor3d
  const R = calc.rowHeights.length
  const limitWarnings = calc.valid
    ? [...new Set(calc.cells.map(c => panelLimitWarning(c.width, c.height, is3d)).filter(Boolean))] as string[]
    : []
  const hasColRows = (wall.colRowHeights ?? []).some(rs => rs && rs.length > 0)
  const setColRows = (i: number, rs: number[]) => {
    const arr = Array.from({ length: wall.numPanels }, (_, k) => wall.colRowHeights?.[k] ?? [])
    arr[i] = rs
    onChange({ colRowHeights: arr })
  }
  // Объединение соседних панелей в ряду: клик по ячейке присоединяет её к
  // соседней слева, повторный клик по объединённой — разбирает обратно.
  const mergeWithLeft = (row: number, col: number) => {
    const cell = calc.cells.find(c => c.row === row && c.col === col)
    if (!cell) return
    const left = calc.cells.filter(c => c.row === row && c.col + c.span === col && c.rowSpan === cell.rowSpan).pop()
    if (!left) return
    const rest = (wall.merges ?? []).filter(m => !(m.row === row && (m.col === left.col || m.col === col)))
    onChange({ merges: [...rest, { row, col: left.col, span: left.span + cell.span, rowSpan: cell.rowSpan }] })
  }
  // Объединение по высоте: панель прирастает соседней сверху (тот же столбец
  // и та же ширина), швы рядов между ними убираются.
  const mergeWithAbove = (row: number, col: number) => {
    const cell = calc.cells.find(c => c.row === row && c.col === col)
    if (!cell) return
    const above = calc.cells.find(c => c.col === col && c.row + c.rowSpan === row && c.span === cell.span)
    if (!above) return
    const rest = (wall.merges ?? []).filter(m =>
      !(m.col === col && (m.row === above.row || m.row === row)))
    onChange({ merges: [...rest, { row: above.row, col, span: cell.span, rowSpan: above.rowSpan + cell.rowSpan }] })
  }
  const splitCell = (row: number, col: number) =>
    onChange({ merges: (wall.merges ?? []).filter(m => !(m.row === row && m.col === col)) })
  const widthDiff = Math.round((calc.widthsSum - calc.wallLengthByPanels) * 10) / 10
  const heightDiff = Math.round((calc.rowHeightsSum - calc.panelHeight) * 10) / 10
  const setWidth = (i: number, v: number) => {
    const arr = Array.from({ length: wall.numPanels }, (_, k) => wall.panelWidths[k] || 0)
    arr[i] = v
    onChange({ panelWidths: arr })
  }
  const setRowHeight = (i: number, v: number) => {
    const arr = Array.from({ length: R }, (_, k) => wall.rowHeights[k] || 0)
    arr[i] = v
    onChange({ rowHeights: arr })
  }
  // Переход в ручной режим: стартуем с авто-значений, чтобы не вводить всё с нуля.
  const toManualWidths = () => onChange({ widthMode: 'manual', panelWidths: [...calc.widths] })
  const toManualHeights = () => onChange({ heightMode: 'manual', rowHeights: [...calc.rowHeights] })
  // «Остаток в последнюю»: все панели кроме последней как введены, последняя добирает длину по узлам.
  const fillLastWidth = () => {
    const arr = Array.from({ length: wall.numPanels }, (_, k) => wall.panelWidths[k] || 0)
    const rest = arr.slice(0, -1).reduce((a, b) => a + b, 0)
    arr[arr.length - 1] = Math.max(0, half(calc.wallLengthByPanels - rest))
    onChange({ panelWidths: arr })
  }
  const fillLastHeight = () => {
    const arr = Array.from({ length: R }, (_, k) => wall.rowHeights[k] || 0)
    const rest = arr.slice(0, -1).reduce((a, b) => a + b, 0)
    const rowAdj = wall.rowConn === 'C' ? (R - 1) * 4 : 0
    arr[arr.length - 1] = Math.max(0, half(calc.panelHeight - rowAdj - rest))
    onChange({ rowHeights: arr })
  }
  const selectedGroup = finishGroups.find(g => g.name === wall.finishGroup)
  const finishes: Finish[] = (selectedGroup?.finishes as Finish[]) ?? []
  const isVeneer = isVeneerGroup(wall.finishGroup)
  // Для шпона «Отделка» — это базовые названия декоров (Breeze Oak, …)
  // Шпон: к базовым названиям декоров добавляем отделки из справочника группы.
  // Раньше список был только из декоров, и 17 отделок ШПОН, которые есть в Excel
  // (Faggio, Noce Americano, Rovere Whisky и др.), выбрать было нельзя. Обратное
  // тоже верно: «Dark Gey Lati» лежит только в группах с толщиной, поэтому берём
  // объединение, а не одну сторону.
  const finishOptions = isVeneer
    ? [...new Set([...finishes.map(f => f.name), ...SHPON_BASE_NAMES])]
    : finishes.map(f => f.name)
  const decorOptions = getDecorOptions(wall.finishName, wall.finishGroup)
  const hasDecors = decorOptions.length > 0

  return (
    <div className="card" style={{ borderLeft: '3px solid #4c6ef5' }}>
      <div className="flex justify-between flex-center" style={{ marginBottom: 12 }}>
        {!wall.standalone && <input
          value={wall.drawCode}
          onChange={e => onChange({ drawCode: e.target.value })}
          placeholder="П50"
          title="Обозначение участка на чертеже, как в СП. Задано — панели нумеруются внутри участка (п.1, п.2…), пусто — сквозной нумерацией А1, А2…"
          style={{ fontWeight: 700, fontSize: '.9rem', width: 62, marginRight: 8, padding: '2px 6px', borderRadius: 5, border: '1px dashed #cbd5e1', background: '#f8fafc', color: '#1a4d8a' }}
        />}
        <input
          value={wall.name}
          onChange={e => onChange({ name: e.target.value })}
          title={wall.standalone ? 'Название панели — можно переименовать' : 'Название участка стены — можно переименовать (например «Стена 1, справа от двери»)'}
          style={{ fontWeight: 700, fontSize: '1rem', border: 'none', background: 'transparent', outline: 'none', padding: 0, color: '#1a1a2e', flex: 1 }}
        />
        <span className="no-print card-hint" style={{ fontSize: '.72rem', color: '#94a3b8', marginRight: 10, whiteSpace: 'nowrap' }}>
          {wall.standalone ? 'отдельная панель' : 'участок стены'} · название можно изменить
        </span>
        {canRemove && <button className="btn btn-danger btn-sm" onClick={onRemove}>✕</button>}
      </div>

      {/* ── Геометрия (шаг 1) ──────────────────────────────── */}
      {(!phase || phase === 'geometry') && <>
        {/* Размеры + кол-во */}
        <div className="grid-4" style={{ marginBottom: 10 }}>
          <div className="field">
            <label>{wall.standalone ? 'Высота панели, мм' : 'Высота стены, мм'}</label>
            <input type="number" value={wall.wallHeight || ''} min={0}
              onChange={e => onChange({ wallHeight: +e.target.value })} />
          </div>
          <div className="field">
            <label>{wall.standalone ? 'Ширина панели, мм' : 'Длина стены, мм'}</label>
            <input type="number" value={wall.wallLength || ''} min={0}
              onChange={e => onChange({ wallLength: +e.target.value })} />
          </div>
          {!wall.standalone && <div className="field">
            <label>
              Кол-во панелей
              <button type="button" onClick={() => onChange({ numPanels: suggestPanels(wall, wallOffsets) })}
                title="Авто (макс. 1200 мм)"
                style={{ marginLeft: 6, fontSize: '.72rem', color: '#4c6ef5', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}>
                [авто]
              </button>
            </label>
            <input type="number" min={1} max={30} value={wall.numPanels || ''}
              onChange={e => onChange({ numPanels: Math.max(1, +e.target.value) })} />
          </div>}
          <div className="field">
            <label>{wall.standalone ? 'Количество, шт' : 'Копий (одинак. стен)'}</label>
            <input type="number" min={1} value={wall.copies}
              onChange={e => onChange({ copies: Math.max(1, +e.target.value) })} />
          </div>
        </div>

        {/* Зазоры по высоте + ряды */}
        {!wall.standalone && <div className="grid-4" style={{ marginBottom: 10 }}>
          <div className="field">
            <label>Зазор сверху, мм</label>
            <input type="number" min={0} value={wall.gapTop ?? DEFAULT_GAP_TOP}
              onChange={e => onChange({ gapTop: Math.max(0, +e.target.value) })} />
          </div>
          <div className="field">
            <label>Зазор снизу, мм</label>
            <input type="number" min={0} value={wall.gapBottom ?? DEFAULT_GAP_BOTTOM}
              onChange={e => onChange({ gapBottom: Math.max(0, +e.target.value) })} />
          </div>
          <div className="field">
            <label>Рядов по высоте</label>
            <input type="number" min={1} max={10} value={wall.numRows || 1}
              onChange={e => onChange({ numRows: Math.max(1, +e.target.value), heightMode: 'auto', rowHeights: [] })} />
          </div>
          <div className="field">
            <label>Стык рядов (верх/низ)</label>
            {(wall.numRows || 1) > 1 ? (
              <JointSelectCode value={wall.rowConn || 'S'} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
                onChange={code => onChange({ rowConn: code })} />
            ) : (
              <input value="один ряд" disabled style={{ background: '#f5f5f5' }} />
            )}
          </div>
        </div>}

        {/* ── Раскладка панелей: одна сетка вместо отдельных блоков ширин,
             высот, разбивки по столбцам и объединения ─────────────────────── */}
        {calc.valid && !wall.standalone && (
          <div style={{ marginBottom: 10, padding: '10px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 7 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 10 }}>
              <span style={{ fontSize: '.78rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>
                Раскладка панелей
              </span>

              <span style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ color: '#94a3b8' }}>ширины:</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                  <input type="radio" checked={wall.widthMode !== 'manual'}
                    onChange={() => onChange({ widthMode: 'auto' })} />
                  поровну ({calc.panelWidth} мм)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                  <input type="radio" checked={wall.widthMode === 'manual'} onChange={toManualWidths} />
                  свои
                </label>
              </span>

              {R > 1 && (
                <span style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ color: '#94a3b8' }}>высоты:</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                    <input type="radio" checked={wall.heightMode !== 'manual' && !hasColRows}
                      onChange={() => onChange({ heightMode: 'auto', colRowHeights: [] })} />
                    поровну ({calc.rowHeights[0]} мм)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                    <input type="radio" checked={wall.heightMode === 'manual' && !hasColRows} onChange={toManualHeights} />
                    свои
                  </label>
                </span>
              )}

              {wall.numPanels > 1 && (
                <label style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}
                  title="У каждого столбца своё число рядов — верхний ряд-добор и т.п.">
                  <input type="checkbox" checked={hasColRows}
                    onChange={e => onChange({
                      colRowHeights: e.target.checked ? calc.widths.map(() => [...calc.rowHeights]) : [],
                    })} />
                  свои ряды у столбцов
                </label>
              )}
            </div>

            {/* Сетка стены: шапка — ширины столбцов, слева — высоты рядов,
                в ячейке — размер панели и кнопки объединения. */}
            <div style={{ overflowX: 'auto' }}>
              <table className="layout-grid">
                <thead>
                  <tr>
                    <th style={{ width: 92 }}></th>
                    {calc.widths.map((wv, i) => {
                      const custom = Math.abs(wv - calc.panelWidth) > 0.05
                      return (
                        <th key={i}>
                          <div style={{ fontSize: '.7rem', color: '#94a3b8', fontWeight: 500 }}>Столбец {i + 1}</div>
                          {wall.widthMode === 'manual' ? (
                            <input type="number" min={0} step={0.5} value={wv || ''}
                              onChange={e => setWidth(i, +e.target.value)}
                              title={custom ? `Задано вручную · поровну — ${calc.panelWidth} мм` : undefined}
                              style={{
                                width: 88, textAlign: 'center',
                                ...(custom ? { borderColor: '#f59e0b', background: '#fffbeb' } : {}),
                              }} />
                          ) : (
                            <span style={{ fontWeight: 600 }}>{wv} мм</span>
                          )}
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: Math.max(...calc.colRows.map(rs => rs.length), 1) }, (_, r) => (
                    <tr key={r}>
                      <th>
                        <div style={{ fontSize: '.7rem', color: '#94a3b8', fontWeight: 500 }}>Ряд {r + 1}</div>
                        {!hasColRows && R > 1 && wall.heightMode === 'manual' ? (
                          <input type="number" min={0} step={0.5} value={calc.rowHeights[r] || ''}
                            onChange={e => setRowHeight(r, +e.target.value)}
                            style={{ width: 84, textAlign: 'center' }} />
                        ) : (
                          !hasColRows && <span style={{ fontWeight: 600 }}>{calc.rowHeights[r]} мм</span>
                        )}
                      </th>
                      {calc.widths.map((_, i) => {
                        const cell = calc.cells.find(c => c.row === r && c.col === i)
                        if (!cell) {
                          // ячейка поглощена объединением или столбец кончился
                          const covered = calc.cells.some(c =>
                            i >= c.col && i < c.col + c.span && r >= c.row && r < c.row + c.rowSpan)
                          return <td key={i} className={covered ? 'lg-covered' : 'lg-empty'} />
                        }
                        const merged = cell.span > 1 || cell.rowSpan > 1
                        const canLeft = calc.cells.some(a => a.row === r && a.col + a.span === i && a.rowSpan === cell.rowSpan)
                        const canUp = calc.cells.some(a => a.col === i && a.row + a.rowSpan === r && a.span === cell.span)
                        const ownRows = wall.colRowHeights?.[i] ?? []
                        return (
                          <td key={i} colSpan={cell.span} rowSpan={cell.rowSpan}
                            className={merged ? 'lg-merged' : undefined}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                              {canLeft && (
                                <button type="button" className="lg-btn" title="Объединить с панелью слева"
                                  onClick={() => mergeWithLeft(r, i)}>+</button>
                              )}
                              {canUp && (
                                <button type="button" className="lg-btn" title="Объединить с панелью сверху"
                                  onClick={() => mergeWithAbove(r, i)}>↑</button>
                              )}
                              {hasColRows ? (
                                <input type="number" min={0} step={0.5} value={ownRows[r] ?? cell.height}
                                  title="Высота этой панели"
                                  onChange={e => {
                                    const next = [...(ownRows.length ? ownRows : calc.colRows[i] ?? [])]
                                    next[r] = +e.target.value
                                    setColRows(i, next)
                                  }}
                                  style={{ width: 76, textAlign: 'center' }} />
                              ) : (
                                <span style={{ marginRight: merged ? 2 : 0 }}>{cell.height} × {cell.width}</span>
                              )}
                              {merged && (
                                <button type="button" className="lg-btn" title="Разъединить"
                                  onClick={() => splitCell(r, i)}>×</button>
                              )}
                            </div>
                            {hasColRows && (
                              <div style={{ fontSize: '.68rem', color: '#94a3b8' }}>ширина {cell.width}</div>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Управление числом рядов у столбца — только в режиме своих рядов */}
            {hasColRows && (
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
                {calc.widths.map((_, i) => {
                  const rs = calc.colRows[i] ?? []
                  const sum = Math.round(rs.reduce((s2, v) => s2 + v, 0) * 10) / 10
                  return (
                    <span key={i} style={{ fontSize: '.75rem', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ color: '#94a3b8' }}>столбец {i + 1}:</span>
                      <button type="button" className="lg-btn" title="Добавить ряд"
                        onClick={() => setColRows(i, [...rs, 0])}>+ ряд</button>
                      {rs.length > 1 && (
                        <button type="button" className="lg-btn" title="Убрать нижний ряд"
                          onClick={() => setColRows(i, rs.slice(0, -1))}>− ряд</button>
                      )}
                      <span style={{ color: sum === calc.panelHeight ? '#166534' : '#b45309' }}>
                        Σ {sum} из {calc.panelHeight}
                      </span>
                    </span>
                  )
                })}
              </div>
            )}

            {/* Итоги: расхождения по длине и высоте + подсказка про объединение */}
            <div style={{ fontSize: '.78rem', marginTop: 8, display: 'flex', gap: 18, flexWrap: 'wrap' }}>
              <span style={{ color: (widthDiff === 0 || wall.widthMode !== 'manual') ? '#166534' : '#b45309' }}>
                Ширины: Σ <strong>{calc.widthsSum}</strong> из <strong>{calc.wallLengthByPanels} мм</strong> по узлам
                {/* В авто-режиме ±0,5 мм — это округление половинок, не ошибка ввода.
                    Без пояснения «Σ 2997 из 2996.4» читалось как ошибка расчёта. */}
                {widthDiff !== 0 && wall.widthMode === 'manual' && (
                  <> — расхождение <strong>{widthDiff > 0 ? '+' : ''}{widthDiff}</strong></>
                )}
                {widthDiff !== 0 && wall.widthMode !== 'manual' && (
                  <span style={{ color: '#94a3b8' }}> — округление ширин до 0,5 мм</span>
                )}
                {wall.widthMode === 'manual' && (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 6 }}
                    onClick={fillLastWidth} title="Последняя панель добирает длину по узлам">
                    остаток → последняя
                  </button>
                )}
              </span>
              {R > 1 && !hasColRows && (
                <span style={{ color: heightDiff === 0 ? '#166534' : '#b45309' }}>
                  Высоты: Σ <strong>{calc.rowHeightsSum}</strong> из <strong>{calc.panelHeight} мм</strong> панели
                  {heightDiff !== 0 && <> — расхождение <strong>{heightDiff > 0 ? '+' : ''}{heightDiff}</strong></>}
                  {wall.heightMode === 'manual' && (
                    <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 6 }}
                      onClick={fillLastHeight} title="Нижний ряд добирает высоту панели">
                      остаток → нижний
                    </button>
                  )}
                </span>
              )}
              <span style={{ color: '#94a3b8' }}>
                «+» и «↑» убирают шов между панелями, «×» возвращает
              </span>
            </div>
          </div>
        )}

        {/* Узлы */}
        <div className={wall.standalone ? 'grid-2' : 'grid-3'} style={{ marginBottom: 10 }}>
          <div className="field">
            <label>Узел левого края</label>
            <JointSelectCode value={wall.leftNode} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
              onChange={code => onChange({ leftNode: code })} />
          </div>
          {!wall.standalone && <div className="field">
            <label>Соединение панелей</label>
            <JointSelectCode value={wall.connType} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
              onChange={code => onChange({ connType: code as ConnType })} />
          </div>}
          <div className="field">
            <label>Узел правого края</label>
            <JointSelectCode value={wall.rightNode} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
              onChange={code => onChange({ rightNode: code })} />
          </div>
        </div>

        {/* Верх/Низ кромки */}
        <div className="grid-2" style={{ marginBottom: 10 }}>
          <div className="field">
            <label>Верхняя кромка (тип узла)</label>
            <JointSelectCode value={wall.topEdge} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
              onChange={code => onChange({ topEdge: code })} allowEmpty />
          </div>
          <div className="field">
            <label>Нижняя кромка (тип узла)</label>
            <JointSelectCode value={wall.bottomEdge} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
              onChange={code => onChange({ bottomEdge: code })} allowEmpty />
          </div>
        </div>
      </>}

      {/* ── Отделка (шаг 2) ──────────────────────────────── */}
      {(!phase || phase === 'finish') && <>
      {phase === 'finish' && !isFirst && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '.82rem', marginBottom: 10, cursor: 'pointer', color: '#475569' }}>
          <input type="checkbox" checked={wall.finishFromFirst === true}
            onChange={e => onChange({ finishFromFirst: e.target.checked })} />
          Отделка как на 1-й панели
          <span style={{ color: '#94a3b8' }}>— поля ниже подставятся и будут держаться синхронными</span>
        </label>
      )}
      {/* Отделка */}
      <div className="grid-4" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Группа отделки</label>
          <StringSelect
            value={wall.finishGroup}
            options={visibleFinishGroups(finishGroups).map(g => g.name)}
            onChange={v => onChange({ finishGroup: v, finishName: '', veneerDirection: '', decor3d: '' })}
            placeholder="— выберите —"
          />
        </div>
        <div className="field">
          <label>Отделка</label>
          {finishOptions.length > 0 ? (
            <StringSelect
              value={wall.finishName}
              options={finishOptions}
              onChange={v => onChange({ finishName: v, decor3d: '' })}
              placeholder="— выберите —"
            />
          ) : (
            <input value={wall.finishName} placeholder="Введите название"
              onChange={e => onChange({ finishName: e.target.value, decor3d: '' })} />
          )}
        </div>
        <div className="field">
          <label>Направление шпона</label>
          {isVeneer ? (
            <StringSelect
              value={wall.veneerDirection}
              options={VENEER_DIRECTIONS}
              onChange={v => onChange({ veneerDirection: v })}
              placeholder="— не указано —"
            />
          ) : (
            <input value={wall.veneerDirection} placeholder="—" disabled style={{ background: '#f5f5f5' }} />
          )}
        </div>
        <div className="field">
          <label>Декор 3D</label>
          {hasDecors ? (
            <StringSelect
              value={wall.decor3d}
              options={decorOptions.flatMap(g => g.items)}
              onChange={v => onChange({ decor3d: v })}
              placeholder="— не указан —"
            />
          ) : (
            <input value="" placeholder="— нет для этой группы —" disabled style={{ background: '#f5f5f5' }} />
          )}
        </div>
      </div>

      {/* Алюминий + наценка */}
      <div className="grid-4" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Ал. декор верт., шт на панель</label>
          <input type="number" value={wall.aluminumVertical || 0} min={0}
            onChange={e => onChange({ aluminumVertical: +e.target.value })} />
          {/* Число — на КАЖДУЮ панель стены, как колонка O/P листа «Ввод данных»;
              дилеры читали его как «на стену» и удивлялись 6 шт вместо 2. */}
          {wall.aluminumVertical > 0 && calc.widths.length > 1 && (
            <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
              {`× ${calc.widths.length} панелей = ${wall.aluminumVertical * calc.widths.length} шт на стену`}
            </div>
          )}
        </div>
        <div className="field">
          <label>Ал. декор гор., шт на панель</label>
          <input type="number" value={wall.aluminumHorizontal || 0} min={0}
            onChange={e => onChange({ aluminumHorizontal: +e.target.value })} />
          {/* Число — на КАЖДУЮ панель стены, как колонка O/P листа «Ввод данных»;
              дилеры читали его как «на стену» и удивлялись 6 шт вместо 2. */}
          {wall.aluminumHorizontal > 0 && calc.widths.length > 1 && (
            <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
              {`× ${calc.widths.length} панелей = ${wall.aluminumHorizontal * calc.widths.length} шт на стену`}
            </div>
          )}
        </div>
        <div className="field">
          <label>Цвет алюминия</label>
          {profileColors.length > 0 ? (
            <StringSelect
              value={wall.aluminumColor}
              options={profileColors.map(c => c.name)}
              onChange={v => onChange({ aluminumColor: v })}
              placeholder="— не указан —"
            />
          ) : (
            <input value={wall.aluminumColor} placeholder="Цвет алюминия"
              onChange={e => onChange({ aluminumColor: e.target.value })} />
          )}
        </div>
        <div className="field">
          <label>Наценка, %</label>
          <StringSelect
            value={wall.markup === 0 ? '0%' : `${wall.markup}%`}
            options={['0%', '5%', '10%', '15%', '20%', '100%']}
            onChange={v => onChange({ markup: parseInt(v) })}
          />
        </div>
      </div>

      {/* Примечание */}
      <div className="field" style={{ marginBottom: 10 }}>
        <label>Примечание</label>
        <input value={wall.notes} placeholder="—"
          onChange={e => onChange({ notes: e.target.value })} />
      </div>
      </>}

      {/* Результат расчёта */}
      {(!phase || phase === 'geometry') && calc.valid && (
        <>
          <div className="calc-result">
            {wall.standalone ? (
              <><strong>Размер панели:</strong> высота <strong>{calc.panelHeight}</strong> × ширина <strong>{calc.panelWidth} мм</strong></>
            ) : (<>
            <strong>Расчёт:</strong>{' '}
            длина по узлам <strong>{calc.wallLengthByPanels} мм</strong>
            {' '}&nbsp;|&nbsp;{' '}
            высота панели <strong>{calc.panelHeight} мм</strong>
            <span style={{ color: '#6366f1', marginLeft: 6, fontSize: '.85em' }}>
              (стена {wall.wallHeight} − зазоры {wall.gapTop ?? DEFAULT_GAP_TOP} + {wall.gapBottom ?? DEFAULT_GAP_BOTTOM})
            </span>
            {R > 1 && (
              <span style={{ color: '#6366f1', marginLeft: 10 }}>
                · {R} ряда по высоте: {calc.rowHeights.join(' / ')} мм
              </span>
            )}
            {' '}&nbsp;|&nbsp;{' '}
            {wall.widthMode === 'manual' ? (
              <>ширины <strong>{calc.widths.join(' / ')} мм</strong> (вручную)</>
            ) : (
              <>размер панели <strong>{calc.rowHeights[0]} × {calc.panelWidth} мм</strong>
                {wall.numPanels > 1 && (
                  <span style={{ color: '#6366f1', marginLeft: 10 }}>
                    ({wall.numPanels} шт. по {calc.panelWidth} мм)
                  </span>
                )}</>
            )}
            </>)}
          </div>
          {limitWarnings.length > 0 && (
            <div style={{ marginTop: 8, background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: 7, padding: '8px 12px', fontSize: '.85rem' }}>
              <strong>Вне лимитов листа:</strong> {limitWarnings.join('; ')}.
              {' '}Лист {LIMITS.maxH} × {LIMITS.maxW} мм (высота × ширина) — увеличьте число панелей или рядов по высоте.
            </div>
          )}
          {panels.length > 0 && (
            <div className="no-print" style={{ marginTop: 10, borderTop: '1px dashed #e2e8f0', paddingTop: 6 }}>
              <div style={{ fontSize: '.72rem', color: '#94a3b8', marginBottom: 2 }}>Вид сверху — узлы этого участка</div>
              <WallScheme walls={[wall]} doors={[]} panels={panels}
                itemOrder={[{ type: 'wall', id: wall.id }]} jointTypes={jointTypes} compact />
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ─── DoorCard ─────────────────────────────────────────────────────────────────

interface DoorCardProps {
  door: DoorSeg
  series: Series
  jointTypes: JointType[]
  finishGroups: FinishGroup[]
  onChange: (u: Partial<DoorSeg>) => void
  onRemove: () => void
  phase?: 'geometry' | 'finish'
  isFirst?: boolean      // первый участок раскладки — образец отделки для остальных
}

function DoorCard({ door, series, jointTypes, finishGroups, onChange, onRemove, phase, isFirst }: DoorCardProps) {
  const doorGeom = DOOR_GEOM[series]
  const selectedGroup = finishGroups.find(g => g.name === door.finishGroup)
  const finishes: Finish[] = (selectedGroup?.finishes as Finish[]) ?? []
  const isVeneer = isVeneerGroup(door.finishGroup)
  // Для шпона «Отделка» — это базовые названия декоров (Breeze Oak, …)
  // Шпон: к базовым названиям декоров добавляем отделки из справочника группы.
  // Раньше список был только из декоров, и 17 отделок ШПОН, которые есть в Excel
  // (Faggio, Noce Americano, Rovere Whisky и др.), выбрать было нельзя. Обратное
  // тоже верно: «Dark Gey Lati» лежит только в группах с толщиной, поэтому берём
  // объединение, а не одну сторону.
  const finishOptions = isVeneer
    ? [...new Set([...finishes.map(f => f.name), ...SHPON_BASE_NAMES])]
    : finishes.map(f => f.name)
  const decorOptions = getDecorOptions(door.finishName, door.finishGroup)
  const hasDecors = decorOptions.length > 0
  const allCodes = useMemo(() => codesOf(jointTypes), [jointTypes])
  const inOpening = door.mountType === 'В ПРОЕМ'
  const dtype = inOpening ? (door.openingDir === 'НАРУЖУ' ? 'G' : 'H') : null
  const panelH = dtype !== null
    ? Math.round(calcDoorPanelHeight(door, dtype, doorGeom) * 10) / 10
    : null
  const panelW = dtype !== null ? calcDoorPanelWidth(door, doorGeom) : null

  // Панель над проёмом и панели доборов кроятся из того же листа, что и
  // стеновые, — раньше их размеры не проверялись вовсе. Заодно ловим проём
  // выше потолка: высота надпроёмной панели уходила в минус и чертёж ломался.
  const is3dDoor = isVeneerGroup(door.finishGroup) && !!door.decor3d
  const doorWarnings: string[] = []
  if (door.mountType !== 'В ПОТОЛОК' && door.openingH >= door.ceilingH) {
    doorWarnings.push(`высота проёма ${door.openingH} мм не меньше высоты потолка ${door.ceilingH} мм — панель над дверью не получается`)
  } else if (panelW !== null && panelH !== null) {
    const w = panelLimitWarning(panelW, panelH, is3dDoor)
    if (w) doorWarnings.push(`панель над дверью: ${w}`)
  }
  if (door.hasTrim === true) {
    const trims: [string, number, number][] = [
      ['левый добор', door.trimLeftW ?? door.wallDepth, door.trimLeftH ?? door.openingH],
      ['правый добор', door.trimRightW ?? door.wallDepth, door.trimRightH ?? door.openingH],
      ...(door.mountType !== 'В ПОТОЛОК'
        ? [['верхний добор', door.trimTopW ?? door.openingW, door.trimTopH ?? door.wallDepth] as [string, number, number]]
        : []),
    ]
    for (const [name, tw, th] of trims) {
      const w = panelLimitWarning(tw, th, is3dDoor)
      if (w) doorWarnings.push(`${name}: ${w}`)
    }
  }

  return (
    <div className="card" style={{ borderLeft: '3px solid #2f9e44' }}>
      <div className="flex justify-between flex-center" style={{ marginBottom: 12 }}>
        <input
          value={door.label}
          onChange={e => onChange({ label: e.target.value })}
          style={{ fontWeight: 700, fontSize: '1rem', border: 'none', background: 'transparent', outline: 'none', padding: 0, color: '#1a1a2e', flex: 1 }}
        />
        <button className="btn btn-danger btn-sm" onClick={onRemove}>✕</button>
      </div>

      {/* Геометрия, узлы и доборы — только на шаге «Стены и узлы»: на шаге
          отделок карточка двери показывалась целиком, дублируя все поля,
          тогда как у стены там остаётся только отделка. */}
      {(!phase || phase === 'geometry') && <>

      {/* № заказа дверного полотна — первым полем */}
      <div className="field" style={{ marginBottom: 10 }}>
        <label>№ заказа дверного полотна (DGV)</label>
        <input value={door.doorRef} placeholder="—"
          onChange={e => onChange({ doorRef: e.target.value })} />
      </div>

      {/* Размеры проёма */}
      <div className="grid-4" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Высота проёма, мм</label>
          <input type="number" value={door.openingH || ''} min={0}
            onChange={e => { const v = +e.target.value; onChange({ openingH: v, trimLeftH: v, trimRightH: v }) }} />
        </div>
        <div className="field">
          <label>Ширина проёма, мм</label>
          <input type="number" value={door.openingW || ''} min={0}
            onChange={e => { const v = +e.target.value; onChange({ openingW: v, trimTopW: v }) }} />
        </div>
        <div className="field">
          <label>Высота потолка, мм</label>
          <input type="number" value={door.ceilingH || ''} min={0}
            onChange={e => onChange({ ceilingH: +e.target.value })} />
        </div>
        <div className="field">
          {/* Снизу у надпроёмной панели зазора нет: там она заходит в узел
              коробки, поэтому поле только одно. */}
          <label>Зазор сверху, мм</label>
          <input type="number" min={0} value={door.gapTop ?? DEFAULT_GAP_TOP}
            onChange={e => onChange({ gapTop: +e.target.value })} />
        </div>
      </div>

      <div className="grid-4" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Копий</label>
          <input type="number" min={1} value={door.copies}
            onChange={e => onChange({ copies: Math.max(1, +e.target.value) })} />
        </div>
      </div>

      {/* Монтаж + открывание + петли */}
      <div className="grid-3" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Монтаж коробки</label>
          <StringSelect
            value={door.mountType}
            options={['В ПРОЕМ', 'В ПОТОЛОК']}
            onChange={v => onChange({ mountType: v as DoorSeg['mountType'] })}
          />
        </div>
        <div className="field">
          <label>Открывание двери</label>
          <StringSelect
            value={door.openingDir}
            options={['ВНУТРЬ', 'НАРУЖУ']}
            onChange={v => onChange({ openingDir: v as DoorSeg['openingDir'] })}
          />
        </div>
        <div className="field">
          <label>Петли</label>
          <StringSelect
            value={door.hingeDir}
            options={['СЛЕВА', 'СПРАВА']}
            onChange={v => onChange({ hingeDir: v as DoorSeg['hingeDir'] })}
          />
        </div>
      </div>

      {/* Узлы левый/правый — только B или C */}
      <div className="grid-2" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Узел левого края (только B/C)</label>
          <JointSelectCode value={door.leftNode} codes={DOOR_CONN_CODES} jointTypes={jointTypes} fallback={NODE_FALLBACK}
            onChange={code => onChange({ leftNode: code })} />
        </div>
        <div className="field">
          <label>Узел правого края (только B/C)</label>
          <JointSelectCode value={door.rightNode} codes={DOOR_CONN_CODES} jointTypes={jointTypes} fallback={NODE_FALLBACK}
            onChange={code => onChange({ rightNode: code })} />
        </div>
      </div>

      {/* Верхняя кромка + нижняя (авто) */}
      <div className="grid-2" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Верхняя кромка</label>
          <JointSelectCode value={door.topEdge} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
            onChange={code => onChange({ topEdge: code })} allowEmpty />
        </div>
        <div className="field">
          <label>Нижняя кромка (авто по открыванию)</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 30, padding: '0 10px', border: '1.5px solid #e2e8f0', borderRadius: 6, background: '#f8fafc' }}>
            {dtype !== null ? (
              <>
                <span style={{ background: '#ef4444', color: '#fff', borderRadius: 4, padding: '1px 6px', fontSize: 11, fontWeight: 700 }}>{dtype}</span>
                <span style={{ fontSize: 11, color: '#555' }}>{dtype === 'G' ? 'Тип G (наружу)' : 'Тип H (внутрь)'}</span>
              </>
            ) : (
              <span style={{ fontSize: 12, color: '#94a3b8' }}>В ПОТОЛОК — не задано</span>
            )}
          </div>
        </div>
      </div>

      {doorWarnings.length > 0 && (
        <div style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: 7, padding: '8px 12px', fontSize: '.85rem', marginBottom: 10 }}>
          <strong>Проверьте размеры:</strong> {doorWarnings.join('; ')}.
          {' '}Лист {LIMITS.maxH} × {LIMITS.maxW} мм (высота × ширина).
        </div>
      )}

      {/* Расчёт панели над дверью — сразу под её узлами, до добора */}
      {dtype !== null && panelH !== null && (
        <div className="calc-result" style={{ background: '#f0fdf4', color: '#166534', borderColor: '#bbf7d0', marginBottom: 10 }}>
          <strong>Расчёт панели над дверью</strong>:{' '}
          <strong>{panelH} × {panelW} мм</strong> (высота × ширина)
          {' '}· нижняя кромка:{' '}
          <span style={{ background: '#ef4444', color: '#fff', borderRadius: 3, padding: '0 5px', fontSize: '0.8rem', fontWeight: 700 }}>{dtype}</span>
          {' '}(авто)
        </div>
      )}
      {door.mountType === 'В ПОТОЛОК' && (
        <div style={{ background: '#fef9c3', color: '#854d0e', borderRadius: 7, padding: '10px 14px', fontSize: '.87rem', marginBottom: 10 }}>
          Монтаж «В ПОТОЛОК» — панель над дверью не создаётся.
        </div>
      )}

      {/* Добор обрамления */}
      <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 10, marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <span style={{ fontSize: '.8rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.04em' }}>
            Добор обрамления
          </span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 13, color: '#374151' }}>
            <input type="checkbox" checked={door.hasTrim === true}
              onChange={e => onChange({ hasTrim: e.target.checked })} />
            нужен
          </label>
        </div>

        {door.hasTrim === true && <>
        <div style={{ fontSize: '.8rem', color: '#64748b', lineHeight: 1.5, marginBottom: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 7, padding: '8px 12px' }}>
          Размеры доборов подставляются автоматически: ширина боковых и высота верхнего = глубина стены,
          высота боковых = высота проёма, ширина верхнего = ширина проёма. Любое значение можно поправить вручную.
          <br />
          <strong>Узел к стене</strong> — узел внешнего края бокового добора, где он стыкуется со стеновой панелью
          (внутренний край к коробке всегда O — без профиля).
          {' '}<strong>Узел лев. / пр.</strong> — узлы торцов верхнего добора, где он стыкуется с левым и правым доборами.
        </div>
        <div className="field" style={{ maxWidth: 180, marginBottom: 10 }}>
          <label>Глубина стены, мм</label>
          <input type="number" value={door.wallDepth ?? 200} min={0}
            onChange={e => { const v = +e.target.value; onChange({ wallDepth: v, trimLeftW: v, trimRightW: v, trimTopH: v }) }} />
        </div>

        {/* 3 секции: левое / правое / верхнее */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
          {/* Левое */}
          <div>
            <div style={{ fontSize: '.75rem', fontWeight: 600, color: '#64748b', marginBottom: 6 }}>Левое обрамление</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>Высота, мм</label>
                <input type="number" value={door.trimLeftH ?? door.openingH ?? 2100} min={0}
                  onChange={e => onChange({ trimLeftH: +e.target.value })} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Ширина, мм</label>
                <input type="number" value={door.trimLeftW ?? door.wallDepth ?? 200} min={0}
                  onChange={e => onChange({ trimLeftW: +e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label title="Узел внешнего края добора — стык со стеновой панелью">Узел к стене</label>
              <JointSelectCode value={door.trimLeftWallNode ?? 'A'} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
                onChange={code => onChange({ trimLeftWallNode: code })} />
            </div>
            <div style={{ fontSize: '.72rem', color: '#94a3b8', marginTop: 4 }}>
              К коробке: <span className="badge badge-gray" style={{ fontSize: '.68rem' }}>O</span> авто
            </div>
          </div>

          {/* Правое */}
          <div>
            <div style={{ fontSize: '.75rem', fontWeight: 600, color: '#64748b', marginBottom: 6 }}>Правое обрамление</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>Высота, мм</label>
                <input type="number" value={door.trimRightH ?? door.openingH ?? 2100} min={0}
                  onChange={e => onChange({ trimRightH: +e.target.value })} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Ширина, мм</label>
                <input type="number" value={door.trimRightW ?? door.wallDepth ?? 200} min={0}
                  onChange={e => onChange({ trimRightW: +e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label title="Узел внешнего края добора — стык со стеновой панелью">Узел к стене</label>
              <JointSelectCode value={door.trimRightWallNode ?? 'A'} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
                onChange={code => onChange({ trimRightWallNode: code })} />
            </div>
            <div style={{ fontSize: '.72rem', color: '#94a3b8', marginTop: 4 }}>
              К коробке: <span className="badge badge-gray" style={{ fontSize: '.68rem' }}>O</span> авто
            </div>
          </div>

          {/* Верхнее */}
          <div>
            <div style={{ fontSize: '.75rem', fontWeight: 600, color: '#64748b', marginBottom: 6 }}>Верхнее обрамление</div>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>Высота, мм</label>
                <input type="number" value={door.trimTopH ?? door.wallDepth ?? 200} min={0}
                  onChange={e => onChange({ trimTopH: +e.target.value })} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Ширина, мм</label>
                <input type="number" value={door.trimTopW ?? door.openingW ?? 900} min={0}
                  onChange={e => onChange({ trimTopW: +e.target.value })} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <div className="field">
                <label title="Левый торец верхнего добора — стык с левым добором">Узел лев.</label>
                <JointSelectCode value={door.trimTopLeftNode ?? 'A'} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
                  onChange={code => onChange({ trimTopLeftNode: code })} />
              </div>
              <div className="field">
                <label title="Правый торец верхнего добора — стык с правым добором">Узел пр.</label>
                <JointSelectCode value={door.trimTopRightNode ?? 'A'} codes={allCodes} jointTypes={jointTypes} fallback={NODE_FALLBACK}
                  onChange={code => onChange({ trimTopRightNode: code })} />
              </div>
            </div>
          </div>
        </div>
        </>}
      </div>

      </>}

      {(!phase || phase === 'finish') && <>
      {phase === 'finish' && !isFirst && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '.82rem', marginBottom: 10, cursor: 'pointer', color: '#475569' }}>
          <input type="checkbox" checked={door.finishFromFirst === true}
            onChange={e => onChange({ finishFromFirst: e.target.checked })} />
          Отделка как на 1-й панели
          <span style={{ color: '#94a3b8' }}>— поля ниже подставятся и будут держаться синхронными</span>
        </label>
      )}
      {/* Отделка */}
      <div className="grid-4" style={{ marginBottom: 10 }}>
        <div className="field">
          <label>Группа отделки</label>
          <StringSelect
            value={door.finishGroup}
            options={visibleFinishGroups(finishGroups).map(g => g.name)}
            onChange={v => onChange({ finishGroup: v, finishName: '', veneerDirection: '', decor3d: '' })}
            placeholder="— выберите —"
          />
        </div>
        <div className="field">
          <label>Отделка</label>
          {finishOptions.length > 0 ? (
            <StringSelect
              value={door.finishName}
              options={finishOptions}
              onChange={v => onChange({ finishName: v, decor3d: '' })}
              placeholder="— выберите —"
            />
          ) : (
            <input value={door.finishName} placeholder="Введите название"
              onChange={e => onChange({ finishName: e.target.value, decor3d: '' })} />
          )}
        </div>
        <div className="field">
          <label>Направление шпона</label>
          {isVeneer ? (
            <StringSelect
              value={door.veneerDirection}
              options={VENEER_DIRECTIONS}
              onChange={v => onChange({ veneerDirection: v })}
              placeholder="— не указано —"
            />
          ) : (
            <input value={door.veneerDirection} placeholder="—" disabled style={{ background: '#f5f5f5' }} />
          )}
        </div>
        <div className="field">
          <label>Декор 3D</label>
          {hasDecors ? (
            <StringSelect
              value={door.decor3d}
              options={decorOptions.flatMap(g => g.items)}
              onChange={v => onChange({ decor3d: v })}
              placeholder="— не указан —"
            />
          ) : (
            <input value="" placeholder="— нет для этой группы —" disabled style={{ background: '#f5f5f5' }} />
          )}
        </div>
      </div>

      {/* Примечание */}
      <div className="field" style={{ marginBottom: 10 }}>
        <label>Примечание</label>
        <input value={door.notes} placeholder="—"
          onChange={e => onChange({ notes: e.target.value })} />
      </div>
      </>}

    </div>
  )
}

// ─── SchemeHint ───────────────────────────────────────────────────────────────

function SchemeHint({ series }: { series: Series }) {
  const [open, setOpen] = useState(false)
  const suffix = series === '50' ? '-50' : ''

  return (
    <div className="card no-print" style={{ marginBottom: 20, padding: 0, overflow: 'hidden' }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '12px 20px', background: 'none', border: 'none', cursor: 'pointer',
          fontSize: 14, fontWeight: 600, color: '#1a4d8a', textAlign: 'left',
        }}
      >
        <span>Схемы сборки стеновых панелей NUOVO {series} — справочные листы</span>
        <svg width="14" height="14" viewBox="0 0 10 10" style={{ flexShrink: 0, opacity: .5, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }}>
          <path d="M1 3l4 4 4-4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" />
        </svg>
      </button>

      {open && (
        <div style={{ padding: '0 20px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <img
            src={`${import.meta.env.BASE_URL}scheme1${suffix}.png`}
            alt="Схема сборки — план раскладки"
            style={{ width: '100%', borderRadius: 10, border: '1px solid #e0e8f5', display: 'block' }}
          />
          <img
            src={`${import.meta.env.BASE_URL}scheme2${suffix}.png`}
            alt="Схема сборки — типы узлов"
            style={{ width: '100%', borderRadius: 10, border: '1px solid #e0e8f5', display: 'block' }}
          />
        </div>
      )}
    </div>
  )
}

// ─── LimitsBanner ─────────────────────────────────────────────────────────────

function LimitsBanner() {
  return (
    <div className="no-print" style={{
      marginBottom: 16, padding: '10px 16px', borderRadius: 10,
      background: '#fffbeb', border: '1px solid #fde68a', color: '#78350f', fontSize: '.85rem', lineHeight: 1.55,
    }}>
      <strong>Ограничения по размерам панелей.</strong>{' '}
      Лист — не более <strong>{LIMITS.maxH} × {LIMITS.maxW} мм</strong> (высота × ширина).
      Минимальная панель <strong>{LIMITS.minH} × {LIMITS.minW} мм</strong>, шпон с 3D-фрезеровкой — <strong>{LIMITS.minH} × {LIMITS.minW3d} мм</strong>.
      Стена выше {LIMITS.maxH} мм набирается рядами по высоте, каждая часть не меньше {LIMITS.minRowH} мм (раскрой из цельного листа).
      Панель площадью меньше 0,5 кв.м считается как 0,5 кв.м.
    </div>
  )
}

// ─── LeaveGuard ───────────────────────────────────────────────────────────────

interface LeaveGuardProps {
  panelCount: number
  isEdit: boolean
  onSave: () => void
  onLeave: () => void
  onCancel: () => void
}

// «1 панель», «2 панели», «5 панелей»
function panelsWord(n: number): string {
  const t = n % 100, o = n % 10
  if (t >= 11 && t <= 14) return 'панелей'
  if (o === 1) return 'панель'
  if (o >= 2 && o <= 4) return 'панели'
  return 'панелей'
}

function LeaveGuard({ panelCount, isEdit, onSave, onLeave, onCancel }: LeaveGuardProps) {
  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 10001,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel() }}
    >
      <div style={{
        background: '#fff', borderRadius: 16, width: 520, maxWidth: '95vw',
        boxShadow: '0 20px 60px rgba(0,0,0,0.22)', padding: '26px 30px',
      }}>
        <h2 style={{ margin: '0 0 12px', fontSize: '1.12rem', color: '#1a1a2e' }}>
          {isEdit ? 'Сохранить изменения заказа?' : 'Сохранить набранное как заказ?'}
        </h2>
        <p style={{ margin: '0 0 8px', fontSize: 14, color: '#444', lineHeight: 1.5 }}>
          В конфигураторе есть несохранённые данные{panelCount > 0
            ? <> — <strong>{panelCount} {panelsWord(panelCount)}</strong></> : null}.
          Если уйти, они пропадут.
        </p>
        <p style={{ margin: '0 0 22px', fontSize: 13, color: '#777', lineHeight: 1.5 }}>
          Сохранение локальное — заказ появится в разделе «Заказы» с номером,
          который вы укажете. Выгрузка в cascate.ru при этом не выполняется.
        </p>
        {/* Отмена слева, действия справа — в один ряд, без переносов */}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button className="btn btn-ghost" onClick={onCancel} style={{ marginRight: 'auto' }}>
            Отмена
          </button>
          <button className="btn btn-ghost" onClick={onLeave}>Не сохранять</button>
          <button className="btn btn-primary" onClick={onSave}>
            {isEdit ? 'Сохранить изменения' : 'Сохранить заказ'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── SaveOrderModal ───────────────────────────────────────────────────────────

interface SaveOrderModalProps {
  panels: PanelSpec[]
  panelCosts: ReturnType<typeof calcPanelCosts>[]
  profiles: ProfileSpec[]
  walls: WallSeg[]
  doors: DoorSeg[]
  itemOrder: { type: 'wall' | 'door'; id: string }[]
  wallSeq: number
  doorSeq: number
  jointTypes: JointType[]
  finishGroups: FinishGroup[]
  profileColors: ProfileColor[]
  editOrder: Order | null
  series: Series
  onClose: () => void
  onSaved: (orderId: number) => void
}

function SaveOrderModal({
  panels, panelCosts, profiles, walls, doors, itemOrder, wallSeq, doorSeq,
  jointTypes, finishGroups, profileColors, editOrder, series, onClose, onSaved,
}: SaveOrderModalProps) {
  const today = new Date().toISOString().slice(0, 10)
  const [form, setForm] = useState({
    customer_name: editOrder?.customer_name ?? '',
    agent_name: editOrder?.agent_name ?? '',
    counterparty: editOrder?.counterparty ?? '',
    order_number: editOrder?.order_number ?? '',
    invoice_number: editOrder?.invoice_number ?? '',
    order_date: editOrder?.order_date ?? today,
    city: editOrder?.city ?? '',
    notes: editOrder?.notes ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')

  const set = (field: string, value: string) => setForm(prev => ({ ...prev, [field]: value }))

  const buildConfiguratorState = () => ({
    walls, doors, itemOrder, wallSeq, doorSeq,
    spec: {
      panels: panels.map((p, i) => ({ ...p, ...panelCosts[i] })),
      profiles,
    },
  })

  const savePanels = async (orderId: number) => {
    if (panels.length === 0) return
    const wallNumMap = new Map<string, string>()
    let wallIdx = 0
    for (const p of panels) {
      if (!wallNumMap.has(p.wallName)) {
        wallNumMap.set(p.wallName, String(++wallIdx))
      }
    }
    const jt = (code: string) => code ? (jointTypes.find(j => j.code === code)?.id ?? null) : null
    const colorId = (name: string) => name ? (profileColors.find(c => c.name === name)?.id ?? null) : null
    const wallPositions = new Map<string, number>()

    for (let i = 0; i < panels.length; i++) {
      const p = panels[i]
      setProgress(`Сохранение панелей: ${i + 1} / ${panels.length}`)
      const wallNum = wallNumMap.get(p.wallName) ?? String(i + 1)
      const pos = (wallPositions.get(wallNum) ?? 0) + 1
      wallPositions.set(wallNum, pos)
      const fg = finishGroups.find(g => g.name === p.finishGroup)
      // Шпон с 3D-декором стоит по прайсу декора (группы ШПОН 1,5/2,5/5 ММ), а не
      // базовой отделки: иначе бэкенд (и выгрузка в Cascate) считал Walnut Flamed
      // 1,5/2,5/5 мм по одной цене гладкого шпона. Ищем ту же отделку, что и
      // getFinishPrice во фронтовом расчёте.
      const fin = findPricedFinish(finishGroups, p.finishGroup, p.finishName, p.decor3d)
      await createPanel({
        order: orderId,
        position: pos,
        wall_number: wallNum,
        quantity: p.quantity,
        height_mm: p.height,
        width_mm: p.width,
        joint_left: jt(p.leftNode),
        joint_right: jt(p.rightNode),
        joint_top: jt(p.topEdge),
        joint_bottom: jt(p.bottomEdge),
        finish_group: fg?.id ?? null,
        finish: fin?.id ?? null,
        veneer_direction: p.veneerDirection,
        decor_name: p.decor3d,
        aluminum_vertical_count: p.aluminumVertical,
        aluminum_horizontal_count: p.aluminumHorizontal,
        aluminum_color: colorId(p.aluminumColor),
        markup_percent: p.markup,
        notes: p.notes,
      })
    }
  }

  const handleSave = async () => {
    if (!isCascateLoggedIn()) { setError(LOGIN_REQUIRED_MSG); return }
    setSaving(true)
    setError('')
    try {
      const configurator_state = buildConfiguratorState()

      if (editOrder) {
        // Режим редактирования: обновляем заказ + пересоздаём панели
        setProgress('Обновление заказа...')
        await updateOrder(editOrder.id!, { ...form, configurator_state })

        // Удаляем старые панели
        const oldPanels = editOrder.panels ?? []
        for (let i = 0; i < oldPanels.length; i++) {
          setProgress(`Удаление старых панелей: ${i + 1} / ${oldPanels.length}`)
          if (oldPanels[i].id) await deletePanel(oldPanels[i].id!)
        }
        await savePanels(editOrder.id!)
        onSaved(editOrder.id!)
      } else {
        // Режим создания
        setProgress('Создание заказа...')
        const order = await createOrder({ ...form, series, configurator_state })
        await savePanels(order.id!)
        onSaved(order.id!)
      }
    } catch {
      setError('Ошибка при сохранении заказа')
      setSaving(false)
      setProgress('')
    }
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 10000,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
      onMouseDown={e => { if (e.target === e.currentTarget && !saving) onClose() }}
    >
      <div style={{
        background: '#fff', borderRadius: 16, width: 520, maxWidth: '95vw',
        boxShadow: '0 20px 60px rgba(0,0,0,0.22)',
        padding: '28px 32px',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <h2 style={{ margin: 0, fontSize: '1.15rem', color: '#1a1a2e' }}>
            {editOrder ? 'Обновить заказ' : 'Сохранить заказ'}
          </h2>
          {!saving && (
            <button
              onClick={onClose}
              style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#999', lineHeight: 1 }}
            >✕</button>
          )}
        </div>

        {panels.length > 0 && (
          <div style={{ marginBottom: 16, padding: '8px 12px', background: '#f0f6ff', borderRadius: 8, fontSize: 13, color: '#1a4d8a' }}>
            {editOrder ? 'Панели будут пересозданы: ' : 'Будет сохранено: '}
            <strong>{panels.reduce((s, p) => s + p.quantity, 0)} панел.</strong>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 16px' }}>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>ФИО заказчика</label>
            <input
              value={form.customer_name}
              placeholder="Иванов Иван Иванович"
              onChange={e => set('customer_name', e.target.value)}
              autoFocus
              disabled={saving}
            />
          </div>
          <div className="field">
            <label>Номер заказа</label>
            <input value={form.order_number} placeholder="2025-001" onChange={e => set('order_number', e.target.value)} disabled={saving} />
          </div>
          <div className="field">
            <label>Номер счёта</label>
            <input value={form.invoice_number} placeholder="—" onChange={e => set('invoice_number', e.target.value)} disabled={saving} />
          </div>
          <div className="field">
            <label>Агент</label>
            <input value={form.agent_name} placeholder="—" onChange={e => set('agent_name', e.target.value)} disabled={saving} />
          </div>
          <div className="field">
            <label>Контрагент</label>
            <input value={form.counterparty} placeholder="—" onChange={e => set('counterparty', e.target.value)} disabled={saving} />
          </div>
          <div className="field">
            <label>Дата заказа</label>
            <input type="date" value={form.order_date} onChange={e => set('order_date', e.target.value)} disabled={saving} />
          </div>
          <div className="field">
            <label>Город</label>
            <input value={form.city} placeholder="Москва" onChange={e => set('city', e.target.value)} disabled={saving} />
          </div>
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label>Примечания</label>
            <input value={form.notes} placeholder="—" onChange={e => set('notes', e.target.value)} disabled={saving} />
          </div>
        </div>

        {error && <div className="alert alert-error" style={{ marginTop: 12 }}>{error}</div>}

        {saving && progress && (
          <div style={{ marginTop: 12, padding: '8px 12px', background: '#f0f6ff', borderRadius: 8, fontSize: 13, color: '#1a4d8a', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="spinner" style={{ width: 14, height: 14 }} />
            {progress}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 20, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost" onClick={onClose} disabled={saving}>Отмена</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? 'Сохранение...' : editOrder ? 'Обновить заказ' : 'Сохранить заказ'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Configurator ─────────────────────────────────────────────────────────────

const snapshotOf = (walls: WallSeg[], doors: DoorSeg[], itemOrder: ItemOrder) =>
  JSON.stringify({ walls, doors, itemOrder })

export default function Configurator({ series = '60', panelsOnly = false }: { series?: Series; panelsOnly?: boolean }) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const editOrderId = searchParams.get('order')

  // Раздел «Панели»: заказ из отдельных панелей без стен и проёмов —
  // сразу открывается с одной пустой панелью.
  const [initPanel] = useState(() => panelsOnly && !editOrderId ? makePanel(1) : null)
  const [walls, setWalls] = useState<WallSeg[]>(initPanel ? [initPanel] : [])
  const [doors, setDoors] = useState<DoorSeg[]>([])
  const [wallSeq, setWallSeq] = useState(initPanel ? 1 : 0)
  const [doorSeq, setDoorSeq] = useState(0)
  const [itemOrder, setItemOrder] = useState<ItemOrder>(initPanel ? [{ type: 'wall', id: initPanel.id }] : [])
  const [activeStep, setActiveStep] = useState<number>(1)
  // Виды спереди и сверху показываем вместе; кнопкой включаются разрезы дверей.
  // 'scheme' — прежняя экранная схема (цветная, с превью узлов по наведению):
  // чертёж её не заменяет, дилеру и менеджеру привычнее разное.
  const [drawView, setDrawView] = useState<DrawView | 'scheme'>(SHOW_DRAWING ? 'elevation' : 'scheme')
  const [drawZoom, setDrawZoom] = useState(1)
  const [showSections, setShowSections] = useState(false)

  // Печатаем весь чертёж целиком и без карточек конфигуратора: на печать
  // временно включаем вид «Всё» и помечаем body — CSS прячет остальное.
  const printDrawing = () => {
    const back = drawView
    // Со вкладки «Схема» (и пока чертёж скрыт) печатаем то, что на экране:
    // переключение на «Всё» подсунуло бы пользователю другой вид.
    if (SHOW_DRAWING && back !== 'scheme') setDrawView('all')
    document.body.classList.add('dw-printing')
    // Даём React дорисовать все виды до открытия диалога печати.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.print()
      document.body.classList.remove('dw-printing')
      setDrawView(back)
    }))
  }
  const [copied, setCopied] = useState(false)
  const [showSaveModal, setShowSaveModal] = useState(false)
  const [editOrder, setEditOrder] = useState<Order | null>(null)
  const [loadingOrder, setLoadingOrder] = useState(false)
  // Слепок набранного на момент последнего сохранения/загрузки заказа —
  // по нему понимаем, есть ли несохранённые изменения.
  const [savedSnapshot, setSavedSnapshot] = useState(() =>
    initPanel ? snapshotOf([initPanel], [], [{ type: 'wall', id: initPanel.id }]) : '')
  const [pendingSave, setPendingSave] = useState(false)

  const [jointTypes, setJointTypes] = useState<JointType[]>([])
  const [finishGroups, setFinishGroups] = useState<FinishGroup[]>([])
  const [aluminumProfiles, setAluminumProfiles] = useState<AluminumProfile[]>([])
  const [profileColors, setProfileColors] = useState<ProfileColor[]>([])

  useEffect(() => {
    document.title = `NUOVO ${series} — ${panelsOnly ? 'панели' : 'Конфигуратор панелей'}`
    fetchJointTypes(series).then(setJointTypes).catch(() => {})
    fetchFinishGroups(series).then(setFinishGroups).catch(() => {})
    fetchAluminumProfiles().then(setAluminumProfiles).catch(() => {})
    fetchProfileColors().then(setProfileColors).catch(() => {})
  }, [series])

  // Загружаем заказ для редактирования при ?order=ID
  useEffect(() => {
    if (!editOrderId) return
    setLoadingOrder(true)
    fetchOrder(Number(editOrderId)).then(order => {
      setEditOrder(order)
      const cs = order.configurator_state
      if (cs?.walls?.length || cs?.doors?.length) {
        // Синхронизируем _seq чтобы новые ID не коллидировали
        for (const item of [...(cs.walls ?? []), ...(cs.doors ?? [])]) {
          const n = parseInt((item?.id ?? '').replace('id', ''))
          if (!isNaN(n) && n > _seq) _seq = n
        }
        // Заказ мог быть сохранён прежней версией конфигуратора — дополняем
        // недостающие поля дефолтами, иначе схема и формы падают на undefined.
        const walls = migrateWalls(cs.walls)
        const doors = migrateDoors(cs.doors)
        const io = cs.itemOrder?.length ? cs.itemOrder : [
          ...walls.map(w => ({ type: 'wall' as const, id: w.id })),
          ...doors.map(d => ({ type: 'door' as const, id: d.id })),
        ]
        setWalls(walls)
        setDoors(doors)
        setItemOrder(io)
        setWallSeq(cs.wallSeq ?? walls.length)
        setDoorSeq(cs.doorSeq ?? doors.length)
        setSavedSnapshot(snapshotOf(walls, doors, io))
      }
      setLoadingOrder(false)
    }).catch(() => setLoadingOrder(false))
  }, [editOrderId])

  // ── Несохранённое: предупреждаем при уходе из раздела ──
  const snapshot = useMemo(
    () => snapshotOf(walls, doors, itemOrder), [walls, doors, itemOrder],
  )
  const hasItems = walls.length > 0 || doors.length > 0
  const unsaved = hasItems && snapshot !== savedSnapshot

  // Заказ только что сохранён: переход в него не блокируем, даже если слепок
  // успел измениться (синхронизация отделки «как на 1-й панели» и т.п.).
  const justSaved = useRef(false)
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      unsaved && !justSaved.current && currentLocation.pathname !== nextLocation.pathname,
  )

  // Закрытие вкладки / перезагрузка — штатное предупреждение браузера
  useEffect(() => {
    if (!unsaved) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  const priceMap = useMemo(() => {
    const m: Record<string, number> = {}
    for (const p of aluminumProfiles) m[p.article] = p.price_per_piece
    return m
  }, [aluminumProfiles])

  const jointOffsets = useMemo(() => offsetsOf(jointTypes), [jointTypes])
  const doorGeom = DOOR_GEOM[series]
  const spec = useMemo(
    () => buildSpec(walls, doors, jointOffsets, doorGeom, priceMap, itemOrder, jointTypes),
    [walls, doors, jointOffsets, doorGeom, priceMap, itemOrder, jointTypes],
  )

  const elevation = useMemo(
    () => buildElevation(walls, doors, itemOrder, jointOffsets, doorGeom),
    [walls, doors, itemOrder, jointOffsets, doorGeom],
  )


  const totalPanels = spec.panels.reduce((s, p) => s + p.quantity, 0)
  const totalAreaSqm = spec.panels.reduce(
    (s, p) => s + Math.max(p.height * p.width / 1_000_000 * p.quantity, 0.5), 0,
  )

  const panelCosts = useMemo(
    () => spec.panels.map(p => calcPanelCosts(p, jointTypes, finishGroups)),
    [spec.panels, jointTypes, finishGroups],
  )

  const panelsWithCosts = useMemo(
    () => spec.panels.map((p, i) => ({ ...p, ...panelCosts[i] })),
    [spec.panels, panelCosts],
  )

  const grandTotal = panelCosts.reduce((s, c) => s + c.total, 0)
  const profilesTotal = spec.profiles.reduce((s, p) => s + p.total_cost, 0)

  const addWall = () => {
    const n = wallSeq + 1; setWallSeq(n)
    const w = makeWall(n)
    // Число панелей подставляем сразу: раньше поле было пустым, и новая стена
    // открывалась без раскладки и без расчёта, пока не нажмёшь «[авто]».
    w.numPanels = suggestPanels(w, jointOffsets)
    // Стена после дверного проёма — продолжение той же стены, а не «Стена 2»:
    // «Стена 1 — за проёмом». В спецификации такие панели попадают под тот же
    // заголовок «СТЕНА 1» (заголовок берётся до « — »).
    const last = itemOrder[itemOrder.length - 1]
    if (last?.type === 'door') {
      const prevWallItem = [...itemOrder].reverse().find(i => i.type === 'wall')
      const prevWall = prevWallItem ? walls.find(x => x.id === prevWallItem.id) : undefined
      if (prevWall) {
        const base = prevWall.name.split(' — ')[0]
        const k = walls.filter(x => x.name.split(' — ')[0] === base).length
        w.name = `${base} — за проёмом${k > 1 ? ` ${k}` : ''}`
        w.wallHeight = prevWall.wallHeight
        w.gapTop = prevWall.gapTop
        w.gapBottom = prevWall.gapBottom
      }
    }
    setWalls(prev => [...prev, w])
    setItemOrder(prev => [...prev, { type: 'wall', id: w.id }])
  }
  const addPanel = () => {
    const n = walls.filter(x => x.standalone).length + 1
    const w = makePanel(n)
    setWalls(prev => [...prev, w])
    setItemOrder(prev => [...prev, { type: 'wall', id: w.id }])
  }
  const removeWall = (id: string) => {
    setWalls(prev => prev.filter(w => w.id !== id))
    setItemOrder(prev => prev.filter(item => !(item.type === 'wall' && item.id === id)))
  }
  const updateWall = (id: string, u: Partial<WallSeg>) => setWalls(prev => prev.map(w => w.id === id ? { ...w, ...u } : w))

  const addDoor = () => {
    const n = doorSeq + 1; setDoorSeq(n)
    const d = makeDoor(n)
    setDoors(prev => [...prev, d])
    setItemOrder(prev => [...prev, { type: 'door', id: d.id }])
  }
  const removeDoor = (id: string) => {
    setDoors(prev => prev.filter(d => d.id !== id))
    setItemOrder(prev => prev.filter(item => !(item.type === 'door' && item.id === id)))
  }
  const updateDoor = (id: string, u: Partial<DoorSeg>) => setDoors(prev => prev.map(d => d.id === id ? { ...d, ...u } : d))

  // Галочка «Отделка как на 1-й панели»: отделка первого участка раскладки
  // копируется на все остальные и держится синхронной, пока галочка стоит.
  const firstFinish = (() => {
    const first = itemOrder[0]
    if (!first) return null
    const src = first.type === 'wall'
      ? walls.find(w => w.id === first.id)
      : doors.find(d => d.id === first.id)
    if (!src) return null
    const { finishGroup, finishName, veneerDirection, decor3d } = src
    return { finishGroup, finishName, veneerDirection, decor3d }
  })()

  useEffect(() => {
    if (!firstFinish) return
    const firstId = itemOrder[0]?.id
    const same = (x: { finishGroup: string; finishName: string; veneerDirection: string; decor3d: string }) =>
      x.finishGroup === firstFinish.finishGroup && x.finishName === firstFinish.finishName &&
      x.veneerDirection === firstFinish.veneerDirection && x.decor3d === firstFinish.decor3d
    const follows = (x: { id: string; finishFromFirst?: boolean }) =>
      x.id !== firstId && x.finishFromFirst === true
    setWalls(prev => prev.some(w => follows(w) && !same(w))
      ? prev.map(w => follows(w) ? { ...w, ...firstFinish } : w) : prev)
    setDoors(prev => prev.some(d => follows(d) && !same(d))
      ? prev.map(d => follows(d) ? { ...d, ...firstFinish } : d) : prev)
  }, [walls, doors, firstFinish?.finishGroup, firstFinish?.finishName,
      firstFinish?.veneerDirection, firstFinish?.decor3d, itemOrder])

  const copySpec = () => {
    let text = `СПЕЦИФИКАЦИЯ СТЕНОВЫХ ПАНЕЛЕЙ NUOVO ${series}\n\n`
    text += '№\tНаименование\tВыс, мм\tУзел лев.\tШир, мм\tУзел пр.\tКол-во\tСт-ть узлов выс.\tУзел верх\tУзел низ\tСт-ть узлов в/н\tГруппа\tОтделка\tНапр. шпона\tДекор 3D\tАл↕\tАл↔\tЦвет ал.\tКв.м\tНаценка\tИтог\tПримечание\n'
    spec.panels.forEach((p, i) => {
      const c = panelCosts[i]
      text += `${p.panelLabel}\t${p.wallName}\t${p.height}\t${p.leftNode}\t${p.width}\t${p.rightNode}\t${p.quantity}\t${Math.round(c.sideCost)}\t${p.topEdge || '—'}\t${p.bottomEdge || '—'}\t${Math.round(c.topBotCost)}\t${p.finishGroup}\t${p.finishName || '—'}\t${p.veneerDirection || '—'}\t${p.decor3d || '—'}\t${p.aluminumVertical || '—'}\t${p.aluminumHorizontal || '—'}\t${p.aluminumColor || '—'}\t${c.areaSqm.toFixed(2)}\t${p.markup}%\t${Math.round(c.total)}\t${p.notes || '—'}\n`
    })
    const byFinish = groupByFinish(panelsWithCosts)
    if (byFinish.length > 1) {
      text += '\nРАЗБИВКА ПО ОТДЕЛКАМ\n'
      text += 'Группа\tОтделка\tДекор 3D\tКол-во, шт\tКв.м\tСумма\n'
      for (const g of byFinish) {
        text += `${g.finishGroup || '—'}\t${g.finishName || '—'}\t${g.decor3d || '—'}\t${g.quantity}\t${g.areaSqm.toFixed(2)}\t${Math.round(g.total)}\n`
      }
    }
    navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2500) })
  }

  return (
    <div>
      {blocker.state === 'blocked' && !showSaveModal && (
        <LeaveGuard
          panelCount={totalPanels}
          isEdit={!!editOrder}
          onSave={() => { setPendingSave(true); setShowSaveModal(true) }}
          onLeave={() => blocker.proceed()}
          onCancel={() => blocker.reset()}
        />
      )}
      {showSaveModal && (
        <SaveOrderModal
          panels={spec.panels}
          panelCosts={panelCosts}
          profiles={spec.profiles}
          walls={walls}
          doors={doors}
          itemOrder={itemOrder}
          wallSeq={wallSeq}
          doorSeq={doorSeq}
          jointTypes={jointTypes}
          finishGroups={finishGroups}
          profileColors={profileColors}
          editOrder={editOrder}
          series={series}
          onClose={() => { setShowSaveModal(false); setPendingSave(false) }}
          onSaved={id => {
            justSaved.current = true
            setSavedSnapshot(snapshot)
            setShowSaveModal(false)
            // Сохраняли из-за ухода из раздела — продолжаем прерванный переход,
            // иначе как раньше открываем сохранённый заказ.
            if (pendingSave && blocker.state === 'blocked') {
              setPendingSave(false)
              blocker.proceed()
            } else {
              // После перерисовки: иначе блокировщик ещё видит «несохранённое».
              setTimeout(() => navigate(`/orders/${id}`), 0)
            }
          }}
        />
      )}
      <div className="page">
        <div className="container">
          <h1 className="page-title no-print">{panelsOnly ? 'Панели' : 'Конфигуратор панелей'} — NUOVO {series}</h1>

          <StepNav step={activeStep} onStep={setActiveStep} />

          {/* ── Шаг 1: Стены и узлы ── */}
          {activeStep === 1 && (
            <>
              <SchemeHint series={series} />
              <LimitsBanner />
              <div className="flex gap-2 no-print" style={{ marginBottom: 20 }}>
                {panelsOnly ? (
                  <button className="btn btn-primary" onClick={addPanel} title="Отдельная панель: свой размер, узлы и отделка">+ Добавить панель</button>
                ) : (<>
                  <button className="btn btn-primary" onClick={addWall} title="Участок стены: панели в один ряд между узлами. Стена с дверью посередине = участок + проём + участок">+ Добавить стену</button>
                  <button className="btn btn-ghost" onClick={addDoor}>+ Дверной проём</button>
                </>)}
                <div style={{ marginLeft: 'auto' }}>
                  <button className="btn btn-primary" onClick={() => setActiveStep(2)}>
                    Далее: Отделки →
                  </button>
                </div>
              </div>

              {itemOrder.map(item => {
                if (item.type === 'wall') {
                  const w = walls.find(w => w.id === item.id)
                  if (!w) return null
                  return (
                    <WallCard key={w.id} wall={w} jointTypes={jointTypes} finishGroups={finishGroups} profileColors={profileColors}
                      panels={spec.panels.filter(p => p.wallName === w.name)}
                      onChange={u => updateWall(w.id, u)}
                      onRemove={() => removeWall(w.id)}
                      canRemove={walls.length > 1}
                      phase="geometry" />
                  )
                } else {
                  const d = doors.find(d => d.id === item.id)
                  if (!d) return null
                  return (
                    <DoorCard key={d.id} door={d} series={series} jointTypes={jointTypes} finishGroups={finishGroups}
                      onChange={u => updateDoor(d.id, u)}
                      onRemove={() => removeDoor(d.id)}
                      phase="geometry" />
                  )
                }
              })}

              {itemOrder.length > 0 && (
                <div className="no-print" style={{ textAlign: 'right', marginTop: 16 }}>
                  <button className="btn btn-primary" onClick={() => setActiveStep(2)}>
                    Далее: Отделки →
                  </button>
                </div>
              )}

              {spec.panels.length > 0 && !panelsOnly && (
                <div className="card dw-print-root" style={{ marginTop: 24 }}>
                  <div className="flex gap-2 no-print" style={{ alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0 }}>{SHOW_DRAWING ? 'Чертёж' : 'Раскладка'}</h2>
                    {/* Переключатель вида вместо прежних «Вид спереди / Вид сверху»:
                        чертёж один, а видов много — листать их удобнее, чем скроллить. */}
                    {SHOW_DRAWING && (
                      <div className="dw-tabs">
                        {[...availableViews(elevation), { id: 'scheme' as const, label: 'Схема' }].map(v => (
                          <button key={v.id} type="button"
                            className={`dw-tab${drawView === v.id ? ' is-active' : ''}`}
                            onClick={() => setDrawView(v.id)}>{v.label}</button>
                        ))}
                      </div>
                    )}
                    <div className="dw-zoom" style={{ marginLeft: 'auto' }}>
                      {!SHOW_DRAWING || drawView === 'scheme' ? (
                        <button type="button"
                          className={`btn btn-sm ${showSections ? 'btn-primary' : 'btn-ghost'}`}
                          title="Разрезы по всем участкам: стенам и проёмам"
                          onClick={() => setShowSections(v => !v)}>Разрез</button>
                      ) : (
                        <>
                          <button type="button" className="btn btn-ghost btn-sm"
                            onClick={() => setDrawZoom(z => Math.max(0.5, +(z - 0.25).toFixed(2)))}>−</button>
                          <span>{Math.round(drawZoom * 100)}%</span>
                          <button type="button" className="btn btn-ghost btn-sm"
                            onClick={() => setDrawZoom(z => Math.min(4, +(z + 0.25).toFixed(2)))}>+</button>
                          <button type="button" className="btn btn-ghost btn-sm"
                            onClick={() => setDrawZoom(1)}>по ширине</button>
                        </>
                      )}
                      <button type="button" className="btn btn-ghost btn-sm"
                        onClick={printDrawing}>⬇ Печать / PDF</button>
                    </div>
                  </div>

                  {!SHOW_DRAWING || drawView === 'scheme' ? (
                    <>
                      <h3 className="spec-section-title">Вид спереди</h3>
                      <div style={{ fontSize: '.8rem', color: '#94a3b8', marginBottom: 12 }}>
                        Развёртка стены: участки слева направо, углы развёрнуты в плоскость.
                        Жёлтым — зазоры сверху и снизу и доборы проёма, зелёным — панель над проёмом.
                      </div>
                      <WallElevation items={elevation} jointTypes={jointTypes} sections={showSections} />

                      <h3 className="spec-section-title" style={{ marginTop: 22 }}>Вид сверху</h3>
                      <div style={{ fontSize: '.8rem', color: '#94a3b8', marginBottom: 12 }}>
                        План: повороты на угловых узлах D (наружный) и DG/DH (внутренний).
                      </div>
                      <WallScheme walls={walls} doors={doors} panels={spec.panels} itemOrder={itemOrder} jointTypes={jointTypes} />

                      <h3 className="spec-section-title" style={{ marginTop: 22 }}>Панели и типы кромок</h3>
                      <ElevationTable items={elevation} />
                    </>
                  ) : (
                    <Drawing items={elevation} jointTypes={jointTypes} view={drawView} zoom={drawZoom} />
                  )}
                </div>
              )}
            </>
          )}

          {/* ── Шаг 2: Отделки ── */}
          {activeStep === 2 && (
            <>
              <div className="flex gap-2 no-print" style={{ marginBottom: 20 }}>
                <button className="btn btn-ghost" onClick={() => setActiveStep(1)}>← Назад</button>
                <div style={{ marginLeft: 'auto' }}>
                  <button className="btn btn-primary" onClick={() => setActiveStep(3)}>
                    Далее: Спецификация →
                  </button>
                </div>
              </div>

              {itemOrder.length === 0 && (
                <div className="alert alert-info">
                  Пока нечего отделывать: вернитесь на шаг «Стены и узлы» и добавьте стену или дверной проём.
                </div>
              )}

              {itemOrder.map((item, idx) => {
                if (item.type === 'wall') {
                  const w = walls.find(w => w.id === item.id)
                  if (!w) return null
                  return (
                    <WallCard key={w.id} wall={w} jointTypes={jointTypes} finishGroups={finishGroups} profileColors={profileColors}
                      onChange={u => updateWall(w.id, u)}
                      onRemove={() => removeWall(w.id)}
                      canRemove={walls.length > 1}
                      phase="finish" isFirst={idx === 0} />
                  )
                } else {
                  const d = doors.find(d => d.id === item.id)
                  if (!d) return null
                  return (
                    <DoorCard key={d.id} door={d} series={series} jointTypes={jointTypes} finishGroups={finishGroups}
                      onChange={u => updateDoor(d.id, u)}
                      onRemove={() => removeDoor(d.id)}
                      phase="finish" isFirst={idx === 0} />
                  )
                }
              })}

              {itemOrder.length > 0 && (
                <div className="no-print" style={{ textAlign: 'right', marginTop: 16 }}>
                  <button className="btn btn-primary" onClick={() => setActiveStep(3)}>
                    Далее: Спецификация →
                  </button>
                </div>
              )}
            </>
          )}

          {/* ── Шаг 3 / 4: Спецификация + Оформление ── */}
          {(activeStep === 3 || activeStep === 4) && (
            <div className="no-print flex gap-2" style={{ marginBottom: 20 }}>
              <button className="btn btn-ghost" onClick={() => setActiveStep(activeStep === 4 ? 3 : 2)}>← Назад</button>
              {activeStep === 3 && (
                <div style={{ marginLeft: 'auto' }}>
                  <button className="btn btn-primary" onClick={() => setActiveStep(4)}>
                    Далее: Оформление →
                  </button>
                </div>
              )}
              {activeStep === 4 && (
                <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
                  {editOrder && (
                    <span style={{ fontSize: 13, color: '#555' }}>
                      Редактирование: <strong>{editOrder.order_number || `Заказ #${editOrder.id}`}</strong>
                    </span>
                  )}
                  <button className="btn btn-primary" onClick={() => setShowSaveModal(true)} disabled={loadingOrder}>
                    {loadingOrder ? 'Загрузка...' : editOrder ? 'Обновить заказ' : 'Сохранить заказ'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── Спецификация (шаги 3 и 4) ── */}
          {activeStep >= 3 && <div className="card print-landscape" style={{ marginTop: 24 }}>
            <div className="flex justify-between flex-center no-print" style={{ marginBottom: 14 }}>
              <h2 style={{ margin: 0 }}>Спецификация</h2>
              <div className="flex gap-2">
                <button className="btn btn-ghost btn-sm" onClick={copySpec}>
                  {copied ? '✓ Скопировано' : 'Копировать'}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={printSpec}>Печать</button>
              </div>
            </div>

            {/* Шапка бланка Cascate — печатается первой на листе */}
            <div className="print-only print-header">
              <img src="/logo-footer.png" alt="Cascate Porte e mobile" className="print-header-logo" />
              <div className="print-header-fields">
                <div>
                  <div className="ph-value">{editOrder?.customer_name || ' '}</div>
                  <div className="ph-label">ФИО / ЗАКАЗЧИК</div>
                </div>
                <div>
                  <div className="ph-value">{editOrder?.agent_name || ' '}</div>
                  <div className="ph-label">АГЕНТ</div>
                </div>
                <div>
                  <div className="ph-value">{editOrder?.city || ' '}</div>
                  <div className="ph-label">ГОРОД</div>
                </div>
                <div>
                  <div className="ph-value">&nbsp;</div>
                  <div className="ph-label">ПОДПИСЬ ЗАКАЗЧИКА</div>
                </div>
                <div>
                  <div className="ph-value">&nbsp;</div>
                  <div className="ph-label">ПОДПИСЬ АГЕНТА</div>
                </div>
                <div>
                  <div className="ph-value">{editOrder?.order_date || ' '}</div>
                  <div className="ph-label">ДАТА ПРИНЯТИЯ ЗАКАЗА</div>
                </div>
                <div>
                  <div className="ph-value">{editOrder?.order_number || ' '}</div>
                  <div className="ph-label">НОМЕР ЗАКАЗА</div>
                </div>
              </div>
              <div className="print-header-order">
                <div><span className="ph-chip">№ заказа:</span> {editOrder?.order_number || '—'}</div>
                <div className="ph-cp">{editOrder?.counterparty || ''}</div>
              </div>
            </div>

            <div className="print-only" style={{ marginBottom: 16, fontSize: '1.1rem', fontWeight: 700 }}>
              СПЕЦИФИКАЦИЯ СТЕНОВЫХ ПАНЕЛЕЙ NUOVO {series}
            </div>

            {spec.panels.length > 0 && (
              <div className="print-only" style={{ marginBottom: 24 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>Раскладка спереди</div>
                <WallElevation items={elevation} jointTypes={jointTypes} />
                <div style={{ fontWeight: 600, margin: '16px 0 8px' }}>Панели и типы кромок</div>
                <ElevationTable items={elevation} />
                <div style={{ fontWeight: 600, margin: '16px 0 8px' }}>Схема раскладки — вид сверху</div>
                <WallScheme walls={walls} doors={doors} panels={spec.panels} itemOrder={itemOrder} jointTypes={jointTypes} />
              </div>
            )}

            {spec.panels.length === 0 ? (
              <div className="alert alert-info">
                Заполните параметры стен выше — спецификация рассчитается автоматически.
              </div>
            ) : (
              <>
                {(() => {
                  // Без отделки панель считается только по узлам, и сумма выходит
                  // заметно меньше реальной — раньше об этом ничто не сообщало.
                  const noFinish = spec.panels.filter(p => !p.finishGroup || !p.finishName)
                  const qty = noFinish.reduce((s, p) => s + p.quantity, 0)
                  if (qty === 0) return null
                  return (
                    <div className="alert" style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#78350f', marginBottom: 14 }}>
                      <strong>Отделка не выбрана</strong> у {qty} {panelsWord(qty)}
                      {' '}({[...new Set(noFinish.map(p => p.wallName))].join(', ')}).
                      {' '}В стоимость вошли только узлы — итог заведомо ниже реального.
                    </div>
                  )
                })()}
                <h3 className="spec-section-title">
                  Стеновые панели — {totalPanels} шт. / {totalAreaSqm.toFixed(2)} кв.м
                  {grandTotal > 0 && (
                    <span style={{ marginLeft: 16, color: '#1a4d8a' }}>
                      / Итого: {grandTotal.toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽
                    </span>
                  )}
                </h3>

                <div className="table-wrap spec-table" style={{ marginBottom: 22 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Наименование</th>
                        <th>Высота, мм</th>
                        <th>Узел лев.</th>
                        <th>Ширина, мм</th>
                        <th>Узел пр.</th>
                        <th>Кол-во, шт</th>
                        <th>Ст-ть узлов выс., ₽</th>
                        <th>Узел верх</th>
                        <th>Узел низ</th>
                        <th>Ст-ть узлов в/н, ₽</th>
                        <th>Группа отделок</th>
                        <th>Отделка</th>
                        <th>Напр. шпона</th>
                        <th>Декор 3D</th>
                        <th>Ал↕, шт</th>
                        <th>Ал↔, шт</th>
                        <th>Цвет ал.</th>
                        <th>Кв.м</th>
                        <th>Наценка, %</th>
                        <th>Итог, ₽</th>
                        <th>Примечание</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        let lastBase = ''
                        return spec.panels.flatMap((p, i) => {
                          const baseName = p.wallName.split(' — ')[0]
                          const isDoor = p.panelLabel.startsWith('Д')
                          const c = panelCosts[i]
                          const dataRow = (
                            <tr key={i}>
                              <td><strong>{p.panelLabel}</strong></td>
                              <td>{p.wallName}</td>
                              <td><strong>{p.height}</strong></td>
                              <td><span className="badge badge-blue">{p.leftNode}</span></td>
                              <td><strong>{p.width}</strong></td>
                              <td><span className="badge badge-blue">{p.rightNode}</span></td>
                              <td><strong>{p.quantity}</strong></td>
                              <td className="text-right">{fmt(c.sideCost)}</td>
                              <td>{p.topEdge ? <span className="badge badge-gray">{p.topEdge}</span> : '—'}</td>
                              <td>{p.bottomEdge ? <span className="badge badge-gray">{p.bottomEdge}</span> : '—'}</td>
                              <td className="text-right">{fmt(c.topBotCost)}</td>
                              <td>{p.finishGroup || '—'}</td>
                              <td>{p.finishName || '—'}</td>
                              <td>{p.veneerDirection || '—'}</td>
                              <td className="text-muted">{p.decor3d || '—'}</td>
                              <td>{p.aluminumVertical || '—'}</td>
                              <td>{p.aluminumHorizontal || '—'}</td>
                              <td className="text-muted">{p.aluminumColor || '—'}</td>
                              <td className="text-right">{c.areaSqm.toFixed(2)}</td>
                              <td>{p.markup > 0 ? `${p.markup}%` : '—'}</td>
                              <td className="text-right price"><strong>{fmt(c.total)}</strong></td>
                              <td className="text-muted">{p.notes || '—'}</td>
                            </tr>
                          )
                          if (baseName !== lastBase) {
                            lastBase = baseName
                            return [
                              <tr key={`hdr-${i}`}>
                                <td colSpan={22} style={{
                                  background: isDoor ? '#f0fdf4' : '#eff6ff',
                                  color: isDoor ? '#166534' : '#1e40af',
                                  fontWeight: 700, fontSize: '0.82rem',
                                  padding: '7px 12px', letterSpacing: '.04em',
                                  borderTop: i > 0 ? `2px solid ${isDoor ? '#bbf7d0' : '#bfdbfe'}` : undefined,
                                }}>
                                  {baseName.toUpperCase()}
                                </td>
                              </tr>,
                              dataRow,
                            ]
                          }
                          return [dataRow]
                        })
                      })()}
                    </tbody>
                  </table>
                </div>

                {/* Разбивка по отделкам */}
                <FinishBreakdown panels={panelsWithCosts} />

                {/* Профили */}
                {spec.profiles.length > 0 && (
                  <>
                    <h3 className="spec-section-title">Профили и комплектующие</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Наименование</th>
                            <th>Артикул</th>
                            <th>Длина, мм</th>
                            <th>Кол-во, шт</th>
                            <th>Цена/шт, ₽</th>
                            <th>Сумма, ₽</th>
                            <th>Примечание</th>
                          </tr>
                        </thead>
                        <tbody>
                          {spec.profiles.map((p, i) => (
                            <tr key={i}>
                              <td><strong>{i + 1}</strong></td>
                              <td>{p.name}</td>
                              <td><span className="badge badge-gray">{p.article}</span></td>
                              <td>{p.length}</td>
                              <td><strong>{p.quantity}</strong></td>
                              <td className="text-right">{p.price_per_piece ? p.price_per_piece.toLocaleString('ru-RU', { maximumFractionDigits: 0 }) : '—'}</td>
                              <td className="text-right price">{p.total_cost ? p.total_cost.toLocaleString('ru-RU', { maximumFractionDigits: 0 }) : '—'}</td>
                              <td className="text-muted">{p.note}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {profilesTotal > 0 && (
                      <div style={{ textAlign: 'right', marginTop: 8, fontWeight: 600, color: '#1a1a2e' }}>
                        Итого профили: <span className="price">{profilesTotal.toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽</span>
                      </div>
                    )}
                  </>
                )}

                {(grandTotal + profilesTotal) > 0 && (
                  <div style={{ textAlign: 'right', marginTop: 16, fontSize: '1.1rem', fontWeight: 700, color: '#1a4d8a', borderTop: '2px solid #e2e8f0', paddingTop: 12 }}>
                    ИТОГО ВСЕГО: <span className="price">{(grandTotal + profilesTotal).toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽</span>
                  </div>
                )}
              </>
            )}
          </div>}

        </div>
      </div>
    </div>
  )
}
