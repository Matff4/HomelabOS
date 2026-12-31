from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


ComponentType = Literal["widget", "app", "action"]
SettingType = Literal["text", "number", "boolean", "select", "password"]
ActionMode = Literal["toggle", "momentary", "confirm"]


class ComponentSize(BaseModel):
    model_config = ConfigDict(extra="forbid")

    w: int = Field(ge=1)
    h: int = Field(ge=1)


class SettingOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: str
    value: str


class WidgetSetting(BaseModel):
    """Declarative widget setting field (manifest components.settings)."""

    model_config = ConfigDict(extra="forbid")

    key: str
    label: str
    type: SettingType
    default: str | int | float | bool | None = None
    options: list[SettingOption] | None = None


class ManifestComponent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    type: ComponentType
    name: str
    entry: str = Field(description="HTML entry path relative to plugin root, e.g. src/widget.html")
    icon: str | None = None
    size: ComponentSize | None = None
    min_size: ComponentSize | None = None
    settings: list[WidgetSetting] | None = None
    action_mode: ActionMode | None = Field(
        default=None,
        description="For type=action: toggle, momentary, or confirm (prepare before execution)",
    )


class ManifestRequires(BaseModel):
    model_config = ConfigDict(extra="forbid")

    core: str | None = Field(default=None, pattern=r"^\d+\.\d+\.\d+$", description="Minimum HomelabOS core semver")


class WebApp(BaseModel):
    """A self-contained admin page or the built-in KVM console."""

    model_config = ConfigDict(extra="forbid")
    description: str = Field(min_length=1, max_length=160)
    icon: str = Field(pattern=r"^[a-z0-9_]{1,48}$")
    page: str | None = Field(default=None, pattern=r"^src/[a-zA-Z0-9_-]+\.html$")
    routes: dict[str, list[Literal["GET", "PUT", "POST", "DELETE"]]] = Field(default_factory=dict)

    @field_validator("routes")
    @classmethod
    def safe_routes(cls, routes):
        import re
        if any(not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", key) or not methods
               for key, methods in routes.items()):
            raise ValueError("Web routes require a single endpoint name and explicit methods")
        return routes


class PluginManifest(BaseModel):
    """Plugin manifest.json — source of truth for bundled and installed plugins."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z][a-z0-9-]*$")
    name: str
    version: str = Field(pattern=r"^\d+\.\d+\.\d+$")
    api_version: Literal[1] = 1
    requires: ManifestRequires | None = None
    dependencies: list[str] | None = None
    backend: str | None = Field(default=None, description="Python entry module, e.g. main.py")
    credentials: bool = False
    web: WebApp | None = None
    settings_page: str | None = Field(default=None, pattern=r"^src/[a-zA-Z0-9_-]+\.html$")
    components: list[ManifestComponent]

    @model_validator(mode="after")
    def validate_plugin(self) -> "PluginManifest":
        if self.web:
            if self.id == "vpro-kvm":
                if self.web.page or self.web.routes:
                    raise ValueError("The native console owns its routes")
            elif not self.web.page:
                raise ValueError("A web app needs an HTML page")
        if not self.components and not self.backend:
            raise ValueError("A plugin needs components or a backend")
        for path in [self.backend, *(item.entry for item in self.components)]:
            if path is not None and (not path or ":" in path or "\\" in path
                                     or path.startswith("/") or ".." in path.split("/")):
                raise ValueError("Plugin paths must be relative to the package")
        return self

    @field_validator("dependencies")
    @classmethod
    def strip_empty_dependencies(cls, value: list[str] | None) -> list[str] | None:
        return list(dict.fromkeys(value)) if value else None
