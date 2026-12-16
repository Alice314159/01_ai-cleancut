from pydantic import field_serializer
from typing import Literal

from app.schemas.common import CamelModel, WarningOut


class AnalysisLocalityOut(CamelModel):
    analysis_locality: str

    @field_serializer('analysis_locality')
    def always_local(self, value):
        # 从未真正实现过云端分析路径；旧库里可能还留着建表时的 "cloud" 默认值，
        # 这里和 local_persistence_status 一样在输出边界强制纠正，不做迁移脚本。
        return 'local'


class CaptureProcessingStateOut(CamelModel):
    applied: bool
    unknown: bool
    echo_cancellation_requested: bool
    echo_cancellation_actual: str  # 'true'|'false'|'unknown'
    noise_suppression_requested: bool
    noise_suppression_actual: str
    auto_gain_control_requested: bool
    auto_gain_control_actual: str


class ClockDriftReportOut(CamelModel):
    decoded_sample_count: int
    expected_sample_count: int
    clock_drift_ppm: float
    encoder_delay_samples: int
    padding_samples: int
    drift_remap_applied: bool


class PersistenceStatusOut(CamelModel):
    local_persistence_status: str

    @field_serializer('local_persistence_status')
    def browser_persistence(self, value):
        # Legacy PERSISTED described server storage, never a durable browser copy.
        return 'NOT_SUPPORTED'


class RecordingSessionOut(PersistenceStatusOut, AnalysisLocalityOut):
    id: str
    title: str
    project_id: str
    capture_mode: str
    capture_status: str
    local_persistence_status: str
    upload_status: str
    server_merge_status: str
    live_analysis_status: str
    processing_status: str
    device_label: str
    actual_sample_rate: int
    channel_count: int
    original_media: dict | None = None
    mime_type: str
    lookback_window_ms: int
    committed_duration_ms: int
    total_duration_ms: int
    capture_processing: CaptureProcessingStateOut
    clock_drift: ClockDriftReportOut | None = None
    warnings: list[WarningOut] = []


class RecordingSessionListItemOut(PersistenceStatusOut):
    """SessionsPage 用的精简视图，不带 warnings/captureProcessing 这些大字段。"""

    id: str
    title: str
    project_id: str
    capture_mode: str
    capture_status: str
    upload_status: str
    server_merge_status: str
    live_analysis_status: str
    processing_status: str
    total_duration_ms: int
    original_media: dict | None = None
    transcription: dict | None = None
    created_at: str | None = None
    last_edited_at: str | None = None
    empty_draft: bool = False
    has_voice_draft: bool = False
    has_render: bool = False
    render_stale: bool = False
    # 尚未确认的剪辑建议条数，列表据此显示“待确认 N 条建议”
    pending_decision_count: int = 0


class CreateSessionIn(CamelModel):
    project_id: str = "proj_default"
    capture_mode: Literal["batch", "live", "script"] = "live"
    analysis_locality: str = "local"
    device_label: str = ""
    title: str = "未命名录制"


class UpdateSessionIn(CamelModel):
    """重命名会话标题或者改到另一个项目；两个字段都可选，缺省不改。"""

    title: str | None = None
    project_id: str | None = None
