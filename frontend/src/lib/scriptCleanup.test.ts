import { expect,it } from 'vitest'
import { findBoilerplate,removeBoilerplate } from './scriptCleanup'
it('suggests a bounded ebook footer without changing the original script',()=>{
  const text='这是正文。\n\nExcerpt From\n《一本书》\n作者\nThis material may be protected by copyright.'
  const lines=findBoilerplate(text)
  expect(lines.map(line=>line.index)).toEqual([2,3,4,5])
  expect(removeBoilerplate(text,lines.map(line=>line.index))).toBe('这是正文。\n')
  expect(text).toContain('作者')
})
it('preserves ordinary prose and standalone book titles',()=>{
  expect(findBoilerplate('We discuss copyright in this chapter.\n《一本书》\nAn excerpt from this chapter follows.')).toEqual([])
})
it('supports selective removal and preserves CRLF',()=>{
  const text='正文\r\nExcerpt From\r\n书名\r\nThis material may be protected by copyright.'
  expect(removeBoilerplate(text,[1,3])).toBe('正文\r\n书名')
})
it('does not absorb body content after an unmatched marker',()=>{
  expect(findBoilerplate('Excerpt From\n需要朗读的内容\n下一段')).toEqual([{index:0,text:'Excerpt From'}])
})
