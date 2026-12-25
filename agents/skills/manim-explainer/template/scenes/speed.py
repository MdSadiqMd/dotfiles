"""Cuts work Manim repeats without need. Importing it changes how long a render takes and nothing else: setup.py's
self-test renders its chapter with and without it and requires the same bytes, so a Manim upgrade that no longer fits
these patches is held back. MANIM_EXPLAINER_PLAIN=1 renders without them."""
import svgelements
from manim.camera.camera import Camera
from manim.mobject.mobject import Mobject

# Every letter keeps the SVG outline it was built from. Nothing reads or changes it afterwards, yet each copy of a
# label (Manim makes several per animation) copied it point by point: most of all the copying.
svgelements.Path.__deepcopy__ = lambda self, memo: self

# When one object moves, Manim redraws everything above it, and about nine in ten of those outlines are the same as
# in the frame before, even while their colour fades. Cairo can hand back an outline it has already built.
_build_outline = Camera.set_cairo_context_path
_outlines = {}
_MAX_OUTLINES = 20_000


def _reuse_outline(self, ctx, vmobject):
    drawn = (vmobject.points.tobytes(), tuple(ctx.get_matrix()))
    seen, outline = _outlines.get(id(vmobject), (None, None))
    if seen == drawn and outline is not None:
        ctx.new_path()
        ctx.append_path(outline)
        return self
    _build_outline(self, ctx, vmobject)
    if len(_outlines) >= _MAX_OUTLINES:
        _outlines.clear()
    # Copied only from the second time on: an outline that changes every frame is not worth keeping.
    _outlines[id(vmobject)] = (drawn, ctx.copy_path() if seen == drawn else None)
    return self


Camera.set_cairo_context_path = _reuse_outline


def _family(self, recurse=True):
    """Mobject.get_family without its nested generators and second copy: it runs several times per object and frame."""
    if not self.submobjects:
        return [self]
    family, ancestors = [], set()

    def visit(mobject):
        if mobject in ancestors:
            return
        family.append(mobject)
        if mobject.submobjects:
            ancestors.add(mobject)
            for child in mobject.submobjects:
                visit(child)
            ancestors.remove(mobject)

    visit(self)
    last_first = dict.fromkeys(reversed(family))  # an object listed twice counts where it comes last
    return family if len(last_first) == len(family) else list(last_first)[::-1]


Mobject.get_family = _family
