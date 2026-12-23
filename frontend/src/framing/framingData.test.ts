// Расчёт обрамления проёма. Эталон формул — News/cascate_calculator.html,
// контрольные заказы подтверждены производством (см. задание от 09.09.2026).

import { describe, it, expect } from 'vitest'
import { buildCatalog, computeSpec, getDepth, defaultState } from './framingData'
import type { FramingConfig, FramingModel, FramingState } from './framingData'

const model = (over: Partial<FramingModel>): FramingModel => ({
  name: 'X', subtitle: '', nH: 0, nL: 0, dH: 0, dL: 0,
  depth_mode: 'fixed', depth_delta: 0, profile_count: 0, has_glass: false,
  price_category: 'default', has_veneer: false, veneer_surcharge: 800,
  has_shadow: false, shadow_nH: 2, shadow_nL: 4, shadow_price_per_m: 1200, xl_price: false,
  ...over,
})

const CONFIG: FramingConfig = {
  models: [
    model({ name: 'PASSO', nH: 110, nL: 220, dH: -17, dL: -15, price_category: 'passo' }),
    model({ name: 'Luna', nH: 45, nL: 90, dH: -22, dL: -25, depth_mode: 'luna', xl_price: true }),
    model({ name: 'Dune', nH: 105, nL: 210, dH: -22, dL: -25, depth_mode: 'cas', xl_price: true }),
    model({ name: 'Luna-Glass', nH: 45, nL: 90, dH: -22, dL: -25, depth_mode: 'luna', has_glass: true, xl_price: true }),
    model({ name: 'Cascade', nH: 105, nL: 210, dH: -22, dL: -25, depth_mode: 'cas', xl_price: true }),
  ],
  colors: [{ name: 'Chrome Matt 1K' }],
  profile_prices: { mini: 865, passo: 2760, triangle: 1090, default: 2760 },
  dobor_groups: [{ name: 'ШПОН', is_dobor: true, is_glass: false, glass_price_per_m: 360 }],
  dobors: [{ group: 'ШПОН', name: 'Faggio', price: 11713 }],
}

const CAT = buildCatalog(CONFIG)
const state = (over: Partial<FramingState> = {}): FramingState => ({ ...defaultState(), ...over })

describe('getDepth — глубина добора', () => {
  it('luna: +10 при установке с двух сторон, +5 при одной', () => {
    expect(getDepth(CAT.models[1], 200, 'с двух сторон')).toBe(210)
    expect(getDepth(CAT.models[1], 200, 'с одной стороны')).toBe(205)
  })
  it('cas: равна глубине стены', () => {
    expect(getDepth(CAT.models[2], 200, 'с двух сторон')).toBe(200)
  })
  it('fixed: глубина стены плюс дельта модели', () => {
    expect(getDepth(CAT.models[0], 200, 'с двух сторон')).toBe(200)
  })
})

describe('computeSpec — контрольный заказ PASSO', () => {
  // Подтверждён производством: 2695 x 1018 x 200, с двух сторон, Chrome Matt 1K
  // (2760 ₽/м) — 51 426 ₽ при доборе Faggio 10713 ₽/м². С 18.12.2026 цена добора
  // +1000 ₽/м² (Faggio 11713) → 52 698 ₽
  const res = computeSpec(state({ mi: 0, H: 2695, L: 1018, C: 200 }), CAT)

  it('даёт размеры деталей из задания', () => {
    expect(res.rows.map(r => r.dm)).toEqual([
      '2805 мм', '1238 мм', '2678×200 мм', '1003×200 мм',
    ])
  })

  it('даёт количества 4 / 2 / 2 / 1', () => {
    expect(res.rows.map(r => r.qt)).toEqual([4, 2, 2, 1])
  })

  it('даёт итог 52 698 ₽', () => {
    expect(Math.round(res.total)).toBe(52698)
  })
})

