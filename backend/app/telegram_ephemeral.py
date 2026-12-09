"""Best-effort private save notices on a group timeline via Bot API."""

import asyncio
import contextlib
import json
from types import SimpleNamespace
from urllib.request import Request, urlopen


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

    async def edit(self, text: str, **_kwargs):
        display = text.replace("**", "").replace("\\n\\nاز دکمه‌ها برای تنظیم همین مورد استفاده کن.",
                                                  "\\n\\nبرای تنظیم کشو، تگ و توضیح از نسخهٔ وب استفاده کن.")
        try:
            await asyncio.to_thread(_call_bot_api, self.token, "editEphemeralMessageText", {
                "chat_id": self.chat.id,
                "receiver_user_id": self.user_id,
                "ephemeral_message_id": self.id,
                "text": display,
            })
        except Exception:
            # Delivery or editing of ephemeral messages is not guaranteed.
            with contextlib.suppress(Exception):
                await self.client.send_message(self.user_id, display)
        return self


async def send_ephemeral_save_status(client, token: str, chat_id: int, user_id: int, text: str):
    result = await asyncio.to_thread(_call_bot_api, token, "sendMessage", {
        "chat_id": chat_id,
        "text": text,
        "ephemeral_message_parameters": {"receiver_user_id": user_id},
    })
    ephemeral_id = result.get("ephemeral_message_id")
    if not ephemeral_id:
        raise RuntimeError("Telegram returned no ephemeral message identifier")
    return EphemeralSaveStatus(client, token, chat_id, user_id, ephemeral_id)
