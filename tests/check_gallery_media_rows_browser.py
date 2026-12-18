"""Native Classic/Nodes2 regression for overlapping mixed-size media rows."""
import argparse
import ast
import json
import re
from pathlib import Path
from io import BytesIO
import wave
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import ROOT, EAGLE_PREFIX, install_fixture
from check_unified_media_preview_browser import preview

ORIGIN = "http://127.0.0.1:8189"
ITEMS = [
    {"id": str(index), "name": f"Mixed image {index}", "path": f"C:/fixture-mixed/{index}.png",
     "rel": f"{index}.png", "size": 12000, "type": "image",
     "width": 80 if index % 3 == 0 else 320 if index % 3 == 1 else 128,
     "height": 320 if index % 3 == 0 else 80 if index % 3 == 1 else 128}
    for index in range(34)
]


def definitions():
    result = {}
    for name, filename in [("EagleGalleryNode", "eagle_gallery.py"), ("UnifiedMediaBrowser", "unified_media_browser.py")]:
        module = ast.parse((ROOT / "eagle_suite" / filename).read_text(encoding="utf-8-sig"))
        node = next(item for item in module.body if isinstance(item, ast.ClassDef) and item.name == name)
        method = next(item for item in node.body if isinstance(item, ast.FunctionDef) and item.name == "INPUT_TYPES")
        inputs = ast.literal_eval(next(item.value for item in method.body if isinstance(item, ast.Return)))
        fields = {item.targets[0].id: ast.literal_eval(item.value) for item in node.body
                  if isinstance(item, ast.Assign) and isinstance(item.targets[0], ast.Name)
                  and item.targets[0].id in ("RETURN_TYPES", "RETURN_NAMES", "OUTPUT_IS_LIST", "CATEGORY", "OUTPUT_NODE")}
        result[name] = {"name": name, "display_name": name, "description": "", "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
                        "input": inputs, "input_order": {key: list(value) for key, value in inputs.items()},
                        "output": fields["RETURN_TYPES"], "output_name": fields["RETURN_NAMES"],
                        "output_is_list": fields["OUTPUT_IS_LIST"], "category": fields["CATEGORY"],
                        "output_node": fields.get("OUTPUT_NODE", False)}
    result["EagleAudioList"] = {"name":"EagleAudioList", "display_name":"EagleAudioList", "description":"", "python_module":"custom_nodes.ComfyUI_Eagle_Suite",
        "input":{"required":{},"optional":{"directory":["STRING",{"default":""}]}},
        "input_order":{"required":[],"optional":["directory"]},
        "output":["AUDIO"],"output_name":["audio"],"output_is_list":[False],"category":"Eagle","output_node":False}
    return result


def fixture(page, modern, frontend):
    install_fixture(page, ORIGIN, modern, False, "legacy", frontend)
    page.route("**/extensions", lambda route: route.fulfill(json=[EAGLE_PREFIX + "js/eagle_gallery.js", EAGLE_PREFIX + "js/unified_media_browser.js", EAGLE_PREFIX + "js/audio_browser.js"]))
    page.route("**/object_info", lambda route: route.fulfill(json=definitions()))
    page.route("**/system_stats", lambda route: route.fulfill(json={"system":{"os":"nt","comfyui_version":"0.46.4","python_version":"3.12","argv":[]},"devices":[]}))
    page.route("**/experiment/models", lambda route: route.fulfill(json=[]))
    page.route(re.compile(r"/(?:api/)?jobs(?:\?|$)"), lambda route: route.fulfill(json={"jobs":[],"pagination":{"offset":0,"limit":200,"total":0,"has_more":False}}))
    images = [preview(80, 320, "#5b7cc7"), preview(320, 80, "#b67a4b"), preview(128, 128, "#6ba35c")]

    def thumbnail(route):
        query = parse_qs(urlsplit(route.request.url).query)
        raw = query.get("id", query.get("path", ["0"]))[0].replace("\\", "/").rsplit("/", 1)[-1].split(".")[0]
        index = int(raw) if raw.isdigit() else 0
        route.fulfill(content_type="image/png", body=images[index % 3])

    page.route("**/eagle_gallery/**", lambda route: thumbnail(route) if "/thumbnail?" in route.request.url else route.fulfill(json=
        {"success": True, "items": ITEMS[:33], "total": 33} if route.request.url.endswith("/items") else
        {"success": True, "folders": [], "settings": {}, "selections": [], "tags": []}))
    page.route("**/unified_media_browser/**", lambda route: thumbnail(route) if "/thumbnail?" in route.request.url else route.fulfill(json=
        {"success": True, "items": ITEMS, "total": len(ITEMS), "has_more": False, "folders": []}))
    audio = BytesIO()
    with wave.open(audio, "wb") as writer:
        writer.setnchannels(1); writer.setsampwidth(2); writer.setframerate(8000); writer.writeframes(b"\0\0" * 800)
    page.route("**/EagleAudioList/**", lambda route: route.fulfill(content_type="audio/wav", body=audio.getvalue()) if "/stream?" in route.request.url else
        route.fulfill(content_type="image/png", body=images[2]) if "/thumbnail?" in route.request.url else route.fulfill(json={"success":True,"folders":[],"items":[],"total":0,"has_more":False}))


