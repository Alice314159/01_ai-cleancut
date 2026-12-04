# CleanCut macOS 独立测试版

将 `desktop/dist/CleanCut-macOS.zip` 解压，把 `CleanCut.app` 拖到“应用程序”后打开。该包包含原生窗口、前端、本机 FastAPI 后端、Python 运行时、FFmpeg 和 FFprobe，不需要另外启动终端或安装 Python、Node、FFmpeg。首次加载语音模型仍需另行配置；不捆绑大模型。

本机服务仅监听 127.0.0.1，端口由系统分配；退出最后一个窗口时关闭应用启动的服务。项目与日志保存在 `~/Library/Application Support/CleanCut`，安装更新不会覆盖该目录。旧开发版 `backend/data` 不会自动迁移。

这是本机构建的 macOS 测试应用，使用临时签名，尚未进行 Apple Developer ID 签名、公证与其他 Mac 验证。实际架构以 `file CleanCut.app/Contents/MacOS/CleanCut` 的结果为准。不提供 Windows 安装包。

## 视频同步剪辑

导入视频后，确认删除决策并生成音频成片，再点击“同步裁剪并导出 MP4”。画面按成片时间轴保留原始片段，重新编码为 H.264，音轨使用当前成片编码为 AAC。切点受视频帧精度限制，不是关键帧快速拷贝。原文件不改写。

当前支持删除区间的视频同步剪辑。包含替换配音的成片暂时不能导出同步视频，避免画面时长与替换音频不一致；多机位、字幕轨、额外音轨和 HDR 保真不在本版范围。大文件编码可能耗时，当前导出期间没有进度和取消控件。

## 构建与验证

在已经安装后端依赖、Node、FFmpeg 和 Xcode 命令行工具的 Mac 上运行：

```sh
backend/.venv/bin/python desktop/build.py
```

构建脚本从当前 Python.framework 和安装依赖复制运行时，递归搬迁非系统动态库并重新临时签名。第三方库遵循各自许可；FFmpeg 构建配置和许可摘要随包保留。

当前环境限制启动本地监听服务，因此不能宣称整套应用启动、麦克风权限和系统保存对话框已经完成真机验证。已验证视频编码与同步时长、后端渲染回归、前端构建；打包后还需检查运行时导入、FFmpeg 执行和签名。
