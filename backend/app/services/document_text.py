"""Local text extraction; archives are inspected in memory and never unpacked."""
import io
import posixpath
import subprocess
import tempfile
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree as ET

MAX_BYTES = 20 * 1024 * 1024
MAX_TEXT = 200000

class PlainHTML(HTMLParser):
    def __init__(self):
        super().__init__(); self.parts=[]; self.skip=0
    def handle_starttag(self, tag, attrs):
        if tag in ('script','style'): self.skip+=1
        if tag in ('p','div','br','h1','h2','li'): self.parts.append('\n')
    def handle_endtag(self, tag):
        if tag in ('script','style'): self.skip=max(0,self.skip-1)
        if tag in ('p','div','li'): self.parts.append('\n')
    def handle_data(self, data):
        if not self.skip: self.parts.append(data)

def html_text(value):
    parser=PlainHTML();parser.feed(value);return ''.join(parser.parts)

def extract(name, data):
    suffix=Path(name).suffix.lower()
    if not data or len(data)>MAX_BYTES: raise ValueError('文档为空或超过 20 MB')
    if suffix in ('.txt','.md','.html','.htm'):
        text=None
        encodings=['utf-16'] if data.startswith((b'\xff\xfe',b'\xfe\xff')) else ['utf-8-sig','gb18030']
        for encoding in encodings:
            try: text=data.decode(encoding);break
            except UnicodeError: pass
        if text is None or '\x00' in text: raise ValueError('无法识别文本编码，请另存为 UTF-8 文本')
        if suffix in ('.html','.htm'): text=html_text(text)
    elif suffix in ('.docx','.epub'):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                if len(archive.infolist())>10000 or sum(i.file_size for i in archive.infolist())>64*1024*1024: raise ValueError('文档解压体积过大')
                if suffix=='.docx':
                    root=ET.fromstring(archive.read('word/document.xml'))
                    ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
                    text='\n'.join(''.join(node.text or '' for node in p.findall('.//w:t',ns)) for p in root.findall('.//w:p',ns))
                else:
                    container=ET.fromstring(archive.read('META-INF/container.xml'))
                    package=next(e.attrib['full-path'] for e in container.iter() if e.tag.endswith('rootfile'))
                    opf=ET.fromstring(archive.read(package))
                    manifest={e.attrib['id']:e.attrib.get('href','') for e in opf.iter() if e.tag.endswith('}item')}
                    chapters=[]
                    for item in opf.iter():
                        if not item.tag.endswith('}itemref'): continue
                        path=posixpath.normpath(posixpath.join(posixpath.dirname(package),unquote(manifest[item.attrib['idref']].split('#')[0])))
                        if path.startswith(('../','/')): raise ValueError('EPUB 章节路径无效')
                        chapters.append(html_text(archive.read(path).decode('utf-8-sig')))
                    text='\n\n'.join(chapters)
        except (zipfile.BadZipFile,KeyError,ET.ParseError,StopIteration,UnicodeError) as error:
            raise ValueError('文档损坏、加密或格式不受支持') from error
    elif suffix in ('.doc','.rtf'):
        converter=Path('/usr/bin/textutil')
        if not converter.exists(): raise ValueError('DOC / RTF 导入当前需要 macOS，请另存为 DOCX 或 TXT')
        with tempfile.TemporaryDirectory(prefix='cleancut-document-') as folder:
            path=Path(folder)/('input'+suffix);path.write_bytes(data)
            try: result=subprocess.run([str(converter),'-convert','txt','-encoding','UTF-8','-stdout',str(path)],capture_output=True,timeout=30)
            except (OSError,subprocess.TimeoutExpired) as error: raise ValueError('文档转换失败或超时') from error
            if result.returncode: raise ValueError('无法读取该文档，请检查是否加密或另存为 TXT')
            text=result.stdout.decode('utf-8-sig')
    else: raise ValueError('支持 TXT、RTF、DOC、DOCX、EPUB、MD 和 HTML')
    text=text.strip()
    if not text: raise ValueError('未提取到正文；扫描件或图片需要先进行 OCR')
    if len(text)>MAX_TEXT: raise ValueError('正文超过 20 万字符，请按章节拆分导入')
    return text
