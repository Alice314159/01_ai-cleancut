from typing import Literal
from pydantic import Field, model_validator
from app.schemas.common import CamelModel
from app.schemas.voice_generation import VoiceOptions
from app.services import dialogue_script


class RoleVoice(CamelModel):
    model: Literal['index-tts-2.5', 'cosyvoice-3', 'qwen3-tts-base']
    voice_profile_id: str | None = Field(default=None, max_length=100)
    reference_text: str = Field(default='', max_length=2000)
    language: Literal['auto', 'zh', 'en'] = 'auto'
    style: str = Field(default='', max_length=200)
    speed: float = Field(default=1, ge=.5, le=2, allow_inf_nan=False)
    emotion_strength: float = Field(default=.6, ge=0, le=1, allow_inf_nan=False)

    def voice_options(self, text='角色台词'):
        return VoiceOptions(text=text, **self.model_dump())


class DialoguePlanIn(CamelModel):
    text: str = Field(min_length=1, max_length=8000)
    paragraph_pause_ms: int = Field(default=500, ge=0, le=5000, strict=True)


class DialogueOptions(DialoguePlanIn):
    roles: dict[str, RoleVoice]
    confirmed: bool = False

    @model_validator(mode='after')
    def role_mapping(self):
        planned = dialogue_script.plan(self.text, self.paragraph_pause_ms)
        if set(self.roles) != set(planned['roles']):
            raise ValueError('角色配置需与分段预览中的角色完全对应')
        if not self.confirmed:
            raise ValueError('请先核对角色和台词分配，再确认生成')
        return self


class RegenerateLineIn(CamelModel):
    index: int = Field(ge=0, strict=True)
    text: str = Field(min_length=1, max_length=240)
    style: str | None = Field(default=None, max_length=200)
    speed: float | None = Field(default=None, ge=.5, le=2, allow_inf_nan=False)

    @model_validator(mode='after')
    def plain_line(self):
        if not self.text.strip() or '\n' in self.text or '[停顿' in self.text or '[pause' in self.text.lower():
            raise ValueError('单句重新生成请填写纯台词；修改角色或停顿请重新编辑整篇文稿')
        self.text = self.text.strip()
        return self
