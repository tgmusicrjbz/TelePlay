"""Private operator view. Deliberately excluded from the API-key router."""
from fastapi import APIRouter, Depends, Response

from .accounts import require_admin
from ..stt import stt_queue

router = APIRouter(prefix="/admin/stt", tags=["Speech to text"])


@router.get("/diagnostics", dependencies=[Depends(require_admin)])
async def diagnostics(response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return await stt_queue.processor.recent()
