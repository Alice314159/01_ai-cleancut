"""Real React draft-save regression. Run: .venv/bin/python tests/browser_draft_smoke.py

Requires Playwright + Chromium. Uses private API/Vite processes and temporary data.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.sync_api import expect, sync_playwright

from browser_smoke import ROOT, free_port, wait_http


def main():
    api_port, ui_port = free_port(), free_port()
    api_base = f'http://127.0.0.1:{api_port}'
    ui_base = f'http://127.0.0.1:{ui_port}'
    with tempfile.TemporaryDirectory(prefix='cleancut-draft-browser-') as temporary:
        env = {**os.environ, 'CLEANCUT_DATA_DIR': temporary, 'CLEANCUT_ASR_OFFLINE': '1'}
        script = (
            'from app import config; '
            f'config.CORS_ORIGINS = [{ui_base!r}]; '
            'from app.services import transcription; transcription.dependency_available = lambda: False; '
            'from app.main import app; import uvicorn; '
            f'uvicorn.run(app, host="127.0.0.1", port={api_port}, log_level="warning")'
        )
        with (Path(temporary) / 'servers.log').open('w+') as log:
            processes = []
            try:
                processes.append(subprocess.Popen([sys.executable, '-c', script], cwd=ROOT / 'backend',
                                                  env=env, stdout=log, stderr=log))
                processes.append(subprocess.Popen(['npm', 'run', 'dev', '--', '--host', '127.0.0.1',
                                                   '--port', str(ui_port), '--strictPort'], cwd=ROOT / 'frontend',
                                                  env={**env, 'VITE_API_BASE': api_base}, stdout=log, stderr=log))
                wait_http(api_base + '/api/health', processes[0])
                wait_http(ui_base, processes[1])
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(headless=True)
                    page = browser.new_page()
                    errors = []
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    page.goto(ui_base)
                    page.locator('.rail .navitem').filter(has_text='配音').click()
                    page.get_by_role('button', name='新建文稿配音', exact=True).click()
                    page.get_by_role('button', name='编辑文稿').click()
                    editor = page.get_by_role('textbox', name='需要说出的文字', exact=True)
                    editor.fill('original')
                    saved = page.get_by_role('status').filter(has_text='✓ 草稿已保存到本机项目')
                    expect(saved).to_be_visible()

                    pending = []
                    pattern = '**/drafts/single'
                    def hold_writes(route):
                        if route.request.method == 'PUT':
                            pending.append(route)
                        else:
                            route.continue_()
                    page.route(pattern, hold_writes)
                    is_save = lambda request: request.method == 'PUT' and request.url.endswith('/drafts/single')
                    with page.expect_request(is_save):
                        editor.fill('A')
                    editor.fill('B')
                    with page.expect_request(is_save):
                        pending[0].continue_()
                    expect(saved).not_to_be_visible()
                    assert page.evaluate('''() => {
                        const event = new Event('beforeunload', {cancelable:true});
                        window.dispatchEvent(event); return event.defaultPrevented;
                    }'''), 'An older acknowledgement removed the unsaved-content warning'
                    url = pending[1].request.url
                    pending[1].continue_()
                    expect(saved).to_be_visible()
                    assert page.request.get(url).json()['state']['text'] == 'B'
                    assert not page.evaluate('''() => {
                        const event = new Event('beforeunload', {cancelable:true});
                        window.dispatchEvent(event); return event.defaultPrevented;
                    }''')
                    page.unroute(pattern, hold_writes)

                    # A different editor advances the revision; the UI must preserve that content.
                    current = page.request.get(url).json()
                    state = {**current['state'], 'text': 'other window'}
                    response = page.request.put(url, form={'revision': str(current['revision']),
                                                         'state': json.dumps(state), 'keys': '[]'})
                    assert response.ok
                    editor.fill('conflicting edit')
                    expect(page.get_by_role('status').filter(has_text='保存失败')).to_be_visible()
                    page.get_by_role('button', name='保存草稿', exact=True).click()
                    assert page.request.get(url).json()['state']['text'] == 'other window'
                    assert not errors, errors
                    browser.close()
                print('PASS: latest draft acknowledgement, unload guard, revision conflict, no browser errors')
            finally:
                for process in processes:
                    process.terminate()
                for process in processes:
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()


if __name__ == '__main__':
    main()
