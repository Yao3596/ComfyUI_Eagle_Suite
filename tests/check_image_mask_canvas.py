"""Exercise mask growth, replacement, and undo with real Chromium canvases."""

import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright


CANVAS_MODULE = Path(__file__).resolve().parents[1] / "web" / "js" / "image_mask_canvas.js"


def prepare(page):
    page.evaluate("""async source => {
        const { ImageEditorSurface } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

        function canvas(width, height) {
            const element = document.createElement('canvas');
            element.width = width;
            element.height = height;
            return element;
        }

        function fromPoints(width, height, points) {
            const element = canvas(width, height);
            const context = element.getContext('2d');
            const rgba = context.createImageData(width, height);
            for (const [x, y, alpha] of points) {
                rgba.data.set([22, 181, 45, alpha], (y * width + x) * 4);
            }
            context.putImageData(rgba, 0, 0);
            return element;
        }

        async function decode(element) {
            const image = new Image();
            image.src = element.toDataURL('image/png');
            await image.decode();
            return image;
        }

        function makeSurface(width, height, points) {
            const base = {naturalWidth: width, naturalHeight: height};
            const paint = canvas(width, height);
            const context = paint.getContext('2d');
            context.fillStyle = '#ff8800';
            context.fillRect(0, 0, width, height);
            return new ImageEditorSurface({mask: canvas(width, height), paint: canvas(width, height)},
                base, {mask: fromPoints(width, height, points), paint});
        }

        function alphaOf(surface) {
            const data = surface.contexts.mask.getImageData(0, 0, surface.width, surface.height).data;
            return [...data].filter((_, index) => index % 4 === 3);
        }

        window.testMaskSurface = {ImageEditorSurface, makeSurface, alphaOf, canvas, fromPoints, decode};
    }""", CANVAS_MODULE.read_text(encoding="utf-8"))


def check_grow(page):
    width, height = 8, 7
    points = [(1, 1, 101), (4, 1, 207), (7, 5, 53)]
    result = page.evaluate("""([width, height, points]) => {
        const { makeSurface, alphaOf } = window.testMaskSurface;
        const surface = makeSurface(width, height, points);
        const initial = alphaOf(surface);
        const nonpositive = surface.growMask(0);
        const invalid = surface.growMask(Infinity);
        const changed = surface.growMask(2);
        const grown = alphaOf(surface);
        surface.undo();
        const undone = alphaOf(surface);
        surface.redo();
        const redone = alphaOf(surface);
        const wide = surface.growMask(10_000);
        const filled = alphaOf(surface);
        const unchanged = surface.growMask(2);
        const paint = [...surface.contexts.paint.getImageData(0, 0, 1, 1).data];
        return {initial, nonpositive, invalid, changed, grown, undone, redone, wide, filled,
            unchanged, paint, dirty: [...surface.dirtyLayers]};
    }""", [width, height, points])
    expected = [max([alpha for sx, sy, alpha in points if abs(x - sx) <= 2 and abs(y - sy) <= 2] + [0])
                for y in range(height) for x in range(width)]
    assert result["changed"] and result["grown"] == expected
    assert result["initial"] == result["undone"] and result["redone"] == expected
    assert result["wide"] and result["filled"] == [207] * (width * height)
    assert not (result["nonpositive"] or result["invalid"] or result["unchanged"])
    assert result["paint"] == [255, 136, 0, 255] and result["dirty"] == ["mask"]


