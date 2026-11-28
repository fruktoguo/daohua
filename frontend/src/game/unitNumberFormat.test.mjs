import assert from 'node:assert/strict'
import test from 'node:test'
import { formatChineseSplitNumber, formatUnitNumber } from './unitNumberFormat.ts'

test('formatUnitNumber 默认支持万/亿自动进位并收敛浮点长尾', () => {
  assert.equal(formatUnitNumber(0), '0')
  assert.equal(formatUnitNumber(25.3318237489213), '25.33')
  assert.equal(formatUnitNumber(1447.89123456), '1447')
  assert.equal(formatUnitNumber(18500), '1.85万')
  assert.equal(formatUnitNumber(99999), '9.99万')
  assert.equal(formatUnitNumber(1060000), '106万')
  assert.equal(formatUnitNumber(200000000), '2亿')
  assert.equal(formatUnitNumber(-0.001), '0')
})

test('formatUnitNumber showDecimals=false：<1万绝不显示小数，≥1万仍支持紧凑万/亿缩写', () => {
  assert.equal(formatUnitNumber(25.999999, { showDecimals: false }), '25')
  assert.equal(formatUnitNumber(25.3318237489213, { showDecimals: false }), '25')
  assert.equal(formatUnitNumber(0.4, { showDecimals: false }), '0')
  assert.equal(formatUnitNumber(-0.4, { showDecimals: false }), '0')
  assert.equal(formatUnitNumber(9999.9, { showDecimals: false }), '9999')
  assert.equal(formatUnitNumber(9999.9, { showDecimals: false, roundMode: 'round' }), '1万')
  assert.equal(formatUnitNumber(18500.9, { showDecimals: false }), '1.85万')
  assert.equal(formatUnitNumber(18500.9, { showDecimals: false, maxDecimals: 0 }), '1万')
  assert.equal(formatUnitNumber(123456.78, { showDecimals: false }), '12.34万')
  assert.equal(formatUnitNumber(1234567.89, { showDecimals: false }), '123万')
})

test('formatChineseSplitNumber 支持 showDecimals=false 且过滤负零', () => {
  assert.equal(formatChineseSplitNumber(123477775211), '1234亿 7777万 5211')
  assert.equal(formatChineseSplitNumber(18500.678), '1万 8500.68')
  assert.equal(formatChineseSplitNumber(18500.678, { showDecimals: false, roundMode: 'floor' }), '1万 8500')
  assert.equal(formatChineseSplitNumber(25.99, { showDecimals: false, roundMode: 'floor' }), '25')
  assert.equal(formatChineseSplitNumber(-0.4, { showDecimals: false, roundMode: 'floor' }), '0')
})
