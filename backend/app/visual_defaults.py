"""Only share visual settings. Never accept arbitrary browser storage or user content."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Tab = Literal["files", "playlists", "speech", "downloads", "settings", "rooms", "activity", "studio"]
Color = Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")]


class VisualModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Appearance(VisualModel):
    design: Literal["classic", "notionyar"]
    palette: Literal["midnight", "slate", "signal", "citrus", "editorial", "pulse"]
    mode: Literal["dark", "light", "system"]
    scale: float = Field(ge=.85, le=1.5)
    colors: dict[Tab | Literal["global"], Color]
    dock: list[Tab] = Field(min_length=2, max_length=5)
    dockStyle: Literal["classic", "morph"]
    videoActionColor: Color | None = None
    chatPaper: Literal["plain", "sea", "plum", "sand", "day", "night", "rose", "sky"]
    chatColor: Color | None = None
    chatStyle: Literal["round", "compact", "square"]

    @model_validator(mode="after")
    def valid_dock(self):
        if not {"settings", "files"}.issubset(self.dock) or len(set(self.dock)) != len(self.dock):
            raise ValueError("Invalid dock")
        return self


class DisplayFields(VisualModel):
    fileDescription: bool
    fileTags: bool
    fileType: bool
    fileSize: bool
    fileDuration: bool
    fileProgress: bool
    folderCount: bool
    folderDescription: bool
    statusBadges: bool
    fileDate: bool
    folderDate: bool


class Cards(DisplayFields):
    splitDrawerContents: bool
    desktopList: DisplayFields | None = None
    mobileList: DisplayFields | None = None


class VisualDefaults(VisualModel):
    appearance: Appearance
    cards: Cards
    showTags: bool | None = None
    tagLimit: int | None = Field(default=None, ge=1, le=6)
    view: Literal["list", "grid", "compact", "dense"]
    mini: Literal["badge", "bar"]
    root: Literal["files", "folder"]
    transfers: Literal["open", "row"]
    classicMode: Literal["dark", "black", "graphite", "ocean", "forest", "plum", "sepia", "light", "aurora", "burgundy", "paper", "mist", "lavender"]
    classicTheme: Literal["violet", "blue", "emerald", "rose", "amber", "custom"]
    customColor: Color | None = None