def check_replace(page):
    result = page.evaluate("""async () => {
        const { makeSurface, alphaOf, fromPoints, decode } = window.testMaskSurface;
        const surface = makeSurface(3, 2, [[1, 0, 149]]);
        const image = await decode(fromPoints(3, 2, [[0, 0, 255], [2, 1, 77]]));
        const changed = surface.replaceMask(image);
        const replaced = alphaOf(surface);
        let invalidSize;
        try {
            surface.replaceMask(await decode(fromPoints(4, 2, [[0, 0, 255]])));
        } catch (error) {
            invalidSize = error.name;
        }
        const unchanged = surface.replaceMask(image);
        surface.undo();
        const undone = alphaOf(surface);
        surface.redo();
        const redone = alphaOf(surface);
        const paint = [...surface.contexts.paint.getImageData(0, 0, 1, 1).data];
        return {changed, replaced, invalidSize, unchanged, undone, redone, paint,
            dirty: [...surface.dirtyLayers]};
    }""")
    assert result["changed"] and result["replaced"] == [255, 0, 0, 0, 0, 77]
    assert result["invalidSize"] == "RangeError" and not result["unchanged"]
    assert result["undone"] == [0, 149, 0, 0, 0, 0]
    assert result["redone"] == result["replaced"]
    assert result["paint"] == [255, 136, 0, 255] and result["dirty"] == ["mask"]


def check_reset(page):
    result = page.evaluate("""async () => {
        const { makeSurface, alphaOf, fromPoints, decode } = window.testMaskSurface;
        const surface = makeSurface(3, 2, [[1, 0, 149]]);
        const source = await decode(fromPoints(3, 2, [[0, 0, 255], [1, 0, 88], [2, 1, 255]]));
        let setting = "edited";
        const state = () => [alphaOf(surface), surface.contexts.paint.getImageData(0, 0, 1, 1).data[3], setting];
        const edited = state();
        const changed = surface.resetToSource(source, () => { setting = "edited"; }, () => { setting = "source"; });
        const reset = state();
        surface.undo();
        const undone = state();
        surface.redo();
        return { changed, edited, reset, undone, redone: state(), dirty: [...surface.dirtyLayers] };
    }""")
    assert result["changed"] and result["edited"] == result["undone"]
    assert result["reset"] == result["redone"] == [[0, 167, 255, 255, 255, 0], 0, "source"]
    assert set(result["dirty"]) == {"mask", "paint"}


def check_4k(page):
    result = page.evaluate("""() => {
        const { makeSurface } = window.testMaskSurface;
        const surface = makeSurface(3840, 2160, [[1920, 1080, 153]]);
        const start = performance.now();
        const changed = surface.growMask(64);
        const duration = performance.now() - start;
        const pixel = (x, y) => surface.contexts.mask.getImageData(x, y, 1, 1).data[3];
        const boundary = [pixel(1856, 1080), pixel(1855, 1080), pixel(1920, 1016), pixel(1920, 1015)];
        const undoBytes = surface.undoStack[0]?.bytes;
        surface.undo();
        return {changed, duration, boundary, undoBytes, afterUndo: [pixel(1920, 1080), pixel(1856, 1080)]};
    }""")
    assert result["changed"] and result["boundary"] == [153, 0, 153, 0]
    assert result["afterUndo"] == [153, 0]
    assert 0 < result["undoBytes"] < 3840 * 2160 * 4, "Sparse growth must retain only changed tiles"
    print(f"4K growth, radius 64: {result['duration']:.1f} ms, {result['undoBytes'] // 1024} KiB undo")


