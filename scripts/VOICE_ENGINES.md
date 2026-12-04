# 本机声音引擎配置

声音库保存你的参考录音和参数；声音引擎是生成语音的程序和模型权重，二者分别准备。当前的“已配置”只检查路径，首次生成时才验证实际包和权重兼容性。

## Qwen3-TTS Base

在项目根目录执行 `./scripts/setup-qwen.sh`，脚本需要联网安装独立的 Python 3.12 环境依赖并下载官方 0.6B Base 模型（会占用磁盘和下载流量）。不与后端虚拟环境混装；失败时保留安装日志，重复运行可复用下载缓存。

完成后停止旧后端，再双击 `网页测试.command`。选择 Qwen3-TTS Base，并用短句进行首次生成验证。脚本默认 CPU；尚未验证此项目在 Apple MPS 上的生成兼容性和速度。Qwen 当前适配器只克隆音色，不支持独立语气、语速控制。

脚本写入项目 `.env.local`：

```sh
CLEANCUT_TTS_QWEN_PYTHON='/完整路径/.voice-engines/qwen/venv/bin/python'
CLEANCUT_TTS_QWEN_MODEL_DIR='/完整路径/.voice-engines/qwen/model'
CLEANCUT_TTS_DEVICE=cpu
```

已有环境时直接填写真实路径，不必重新安装。启动器会读取 `.env.local`；若手动启动 uvicorn，需要先加载这些变量。路径存在不代表生成成功，仍需试听验证。

## IndexTTS / CosyVoice

先依照各自官方项目准备独立环境、源码和权重，再在 `.env.local` 设置：

| 模型 | Python | 权重目录 | 源码目录 |
|---|---|---|---|
| IndexTTS | CLEANCUT_TTS_INDEX_PYTHON | CLEANCUT_TTS_INDEX_MODEL_DIR | CLEANCUT_TTS_INDEX_REPO_DIR |
| CosyVoice | CLEANCUT_TTS_COSY_PYTHON | CLEANCUT_TTS_COSY_MODEL_DIR | CLEANCUT_TTS_COSY_REPO_DIR |

本项目 Index 适配器导入 `indextts.infer_v2_5.IndexTTS2`，需要与该接口匹配的源码版本，不能把任意 IndexTTS2 版本仅改名成 2.5。CosyVoice 需要 `cosyvoice.cli.cosyvoice.AutoModel` 及相匹配的权重。尚未在当前 Mac 上完成这些引擎的安装和真实生成验证。

官方资料：
- https://github.com/QwenLM/Qwen3-TTS
- https://github.com/index-tts/index-tts
- https://github.com/FunAudioLLM/CosyVoice

诊断：`backend/.venv/bin/python scripts/check-voice-engines.py`（需先加载自己的环境变量）。

## 自动参考片段

新建声音上传素材后，本机自动扫描前 3 分钟，按声音活跃度提取不超过 12 秒的片段，并尝试用已缓存的 Whisper 模型转写对应文字，不在此步骤自动下载模型。扫描不是说话人识别：多人、音乐、噪声可能被选中，因此仍要试听。当前端自动准备时可上传最大 300 MB 素材；声音库保存的是提取后的短 WAV。