describe('computeSpec — комплектация и доборы', () => {
  it('«только наличник» убирает доборы, «только добор» — наличники', () => {
    const nal = computeSpec(state({ mi: 1, kit: 'nal' }), CAT)
    const dob = computeSpec(state({ mi: 1, kit: 'dob' }), CAT)
    expect(nal.rows.every(r => !r.nm.startsWith('Добор'))).toBe(true)
    expect(dob.rows.every(r => !r.nm.startsWith('Наличник'))).toBe(true)
  })

  it('установка с одной стороны — вдвое меньше наличников', () => {
    const two = computeSpec(state({ mi: 1 }), CAT)
    const one = computeSpec(state({ mi: 1, inst: 'с одной стороны' }), CAT)
    expect(one.rows[0].qt).toBe(2)
    expect(two.rows[0].qt).toBe(4)
    // добор всегда 2 вертикальных и 1 горизонтальный
    expect(one.rows.find(r => r.nm.startsWith('Добор вертикальный'))?.qt).toBe(2)
  })

  it('к доборам нет надбавок ни за глубину, ни за длину', () => {
    for (let mi = 0; mi < CAT.models.length; mi++) {
      const res = computeSpec(state({ mi, H: 2900, C: 600, kit: 'dob' }), CAT)
      expect(res.rows).toHaveLength(2)
      expect(res.total).toBe(res.rows[0].pr + res.rows[1].pr)
    }
  })

  it('цена добора зависит от отделки у всех моделей, включая xl', () => {
    const cat = buildCatalog({ ...CONFIG, dobors: [...CONFIG.dobors, { group: 'ШПОН', name: 'Pele', price: 18200 }] })
    // Luna 2000 × 900 × 200: доборы 1978×210 (2 шт.) и 875×210
    expect(computeSpec(state({ mi: 1, kit: 'dob', di: 0 }), cat).rows.map(r => r.pr)).toEqual([9731, 2152])
    expect(computeSpec(state({ mi: 1, kit: 'dob', di: 1 }), cat).rows.map(r => r.pr)).toEqual([15120, 3344])
  })

  it('добор подписывается группой и отделкой', () => {
    const res = computeSpec(state({ mi: 1 }), CAT)
    expect(res.rows.find(r => r.nm.startsWith('Добор вертикальный'))?.nm)
      .toContain('ШПОН · Faggio')
  })

  it('предупреждает о выходе за габарит листа', () => {
    expect(computeSpec(state({ mi: 1, C: 800 }), CAT).warn).toBeTruthy()
    expect(computeSpec(state({ mi: 1 }), CAT).warn).toBeNull()
  })
})

describe('computeSpec — Luna / Luna-Glass / Dune / Cascade по заводскому Excel', () => {
  // Наличник и вставка — как в заводском Excel (задание 06.10.2026), добор — по
  // цене отделки (задание 18.12.2026). Luna-Glass — контрольный заказ из задания,
  // Dune и Cascade пересчитаны по тем же формулам.
  const prices = (over: Partial<FramingState>) => computeSpec(state(over), CAT)

  it('Luna-Glass 1980 × 940 × 165, с одной стороны — 34 257', () => {
    const res = prices({ mi: 3, H: 1980, L: 940, C: 165, inst: 'с одной стороны', glassGroup: 'LACATO' })
    expect(res.rows.map(r => r.pr)).toEqual([11046, 2810, 8830, 1951, 7798, 1822])
    expect(res.total).toBe(34257)
  })

  it('Dune 2000 × 900 × 200, с двух сторон — 40 336', () => {
    const res = prices({ mi: 2, H: 2000, L: 900, C: 200 })
    expect(res.rows.map(r => r.pr)).toEqual([22964, 6055, 9267, 2050])
    expect(res.total).toBe(40336)
  })

  it('Cascade 2900 × 1000 × 300 — 63 034, без надбавки за длинный добор', () => {
    const res = prices({ mi: 4, H: 2900, L: 1000, C: 300 })
    expect(res.rows.map(r => r.pr)).toEqual([32782, 6600, 20226, 3426])
    expect(res.total).toBe(63034)
  })
})