def check_brush(page):
    result = page.evaluate("""() => {
        const { makeSurface } = window.testMaskSurface;
        const width = 300;
        const height = 150;
        const y = 75;
        const start = 60;
        const end = 240;
        const size = 100;
        const edgeOffsets = [0, 15, 28, 35, 40, 45, 49, 52];
        const settings = {size, flow: 1, color: '#2a84ff', shape: 'round', erase: false};

        const pixel = (surface, layer, x, y) =>
            [...surface.contexts[layer].getImageData(x, y, 1, 1).data];
        const profile = (surface, layer) =>
            edgeOffsets.map(offset => pixel(surface, layer, 150, y + offset)[3]);
        const stroke = (surface, layer, brush, interval) => {
            surface.beginStroke(layer, brush, {x: start, y});
            for (let x = start + interval; x < end; x += interval) surface.moveStroke({x, y});
            surface.moveStroke({x: end, y});
            surface.moveStroke({x: end, y});
            surface.endStroke();
        };

        const hardnessProfiles = {};
        for (const shape of ['round', 'square']) {
            hardnessProfiles[shape] = [0, 0.5, 1].map(hardness => {
                return [1, 25].map(interval => {
                    const surface = makeSurface(width, height, []);
                    stroke(surface, 'mask', {...settings, shape, hardness}, interval);
                    return profile(surface, 'mask');
                });
            });
        }

        const paint = makeSurface(width, height, []);
        paint.contexts.paint.clearRect(0, 0, width, height);
        stroke(paint, 'paint', {...settings, hardness: 0}, 9);
        const painted = profile(paint, 'paint');
        const color = pixel(paint, 'paint', 150, y).slice(0, 3);
        const mask = profile(paint, 'mask');
        stroke(paint, 'paint', {...settings, hardness: 1, size: 20, erase: true}, 17);
        const erased = profile(paint, 'paint');
        const historySteps = paint.undoStack.length;
        paint.undo();
        const undoErase = profile(paint, 'paint');
        paint.undo();
        const undoPaint = profile(paint, 'paint');
        paint.redo();
        const redoPaint = profile(paint, 'paint');
        paint.redo();
        const redoErase = profile(paint, 'paint');
        return {hardnessProfiles, painted, color, mask, erased, historySteps, undoErase, undoPaint, redoPaint, redoErase};
    }""")
    for shape, levels in result["hardnessProfiles"].items():
        for dense, sparse in levels:
            assert max(abs(a - b) for a, b in zip(dense, sparse)) <= 2, (shape, dense, sparse)
            assert dense[0] >= 245 and dense[-1] == 0, (shape, dense)
        soft, medium, hard = (dense[4] for dense, _ in levels)
        assert soft + 20 < medium < hard - 20, (shape, soft, medium, hard)

    assert result["historySteps"] == 2
    assert max(abs(a - b) for a, b in zip(result["color"], [42, 132, 255])) <= 2, result["color"]
    assert result["painted"][0] >= 245 and result["erased"][0] == 0
    assert result["painted"][1:] == result["erased"][1:]
    assert result["mask"] == result["undoPaint"] == [0] * 8
    assert result["painted"] == result["undoErase"] == result["redoPaint"]
    assert result["erased"] == result["redoErase"]


def check_source_alpha(page):
    for width in (560, 4200):
        result = page.evaluate("""width => {
            const {ImageEditorSurface, canvas, fromPoints} = window.testMaskSurface;
            const base = fromPoints(width, 48, [[10, 10, 70], [400, 10, 255]]);
            const layers = () => ({mask:canvas(1, 1),paint:canvas(1, 1)});
            const state = s => [s.automaticMask, ...[10,400,515].map(x =>
                s.contexts.mask.getImageData(x,10,1,1).data[3])];
            const s = new ImageEditorSurface(layers(), base, {}, false);
            const states = [state(s)];
            s.setSourceAlpha(true, base);
            states.push(state(s), s.dirtyLayers.size);
            s.setSourceAlpha(false, base);
            s.beginStroke("mask",{size:8, shape:'round', hardness:1, flow:1}, {x:10, y:10});
            s.endStroke();
            s.setSourceAlpha(true, base);
            states.push(state(s));
            s.undo(); states.push(state(s));
            s.redo(); states.push(state(s));
            s.resetToSource(base, () => {}, () => {});
            states.push(state(s));
            s.setSourceAlpha(false, base);
            states.push(state(s));
            s.undo(); states.push(state(s));
            s.redo(); states.push(state(s));
            s.invertMask();
            s.setSourceAlpha(true, base);
            states.push(state(s));
            s.undo(); states.push(state(s));
            s.redo(); states.push(state(s));
            s.dispose();
            const saved = new ImageEditorSurface(layers(), base, {mask:fromPoints(width, 48, [[10,10,77]])}, false);
            saved.setSourceAlpha(true, base);
            states.push(state(saved));
            saved.setSourceAlpha(false, base);
            saved.resetToSource(base, () => {}, () => {});
            states.push(state(saved));
            saved.undo(); states.push(state(saved));
            saved.redo(); states.push(state(saved));
            saved.setSourceAlpha(true, base);
            states.push(state(saved));
            saved.dispose();
            return states;
        }""", width)
        blank = [True, 0, 0, 0]
        source = [True, 185, 0, 255]
        manual = [False, 255, 0, 0]
        filled = [False, 255, 255, 255]
        saved = [False, 77, 0, 0]
        assert result == [blank, source, 0, manual, source, manual, source, blank, manual, blank,
                          filled, source, filled, saved, blank, saved, blank, source], (width, result)


