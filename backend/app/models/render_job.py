import time
import uuid

from sqlalchemy import BigInteger, Boolean, Float, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class RenderJob(Base):
    """后台生成成片：进度按阶段（解码 → 剪接 → 响度 → 发布）汇报，完成后指向新成片版本。"""

    __tablename__ = "render_jobs"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: f"rj_{uuid.uuid4().hex[:10]}")
    session_id: Mapped[str] = mapped_column(ForeignKey("recording_sessions.id"), index=True)
    created_at_ns: Mapped[int] = mapped_column(BigInteger, default=time.time_ns)
    status: Mapped[str] = mapped_column(String, default="QUEUED")  # QUEUED|RUNNING|COMPLETED|FAILED
    stage: Mapped[str] = mapped_column(String, default="queued")    # queued|decode|cut|loudness|publish|done
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    smooth_cuts: Mapped[bool] = mapped_column(Boolean, default=False)
    loudness_target: Mapped[str | None] = mapped_column(String, nullable=True)
    # 失败时对应同步接口会返回的 HTTP 状态：409 选择/音频源已变化，422 输入无效，500 写文件失败
    error_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    error_message: Mapped[str | None] = mapped_column(String, nullable=True)
    output_version_id: Mapped[str | None] = mapped_column(String, nullable=True)
    resume_count: Mapped[int] = mapped_column(Integer, default=0)
