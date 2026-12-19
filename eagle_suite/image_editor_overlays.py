"""Place independent masked layers in the original coordinate space, below the paint layer."""

from dataclasses import dataclass
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageOps


_MAX_STRIP_PIXELS = 2_000_000
_FORMATS = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}


@dataclass(frozen=True)
class ImageOverlay:
    image: Path
    mask: Path | None
    inverted: bool
    x: float
    y: float
    width: float
    height: float
    rotation: float
    opacity: float

    @classmethod
    def parse(cls, entry, image, mask, label):
        def number(key, default, low=-1_000_000, high=1_000_000):
            value = entry.get(key, default)
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f"{label} 的 {key} 必须在 {low:g} 到 {high:g} 之间。")
            return float(value)

        visible = entry.get("visible", True)
        inverted = entry.get("inverted", False)
        if not isinstance(visible, bool) or not isinstance(inverted, bool):
            raise ValueError(f"{label} 的可见性和蒙版反向选项需要使用布尔值。")
        layer = cls(image, mask, inverted, number("x", 0), number("y", 0),
                    number("width", None, 0.01), number("height", None, 0.01),
                    number("rotation", 0) % 360, number("opacity", 1, 0, 1))
        if not visible or not layer.opacity or (inverted and not mask):
            return None
        return layer

    def placement(self, size):
        # Clockwise in a downward Y axis, rotating about the displayed layer's centre.
        radians = math.radians(self.rotation)
        cos, sin = round(math.cos(radians), 15), round(math.sin(radians), 15)
        cx, cy = self.x + self.width / 2, self.y + self.height / 2
        rx = (abs(cos) * self.width + abs(sin) * self.height) / 2
        ry = (abs(sin) * self.width + abs(cos) * self.height) / 2
        left, top = max(0, math.floor(cx - rx)), max(0, math.floor(cy - ry))
        right, bottom = min(size[0], math.ceil(cx + rx)), min(size[1], math.ceil(cy + ry))
        if left >= right or top >= bottom:
            return None
        return left, top, right, bottom, cx, cy, cos, sin

    def pieces(self, image, placement):
        left, top, right, bottom, cx, cy, cos, sin = placement
        # Never allocate the full rotated/scaled frame. Handle integer translations
        # without resampling or a lossy premultiplied-alpha round trip.
        direct = (not self.rotation and (self.width, self.height) == image.size
                  and self.x.is_integer() and self.y.is_integer())
        if not direct:
            target = (min(image.width, max(1, math.ceil(self.width))),
                      min(image.height, max(1, math.ceil(self.height))))
            if target != image.size:
                image = image.resize(target, Image.Resampling.LANCZOS)
            if image.mode == "RGBA":
                image = image.convert("RGBa")
        sx, sy = image.width / self.width, image.height / self.height
        stride = max(1, _MAX_STRIP_PIXELS // (right - left))
        for y in range(top, bottom, stride):
            end = min(bottom, y + stride)
            if direct:
                piece = image.crop((left - int(self.x), y - int(self.y), right - int(self.x), end - int(self.y)))
            else:
                # PIL maps destination coordinates back to source pixels.
                dx, dy = left - cx, y - cy
                inverse = (cos * sx, sin * sx, image.width / 2 + (cos * dx + sin * dy) * sx,
                           -sin * sy, cos * sy, image.height / 2 + (cos * dy - sin * dx) * sy)
                piece = image.transform((right - left, end - y), Image.Transform.AFFINE, inverse,
                                        resample=Image.Resampling.BILINEAR).convert("RGBA")
            yield (left, y), piece


def composite_overlays(base, overlays, read_source, read_layer, coverage=None):
    """Composite onto the transient render image. The original files and global mask stay untouched."""
    for layer in overlays:
        placement = layer.placement(base.size)
        if placement is None:
            continue
        try:
            image = read_source(layer.image, formats=[_FORMATS[layer.image.suffix.lower()]])
        except (OSError, SyntaxError, Image.DecompressionBombError) as error:
            raise ValueError(f"无法读取叠加图层 {layer.image.name!r}。") from error
        if image.mode != "RGBA":
            image = image.convert("RGBA")
        if layer.mask or layer.opacity < 1:
            alpha = image.getchannel("A")
            if layer.mask:
                local = read_layer(layer.mask, image.size, "图层蒙版", alpha_only=True)
                alpha = ImageChops.multiply(alpha, local if layer.inverted else ImageOps.invert(local))
                del local
            if layer.opacity < 1:
                alpha = alpha.point(lambda value: round(value * layer.opacity))
            image.putalpha(alpha)
            del alpha
        for dest, piece in layer.pieces(image, placement):
            if base.mode == "RGBA":
                base.alpha_composite(piece, dest)
            else:
                base.paste(piece, dest, piece)
            if coverage is not None:
                coverage.paste(255, dest, piece)
        del image
