import {expect,it} from 'vitest'
import {matchesReviewFilter,reviewCategory,type SentenceCheck} from './reviewFilters'
const check:SentenceCheck={index:0,expected:'hello',recognized:'world',audioVersionId:'a',startMs:0,endMs:1000,matches:false,issueCount:1,issues:[{kind:'possible_misread',expected:'hello',recognized:'world'}]}
it('keeps wording differences distinct from omissions without inventing confidence',()=>{
  expect(reviewCategory(check)).toBe('wording')
  for(const kind of ['possible_omission','possible_extra','possible_repeat'])expect(reviewCategory({...check,issues:[{...check.issues[0],kind}]})).toBe('priority')
})
it('does not treat unrecognized or failed checks as passed',()=>{
  expect(matchesReviewFilter('problems',undefined,false)).toBe(true)
  expect(matchesReviewFilter('unchecked',{...check,errorCode:'TRANSCRIPTION_FAILED'},false)).toBe(true)
  expect(matchesReviewFilter('problems',{...check,matches:true,issues:[]},false)).toBe(false)
})
it('excludes ignored lines from actionable filters while allowing restoration',()=>{
  expect(matchesReviewFilter('problems',check,true)).toBe(false)
  expect(matchesReviewFilter('wording',check,true)).toBe(false)
  expect(matchesReviewFilter('ignored',check,true)).toBe(true)
  expect(matchesReviewFilter('all',check,true)).toBe(true)
  expect(matchesReviewFilter('problems',check,false)).toBe(true)
})
