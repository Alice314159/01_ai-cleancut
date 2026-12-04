import io
import zipfile
import pytest
from app.services.document_text import extract


def archive(files):
    result=io.BytesIO()
    with zipfile.ZipFile(result,'w') as output:
        for name,content in files.items():output.writestr(name,content)
    return result.getvalue()

@pytest.mark.parametrize('encoding',['utf-8-sig','utf-16','gb18030'])
def test_chinese_text_encodings(encoding):
    assert extract('稿件.txt','你好\n第二段'.encode(encoding))=='你好\n第二段'

def test_docx_includes_table_and_paragraph_order():
    data=archive({'word/document.xml':'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>表内文字</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'})
    assert extract('a.docx',data)=='第一段\n表内文字'

def test_epub_follows_spine_not_archive_order():
    data=archive({'META-INF/container.xml':'<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>','OEBPS/book.opf':'<package xmlns="urn:test"><manifest><item id="two" href="b.xhtml"/><item id="one" href="a.xhtml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>','OEBPS/b.xhtml':'<p>第二章</p>','OEBPS/a.xhtml':'<p>第一章</p><script>ignore me</script>'})
    text=extract('a.epub',data)
    assert text.index('第一章')<text.index('第二章')
    assert 'ignore me' not in text

@pytest.mark.parametrize('name,data',[('a.docx',b'broken'),('a.epub',b'broken'),('a.exe',b'anything'),('a.txt',b''),('a.txt',b'\x00binary')])
def test_invalid_documents_fail(name,data):
    with pytest.raises(ValueError):extract(name,data)

@pytest.mark.skipif(not __import__('pathlib').Path('/usr/bin/textutil').exists(),reason='macOS textutil')
def test_rtf_converter():
    assert 'Hello world' in extract('test.rtf',b'{\\rtf1\\ansi Hello world}')

def test_document_endpoint(isolated_backend):
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as client:
        result=client.post('/api/documents/text',files={'file':('text.txt','中文文稿'.encode(),'text/plain')})
        assert result.status_code==200
        assert result.json()['text']=='中文文稿'
        assert client.post('/api/documents/text',files={'file':('x.epub',b'broken')}).status_code==422
