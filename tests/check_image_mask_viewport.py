"""Exercise navigation, painting and same-source refreshes in Chrome without a ComfyUI server."""

import argparse
import io
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from PIL import Image
from playwright.sync_api import sync_playwright


WEB = Path(__file__).resolve().parents[1] / "web"
ORIGIN = "http://editor.test"


def source_png(size):
    with Image.new("RGBA", size, "#415d78") as image, io.BytesIO() as data:
        # The first row checks that the initial mask retains every inverted alpha value.
        for alpha in range(256):
            image.putpixel((alpha, 0), (32, 48, 70, alpha))
        image.save(data, "PNG", compress_level=1)
        return data.getvalue()


def mount(page, web, size):
    original = source_png(size)
    other = source_png((400, 300))
    modules = {src.name: src.read_bytes() for src in (web / "js").glob("*.js")
               if src.name.startswith("image_mask_") or src.name in ("node_scroll.js", "review_gate_flow.js")}

    def fixture(route):
        url = urlparse(route.request.url)
        if url.path == "/":
            route.fulfill(content_type="text/html", body='<main style="width:900px;height:670px"></main>')
        elif url.path == "/scripts/app.js":
            route.fulfill(content_type="text/javascript", body="""export const app = {
                registerExtension(ext) {
                    if (ext.name === 'EagleSuite.ImageMaskEditor') window.extension = ext;
                }
            };""")
        elif url.path == "/scripts/api.js":
            route.fulfill(content_type="text/javascript", body="export const api = {apiURL: path => path};")
        elif url.path.startswith("/extensions/eagle/js/"):
            route.fulfill(content_type="text/javascript", body=modules[Path(url.path).name])
        elif url.path == "/view":
            name = parse_qs(url.query)["filename"][0]
            route.fulfill(content_type="image/png", body=other if name == "other.png" else original)
        else:
            route.abort()

    page.route("**/*", fixture)
    page.goto(ORIGIN)
    page.evaluate("""async () => {
        await import('/extensions/eagle/js/image_mask_editor.js');
        class Node {
            inputs = [{name: 'image_input', link: 7}];
            widgets = Object.entries({
                image: '', edit_layers: '', editor_request: '', editor_adjustments: '',
                sam_prompt: '', sam_auto: false, '尺寸模式': '限制长边', '最长边': 2048
            }).map(([name, value]) => ({name, value}));
            setSize() {}
            addDOMWidget(name, type, root) { document.querySelector('main').append(root); }
        }
        // Measure event-to-frame delay for diagnostics only. Machines vary substantially.
        window.timings = {};
        function measure(event) {
            if (event.type === 'pointerdown' && (event.button !== 0 || event.target !== view.stage)) return;
            const key = event.type === 'wheel' ? 'wheel' : 'brush';
            if (key in timings) return;
            const start = performance.now();
            requestAnimationFrame(() => timings[key] = Math.round(performance.now() - start));
        }
        window.addEventListener('wheel', measure, true);
        window.addEventListener('pointerdown', measure, true);
        extension.init();
        await extension.beforeRegisterNodeDef(Node, {name: 'EagleImageMaskEditor'});
        window.node = new Node();
        node.onNodeCreated();
        window.view = node._eagleImageMaskEditor;
        window.preview = (id, filename) => node.onExecuted({eagle_image_editor: [{
            source: 'linked:' + id.repeat(64),
            image: {type:'temp', subfolder:'eagle_image_editor', filename}
        }]});
        preview('a', 'first.png');
    }""")
    page.wait_for_function("view.ready")


def snapshot(page):
    return page.evaluate("""async () => {
        await view.activation;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect = element => {
            const {x,y,width,height} = element.getBoundingClientRect();
            return [x,y,width,height];
        };
        const surface = view.surface;
        return {
            viewport: [view.zoom, view.panX, view.panY],
            stage: rect(view.stage), picture: rect(view.picture), active: !!surface,
            undo: surface?.undoStack.length, dirty: surface?.dirtyLayers.has('mask'),
            alpha: surface?.contexts.mask.getImageData(surface.width/2, surface.height/2, 1, 1).data[3]
        };
    }""")


def center(rect):
    x, y, width, height = rect
    return round(x + width / 2), round(y + height / 2)


