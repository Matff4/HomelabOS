from typing import Literal

from pydantic import AnyUrl, BaseModel, ConfigDict, Field, model_validator

from core.constants import DEFAULT_MARKETPLACE_URL


TimeFormat = Literal["12", "24"]
RamFormat = Literal["percent", "absolute"]
Theme = Literal["dark", "light"]
BarHeight = Literal["small", "medium", "big"]
AccentColor = Literal["blue", "green", "purple", "red", "orange", "yellow"]


IdleDelay = Literal[0, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]


class SystemConfig(BaseModel):
    """System-wide UI preferences persisted in data/config.json."""

    model_config = ConfigDict(extra="forbid")

    timeFormat: TimeFormat = "24"
    ramFormat: RamFormat = "percent"
    theme: Theme = "dark"
    barHeight: BarHeight = "medium"
    widgetBarHeight: BarHeight = "medium"
    accentColor: AccentColor = "blue"
    marketplaceUrl: AnyUrl | None = Field(default=DEFAULT_MARKETPLACE_URL, validate_default=True)
    displayDimSeconds: IdleDelay = 120
    displaySleepSeconds: IdleDelay = 300
    displayDimPercent: Literal[10, 20, 30, 40, 50] = 20
    paneCount: int = Field(default=1, ge=1, le=8)
    taskbarActions: list[str] = Field(
        default_factory=list,
        description="Deprecated — ignored by shell; grid shortcuts used instead",
    )

    @model_validator(mode="after")
    def check_idle_order(self):
        if self.displaySleepSeconds and self.displayDimSeconds >= self.displaySleepSeconds:
            raise ValueError("Dim must precede sleep or be disabled")
        return self
