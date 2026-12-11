"""Deterministic narration planning; control marks never reach a speech model."""
import re
from decimal import Decimal

MARKER = re.compile(r'\[(?:停顿|pause)\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s)?\]', re.IGNORECASE)
MAX_SEGMENT = 240
MAX_MARKED_PAUSE_MS = 120000
QWEN_TARGETS = (35, 65, 95)
QWEN_SOFT_LIMIT = 100
QWEN_HARD_LIMIT = 120
MIN_SEGMENT = 12


def effective_spans(text):
    """Return spoken units: CJK characters and English/numeric words, excluding punctuation."""
    return [(match.start(), match.end()) for match in re.finditer(
        r'[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[A-Za-z]+(?:[’\'][A-Za-z]+)*|\d+(?:[.,]\d+)*|[^\W\s]',
        text,
        re.UNICODE,
    )]


def effective_length(text):
    return len(effective_spans(text))


def _is_sentence_period(text, index):
    before, after = text[:index], text[index + 1:]
    if before[-1:].isdigit() and after[:1].isdigit():
        return False
    if after and not after[0].isspace() and after[0] not in '”’\'\")]}':
        return False
    token = re.search(r'(?:[A-Za-z0-9_-]+\.)+[A-Za-z0-9_-]*$', before)
    if token and re.fullmatch(r'(?:[A-Za-z]\.){1,4}[A-Za-z]?', token.group() + '.'):
        return False
    if re.search(r'https?://|www\.|\b\w+\.\w{2,}/?$', before, re.I):
        return False
    return True


def _sentences(text):
    """Split only at sentence-ending marks; keep closing quotes with the sentence."""
    result = []
    start = 0
    index = 0
    closers = '”’\'\")]}》」』】'
    while index < len(text):
        char = text[index]
        boundary = char in '。！？!?…'
        if char == '.':
            boundary = _is_sentence_period(text, index)
        if not boundary:
            index += 1
            continue
        index += 1
        while index < len(text) and text[index] in '。！？!?…':
            index += 1
        while index < len(text) and text[index] in closers:
            index += 1
        sentence = text[start:index].strip()
        if sentence:
            result.append(sentence)
        start = index
    tail = text[start:].strip()
    if tail:
        result.append(tail)
    return result


def _join_text(left, right):
    if not left:
        return right
    if not right:
        return left
    gap = ' ' if left[-1:].isascii() and left[-1:].isalnum() and right[:1].isascii() and right[:1].isalnum() else ''
    return left.rstrip() + gap + right.lstrip()


def _safe_medium_boundaries(text):
    quote_pairs = {'“': '”', '「': '」', '『': '』', '《': '》', '(': ')', '（': '）', '[': ']', '【': '】', '{': '}'}
    closing = set(quote_pairs.values())
    stack = []
    candidates = []
    for index, char in enumerate(text):
        if char in quote_pairs:
            stack.append(quote_pairs[char])
        elif char in closing and stack and char == stack[-1]:
            stack.pop()
        elif char in '，、;；:：,—–' and not stack:
            candidates.append(index + 1)
    return candidates