def run(page, web, size):
    mount(page, web, size)
    initial = snapshot(page)
    x, y = center(initial["stage"])
    page.mouse.move(x, y)
    page.mouse.wheel(0, -100)
    page.wait_for_function("view.zoom > 1")
    zoomed = snapshot(page)
    page.mouse.down(button="middle")
    page.mouse.move(x + 19, y - 13, steps=3)
    page.mouse.up(button="middle")
    panned = snapshot(page)
    x, y = center(panned["picture"])
    page.mouse.click(x, y)
    painted = snapshot(page)
    timings = page.evaluate("timings")
    print(f"{size[0]}x{size[1]} first wheel {timings['wheel']} ms, first brush {timings['brush']} ms")
    assert not zoomed["active"] and not panned["active"], "Navigation allocated the editing canvases"
    assert zoomed["viewport"][1:] != panned["viewport"][1:], "Middle-button pan did not move the image"
    assert painted["viewport"] == panned["viewport"] and painted["picture"] == panned["picture"]
    assert painted["alpha"] > 240 and painted["undo"] == 1 and painted["dirty"], painted
    assert page.evaluate("""() => {
        const pixels = view.surface.contexts.mask.getImageData(0, 0, 256, 1).data;
        return Array.from({length:256}, (_, i) => pixels[4*i+3]).every((a,i) => a === 255-i);
    }"""), "The first brush activation changed source transparency"

    page.keyboard.press("i")
    page.mouse.click(x, y)
    picked = snapshot(page)
    assert "#415D78" in page.locator(".eime-status").inner_text()
    assert picked["stage"] == painted["stage"] and picked["picture"] == painted["picture"], picked
    page.keyboard.press("b")

    # An empty string and a manifest with no layer paths describe the same input.
    page.evaluate("""() => {
        const widget = view.layersWidget;
        const old = widget.value;
        widget.value = JSON.stringify({source: view.filename});
        node.onWidgetChanged(widget.name, widget.value, old, widget);
    }""")
    refreshed = snapshot(page)
    assert refreshed == painted, ("Equivalent layer manifest lost the edit", refreshed, painted)
    page.evaluate("preview('a', 'new-temp-path.png')")
    page.wait_for_function("view.ready")
    refreshed = snapshot(page)
    assert refreshed == painted, ("A new temp path lost the edit", refreshed, painted)
    page.keyboard.press("Control+z")
    assert snapshot(page)["alpha"] == 0
    page.keyboard.press("Control+y")
    assert snapshot(page) == painted

    # Rendering the mask preview requires a pixel readback. A tool change alone
    # must not repeat that work, but editing/undoing the mask must refresh it.
    page.evaluate("""() => {
        const context = view.effectMask.getContext('2d', {willReadFrequently: true});
        const read = context.getImageData.bind(context);
        window.previewAlpha = () => read(view.effectMask.width / 2, view.effectMask.height / 2, 1, 1).data[3];
        window.readbacks = 0;
        context.getImageData = (...args) => { readbacks++; return read(...args); };
        view.adjustments.feather = 4;
    }""")
    page.keyboard.press("e")
    page.wait_for_function("window.readbacks === 1 && view.effectVisible")
    page.keyboard.press("b")
    assert snapshot(page) == painted
    assert page.evaluate("window.readbacks") == 1
    page.keyboard.press("Control+z")
    page.wait_for_function("window.readbacks === 2 && (!view.effectVisible || previewAlpha() === 0)", timeout=3500)
    page.keyboard.press("Control+y")
    page.wait_for_function("window.readbacks === 3 && view.effectVisible && previewAlpha() > 0", timeout=3500)
    assert snapshot(page) == painted

    # Discard the draft explicitly so a genuine source change is permitted.
    page.evaluate("view.exit.click()")
    closed = snapshot(page)
    page.mouse.move(*center(closed["stage"]))
    page.mouse.wheel(0, -100)
    page.wait_for_function("previous => view.zoom > previous", arg=closed["viewport"][0])
    page.evaluate("preview('b', 'other.png')")
    page.wait_for_function("view.ready && view.base.naturalWidth === 400")
    switched = snapshot(page)
    assert switched["viewport"] == [1, 0, 0] and not switched["active"], switched
    page.get_by_role("button", name="适合窗口", exact=True).click()
    assert snapshot(page)["active"], "Explicit fit must still open the editable layers"
    print("Navigation, mask alpha, picker layout, same-source refresh, undo/redo and new source fit PASS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-dir", type=Path, default=WEB)
    parser.add_argument("--large", action="store_true", help="Exercise a 6144x7968 PNG instead of 512x664")
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        run(browser.new_page(), args.web_dir, (6144, 7968) if args.large else (512, 664))


if __name__ == "__main__":
    main()
