"""Explicit speaker labels, never guesses identities from quoted prose."""
import re
from app.services import speech_script

LABEL = re.compile(r'^(?:【([^】\n]{1,20})】\s*[:：]?|([\w\u3400-\u9fff .·-]{1,20})\s*[:：])\s*(.*)$')


def plan(text, paragraph_pause_ms=500):
    if not 0 <= paragraph_pause_ms <= 5000:
        raise ValueError('角色间静音需为 0～5000 毫秒')
    roles, parts, warnings = [], [], []
    current = '旁白'
    unlabeled = False
    sequence = 0
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        match = LABEL.match(line)
        if match and (match.group(1) or match.group(2)).strip().lower() not in ('http', 'https') and not (match.group(1) or match.group(2)).strip().isdigit():
            current = (match.group(1) or match.group(2)).strip()
            line = match.group(3)
            if not line:
                continue
        else:
            unlabeled = True
        if speech_script.MARKER.sub('', line).strip() == '':
            parts.extend(speech_script.plan('占位' + line, 0)[1:])
            continue
        utterance = speech_script.plan(line, 0)
        if current not in roles:
            roles.append(current)
        if parts and paragraph_pause_ms and 'pause_ms' not in parts[-1] and 'pause_ms' not in utterance[0]:
            parts.append({'pause_ms': paragraph_pause_ms, 'paragraph': True})
        for part in utterance:
            if 'text' in part:
                parts.append(dict(part, role=current, index=sequence))
                sequence += 1
            else:
                parts.append(part)
    if not sequence:
        raise ValueError('请填写角色标签和台词')
    if len(roles) > 8:
        raise ValueError('最多支持 8 个角色')
    if sum(p.get('pause_ms', 0) for p in parts) - sum(p.get('pause_ms', 0) for p in parts if p.get('paragraph')) > speech_script.MAX_MARKED_PAUSE_MS:
        raise ValueError('添加静音超限：文稿中的 [停顿:...] 合计最多两分钟')
    parts = [{key: value for key, value in part.items() if key != 'paragraph'} for part in parts]
    if unlabeled:
        warnings.append('未标注角色的行按上一角色处理；开头未标注的内容归为旁白，请核对分段。')
    return dict(roles=roles, parts=parts, warnings=warnings)
