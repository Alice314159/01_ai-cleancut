/** Suggest explicit markers or a short, enclosed ebook footer; never mutate text automatically. */
export function findBoilerplate(text:string) {
  const lines=text.split(/\r?\n/)
  const clean=(line:string)=>line.trim().replace(/^[“”"']|[“”"']$/g,'').trim()
  const start=/^(?:excerpt from|摘录自)\s*[:：]?\s*$/i
  const end=/^(?:this material may be protected by copyright\.?|本内容可能受版权保护[。.]?|此内容可能受版权保护[。.]?)$/i
  const selected=new Set<number>()
  lines.forEach((line,index)=>{
    if(start.test(clean(line))||end.test(clean(line)))selected.add(index)
    if(!start.test(clean(line)))return
    const closing=lines.findIndex((other,i)=>i>index&&i<=index+8&&end.test(clean(other)))
    if(closing>index&&lines.slice(closing+1).every(other=>!other.trim())&&lines.slice(index+1,closing).every(other=>other.length<180)){
      for(let i=index;i<=closing;i++)if(lines[i].trim())selected.add(i)
    }
  })
  return [...selected].sort((a,b)=>a-b).map(index=>({index,text:lines[index]}))
}
export function removeBoilerplate(text:string,indexes:number[]) {
  const removed=new Set(indexes)
  const separator=text.includes('\r\n')?'\r\n':'\n'
  return text.split(/\r?\n/).filter((_,index)=>!removed.has(index)).join(separator)
}