def measurements(page):
    return page.evaluate("""() => ['.g-wrap','.umb-grid'].map(selector => {
        const grid = selector === '.g-wrap' ? document.querySelector(selector) : window.mediaRowProbe.container.querySelector(selector), rect = grid.getBoundingClientRect();
        const cardClass = selector === '.g-wrap' ? '.g-card' : '.umb-card';
        const cards = [...grid.querySelectorAll(cardClass)].map((card, index) => {
            const r = card.getBoundingClientRect(), image = card.querySelector('img'), box = image.getBoundingClientRect();
            const imageBox = image.parentElement.getBoundingClientRect();
            return {index, left:r.left, right:r.right, top:r.top, bottom:r.bottom, height:r.height,
                    imgTop:box.top, imgBottom:box.bottom, imgBoxTop:imageBox.top, imgBoxBottom:imageBox.bottom,
                    objectFit:getComputedStyle(image).objectFit};
        });
        const ancestors=[];
        for(let node=grid.parentElement;node&&ancestors.length<5;node=node.parentElement){
            const style=getComputedStyle(node);ancestors.push({class:node.className,height:node.clientHeight,cssHeight:style.height,display:style.display,flex:style.flex,minHeight:style.minHeight});
        }
        return {selector, width:rect.width, height:rect.height, clientHeight:grid.clientHeight, scrollHeight:grid.scrollHeight, ancestors,
                rows:getComputedStyle(grid).gridTemplateRows, cards};
    })""")


def assert_rows(data):
    for grid in data:
        cards = grid["cards"]
        assert len(cards) >= 33, grid
        for index, card in enumerate(cards):
            assert card["height"] >= 45, ("collapsed card", grid["selector"], card, grid["rows"])
            assert card["objectFit"] == "contain", ("thumbnail should show the full image", grid["selector"], card)
            assert card["imgTop"] >= card["imgBoxTop"] - .75 and card["imgBottom"] <= card["imgBoxBottom"] + .75, (
                "image overflows and is cropped by its preview box", grid["selector"], card, grid["rows"])
            for later in cards[index + 1:]:
                same_column = min(card["right"], later["right"]) - max(card["left"], later["left"]) > 5
                if same_column:
                    assert card["bottom"] <= later["top"] + .75, ("overlapping rows", grid["selector"], card, later, grid["rows"])
        assert grid["scrollHeight"] > grid["clientHeight"] + 60, ("list should scroll", grid["selector"], grid["clientHeight"], grid["scrollHeight"], grid["ancestors"])


