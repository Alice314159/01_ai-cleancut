"""Deterministic narration planning; control marks never reach a speech model."""
import re
from decimal import Decimal

MARKER = re.compile(r'\[(?:停顿|pause)\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s)?\]', re.IGNORECASE)
MAX_SEGMENT = 240


def split_speech(text):
    text = text.strip()
    while len(text) > MAX_SEGMENT:
        prefix = text[:MAX_SEGMENT]
        boundaries = [m.end() for m in re.finditer(r'[。！？!?；;]|\.(?=\s|$)|\s+', prefix)]
        boundary = next((value for value in reversed(boundaries) if value >= MAX_SEGMENT // 3), MAX_SEGMENT)
        yield text[:boundary].strip()
        text = text[boundary:].strip()
    if text:
        yield text


def plan(text, paragraph_pause_ms=600):
    if not 0 <= paragraph_pause_ms <= 5000:
        raise ValueError('段落静音需为 0～5000 毫秒')
    parts = []
    def literal(value):
        if re.search(r'\[(?:停顿|pause)', value, re.IGNORECASE):
            raise ValueError('停顿格式无效，请使用 [停顿:600ms] 或 [pause:0.6s]')
        lines = [line.strip() for line in value.splitlines() if line.strip()]
        for index, line in enumerate(lines):
            if index and paragraph_pause_ms:
                parts.append({'pause_ms': paragraph_pause_ms})
            parts.extend({'text': piece} for piece in split_speech(line))
    cursor = 0
    for marker in MARKER.finditer(text):
        literal(text[cursor:marker.start()])
        value = Decimal(marker.group(1)) * (1000 if marker.group(2) and marker.group(2).lower() == 's' else 1)
        if value != int(value) or not 0 <= value <= 5000:
            raise ValueError('单次静音需为整数毫秒，范围 0～5000 毫秒')
        if value:
            parts.append({'pause_ms': int(value)})
        cursor = marker.end()
    literal(text[cursor:])
    if not any(part.get('text') for part in parts):
        raise ValueError('请输入需要朗读的正文，不能只有停顿标记')
    spoken_segments = sum(bool(part.get('text')) for part in parts)
    pause_ms = sum(part.get('pause_ms', 0) for part in parts)
    if spoken_segments > 120:
        raise ValueError(f'朗读分段超限：当前 {spoken_segments} 段，上限 120 段。每个非空换行都会单独分段，请合并短行或分批生成；无需直接删减正文。')
    if pause_ms > 120000:
        raise ValueError(f'添加静音超限：当前 {pause_ms / 1000:g} 秒，上限 120 秒。请降低段落停顿或减少文稿中的 [停顿:...] 标记。')
    if len(parts) > 1000:
        raise ValueError(f'控制片段过多：当前 {len(parts)} 个，请减少反复插入的停顿标记。')
    return parts


def spoken_text(text):
    return MARKER.sub('', text).strip()


def sentence_plan(text, paragraph_pause_ms=600):
    """Stable editable sentences; retain existing explicit/paragraph silence exactly."""
    parts = []
    for part in plan(text, paragraph_pause_ms):
        if 'text' not in part:
            parts.append(part)
            continue
        # Decimal points are retained. Closing quotes stay with their sentence.
        cursor = 0
        for boundary in re.finditer(r"[。！？!?]+[”’\"']*|\.(?=\s+[A-Z])", part['text']):
            sentence = part['text'][cursor:boundary.end()].strip()
            if sentence:
                parts.append({'text': sentence})
            cursor = boundary.end()
        if part['text'][cursor:].strip():
            parts.append({'text': part['text'][cursor:].strip()})
    if sum('text' in part for part in parts) > 120:
        raise ValueError('逐句配音最多 120 个语句片段，请按章节分批生成。')
    return parts
