"""Bundled local server: loopback only, ephemeral port, browser UI from app resources."""
import os
import socket
import sys
from pathlib import Path

root = Path(__file__).resolve().parent
os.environ['CLEANCUT_DATA_DIR'] = str(Path.home() / 'Library/Application Support/CleanCut')
os.environ['PATH'] = str(root / 'bin') + os.pathsep + os.environ.get('PATH', '')
sys.path.insert(0, str(root / 'backend'))
import uvicorn
from fastapi.responses import HTMLResponse
from app.main import app

@app.get('/', response_class=HTMLResponse)
def interface():
    html = (root / 'web/index.html').read_text()
    return HTMLResponse(html.replace('<head>', '<head><script>window.__CLEANCUT_API_BASE__=location.origin;</script>', 1))

listener = socket.socket()
listener.bind(('127.0.0.1', 0))
listener.listen(128)
Path(sys.argv[1]).write_text(str(listener.getsockname()[1]))
uvicorn.Server(uvicorn.Config(app, log_level='warning', ws='websockets', loop='asyncio')).run(sockets=[listener])
