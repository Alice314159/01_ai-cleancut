import { expect, test } from 'vitest'
import { createVoiceName } from './voiceName'
test('names use local calendar date and daily increasing numbers',()=>{
 const date=new Date(2026,10,16,8,0)
 expect(createVoiceName([],date)).toBe('我的声音-20261116-01')
 expect(createVoiceName(['我的声音-20261116-01','我的声音-20261116-03','我的声音-20261115-99'],date)).toBe('我的声音-20261116-04')
})
