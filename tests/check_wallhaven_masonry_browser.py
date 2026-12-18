"""Verify uncropped wallpaper previews with a synthetic Wallhaven service."""

import argparse
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from check_gallery_browser_layout import EAGLE_PREFIX, install_fixture


BASE_URL = "http://127.0.0.1:8189"
NODE = "WallhavenGalleryNode"
NODE_INPUTS = {"required": {}, "optional": {
    "bypass_image": ["IMAGE", {"forceInput": True}],
    "selection_data": ["STRING", {"default": "{}", "multiline": False}],
}}
NODE_DEFINITION = {
    "name": NODE, "display_name": "Wallhaven Gallery", "description": "",
    "python_module": "custom_nodes.ComfyUI_Eagle_Suite",
    "input": NODE_INPUTS, "input_order": {key: list(values) for key, values in NODE_INPUTS.items()},
    "output": ["IMAGE", "STRING", "STRING"], "output_name": ["images", "tags", "selection_data"],
    "output_is_list": [True, True, False], "output_node": False, "category": "Eagle",
}


def wallpaper(number, width, height, has_original=True):
    identifier = f"ab{number:04x}"
    thumbnails = {"small": f"https://th.wallhaven.cc/small/ab/{identifier}.jpg",
                  "large": f"https://th.wallhaven.cc/lg/ab/{identifier}.jpg"}
    if has_original:
        thumbnails["original"] = f"https://th.wallhaven.cc/orig/ab/{identifier}.jpg"
    return {
        "id": identifier, "dimension_x": width, "dimension_y": height,
        "resolution": f"{width}x{height}", "ratio": str(width / height),
        "path": f"https://w.wallhaven.cc/full/ab/wallhaven-{identifier}.jpg", "thumbs": thumbnails,
        "favorites": number, "purity": "sfw",
    }


class WallhavenFixture:
    def __init__(self, page):
        self.first_page = [
            wallpaper(number, width, height, has_original=number != 3)
            for number, (width, height) in enumerate([
                (360, 640), (640, 360), (480, 480), (480, 720),
                (600, 360), (420, 680), (360, 640), (680, 360),
                (720, 480), (320, 760), (480, 480), (480, 640),
            ])
        ]
        self.second_page = [wallpaper(25, 520, 340), wallpaper(26, 360, 680)]
        self.images = {}
        for item in self.first_page + self.second_page:
            ratio = (item["dimension_x"], item["dimension_y"])
            self.images[item["path"]] = ratio
            for kind, url in item["thumbs"].items():
                self.images[url] = ratio if kind == "original" else (240, 135)
        self.unavailable_preview = self.first_page[2]["thumbs"]["original"]
        self.searches = []
        page.route(re.compile(r"/(?:api/)?extensions$"), lambda route: route.fulfill(
            json=[EAGLE_PREFIX + "js/wallhaven_gallery.js"],
        ))
        page.route(re.compile(r"/(?:api/)?object_info$"), lambda route: route.fulfill(
            json={NODE: NODE_DEFINITION},
        ))
        page.route("**/wallhaven_gallery/search?*", self.search)
        page.route("**/wallhaven_gallery/image_proxy?*", self.image)

    def search(self, route):
        params = parse_qs(urlsplit(route.request.url).query)
        self.searches.append(params)
        current = int(params["page"][0])
        route.fulfill(json={
            "data": self.first_page if current == 1 else self.second_page,
            "meta": {"current_page": current, "last_page": 2, "total": 26},
        })

    def image(self, route):
        source = parse_qs(urlsplit(route.request.url).query)["url"][0]
        size = self.images.get(source)
        if size is None or source == self.unavailable_preview:
            return route.fulfill(status=404)
        width, height = size
        route.fulfill(content_type="image/svg+xml", body=(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">'
            '<rect width="100%" height="100%" fill="#157a82"/>'
            '<path d="M0,0 L100,0 L0,100 Z" fill="#ffe972"/>'
            '</svg>'
        ))


def image_geometry(locator):
    return locator.evaluate("""image => ({
      fit: getComputedStyle(image).objectFit,
      originalRatio: image.naturalWidth / image.naturalHeight,
      source: new URL(image.currentSrc).searchParams.get('url')
    })""")


def get_layout(gallery):
    return gallery.locator(".whg-thumb").evaluate_all("""cards => cards.map(card => {
      const {x, y, width, height} = card.getBoundingClientRect();
      return {x: Math.round(x), y, width, height};
    })""")


def check_stack(cards):
    columns = {}
    for card in cards:
        columns.setdefault(card["x"], []).append(card)
    assert len(columns) > 1, columns
    assert len({round(card["height"]) for card in cards}) >= 3, cards
    stacked = 0
    for column in columns.values():
        column.sort(key=lambda card: card["y"])
        for above, below in zip(column, column[1:]):
            gap = below["y"] - above["y"] - above["height"]
            assert 0 <= gap <= 12, (gap, above, below)
            stacked += 1
    assert stacked, columns
    assert len({round(column[1]["y"]) for column in columns.values() if len(column) > 1}) > 1, columns
    return len(columns)


