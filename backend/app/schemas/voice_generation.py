from typing import Literal
from pydantic import Field, field_validator, model_validator
from app.schemas.common import CamelModel


class VoiceScriptPart(CamelModel):
    text: str | None = Field(default=None, min_length=1, max_length=240)
    pause_ms: int | None = Field(default=None, ge=0, le=5000, strict=True)

    @model_validator(mode='after')
    def exactly_one_value(self):
        if (self.text is None) == (self.pause_ms is None):
            raise ValueError('每个分段必须且只能包含正文或静音')
        if self.text is not None and (not self.text.strip() or any(char in self.text for char in '\n\r')):
            raise ValueError('每个文稿片段须为单行非空正文')
        return self


class VoiceOptions(CamelModel):
    model: Literal['index-tts-2.5', 'cosyvoice-3', 'qwen3-tts-base']
    text: str = Field(min_length=1, max_length=8000)
    long_form: bool = False
    paragraph_pause_ms: int = Field(default=600, ge=0, le=5000, strict=True)
    segment_target: Literal[35, 65, 95] = 65
    segment_plan: list[VoiceScriptPart] | None = None
    voice_profile_id: str | None = Field(default=None, max_length=100)
    reference_text: str = Field(default='', max_length=2000)
    language: Literal['auto', 'zh', 'en'] = 'auto'
    style: str = Field(default='', max_length=200)
    speed: float = Field(default=1, ge=0.5, le=2, allow_inf_nan=False)
    emotion_strength: float = Field(default=0.6, ge=0, le=1, allow_inf_nan=False)

    @field_validator('text')
    @classmethod
    def nonempty(cls, value):
        if not value.strip():
            raise ValueError('请输入需要朗读的文字')
        return value.strip()

    @model_validator(mode='after')
    def valid_script(self):
        from app.services.speech_script import plan
        if not self.long_form and len(self.text) > 500:
            raise ValueError('片段配音最多 500 字符；长文请使用文稿配音入口')
        target = self.segment_target if self.long_form and self.model == 'qwen3-tts-base' else None
        plan(self.text, self.paragraph_pause_ms, target)
        if self.segment_plan is not None:
            from app.services.speech_script import validate_parts
            validate_parts(self.text, [part.model_dump(exclude_none=True) for part in self.segment_plan], target)
        return self


class VoiceJobOut(CamelModel):
    ready_segments: list[dict] = Field(default_factory=list)
    can_resume: bool = False
    stop_requested: bool = False
    reference_check: dict | None = None
    verification: dict | None = None
    id: str
    session_id: str
    model: str
    status: str
    options: dict
    phase: str = 'queued'
    elapsed_seconds: float | None = None
    eta_seconds: float | None = None
    current_segment: int = 0
    current_text: str | None = None
    last_update_seconds: float | None = None
    progress: float = 0
    completed_segments: int = 0
    total_segments: int = 0
    result_duration_ms: int | None = None
    result_version_id: str | None
    error_message: str | None


class ApplyVoiceIn(CamelModel):
    start_ms: int = Field(ge=0)
    end_ms: int = Field(gt=0)
    source_version_id: str
    expected_revisions: dict[str, int]


class ScriptPlanIn(CamelModel):
    text: str = Field(min_length=1, max_length=8000)
    paragraph_pause_ms: int = Field(default=600, ge=0, le=5000, strict=True)
    model: Literal['index-tts-2.5', 'cosyvoice-3', 'qwen3-tts-base'] = 'qwen3-tts-base'
    segment_target: Literal[35, 65, 95] = 65


class RegenerateVoiceLineIn(CamelModel):
    index: int = Field(ge=0, strict=True)
    text: str = Field(min_length=1, max_length=240)

    @field_validator('text')
    @classmethod
    def literal_sentence(cls, value):
        import re
        if not value.strip() or any(char in value for char in '\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029') or re.search(r'\[(?:停顿|pause)', value, re.I):
            raise ValueError('请输入单句文字；调整段落或停顿结构请重新生成整篇')
        return value.strip()


class RetryVoiceSegmentIn(CamelModel):
    index: int = Field(ge=0, strict=True)
    text: str = Field(min_length=1, max_length=240)

    @field_validator('text')
    @classmethod
    def valid_segment(cls, value):
        import re
        from app.services.speech_script import effective_length, QWEN_HARD_LIMIT
        value = value.strip()
        if not value or any(char in value for char in '\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029') or re.search(r'\[(?:停顿|pause)', value, re.I):
            raise ValueError('请输入单个语句片段；停顿和换行结构请回到准备页修改')
        if effective_length(value) > QWEN_HARD_LIMIT:
            raise ValueError(f'单段超过 {QWEN_HARD_LIMIT} 个有效字词，请缩短后重试')
        return value
