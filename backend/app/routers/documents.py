from fastapi import APIRouter, File, UploadFile, HTTPException
from starlette.concurrency import run_in_threadpool
from app.services.document_text import extract, MAX_BYTES

router=APIRouter(prefix='/api/documents',tags=['documents'])

@router.post('/text')
async def import_text(file: UploadFile = File(...)):
    data=await file.read(MAX_BYTES+1)
    try:
        text=await run_in_threadpool(extract,file.filename or '',data)
    except ValueError as error:
        raise HTTPException(status_code=422,detail=str(error)) from error
    return {'text':text,'filename':file.filename,'characters':len(text)}