def run_case(browser, frontend, modern, artifacts, audio_order):
    context = browser.new_context(viewport={"width": 2100, "height": 1350})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    fixture(page, modern, frontend)
    try:
        page.goto(ORIGIN, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("!!window.LiteGraph?.registered_node_types?.EagleGalleryNode && !!window.LiteGraph?.registered_node_types?.UnifiedMediaBrowser && !!window.LiteGraph?.registered_node_types?.EagleAudioList", timeout=60000)
        ids = page.evaluate("""audioOrder => {
            const app = window.comfyAPI.app.app; app.graph.clear();
            const audio = () => {const node=window.LiteGraph.createNode('EagleAudioList');node.pos=[30,2000];app.graph.add(node);window.audioRowNodeId=node.id;};
            if (audioOrder==='before') audio();
            const nodes = ['EagleGalleryNode', 'UnifiedMediaBrowser'].map((type,index) => {
                const node = window.LiteGraph.createNode(type); node.pos=[30+index*1200,80]; app.graph.add(node); node.setSize([1100,1000]);
                if (type==='UnifiedMediaBrowser') {node.widgets.find(w=>w.name==='directory').value='C:/fixture-mixed';node._umbApp.reloadStateFromNode();window.mediaRowProbe=node._umbApp;}
                return node.id;
            });
            if (audioOrder==='after') audio();
            app.canvas.ds.scale=.75;app.canvas.ds.offset=[15,15];app.canvas.setDirty(true,true);return nodes;
        }""", audio_order)
        expect(page.locator(".g-card")).to_have_count(33, timeout=30000)
        expect(page.locator(".umb-card")).to_have_count(34, timeout=30000)
        page.locator(".g-wrap img,.umb-grid img").evaluate_all("images => images.forEach(image=>image.loading='eager')")
        page.wait_for_function("[...document.querySelectorAll('.g-wrap img,.umb-grid img')].every(image=>image.complete&&image.naturalWidth>0)")
        for width, height, zoom in [(1100, 1000, .75), (720, 660, .75), (1100, 1250, .7), (780, 900, 1.0)]:
            page.evaluate("""({ids,width,height,zoom})=>{
                const app=window.comfyAPI.app.app;
                ids.forEach(id=>{const node=app.graph.getNodeById(id);node.setSize([width,height]);node.onResize?.([width,height]);});
                app.canvas.ds.scale=zoom;app.canvas.setDirty(true,true);
            }""", {"ids": ids, "width": width, "height": height, "zoom": zoom})
            page.wait_for_timeout(150)
            data = measurements(page)
            try:
                for grid in reversed(data):
                    assert_rows([grid])
                if artifacts and width == 1100 and height == 1000:
                    artifacts.mkdir(parents=True, exist_ok=True)
                    mode = ("nodes2" if modern else "classic") + "-audio-" + audio_order
                    page.screenshot(path=str(artifacts / f"gallery-media-{mode}-fixed.png"))
            except AssertionError:
                if artifacts:
                    artifacts.mkdir(parents=True, exist_ok=True)
                    mode = ("nodes2" if modern else "classic") + "-audio-" + audio_order
                    (artifacts / f"gallery-media-{mode}-{width}-{height}.json").write_text(json.dumps(data, indent=2), encoding="utf-8")
                    page.screenshot(path=str(artifacts / f"gallery-media-{mode}-{width}-{height}.png"))
                raise
        page.evaluate("""ids => {
            const app=window.comfyAPI.app.app;
            ids.forEach(id=>app.graph.getNodeById(id).pos=[3000,2000]);
            const node=app.graph.getNodeById(window.audioRowNodeId);node.pos=[80,80];node.setSize([1000,720]);node.onResize?.([1000,720]);
            node._abApp.state.items=[0,1].map(index=>({id:'audio-'+index,path:'C:/fixture-audio/'+index+'.wav',name:'Audio '+index,rel:index+'.wav',size:1600,duration:.1}));
            node._abApp.state.viewMode='grid';node._abApp.state.total=2;node._abApp.renderItems();node._abApp.renderSelected();
            app.canvas.ds.scale=.8;app.canvas.setDirty(true,true);
        }""", ids)
        expect(page.locator(".aub-card")).to_have_count(2)
        page.locator(".aub-card-info").first.click()
        expect(page.locator(".aub-sel-item")).to_have_count(1)
        page.locator(".aub-play-btn").first.click()
        expect(page.locator("audio.aub-player")).to_have_attribute("src", re.compile("/EagleAudioList/stream\\?path="))
        page.wait_for_function("document.querySelector('audio.aub-player')?.readyState >= 1")
        expect(page.locator(".aub-sel-item")).to_have_count(1)
        assert not errors, errors
        print(("Nodes 2.0" if modern else "Classic") + f" (audio {audio_order}): 33/34 mixed cards keep nonoverlapping rows at four sizes/zooms; audio selection and player metadata passed", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path)
    args = parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            for audio_order in ("before", "after"):
                run_case(browser, args.frontend_dir, modern, args.artifacts, audio_order)
