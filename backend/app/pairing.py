"""Optional pairing code for the LAN test backend (mobile/start-backend.sh).

When CLEANCUT_PAIRING_CODE is set, every HTTP and WebSocket request must be sent under
the path prefix /p/<code>/... ; anything else gets 401 (HTTP) or is closed (WebSocket).
A path prefix, not a header, so that <audio src>, download links and WebSockets built from
the phone's API base address carry the code without any per-request code in the web app.
Unset (the default, and the desktop app on 127.0.0.1) means no check.
"""
import hmac
import json
import os
import re

CODE_PATTERN = re.compile(r'[A-Za-z0-9]{6,64}')


def configured_code() -> str | None:
    code = os.environ.get('CLEANCUT_PAIRING_CODE', '').strip()
    if not code:
        return None
    if not CODE_PATTERN.fullmatch(code):
        raise RuntimeError('CLEANCUT_PAIRING_CODE 只能包含 6 到 64 位字母或数字')
    return code


class PairingCodeMiddleware:
    def __init__(self, app, code: str | None = None):
        self.app = app
        self.code = code if code is not None else configured_code()

    async def __call__(self, scope, receive, send):
        if not self.code or scope['type'] not in ('http', 'websocket'):
            return await self.app(scope, receive, send)
        path = scope.get('path', '')
        parts = path.split('/', 3)  # ['', 'p', code, rest]
        if len(parts) >= 3 and parts[1] == 'p' and hmac.compare_digest(parts[2].encode(), self.code.encode()):
            rest = '/' + (parts[3] if len(parts) > 3 else '')
            prefix = f'/p/{parts[2]}'
            scope = dict(scope, path=rest)
            raw = scope.get('raw_path')
            if raw is not None and raw.startswith(prefix.encode()):
                scope['raw_path'] = raw[len(prefix):] or b'/'
            return await self.app(scope, receive, send)
        if scope['type'] == 'websocket':
            await receive()  # websocket.connect
            await send({'type': 'websocket.close', 'code': 1008})
            return
        body = json.dumps({'detail': '需要配对码，请在手机连接设置里填写电脑终端显示的配对码'}, ensure_ascii=False).encode()
        await send({'type': 'http.response.start', 'status': 401,
                    'headers': [(b'content-type', b'application/json; charset=utf-8'),
                                (b'content-length', str(len(body)).encode())]})
        await send({'type': 'http.response.body', 'body': body})
