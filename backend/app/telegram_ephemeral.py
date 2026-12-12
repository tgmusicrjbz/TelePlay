"""Best-effort private save notices on a group timeline via Bot API."""

import asyncio
import contextlib
import json
from types import SimpleNamespace
from urllib.request import Request, urlopen


save_panels: dict[tuple[int, int, int], "EphemeralSaveStatus"] = {}


def _inline_keyboard(markup) -> dict:
    return {"inline_keyboard": [[{"text": button.text, "callback_data": button.callback_data}
                                 for button in row] for row in markup.inline_keyboard]}


def _call_bot_api(token: str, method: str, payload: dict) -> dict:
    request = Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=10) as response:
        result = json.load(response)
    if not result.get("ok"):
        raise RuntimeError(result.get("description") or f"{method} failed")
    return result["result"]


class EphemeralSaveStatus:
    """A message-like handle for the existing /save progress and result flow."""

    def __init__(self, client, token: str, chat_id: int, user_id: int, message_id: int):
        self.client = client
        self.token = token
        self.chat = SimpleNamespace(id=chat_id)
        self.user_id = user_id
        self.id = message_id

    async def edit(self, text: str, **kwargs):
        display = text.replace("**", "")
        payload = {
            "chat_id": self.chat.id,
            "receiver_user_id": self.user_id,
            "ephemeral_message_id": self.id,
            "text": display,
        }
        if "reply_markup" in kwargs:
            payload["reply_markup"] = _inline_keyboard(kwargs["reply_markup"]) if kwargs["reply_markup"] is not None else {"inline_keyboard": []}
        try:
            await asyncio.to_thread(_call_bot_api, self.token, "editEphemeralMessageText", payload)
        except Exception:
            # Delivery or editing of ephemeral messages is not guaranteed.
            with contextlib.suppress(Exception):
                await self.client.send_message(self.user_id, display, reply_markup=kwargs.get("reply_markup"))
        return self

    async def reply(self, text: str):
        return await self.client.send_message(self.chat.id, text)


async def send_ephemeral_save_status(client, token: str, chat_id: int, user_id: int, text: str):
    result = await asyncio.to_thread(_call_bot_api, token, "sendMessage", {
        "chat_id": chat_id,
        "text": text,
        "ephemeral_message_parameters": {"receiver_user_id": user_id},
    })
    ephemeral_id = result.get("ephemeral_message_id")
    if not ephemeral_id:
        raise RuntimeError("Telegram returned no ephemeral message identifier")
    status = EphemeralSaveStatus(client, token, chat_id, user_id, ephemeral_id)
    save_panels[(chat_id, ephemeral_id, user_id)] = status
    return status
