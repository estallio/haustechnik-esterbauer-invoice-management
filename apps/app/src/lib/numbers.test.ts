import { describe, expect, it } from 'vitest'
import { parseDecimal, parseMoneyCents, parseRounded } from './numbers'

describe('parseDecimal', () => {
  it('reads German and plain decimals', () => {
    expect(parseDecimal('1.234,56')).toBe(1234.56)
    expect(parseDecimal('1234,56')).toBe(1234.56)
    expect(parseDecimal('1234.56')).toBe(1234.56)
    expect(parseDecimal('12,5 %')).toBe(12.5)
    expect(parseDecimal('−3')).toBe(-3)
    expect(parseDecimal('9.999.999,99')).toBe(9999999.99)
  })

  it('a dot followed by three digits is a thousands separator only after a non-zero group', () => {
    expect(parseDecimal('1.234')).toBe(1234)
    expect(parseDecimal('12.345.678')).toBe(12345678)
    expect(parseDecimal('-1.000')).toBe(-1000)
    // „0.125“ is a decimal, not 125
    expect(parseDecimal('0.125')).toBe(0.125)
    expect(parseDecimal('-0.125')).toBe(-0.125)
    expect(parseRounded('0.125', 3)).toBe(0.125)
  })

  it('rejects anything that is not a number instead of cutting it off', () => {
    // „1,234.56“ is the English format – read as 1,23 it would be wrong by a factor of 1000
    for (const text of ['1e3', '12abc', '1,2,3', '1.2.3', '0.12.345', '--1', '', '-', 'abc', '1,234.56', '12,5.'])
      expect(parseDecimal(text)).toBeNull()
    expect(parseMoneyCents('1e3')).toBeNull()
    expect(parseMoneyCents('1,234.56')).toBeNull()
  })
})
