import pytest
from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.pairing import PairingCodeMiddleware, configured_code


def make_app(code):
    app = FastAPI()

    @app.get('/api/health')
    def health():
        return {'status': 'ok'}

    @app.websocket('/ws/echo')
    async def echo(ws: WebSocket):
        await ws.accept()
        await ws.send_text('hi')
        await ws.close()

    app.add_middleware(PairingCodeMiddleware, code=code)
    return TestClient(app)


def test_requests_need_the_code_prefix():
    client = make_app('abc12345')
    assert client.get('/api/health').status_code == 401
    assert client.get('/p/wrong999/api/health').status_code == 401
    response = client.get('/p/abc12345/api/health')
    assert response.status_code == 200 and response.json() == {'status': 'ok'}


def test_websocket_needs_the_code_prefix():
    client = make_app('abc12345')
    with client.websocket_connect('/p/abc12345/ws/echo') as ws:
        assert ws.receive_text() == 'hi'
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect('/ws/echo') as ws:
            ws.receive_text()


def test_no_code_means_no_check():
    client = make_app('')
    assert client.get('/api/health').status_code == 200


def test_code_must_be_letters_and_digits(monkeypatch):
    monkeypatch.setenv('CLEANCUT_PAIRING_CODE', 'short')
    with pytest.raises(RuntimeError):
        configured_code()
    monkeypatch.setenv('CLEANCUT_PAIRING_CODE', 'Ab3xY9kQ2m')
    assert configured_code() == 'Ab3xY9kQ2m'
    monkeypatch.delenv('CLEANCUT_PAIRING_CODE')
    assert configured_code() is None
