import { expect, test } from 'vitest'
import { paginate } from './pagination'
test('page boundaries preserve continuous row numbers', () => {
  const result = paginate(Array.from({length:23},(_,i)=>i+1),3,10)
  expect(result.items).toEqual([21,22,23]);expect(result.offset).toBe(20);expect(result.pages).toBe(3)
})
test('deletions and invalid jumps clamp to an existing page', () => {
  expect(paginate([1,2],9,10).page).toBe(1)
  expect(paginate([],0,10)).toMatchObject({items:[],page:1,pages:1,offset:0})
  expect(paginate([1],NaN,Infinity).page).toBe(1)
})
