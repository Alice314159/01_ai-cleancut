"""Print local environment configuration; does not download models."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from app.services.voice_generation import models
for model in models():
    print(model['name']+': '+('路径已配置，生成时验证依赖及权重' if model['configured'] else '未配置'))
    for issue in model['configurationIssues']:print('  - '+issue)
    print('  环境变量前缀：'+model['environmentPrefix'])
