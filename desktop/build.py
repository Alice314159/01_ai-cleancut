"""Build a relocatable macOS app using installed Python; no packaging dependency."""
import importlib.metadata as metadata
import os
import plistlib
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(__file__).resolve().parent.parent
out = root / 'desktop/dist'
app = out / 'CleanCut.app'
resources = app / 'Contents/Resources'
if app.exists(): shutil.rmtree(app)
resources.mkdir(parents=True)
subprocess.run(['npm','run','build'],cwd=root/'frontend',check=True)
base = Path(sys.base_prefix)
shutil.copytree(base, resources/'Python', ignore=shutil.ignore_patterns('__pycache__','test','tests','idlelib','tkinter','ensurepip','site-packages','Resources','share','include','Frameworks'), symlinks=False)
# Framework bin/python is a launcher; bundle the actual interpreter instead.
shutil.copy2(base/'Resources/Python.app/Contents/MacOS/Python', resources/'Python/bin/python3.13')
shutil.copytree(root/'backend/app',resources/'backend/app',ignore=shutil.ignore_patterns('__pycache__'))
shutil.copytree(root/'frontend/dist',resources/'web')
shutil.copy(root/'desktop/entry.py',resources/'entry.py')
# Copy only the installed runtime dependency closure, excluding optional ML engines.
from packaging.requirements import Requirement
pending=['fastapi','uvicorn','sqlalchemy','pydantic','python-multipart','aiofiles','websockets','numpy']
seen=set()
packages=resources/'packages'
packages.mkdir()
while pending:
    name=pending.pop()
    distribution=metadata.distribution(name)
    canonical=distribution.metadata['Name'].lower().replace('_','-')
    if canonical in seen: continue
    seen.add(canonical)
    for requirement in distribution.requires or []:
        req=Requirement(requirement)
        if req.marker is None or req.marker.evaluate({'extra':''}): pending.append(req.name)
    for relative in distribution.files or []:
        if '..' in relative.parts or '__pycache__' in relative.parts: continue
        source=Path(distribution.locate_file(relative))
        if source.is_file():
            destination=packages/relative
            destination.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(source,destination)
bin_dir=resources/'bin'; bin_dir.mkdir()
for tool in ['ffmpeg','ffprobe']:
    shutil.copy2(shutil.which(tool),bin_dir/tool)
# Relocate every non-system Mach-O dependency into a private directory.
libs=resources/'libs';libs.mkdir()
queue=[]
for directory in [resources/'Python',packages,bin_dir]:
    for path in directory.rglob('*'):
        if path.is_file() and (path.suffix in ['.so','.dylib'] or os.access(path,os.X_OK)):
            result=subprocess.run(['otool','-L',str(path)],capture_output=True,text=True)
            if result.returncode==0: queue.append(path)
visited=set()
while queue:
    binary=queue.pop()
    if binary in visited: continue
    visited.add(binary)
    dependencies=subprocess.check_output(['otool','-L',str(binary)],text=True).splitlines()[1:]
    binary.chmod(binary.stat().st_mode|0o200)
    for line in dependencies:
        dependency=line.strip().split(' (')[0]
        if not dependency.startswith('/') or dependency.startswith(('/usr/lib/','/System/')): continue
        # The copied framework's absolute Python install name resolves to our local library.
        target=libs/Path(dependency).name
        if not target.exists():
            shutil.copy2(dependency,target); target.chmod(target.stat().st_mode|0o200); queue.append(target)
        local='@loader_path/'+os.path.relpath(target,binary.parent)
        subprocess.run(['install_name_tool','-change',dependency,local,str(binary)],check=True,capture_output=True)
    subprocess.run(['codesign','--force','--sign','-',str(binary)],check=True,capture_output=True)
macos=app/'Contents/MacOS';macos.mkdir()
subprocess.run(['swiftc','-module-cache-path',str(root/'desktop/.build/swift-cache'),str(root/'desktop/Launcher.swift'),'-o',str(macos/'CleanCut'),'-framework','Cocoa','-framework','WebKit'],check=True)
info={'CFBundleExecutable':'CleanCut','CFBundleIdentifier':'com.cleancut.desktop','CFBundleName':'CleanCut','CFBundlePackageType':'APPL','CFBundleShortVersionString':'2.1.0','CFBundleVersion':'21003','LSMinimumSystemVersion':'12.0','NSMicrophoneUsageDescription':'CleanCut 使用麦克风录制本机音频。','NSAppTransportSecurity':{'NSAllowsLocalNetworking':True},'NSHighResolutionCapable':True}
(app/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
shutil.copy2(root/'desktop/README.md',resources/'README.md')
(resources/'FFmpeg-license.txt').write_bytes(subprocess.check_output([str(bin_dir/'ffmpeg'),'-L'],stderr=subprocess.STDOUT))
subprocess.run(['codesign','--force','--deep','--sign','-',str(app)],check=True)
subprocess.run(['ditto','-c','-k','--sequesterRsrc','--keepParent',str(app),str(out/'CleanCut-macOS.zip')],check=True)
print(app)
