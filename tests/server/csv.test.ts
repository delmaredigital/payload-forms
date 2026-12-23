import { expect, it } from 'vitest'
import { cell } from '../../src/server/csv.js'

it.each([['-$55.00', '-$55.00'], ['-55,00 €', '"-55,00 €"'], ['$1,200.50', '"$1,200.50"'], ['+1 555 0100', '+1 555 0100'], ['=1+1', "'=1+1"], ['-$A1', "'-$A1"], ['-2+3', "'-2+3"], ['+cmd|x', "'+cmd|x"], ['@sum', "'@sum"], ['-5\n=1', "\"'-5\n'=1\""]])('writes %j as %j', (value, text) => {
  expect(cell(value)).toBe(text)
})
