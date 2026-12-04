import type { VoiceVerification } from '../types/api'
export type SentenceCheck=NonNullable<VoiceVerification['segments']>[number]
export type ReviewFilter='problems'|'priority'|'wording'|'unchecked'|'ignored'|'all'
export function reviewCategory(check?:SentenceCheck) {
  if(!check||check.errorCode)return 'unchecked'
  if(check.matches)return 'passed'
  return check.issues.some(issue=>['possible_omission','possible_extra','possible_repeat'].includes(issue.kind))?'priority':'wording'
}
export function matchesReviewFilter(filter:ReviewFilter,check:SentenceCheck|undefined,ignored:boolean) {
  if(filter==='all')return true
  if(filter==='ignored')return ignored
  if(ignored)return false
  const category=reviewCategory(check)
  return filter==='problems'?category!=='passed':category===filter
}
