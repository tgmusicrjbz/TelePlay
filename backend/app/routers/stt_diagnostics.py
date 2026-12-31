"""Private operator view. Deliberately excluded from the API-key router."""
from fastapi import APIRouter, Depends, Response

from .accounts import require_admin
from ..stt import stt_queue
from ..tts import tts_queue

router = APIRouter(prefix="/admin", tags=["Speech diagnostics"], dependencies=[Depends(require_admin)])


@router.get("/stt/diagnostics")
async def stt_diagnostics(response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return await stt_queue.processor.recent()


@router.get("/tts/diagnostics")
async def tts_diagnostics(response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return await tts_queue.processor.recent()
