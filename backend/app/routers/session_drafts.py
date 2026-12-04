import json
import hashlib
import uuid
import logging
from pathlib import Path
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import text
from sqlalchemy.orm import Session
from app.db import get_db
from app.models import SessionDraft,RecordingSession
from app.services import storage

router=APIRouter(prefix='/api/sessions/{session_id}/drafts',tags=['drafts'])
logger = logging.getLogger(__name__)

def get_draft(db,session_id,scope):
    if not db.get(RecordingSession,session_id):raise HTTPException(404,'项目不存在')
    if len(scope)>80:raise HTTPException(422,'草稿标识无效')
    return db.get(SessionDraft,session_id+':'+scope)

@router.get('/{scope}')
def read_draft(session_id:str,scope:str,db:Session=Depends(get_db)):
    item=get_draft(db,session_id,scope)
    return {'state':item.state if item else None,'revision':item.revision if item else 0,'files':{key:{'name':value['name'],'type':value['type']} for key,value in item.files.items()} if item else {}}

@router.put('/{scope}')
def save_draft(session_id:str,scope:str,state:str=Form(...),revision:int=Form(...),keys:str=Form('[]'),files:list[UploadFile]=File(default=[]),db:Session=Depends(get_db)):
    previous=get_draft(db,session_id,scope)
    old_refs=dict(previous.files) if previous else {}
    try:
        payload=json.loads(state);file_keys=json.loads(keys)
        if not isinstance(payload,dict) or len(state)>100000 or not isinstance(file_keys,list) or len(file_keys)!=len(files) or len(files)>8 or any(not isinstance(key,str) or len(key)>100 for key in file_keys) or len(set(file_keys))!=len(file_keys):raise ValueError()
    except (ValueError,TypeError):raise HTTPException(422,'草稿内容无效')
    paths=[];refs={}
    try:
        directory=Path(storage.session_dir(session_id))
        for key,upload in zip(file_keys,files):
            path=directory/('draft-ref-'+uuid.uuid4().hex)
            paths.append(path);size=0;digest=hashlib.sha256()
            with path.open('wb') as output:
                while chunk:=upload.file.read(1024*1024):
                    size+=len(chunk)
                    if size>20*1024*1024:raise HTTPException(413,'参考录音超过 20 MB，草稿未保存')
                    output.write(chunk);digest.update(chunk)
            if old_refs.get(key,{}).get('sha256')==digest.hexdigest() and (directory/old_refs[key]['filename']).is_file():
                path.unlink();paths.remove(path);refs[key]=old_refs[key]
            else:
                refs[key]={'filename':path.name,'name':upload.filename or 'reference.wav','type':upload.content_type or 'audio/wav','sha256':digest.hexdigest()}
        db.rollback();db.execute(text('BEGIN IMMEDIATE'))
        item=get_draft(db,session_id,scope)
        if (item.revision if item else 0)!=revision:raise HTTPException(409,'草稿已在其他窗口更新，请重新打开项目后继续，当前内容未覆盖')
        if not item:
            item=SessionDraft(id=session_id+':'+scope,session_id=session_id,scope=scope,state=payload,files=refs,revision=1);db.add(item)
        else:
            item.state=payload;item.files=refs;item.revision+=1
        from time import time_ns
        db.get(RecordingSession,session_id).last_edited_at_ns=time_ns()
        saved_revision = item.revision
        db.commit()
    except Exception:
        db.rollback()
        for path in paths:path.unlink(missing_ok=True)
        raise
    # The revision check guarantees old_refs belongs to the version just replaced.
    # Never delete the new files or roll back a successful save on cleanup failure.
    retained = {value['filename'] for value in refs.values()}
    for filename in {value['filename'] for value in old_refs.values()} - retained:
        try:
            (directory / filename).unlink(missing_ok=True)
        except OSError:
            logger.warning('Could not remove obsolete draft reference', exc_info=True)
    return {'revision':saved_revision}

@router.get('/{scope}/files/{key:path}')
def draft_reference(session_id:str,scope:str,key:str,db:Session=Depends(get_db)):
    item=get_draft(db,session_id,scope)
    if not item or key not in item.files:raise HTTPException(404,'草稿参考声音不存在')
    path=Path(storage.session_dir(session_id))/item.files[key]['filename']
    if not path.is_file():raise HTTPException(404,'草稿参考声音文件缺失')
    return FileResponse(path,media_type='application/octet-stream')
