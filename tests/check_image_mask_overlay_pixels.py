"""Exercise per-overlay transparency, inversion, history and original-size PNGs in Chrome."""

import argparse
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright


def check(page, web):
    modules = {name: (web / "js" / name).read_bytes()
               for name in ("image_mask_overlay_pixels.js", "image_mask_canvas.js")}

    def serve(route):
        path = urlparse(route.request.url).path
        if path == "/":
            route.fulfill(body="<main></main>", content_type="text/html")
        elif path[1:] in modules:
            route.fulfill(body=modules[path[1:]], content_type="text/javascript")
        else:
            route.abort()

    page.route("**/*", serve)
    page.goto("http://overlay.test")
    page.evaluate("""async () => {
        const {createOverlayPixels} = await import('/image_mask_overlay_pixels.js');
        const canvas = (width, height) => {
            const c = document.createElement('canvas');
            c.width = width; c.height = height;
            return c.getContext('2d', {willReadFrequently: true});
        };
        const decode = async blob => {
            const image = new Image();
            image.src = URL.createObjectURL(blob);
            await image.decode();
            URL.revokeObjectURL(image.src);
            return image;
        };
        const fixture = async (w, h) => {
            const c = canvas(w, h);
            c.fillStyle = '#165dbd';
            c.fillRect(0, 0, w, h);
            c.clearRect(0, 0, 48, h);
            c.fillStyle = 'rgba(22,93,189,.5)';
            c.fillRect(24, 0, 24, h);
            return decode(await new Promise(resolve => c.canvas.toBlob(resolve)));
        };
        const sample = canvas(1, 1);
        const pixel = (image, x, y) => {
            sample.clearRect(0, 0, 1, 1);
            sample.drawImage(image, x,y,1,1,0,0,1,1);
            return [...sample.getImageData(0,0,1,1).data];
        };
        const brush = {size: 24, flow: 1, hardness: 1, shape: 'round', erase: false};
        window.fixture = {createOverlayPixels, brush, decode, fixture, pixel};
    }""")

    result = page.evaluate("""async () => {
        const {createOverlayPixels, brush, decode, fixture, pixel} = window.fixture;
        const image = await fixture(512, 112);
        const a = createOverlayPixels(image, null);
        const b = createOverlayPixels(image, null);
        const alpha = () => [8, 32, 100, 245, 330, 410].map(x => pixel(a.element, x,40)[3]);
        const states = [alpha()];
        const pristine = await a.exportMask() === null;
        a.setInverted(true);
        states.push(alpha());
        a.setInverted(false);
        a.begin(brush, {x: 32, y: 40});
        a.move({x: 330, y: 40});
        a.flush();
        states.push(alpha());
        const hide = a.end();
        a.begin({...brush, erase:true}, {x:245, y:40});
        a.flush();
        const reveal = a.end();
        states.push(alpha());
        const restored = pixel(a.element,245,40);
        const isolated = pixel(b.element,100,40);
        const hit = [8, 100, 245, 410].map(x => a.hit(x/512, 40/112));
        reveal.undo();
        states.push(alpha());
        hide.undo();
        states.push(alpha());
        const undone = await a.exportMask() === null;
        hide.redo();
        reveal.redo();
        a.setInverted(true);
        states.push(alpha());
        a.begin(brush, {x:245, y:40});
        a.flush();
        states.push(alpha());
        const extra = a.end();
        extra.undo();
        states.push(alpha());
        const mask = await decode(await a.exportMask());
        const normal = createOverlayPixels(image, mask);
        const loaded = [100,245,410].map(x => pixel(normal.element,x,40)[3]);
        let rejected = false;
        try { createOverlayPixels(await fixture(48, 48),mask); } catch { rejected = true; }
        a.dispose(); b.dispose(); normal.dispose();
        return {states, pristine, undone, isolated, restored, hit, loaded, rejected, bytes:hide.bytes};
    }""")
    initial = [0, 128, 255, 255, 255, 255]
    hidden = [0, 0, 0, 0, 0, 255]
    kept = [0, 128, 255, 0, 255, 0]
    assert result["states"] == [initial, [0] * 6, hidden, [0, 0, 0, 255, 0, 255], hidden, initial,
                                kept, [0, 128, 255, 255, 255, 0], kept], result
    assert result["restored"] == result["isolated"] == [22, 93, 189, 255]
    assert result["hit"] == [False, False, True, True]
    assert result["pristine"] and result["undone"] and result["rejected"] and result["bytes"] > 0
    assert result["loaded"] == [0, 255, 255]
    print("Overlay alpha, independent layers, hide/reveal, inversion and undo/redo PASS")

    # A thumbnail-size placement can map a few pixels of travel to a very
    # long segment. It must fill the visible portion even after re-entry.
    clipped = page.evaluate("""async () => {
        const {createOverlayPixels, brush, fixture, pixel} = window.fixture;
        const layer = createOverlayPixels(await fixture(512,112), null);
        layer.begin({...brush, size:10}, {x:400,y:40});
        layer.move({x:10000000,y:40});
        layer.move({x:5000000,y:40});
        layer.move({x:-8000000,y:40});
        layer.end();
        return [40, 123, 234, 487].map(x=>pixel(layer.element,x,40)[3]);
    }""")
    assert clipped == [0,0,0,0], clipped

    large = page.evaluate("""async () => {
        const {createOverlayPixels, brush, decode, fixture, pixel} = window.fixture;
        const width = 4201, height = 2101;
        const src = await fixture(width,height);
        const layer = createOverlayPixels(src,null);
        const ctx = layer.element.getContext('2d');
        const clear = ctx.clearRect.bind(ctx);
        const cleared = [];
        ctx.clearRect = (...args) => { cleared.push(args[2]*args[3]); clear(...args); };
        layer.begin(brush, {x:2040,y:1024});
        layer.move({x:2056,y:1024});
        layer.flush();
        const stroke = layer.end();
        const dirty = Math.max(...cleared, 0);
        const visible = () => layer.hit(2048/width,1024/height);
        const samples = [visible()];
        stroke.undo(); samples.push(visible());
        stroke.redo(); samples.push(visible());
        layer.begin({...brush, flow:.5}, {x:4194,y:2094});
        layer.end();
        const mask = await decode(await layer.exportMask());
        const coverage = [pixel(mask,8,8)[3],pixel(mask,32,32)[3],pixel(mask,2048,1024)[3],
            pixel(mask,4200,2100)[3]];
        const restored = createOverlayPixels(src,mask);
        samples.push(restored.hit(2048/width,1024/height));
        const out = {width:mask.naturalWidth, height:mask.naturalHeight, coverage, samples,
            preview:layer.element.width, dirty, bytes:stroke.bytes};
        layer.dispose(); restored.dispose();
        return out;
    }""")
    assert (large["width"], large["height"]) == (4201, 2101)
    assert large["coverage"] == [0, 0, 255, 128], large
    assert large["samples"] == [False, True, False, False]
    assert large["preview"] <= 2048 and large["dirty"] < 256 * 256
    assert large["bytes"] == 4 * 256 * 256 * 4
    print("Large-layer tile boundary, sparse update, soft alpha, edge pixels and PNG reload PASS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-dir", type=Path, default=Path(__file__).resolve().parents[1] / "web")
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        check(browser.new_page(), args.web_dir)


if __name__ == "__main__":
    main()
