"""Readable titles for legacy generic voice projects; explicit titles always win."""
import re
GENERIC = {'文稿配音', '未命名录制', '未命名配音', ''}


def script_title(value):
    value = re.sub(r'\[(?:停顿|pause)\s*:[^\]]*\]', '', value, flags=re.I)
    value = ' '.join(value.split()).strip()
    return value[:32] + ('…' if len(value) > 32 else '') if value else None


def display_title(session, drafts, jobs):
    if session.capture_mode != 'script' or session.title not in GENERIC:
        return session.title
    studio = next((d for d in drafts if d.scope == 'studio'), None)
    scope = studio.state.get('mode') if studio else None
    ordered = sorted(drafts, key=lambda d: (d.scope != scope, d.scope != 'single'))
    for draft in ordered:
        if draft.scope in ('single', 'dialogue'):
            title = script_title(str(draft.state.get('text') or ''))
            if title:
                return title
    for job in jobs:
        title = script_title(str(job.options.get('text') or ''))
        if title:
            return title
    return session.title