def check_large_brush(page):
    results = page.evaluate("""() => {
        const { ImageEditorSurface, canvas } = window.testMaskSurface;
        const cases = [];
        for (const size of [2048, 4096]) {
            for (const shape of ['round', 'square']) {
                for (const hardness of [1, .5]) {
                    const surface = new ImageEditorSurface({mask:canvas(1,1)},
                        {naturalWidth:14840, naturalHeight:13064}, {mask:canvas(1,1)});
                    const mask = surface.contexts.mask;
                    const brush = {size, shape, hardness, flow:1, erase:false};
                    const x = 4096, y = 4096;
                    const alpha = dx => mask.getImageData(x + dx,y,1,1).data[3];
                    const proto = HTMLCanvasElement.prototype;
                    const getContext = proto.getContext;
                    let maxEdge = 0;
                    proto.getContext = function(...args) {
                        maxEdge = Math.max(maxEdge, this.width, this.height);
                        return getContext.apply(this, args);
                    };
                    const start = performance.now();
                    try {
                        surface.beginStroke('mask', brush, {x,y});
                        surface.endStroke();
                    } finally {
                        proto.getContext = getContext;
                    }
                    const duration = performance.now() - start;
                    const corner = mask.getImageData(x + size * 3/8,y + size * 3/8,1,1).data[3];
                    const seam = [alpha(255), alpha(256)];
                    const edge = [alpha(size*3/8), alpha(size/2+2)];
                    const tiles = surface.undoStack[0].tiles.size;
                    const history = [alpha(0)];
                    surface.beginStroke('mask', {...brush, erase:true, size:128}, {x,y});
                    surface.endStroke();
                    history.push(alpha(0));
                    surface.undo(); history.push(alpha(0));
                    surface.undo(); history.push(alpha(0));
                    surface.redo(); history.push(alpha(0));
                    surface.redo(); history.push(alpha(0));
                    cases.push({size, shape, hardness, duration, corner, seam, edge, history, tiles, maxEdge});
                    surface.dispose();
                }
            }
        }
        return cases;
    }""")
    for case in results:
        print(f"{case['size']} {case['shape']} hardness {case['hardness']}: "
              f"{case['duration']:.1f} ms, {case['tiles']} tiles, max buffer {case['maxEdge']} px")
        assert case["history"] == [255, 0, 255, 0, 255, 0], case
        assert case["seam"] == [255, 255] and case["edge"][1] == 0, case
        assert (case["edge"][0] == 255 if case["hardness"] == 1 else 45 < case["edge"][0] < 85), case
        assert (case["corner"] == 0) == (case["shape"] == "round"), case
        assert case["maxEdge"] <= 1024, case
        box = (case["size"] // 256) ** 2
        assert (case["tiles"] == box if case["shape"] == "square" else case["tiles"] < box), case


def check_tile_preview(page):
    result = page.evaluate("""() => {
        const { ImageEditorSurface, canvas } = window.testMaskSurface;
        // Four source pixels per preview pixel, with one trailing column and two trailing rows.
        const width = 8193, height = 514;
        const layers = {mask: canvas(1, 1), paint: canvas(1, 1)};
        const surface = new ImageEditorSurface(layers, {naturalWidth: width, naturalHeight: height},
            {mask: canvas(width, height)});
        const brush = {size: 1, flow: 1, hardness: 1, shape: 'square', color: '#28ad56'};
        const checks = {};
        for (const [layer, preview] of Object.entries(layers)) {
            const ctx = preview.getContext('2d');
            const line = (x, y, endX, endY) => {
                surface.beginStroke(layer, brush, {x: x + .5, y: y + .5});
                surface.moveStroke({x: endX + .5, y: endY + .5});
                surface.endStroke();
            };
            const visible = (x, y, w, h) =>
                ctx.getImageData(x, y, w, h).data.some((v, i) => i % 4 === 3 && v > 0);
            line(width - 1, 300, width - 1, 430);
            line(300, height - 1, 430, height - 1);
            // Repainting either adjacent block must leave the last column and row intact.
            line(8000, 331, 8060, 331);
            line(300, 331, 430, 331);
            const strokes = [];
            for (const y of [256, 277, 298, 319]) {
                line(520, y, 990, y);
                const row = Math.floor(y * preview.height / height);
                const shown = () => visible(140, row - 1, 100, 3);
                const painted = shown();
                surface.undo();
                const undone = shown();
                surface.redo();
                strokes.push([surface.contexts[layer].getImageData(600, y, 1, 1).data[3],
                    painted, undone, shown()]);
            }
            checks[layer] = {strokes, right: visible(preview.width - 1, 80, 1, 20),
                bottom: visible(80, preview.height - 1, 20, 1)};
        }
        surface.dispose();
        return checks;
    }""")
    for layer, checks in result.items():
        assert checks["strokes"] == [[255, True, False, True]] * 4, (layer, checks)
        assert checks["right"] and checks["bottom"], (layer, checks)


def check_large_history(page):
    result = page.evaluate("""() => {
        const { ImageEditorSurface, canvas } = window.testMaskSurface;
        const width = 6144, height = 7968;
        const surface = new ImageEditorSurface({mask: canvas(1, 1), paint: canvas(1, 1)},
            canvas(width, height), {});
        const state = () => [120, 3000].map(x => surface.contexts.mask.getImageData(x, 800, 1, 1).data[3]);
        const states = [state()];
        surface.beginStroke("mask", {size: 24, shape: "round", flow: 1, hardness: 1, erase: true}, {x:120, y:800});
        surface.endStroke();
        states.push(state());
        const start = performance.now();
        surface.invertMask();
        states.push(state());
        surface.clear("mask");
        states.push(state());
        surface.fill("mask");
        states.push(state());
        const elapsed = performance.now() - start;
        for (let i=0; i<4; i++) { surface.undo(); states.push(state()); }
        for (let i=0; i<4; i++) { surface.redo(); states.push(state()); }
        surface.invertMask();
        surface.dirtyLayers.clear();
        const base = canvas(width, height);
        surface.resetToSource(base, () => {}, () => {});
        const restored = [state(), [...surface.dirtyLayers]];
        surface.undo();
        restored.push(state());
        surface.redo();
        restored.push(state());
        surface.dispose();
        return {states, elapsed, restored};
    }""")
    expected = [[255, 255], [0, 255], [255, 0], [0, 0], [255, 255]]
    print(f"Large invert, clear and fill: {result['elapsed']:.1f} ms")
    assert result["states"] == expected + expected[-2::-1] + expected[1:], result
    assert result["restored"] == [[255, 255], ["mask"], [0, 0], [255, 255]], result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    checks = {"grow": check_grow, "replace": check_replace, "reset": check_reset, "4k": check_4k,
              "brush": check_brush, "large-brush": check_large_brush, "source-alpha": check_source_alpha,
              "tile-preview": check_tile_preview, "large-history": check_large_history}
    parser.add_argument("--case", choices=checks)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        page = browser.new_page()
        prepare(page)
        for name, check in checks.items():
            if args.case in (None, name):
                check(page)
                print(f"Mask canvas {name}: PASS")


if __name__ == "__main__":
    main()
