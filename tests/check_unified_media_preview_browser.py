"""Exercise the actual media browser widget in Chrome with fixture-only files."""

from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright


WEB = Path(__file__).resolve().parents[1] / "web"
PREFIX = "/extensions/ComfyUI_Eagle_Suite/"
DIRECTORY = "C:/fixture-media"
SUBDIR = DIRECTORY + "/another-folder"
NEXT_DIRECTORY = DIRECTORY + "-new"
NEXT_FOLDER = NEXT_DIRECTORY + "/current-folder"
ITEMS = [
    {"id": str(index), "path": f"{DIRECTORY}/file-{index}.{ 'mp4' if index == 2 else 'png'}",
     "name": f"File {index}", "rel": f"file-{index}", "size": 12345,
     "type": "video" if index == 2 else "image"}
    for index in range(44)
]


def preview(width, height, color):
    data = BytesIO()
    Image.new("RGB", (width, height), color).save(data, format="PNG")
    return data.getvalue()


def install_fixture(page, defer=None):
    portrait = preview(80, 240, "#407dcc")
    landscape = preview(240, 80, "#cc8940")
    image_requests = []

    def respond(route, args, payload):
        if not defer or not defer(route, args, payload):
            route.fulfill(json=payload)

    def handle(route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        if path == "/":
            return route.fulfill(content_type="text/html", body=f"""<!doctype html>
                <div id="stage" style="width:max-content;margin:24px;transform:scale(.65);transform-origin:top left"></div>
                <script type="module">
                    import '{PREFIX}js/unified_media_browser.js';
                    class FixtureNode {{
                      constructor() {{
                        this.size = [960, 710];
                        this.widgets = Object.entries({{
                          directory: '{DIRECTORY}', view_mode: 'list', selection_data: '[]',
                        }}).map(([name, value]) => ({{name, value}}));
                      }}
                      addDOMWidget(name, type, element) {{
                        document.querySelector('#stage').appendChild(element);
                        return {{name, type, element}};
                      }}
                      setDirtyCanvas() {{}}
                    }}
                    await window.fixtureExtension.beforeRegisterNodeDef(FixtureNode, {{name:'UnifiedMediaBrowser'}});
                    window.fixtureNode = new FixtureNode();
                    window.fixtureNode.onNodeCreated();
                </script>""")
        if path == "/scripts/app.js":
            return route.fulfill(content_type="text/javascript", body="export const app = {registerExtension(ext) {window.fixtureExtension=ext}};")
        if path.startswith(PREFIX):
            return route.fulfill(path=str(WEB / path.removeprefix(PREFIX)))
        if path == "/unified_media_browser/authorize_root":
            return respond(route, request.post_data_json, {"success": True})
        if path == "/unified_media_browser/folders":
            directory = parse_qs(url.query)["directory"][0]
            folder = {"name": "Current folder", "path": NEXT_FOLDER} if directory == NEXT_DIRECTORY else {
                "name": "Another folder", "path": SUBDIR,
            }
            return respond(route, {"directory": directory}, {"success": True, "folders": [folder]})
        if path == "/unified_media_browser/list":
            args = request.post_data_json
            if args["directory"] == DIRECTORY:
                items = ITEMS
            elif args["directory"] == NEXT_DIRECTORY:
                items = [{**ITEMS[2], "id": "current", "path": NEXT_DIRECTORY + "/current.mp4", "name": "Current video"}]
            else:
                items = [
                    {**ITEMS[0], "id": "other", "path": SUBDIR + "/other.png", "name": "Other image"},
                    {**ITEMS[2], "id": "movie", "path": SUBDIR + "/movie.mp4", "name": "Other video"},
                ]
            items = [item for item in items if args["media_type"] in ("all", item["type"])]
            payload = {"success": True, "items": items, "total": len(items), "offset": 0, "has_more": False}
            return respond(route, args, payload)
        if path == "/unified_media_browser/thumbnail":
            query = parse_qs(url.query)
            file_path = query["path"][0]
            image_requests.append((file_path, query["size"][0]))
            return route.fulfill(content_type="image/png", body=portrait if file_path.endswith("0.png") else landscape)
        return route.abort()

    page.route("**/*", handle)
    return image_requests


def check_browser(page):
    images = install_fixture(page)
    page.goto("http://media-browser.test/", wait_until="domcontentloaded")
    root = page.locator(".umb-root")
    grid = root.locator(".umb-grid")
    rows = grid.locator(".umb-list-row")
    hovered = root.locator(".umb-hover-preview")
    expect(rows).to_have_count(len(ITEMS))
    posters = rows.locator("img")
    expect(posters).to_have_count(len(ITEMS))
    assert posters.evaluate_all("""images=>images.every(image=>image.loading==='lazy' && image.decoding==='async'
        && new URL(image.src).searchParams.get('size')==='96')""")
    assert all(size == "96" for _, size in images), images

    rows.nth(1).hover()
    rows.first.hover()
    expect(hovered).to_be_visible(timeout=3500)
    expect(hovered.locator("img")).to_have_js_property("naturalHeight", 240)
    assert [(path, size) for path, size in images if size == "256"] == [(ITEMS[0]["path"], "256")], images
    assert hovered.evaluate("""popup => {
        const a = popup.getBoundingClientRect(), b = popup.parentElement.getBoundingClientRect();
        return a.top >= b.top && a.left >= b.left && a.bottom <= b.bottom && a.right <= b.right;
    }""")
    page.mouse.move(8, 8)
    expect(hovered).to_have_count(0)

    rows.nth(2).hover()
    expect(hovered.locator("img")).to_have_js_property("naturalWidth", 240)
    expect(hovered.locator("video, audio")).to_have_count(0)
    assert [(path, size) for path, size in images if size == "256"][-1] == (ITEMS[2]["path"], "256"), images
    grid.evaluate("grid => grid.scrollTop=120")
    expect(hovered).to_have_count(0)

    mode = root.locator('[data-action="view-mode"]')
    mode.click()
    cards = grid.locator(".umb-card")
    expect(cards).to_have_count(len(ITEMS))
    grid.evaluate("grid => grid.scrollTop=0")
    portrait = cards.first.locator("img")
    expect(portrait).to_have_js_property("naturalHeight", 240)
    expect(portrait).to_have_css("object-fit", "contain")
    portrait_box = cards.first.locator(".umb-img-box").bounding_box()
    landscape_box = cards.nth(1).locator(".umb-img-box").bounding_box()
    assert portrait_box["height"] > landscape_box["height"], (portrait_box, landscape_box)

    mode.click()
    rows.first.hover()
    expect(hovered).to_be_visible()
    root.get_by_text("Another folder").click()
    expect(hovered).to_have_count(0)
    expect(rows).to_have_count(2)
    rows.first.hover()
    expect(hovered).to_be_visible()
    page.evaluate("() => window.fixtureNode.onRemoved()")
    expect(hovered).to_have_count(0)


def check_latest_list_request(page):
    pending = []
    hold = []

    def defer(route, args, payload):
        if hold and hold[0] == (args["directory"], args.get("media_type")):
            hold.pop()
            pending.append((route, payload))
            return True
        return False

    def release_latest_old_request():
        route, payload = pending.pop()
        route.fulfill(json=payload)

    install_fixture(page, defer)
    page.goto("http://media-browser.test/", wait_until="domcontentloaded")
    root = page.locator(".umb-root")
    rows = root.locator(".umb-list-row")
    names = rows.locator(".umb-list-name")
    hover = root.locator(".umb-hover-preview")
    expect(rows).to_have_count(len(ITEMS))
    rows.first.hover()
    expect(hover).to_be_visible()

    hold.append((DIRECTORY, "all"))
    root.locator('[data-action="show-all-files"]').click()
    expect(root.locator(".umb-loading")).to_be_visible()
    expect(hover).to_have_count(0)
    root.get_by_text("Another folder").click()
    try:
        expect(names).to_have_text(["Other image", "Other video"], timeout=2500)
    finally:
        release_latest_old_request()
    expect(names).to_have_text(["Other image", "Other video"])

    hold.append((SUBDIR, "image"))
    root.locator('[data-mode="image"]').click()
    expect(root.locator(".umb-loading")).to_be_visible()
    root.locator('[data-mode="video"]').click()
    try:
        expect(names).to_have_text(["Other video"], timeout=2500)
    finally:
        release_latest_old_request()
    expect(names).to_have_text(["Other video"])


def check_latest_root_request(page):
    requests = []
    hold = set()
    pending = {}

    def defer(route, args, payload):
        endpoint = urlsplit(route.request.url).path.rsplit("/", 1)[-1]
        key = endpoint, args["directory"]
        requests.append((key, args.get("media_type")))
        if key in hold:
            hold.remove(key)
            pending[key] = route, payload
            return True
        return False

    def release(key, error=False):
        route, payload = pending.pop(key)
        if error:
            payload = {"success": False, "error": "Stale authorization error"}
        route.fulfill(json=payload)

    install_fixture(page, defer)
    page.goto("http://media-browser.test/", wait_until="domcontentloaded")
    root = page.locator(".umb-root")
    names = root.locator(".umb-list-name")
    input_path = root.locator('[data-input="directory"]')

    def load(directory, endpoint):
        key = endpoint, directory
        hold.add(key)
        with page.expect_request(
            lambda req: urlsplit(req.url).path.endswith("/" + endpoint),
        ):
            input_path.fill(directory)
            root.locator('[data-action="load-dir"]').click()
        return key

    expect(names).to_have_count(len(ITEMS))
    old_folders = load(DIRECTORY, "folders")
    next_auth = load(NEXT_DIRECTORY, "authorize_root")
    root.locator('[data-mode="video"]').click()
    expect(root.locator(".umb-loading")).to_contain_text("正在验证媒体目录")
    assert not any(key == ("list", NEXT_DIRECTORY) for key, _ in requests)
    release(next_auth)
    expect(names).to_have_text(["Current video"])
    expect(root.get_by_text("Current folder")).to_be_visible()
    release(old_folders)
    expect(root.get_by_text("Another folder")).to_have_count(0)
    assert (("list", NEXT_DIRECTORY), "video") in requests

    old_auth = load(DIRECTORY, "authorize_root")
    with page.expect_request(lambda req: req.url.endswith("/list") and req.post_data_json["directory"] == NEXT_DIRECTORY):
        input_path.fill(NEXT_DIRECTORY)
        root.locator('[data-action="load-dir"]').click()
    expect(names).to_have_text(["Current video"])
    release(old_auth, error=True)
    expect(names).to_have_text(["Current video"])
    expect(root.get_by_text("Stale authorization error")).to_have_count(0)


if __name__ == "__main__":
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        check_browser(browser.new_page(viewport={"width": 1000, "height": 700}))
        check_latest_list_request(browser.new_page(viewport={"width": 1000, "height": 700}))
        check_latest_root_request(browser.new_page(viewport={"width": 1000, "height": 700}))
    print("Media previews: verified lazy hover, image aspect, zoom bounds and latest root/folder/filter requests.")