def run_case(browser, frontend, modern, artifacts):
    with browser.new_context(viewport={"width": 1660, "height": 1060}) as context:
        page = context.new_page()
        page.set_default_timeout(12000)
        install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
        fixture = WallhavenFixture(page)
        page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("Boolean(window.LiteGraph?.registered_node_types?.WallhavenGalleryNode)", timeout=60000)
        page.evaluate("""() => {
          const app = window.comfyAPI.app.app;
          app.graph.clear();
          const node = LiteGraph.createNode('WallhavenGalleryNode');
          node.pos = [55, 65];
          app.graph.add(node);
          node.setSize([1120, 920]);
          app.canvas.ds.offset = [10, 20];
          app.canvas.ds.scale = 1;
          app.canvas.setDirty(true, true);
        }""")
        gallery = page.locator(".whg-root")
        expect(gallery.locator(".whg-masonry")).to_be_visible()
        expect(gallery.locator(".whg-thumb")).to_have_count(len(fixture.first_page))
        portrait, landscape = fixture.first_page[:2]
        portrait_card = gallery.locator(f'.whg-thumb[data-wallpaper-id="{portrait["id"]}"]')
        landscape_card = gallery.locator(f'.whg-thumb[data-wallpaper-id="{landscape["id"]}"]')
        for item, card in [(portrait, portrait_card), (landscape, landscape_card)]:
            image = card.locator("img")
            expect(image).to_have_js_property("naturalWidth", item["dimension_x"])
            geometry = image_geometry(image)
            assert geometry["fit"] == "contain", geometry
            assert abs(geometry["originalRatio"] - item["dimension_x"] / item["dimension_y"]) < .01, geometry
            assert geometry["source"] == item["thumbs"]["original"], geometry
        for fallback in fixture.first_page[2:4]:
            selector = f'.whg-thumb[data-wallpaper-id="{fallback["id"]}"] img'
            image = gallery.locator(selector)
            expect(image).to_have_js_property("naturalWidth", fallback["dimension_x"])
            assert image_geometry(image)["source"] == fallback["path"]
        assert portrait_card.bounding_box()["height"] > landscape_card.bounding_box()["height"] * 2
        original_columns = check_stack(get_layout(gallery))

        portrait_card.click()
        selected = gallery.locator(".whg-preview-thumb img")
        expect(selected).to_have_count(1)
        expect(selected).to_have_js_property("naturalHeight", portrait["dimension_y"])
        assert image_geometry(selected)["fit"] == "contain"
        assert image_geometry(selected)["source"] == portrait["thumbs"]["original"]
        saved = page.evaluate("""() => JSON.parse(window.comfyAPI.app.app.graph._nodes[0].widgets
          .find(widget => widget.name === 'selection_data').value)""")["selections"][0]
        assert saved["wallpaper_id"] == portrait["id"] and saved["image_url"] == portrait["path"], saved

        if artifacts:
            page.screenshot(path=artifacts / f"{'nodes2' if modern else 'classic'}.png")

        page.evaluate("""() => window.comfyAPI.app.app.graph._nodes[0].setSize([660, 920])""")
        page.wait_for_function("""previous => new Set([...document.querySelectorAll('.whg-thumb')]
          .map(card => Math.round(card.getBoundingClientRect().x))).size < previous""", arg=original_columns)
        assert check_stack(get_layout(gallery)) < original_columns

        gallery.get_by_role("button", name=re.compile("下一页")).click()
        expect(gallery.locator(".whg-pageinfo")).to_contain_text(re.compile(r"2\s*/\s*2"))
        expect(gallery.locator(".whg-thumb")).to_have_count(len(fixture.second_page))
        expect(selected).to_have_count(1)
        assert fixture.searches[-1]["page"] == ["2"], fixture.searches
        gallery.get_by_role("button", name=re.compile("上一页")).click()
        expect(portrait_card).to_have_class(re.compile(r"\bselected\b"))

        legacy = {"selections": [{
            "id": landscape["id"], "wallpaper_id": landscape["id"],
            "image_url": landscape["path"], "thumb_url": landscape["thumbs"]["small"],
            "resolution": landscape["resolution"], "tags": "",
        }]}
        page.evaluate("""async selection => {
          const app = window.comfyAPI.app.app;
          app.graph._nodes[0].widgets.find(widget => widget.name === 'selection_data').value = selection;
          await app.loadGraphData(app.graph.serialize());
        }""", json.dumps(legacy))
        expect(selected).to_have_count(1)
        expect(selected).to_have_js_property("naturalWidth", landscape["dimension_x"])
        assert image_geometry(selected)["fit"] == "contain"
        assert image_geometry(selected)["source"] == landscape["path"]
        expect(landscape_card).to_have_class(re.compile(r"\bselected\b"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path)
    args = parser.parse_args()
    if args.artifacts:
        args.artifacts.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        for modern in (False, True):
            run_case(browser, args.frontend_dir, modern, args.artifacts)
    print("Wallhaven masonry passed in classic and Nodes 2.0")
