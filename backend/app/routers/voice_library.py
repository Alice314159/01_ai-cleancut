import json
import shutil
import tempfile
import re
import wave
from sqlalchemy import text
from pathlib import Path
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from app import config
from app.db import get_db
from app.models import VoiceProfile
from app.schemas.voice_generation import VoiceOptions
from app.services.voice_generation import normalize_reference
from app.services.reference_quality import inspect_reference

router = APIRouter(prefix='/api/voice-library', tags=['voice-library'])

def directory():
    result=config.AUDIO_DIR.parent/'voices'
    result.mkdir(parents=True,exist_ok=True)
    return result

def out(profile):
    return {'id':profile.id,'name':profile.name,'options':profile.options,'quality':profile.options.get('reference_check'),'kind':'reference_profile','status':'READY'}

@router.get('')
def list_profiles(db: Session=Depends(get_db)):
    return [out(item) for item in db.query(VoiceProfile).order_by(VoiceProfile.created_at_ns.desc()).all()]

@router.post('',status_code=201)
def save_profile(name: str=Form(...), auto_name: bool=Form(False), options: str=Form(...), file: UploadFile=File(...), db: Session=Depends(get_db)):
    name=name.strip()
    if not 1<=len(name)<=100:raise HTTPException(422,'声音名称需为 1～100 字符')
    try:
        supplied=json.loads(options)
        if not isinstance(supplied,dict):raise ValueError('声音参数格式错误')
        parsed=VoiceOptions.model_validate({**supplied,'text':'reference','long_form':False})
    except (ValidationError,ValueError) as error:raise HTTPException(422,'声音参数无效') from error
    params={key:value for key,value in parsed.model_dump().items() if key in ('model','reference_text','language','style','speed','emotion_strength')}
    destination=None
    committed=False
    try:
        # Decode before starting a write transaction: FFmpeg can take up to a minute.
        with tempfile.TemporaryDirectory(prefix='.save-',dir=directory()) as temporary:
            source=Path(temporary)/'upload'
            with source.open('wb') as output:
                total=0
                while chunk:=file.file.read(1024*1024):
                    total+=len(chunk)
                    if total>20*1024*1024:raise ValueError('参考录音不能超过 20 MB')
                    output.write(chunk)
            normalize_reference(source,Path(temporary)/'reference.wav')
            quality = inspect_reference(Path(temporary)/'reference.wav')
            if quality['level'] == 'unusable':
                raise ValueError(quality['messages'][0])
            params['reference_check'] = quality
            db.rollback()
            db.execute(text('BEGIN IMMEDIATE'))
            if auto_name:
                match=re.fullmatch(r'(我的声音-\d{8}-)(\d+)',name)
                prefix=match.group(1) if match else name+'-'
                number=int(match.group(2)) if match else 1
                while db.query(VoiceProfile).filter_by(name=name).first():
                    number+=1;name=prefix+str(number).zfill(2)
            profile=VoiceProfile(name=name,options=params)
            db.add(profile)
            db.flush()
            destination=directory()/(profile.id+'.wav')
            shutil.move(str(Path(temporary)/'reference.wav'),destination)
            result=out(profile)
            db.commit()
            committed=True
        return result
    except IntegrityError as error:
        raise HTTPException(409,'此名称已存在，请使用其他名称') from error
    except (ValueError,OSError) as error:
        raise HTTPException(422,str(error)) from error
    finally:
        if not committed:
            db.rollback()
            if destination:destination.unlink(missing_ok=True)

EDITABLE_OPTIONS=('model','reference_text','language','style','speed','emotion_strength')


class UpdateIn(BaseModel):
    """Name and/or saved defaults of a voice. Fields left out stay as they are."""
    name: str|None=Field(default=None,min_length=1,max_length=100)
    options: dict|None=None


@router.patch('/{profile_id}')
def update_profile(profile_id:str, body:UpdateIn,db:Session=Depends(get_db)):
    item=db.get(VoiceProfile,profile_id)
    if item is None:raise HTTPException(404,'声音不存在')
    if body.name is not None:
        if not body.name.strip():raise HTTPException(422,'声音名称不能为空')
        item.name=body.name.strip()
    if body.options is not None:
        supplied={key:value for key,value in body.options.items() if key in EDITABLE_OPTIONS}
        current={key:value for key,value in item.options.items() if key in EDITABLE_OPTIONS}
        try:
            parsed=VoiceOptions.model_validate({**current,**supplied,'text':'reference','long_form':False})
        except ValidationError as error:
            db.rollback();raise HTTPException(422,'声音参数无效') from error
        merged={key:value for key,value in parsed.model_dump().items() if key in EDITABLE_OPTIONS}
        # Keep the reference quality report: the recording itself did not change.
        item.options={**item.options,**merged}
    try:db.commit()
    except IntegrityError as error:
        db.rollback();raise HTTPException(409,'此名称已存在') from error
    return out(item)


@router.delete('/{profile_id}',status_code=204)
def delete_profile(profile_id:str,db:Session=Depends(get_db)):
    """Remove a saved voice and its reference recording.

    Voice jobs copy the reference into their own folder when they start, so finished and
    running jobs keep working; only new jobs can no longer pick this voice.
    """
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    item=db.get(VoiceProfile,profile_id)
    if item is None:
        db.rollback();raise HTTPException(404,'声音不存在')
    path=directory()/(item.id+'.wav')
    db.delete(item)
    db.commit()
    path.unlink(missing_ok=True)


@router.get('/{profile_id}/audio')
def profile_audio(profile_id:str,db:Session=Depends(get_db)):
    item=db.get(VoiceProfile,profile_id)
    if item is None:raise HTTPException(404,'声音不存在')
    path=directory()/(item.id+'.wav')
    if not path.is_file():raise HTTPException(404,'参考声音文件缺失')
    return FileResponse(path,media_type='audio/wav',filename=item.name+'.wav',content_disposition_type='inline')


@router.post('/prepare')
def prepare_uploaded_reference(file:UploadFile=File(...)):
    from app.services.reference_preparation import prepare
    with tempfile.TemporaryDirectory(prefix='cleancut-upload-reference-') as folder:
        source=Path(folder)/'upload'
        total=0
        with source.open('wb') as destination:
            while chunk:=file.file.read(1024*1024):
                total+=len(chunk)
                if total>300*1024*1024:raise HTTPException(413,'参考素材上限 300 MB')
                destination.write(chunk)
        try:return prepare(source)
        except ValueError as error:raise HTTPException(422,str(error)) from error


@router.post('/{profile_id}/check')
def check_saved_reference(profile_id: str, db: Session = Depends(get_db)):
    item = db.get(VoiceProfile, profile_id)
    if item is None:
        raise HTTPException(404, '声音不存在')
    try:
        quality = inspect_reference(directory() / (item.id + '.wav'))
    except (OSError, ValueError, wave.Error, EOFError) as error:
        raise HTTPException(422, '参考录音无法检查，请重新准备声音') from error
    item.options = {**item.options, 'reference_check': quality}
    db.commit()
    return quality
