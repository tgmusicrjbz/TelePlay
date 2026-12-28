"""
Custom streaming utilities for Telegram media files.
Multi-client parallel streaming for maximum download speed.
"""
import asyncio
import logging
from collections import OrderedDict
from time import monotonic
from weakref import WeakValueDictionary
from typing import AsyncGenerator
from contextlib import aclosing

logger = logging.getLogger(__name__)

from pyrogram import Client

from .telegram import clients
from .config import get_settings

settings = get_settings()

logger = logging.getLogger("streamer")
logger.setLevel(logging.INFO)


# Global semaphores to limit concurrency per client across all streams
_client_semaphores = {}


class _Read:
    """Share one Telegram read while consumers overlap, without orphan tasks."""
    def __init__(self):
        self.lock = asyncio.Lock()
        self.data = None


_inflight = WeakValueDictionary()
_prefixes = OrderedDict()


async def _read_chunk(key, index, fetch):
    # The route authorizes each request and supplies the actual Telegram
    # identity. Never retain vault media, public shares or unidentified data.
    if not key:
        return await fetch(index)
    limit = settings.media_prefix_cache_mib
    if index == 0 and limit:
        cached = _prefixes.get(key)
        if cached and cached[0] > monotonic():
            _prefixes.move_to_end(key)
            return cached[1]
        _prefixes.pop(key, None)
    active = _inflight.setdefault((key, index), _Read())
    async with active.lock:
        if active.data is None:
            data = await fetch(index)
            if not data:
                raise RuntimeError("Empty Telegram chunk")
            active.data = data
            if index == 0 and limit and len(data) == min(key[-1], 1 << 20):
                _prefixes[key] = (monotonic() + 180, data)
                while len(_prefixes) > limit:
                    _prefixes.popitem(last=False)
        return active.data

def get_client_semaphore(client_index: int) -> asyncio.Semaphore:
    if client_index not in _client_semaphores:
        # Use the configured concurrency limit
        _client_semaphores[client_index] = asyncio.Semaphore(settings.telegram_client_concurrency)
    return _client_semaphores[client_index]


def playable_message_media(message):
    """Return every Telegram media shape that can be streamed by the player."""
    return (
        getattr(message, "video", None)
        or getattr(message, "animation", None)
        or getattr(message, "video_note", None)
        or getattr(message, "audio", None)
        or getattr(message, "voice", None)
        or getattr(message, "document", None)
    )


async def parallel_stream_generator(
    initial_message,
    offset: int,
    length: int,
    primary_client: Client | None = None,
    chunk_size: int = 1024 * 1024,
    concurrency: int = None,
    cache_key: tuple | None = None,
):
    """
    Fetch file chunks in parallel using the client pool.
    Each worker uses its own client and fetches its own Message object
    to avoid cross-bot FILE_REFERENCE_INVALID errors.
    """
    active_clients = [client for client in clients if getattr(client, "is_connected", False)]
    if primary_client and getattr(primary_client, "is_connected", False) and primary_client not in active_clients:
        active_clients.insert(0, primary_client)
    # A browser's first media range is small. Waiting for every helper bot's
    # channel lookup delays the first byte even when the primary client is ready.
    if length <= 4 * chunk_size and primary_client and getattr(primary_client, "is_connected", False):
        active_clients = [primary_client]
    if length <= 0 or not active_clients:
        return
    start = offset // chunk_size
    stop = (offset + length - 1) // chunk_size + 1
    # Limit both the number of worker tasks and retained bytes, even when the
    # receiver stalls or Telegram returns later chunks before the first one.
    window = min(8, max(1, concurrency or len(active_clients)), max(1, (8 << 20) // chunk_size))
    ready = []
    lookups = []

    async def lookup(client, pool_id):
        try:
            message = await asyncio.wait_for(client.get_messages(initial_message.chat.id, initial_message.id), 1.5)
            if playable_message_media(message):
                ready.append((pool_id, client, message))
        except Exception as exc:
            logger.warning("Bot %s lookup failed: %s", pool_id, exc)

    for i, client in enumerate(active_clients):
        pool_id = getattr(client, "pool_index", i)
        if client is primary_client and playable_message_media(initial_message):
            ready.append((pool_id, client, initial_message))
        else:
            lookups.append(asyncio.create_task(lookup(client, pool_id)))

    async def fetch(index):
        attempted = set()
        error = None
        while True:
            options = [item for item in ready if item[0] not in attempted]
            if not options:
                waiting = [task for task in lookups if not task.done()]
                if not waiting:
                    raise error or RuntimeError("No Telegram client could fetch the media")
                await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
                continue
            pool_id, client, message = options[(index - start) % len(options)]
            attempted.add(pool_id)
            try:
                async with get_client_semaphore(pool_id):
                    parts = [part async for part in client.stream_media(message, limit=1, offset=index)]
                data = b"".join(parts)
                if data:
                    return data
                error = RuntimeError("Telegram returned an empty media chunk")
            except Exception as exc:
                error = exc
                if "FILE_REFERENCE" in str(exc).upper():
                    # An otherwise valid message may carry an expired file
                    # reference. Refresh once before falling back to other bots.
                    try:
                        fresh = await asyncio.wait_for(client.get_messages(
                            initial_message.chat.id, initial_message.id), 2)
                        async with get_client_semaphore(pool_id):
                            data = b"".join([part async for part in client.stream_media(fresh, limit=1, offset=index)])
                        if data:
                            return data
                    except Exception as retry_error:
                        error = retry_error

    pending = {}
    try:
        # Start serving the primary immediately. Helpers can join in flight.
        for index in range(start, stop):
            for pos in range(index, min(stop, index + window)):
                if pos not in pending:
                    pending[pos] = asyncio.create_task(_read_chunk(cache_key, pos, fetch))
            yield await pending[index]
            del pending[index]
    finally:
        tasks = [*pending.values(), *lookups]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def stream_file(
    client: Client,          # kept for API compat; pool is used instead
    message,
    from_bytes: int,
    until_bytes: int,
    *, cache_key: tuple | None = None,
) -> AsyncGenerator[bytes, None]:
    """Stream a file range using the multi-client pool."""
    CHUNK_SIZE = 1024 * 1024

    total_bytes_needed = until_bytes - from_bytes + 1
    bytes_yielded = 0
    bytes_to_skip = from_bytes % CHUNK_SIZE

    logger.debug("Streaming %d-%d (%d bytes)", from_bytes, until_bytes, total_bytes_needed)

    async with aclosing(parallel_stream_generator(
        message, from_bytes, total_bytes_needed, primary_client=client, cache_key=cache_key
    )) as chunks:
        async for chunk in chunks:
            if bytes_to_skip > 0:
                chunk = chunk[bytes_to_skip:]
                bytes_to_skip = 0

            remaining = total_bytes_needed - bytes_yielded
            if len(chunk) > remaining:
                chunk = chunk[:remaining]

            yield chunk
            bytes_yielded += len(chunk)
            if bytes_yielded >= total_bytes_needed:
                break