def _split_long_sentence(text, target):
    soft = min(QWEN_SOFT_LIMIT, max(target + 18, 55))
    result = []
    remaining = text.strip()
    while effective_length(remaining) > soft or len(remaining) > MAX_SEGMENT:
        spans = effective_spans(remaining)
        floor = max(MIN_SEGMENT, min(target, soft) // 2)
        medium = [point for point in _safe_medium_boundaries(remaining)
                  if point <= MAX_SEGMENT and floor <= effective_length(remaining[:point]) <= QWEN_HARD_LIMIT]
        weak = [match.end() for match in re.finditer(r'\s+', remaining)
                if match.end() <= MAX_SEGMENT and floor <= effective_length(remaining[:match.end()]) <= QWEN_HARD_LIMIT]
        boundaries = medium or weak
        if boundaries:
            before_target = [point for point in boundaries if effective_length(remaining[:point]) <= target]
            point = before_target[-1] if before_target else boundaries[0]
        else:
            # CJK text often has no spaces; cut at a character/token boundary, never inside a word.
            if len(spans) == 1 and spans[0][1] > MAX_SEGMENT:
                point = MAX_SEGMENT
            else:
                valid_spans = [end for _, end in spans if end <= MAX_SEGMENT]
                if not valid_spans:
                    point = MAX_SEGMENT
                else:
                    target_point = next((end for end in valid_spans if effective_length(remaining[:end]) >= target), valid_spans[-1])
                    point = target_point
            if point >= len(remaining):
                point = MAX_SEGMENT if len(remaining) > MAX_SEGMENT else spans[min(QWEN_HARD_LIMIT, len(spans)) - 1][1]
        head = remaining[:point].strip()
        if not head:
            point = spans[min(QWEN_HARD_LIMIT, len(spans)) - 1][1]
            head = remaining[:point].strip()
        result.append(head)
        remaining = remaining[point:].strip()
    if remaining:
        result.append(remaining)
    return result


def _adaptive_line(text, target):
    units = []
    for sentence in _sentences(text):
        units.extend(_split_long_sentence(sentence, target))
    chunks = []
    current = ''
    for unit in units:
        joined = _join_text(current, unit)
        if current and effective_length(joined) > QWEN_SOFT_LIMIT:
            chunks.append(current)
            current = unit
        else:
            current = joined
    if current:
        chunks.append(current)
    # Short sentence tails sound more natural when attached to a neighboring sentence.
    for index in range(len(chunks)):
        if effective_length(chunks[index]) >= MIN_SEGMENT:
            continue
        if index and effective_length(chunks[index - 1] + chunks[index]) <= QWEN_HARD_LIMIT:
            chunks[index - 1] = _join_text(chunks[index - 1], chunks[index])
            chunks[index] = ''
        elif index + 1 < len(chunks) and effective_length(chunks[index] + chunks[index + 1]) <= QWEN_HARD_LIMIT:
            chunks[index + 1] = _join_text(chunks[index], chunks[index + 1])
            chunks[index] = ''
    return [chunk for chunk in chunks if chunk]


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


def plan(text, paragraph_pause_ms=600, target_size=None):
    if not 0 <= paragraph_pause_ms <= 5000:
        raise ValueError('段落静音需为 0～5000 毫秒')
    parts = []
    def literal(value):
        if re.search(r'\[(?:停顿|pause)', value, re.IGNORECASE):
            raise ValueError('停顿格式无效，请使用 [停顿:600ms] 或 [pause:0.6s]')
        lines = [line.strip() for line in value.splitlines() if line.strip()]
        for index, line in enumerate(lines):
            if index and paragraph_pause_ms:
                parts.append({'pause_ms': paragraph_pause_ms, 'paragraph': True})
            pieces = _adaptive_line(line, target_size) if target_size is not None else split_speech(line)
            parts.extend({'text': piece} for piece in pieces)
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
    # No segment-count cap: the request's character limit already bounds the work.
    # Only hand-written [停顿:...] marks are capped; automatic paragraph pauses scale with the text.
    marked_pause_ms = sum(part.get('pause_ms', 0) for part in parts if not part.get('paragraph'))
    if marked_pause_ms > MAX_MARKED_PAUSE_MS:
        raise ValueError(f'添加静音超限：当前 {marked_pause_ms / 1000:g} 秒，上限 {MAX_MARKED_PAUSE_MS // 1000} 秒。请减少文稿中的 [停顿:...] 标记。')
    return [{key: value for key, value in part.items() if key != 'paragraph'} for part in parts]


def spoken_text(text):
    return MARKER.sub('', text).strip()


def validate_parts(source_text, parts, target_size=None):
    """Validate an edited preview plan without allowing dropped or invented text."""
    spoken = []
    segments = 0
    for part in parts:
        if 'text' in part:
            value = part['text']
            if not isinstance(value, str) or not value.strip() or len(value) > MAX_SEGMENT:
                raise ValueError('每个文稿片段须为 1～240 个字符')
            if '\n' in value or '\r' in value or re.search(r'\[(?:停顿|pause)', value, re.IGNORECASE):
                raise ValueError('单个文稿片段不能包含换行或停顿标记')
            if target_size is not None and effective_length(value) > QWEN_HARD_LIMIT:
                raise ValueError(f'单段超过 {QWEN_HARD_LIMIT} 个有效字词，请重新拆分')
            spoken.append(re.sub(r'\s+', '', value))
            segments += 1
        elif 'pause_ms' in part:
            value = part['pause_ms']
            if not isinstance(value, int) or not 0 <= value <= 5000:
                raise ValueError('单次静音需为 0～5000 毫秒')
        else:
            raise ValueError('分段内容格式无效')
    expected = re.sub(r'\s+', '', spoken_text(source_text))
    if ''.join(spoken) != expected:
        raise ValueError('分段预览与原文不一致，请重新载入预览后再生成')
    if not segments:
        raise ValueError('请至少保留一个朗读片段')
    # Like plan(): no segment-count cap, and only hand-written [停顿:...] marks count toward the
    # silence limit. Each pause part sits between text parts or replaces a written mark, so a
    # plan can never hold more pauses than that — this bounds silence without a fixed count.
    markers = list(MARKER.finditer(source_text))
    marked_ms = sum(int(Decimal(m.group(1)) * (1000 if m.group(2) and m.group(2).lower() == 's' else 1)) for m in markers)
    if marked_ms > MAX_MARKED_PAUSE_MS:
        raise ValueError(f'添加静音超限：当前 {marked_ms / 1000:g} 秒，上限 {MAX_MARKED_PAUSE_MS // 1000} 秒。请减少文稿中的 [停顿:...] 标记。')
    if len(parts) - segments > segments + len(markers):
        raise ValueError('静音片段过多，请重新载入分段预览')
    return parts


def sentence_plan(text, paragraph_pause_ms=600, target_size=None):
    """Stable editable sentences; retain existing explicit/paragraph silence exactly."""
    parts = []
    for part in plan(text, paragraph_pause_ms, target_size):
        if 'text' not in part:
            parts.append(part)
            continue
        if target_size is not None:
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
    return parts
