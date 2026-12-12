import asyncio
from unittest.mock import AsyncMock, patch

from app.telegram_ephemeral import send_ephemeral_save_status
from pyrogram.types import InlineKeyboardButton, InlineKeyboardMarkup


def test_ephemeral_save_status_targets_only_requester():
    calls = []

    def bot_api(_token, method, payload):
        calls.append((method, payload))
        return {"ephemeral_message_id": 42} if method == "sendMessage" else True

    client = type("Client", (), {"send_message": AsyncMock()})()
    with patch("app.telegram_ephemeral._call_bot_api", side_effect=bot_api):
        status = asyncio.run(send_ephemeral_save_status(client, "token", -100123, 456, "در حال ذخیره"))
        asyncio.run(status.edit("✅ **ذخیره شد**", reply_markup=InlineKeyboardMarkup([[InlineKeyboardButton("تمام", callback_data="saveedit:done:1")]])))

    assert calls[0] == ("sendMessage", {
        "chat_id": -100123,
        "text": "در حال ذخیره",
        "ephemeral_message_parameters": {"receiver_user_id": 456},
    })
    assert calls[1][0] == "editEphemeralMessageText"
    assert calls[1][1]["receiver_user_id"] == 456
    assert calls[1][1]["ephemeral_message_id"] == 42
    assert calls[1][1]["reply_markup"]["inline_keyboard"][0][0]["callback_data"] == "saveedit:done:1"
    client.send_message.assert_not_awaited()
