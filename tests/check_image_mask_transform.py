"""Verify layer selection, resizing and rotation through a scaled Chrome viewport."""

import math
from pathlib import Path

from playwright.sync_api import sync_playwright


MODULE = Path(__file__).resolve().parents[1] / "web" / "js" / "image_mask_transform.js"


def mount(page):
    page.set_content("""
        <style>
            main {position:relative; width:600px; height:400px; overflow:hidden; touch-action:none;
                  transform-origin:0 0; transform:scale(.75)}
            #planes {position:absolute; inset:0; pointer-events:none}
        </style>
        <main tabindex="0"><div id="planes"></div></main>
    """)
    source = MODULE.read_text(encoding="utf8")
    page.add_script_tag(type="module", content=source + """
        const stage = document.querySelector('main');
        const planes = document.querySelector('#planes');
        const view = {stage, planes, base:{naturalWidth:1200, naturalHeight:800}};
        window.state = {active:true, selected:null, commits:[], passed:[], items:[
            {x:100,y:100,width:700,height:600,rotation:0,visible:true},
            {x:350,y:200,width:500,height:400,rotation:0,visible:true},
        ]};
        const api = {
            point(event) {
                const r = stage.getBoundingClientRect();
                const dx = (event.clientX-r.left)*1200/r.width-600;
                const dy = (event.clientY-r.top)*800/r.height-400;
                return state.flip ? {x:600-dy,y:400-dx} : {x:600+dx,y:400+dy};
            },
            active:()=>state.active, items:()=>state.items, selected:()=>state.selected,
            hit:(item, u, v)=>item !== state.items[1] || u > .15,
            select:item=>{state.selected=item},
            change:(item,patch)=>{Object.assign(item,patch)},
            commit:(item,before)=>{state.commits.push(before)},
        };
        window.controls = createLayerTransform(view,api);
        stage.addEventListener("pointerdown", event=>state.passed.push(event.button));
        controls.refresh();
    """)
    page.wait_for_function("!!window.controls")


def center(page, handle):
    box = page.locator(f".eime-layer-transform [data-handle={handle}]").bounding_box()
    assert box and box["width"] > 0
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def drag(page, start, end):
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=3)
    page.mouse.up()


def check_selection(page):
    # Transparent left edge of the top layer exposes the one beneath.
    page.mouse.click(158, 158)
    assert page.evaluate("state.selected === state.items[0]")
    page.mouse.click(430, 290)
    assert page.evaluate("state.selected === null")
    drag(page, (233, 158), (263, 173))
    assert page.evaluate("state.selected === state.items[1]")
    assert page.evaluate("state.commits") == [{"x": 350, "y": 200, "width": 500, "height": 400, "rotation": 0}]
    assert page.evaluate("[state.selected.x, state.selected.y]") == [430, 240]
    page.mouse.down()
    page.mouse.move(280, 190)
    page.wait_for_function("state.selected.x > 430")
    page.evaluate("controls.cancel()")
    page.mouse.up()
    assert page.evaluate("[state.selected.x, state.commits.length]") == [430, 1]
    page.evaluate("state.selected.locked = true; controls.refresh()")
    drag(page, (263, 173), (310, 200))
    assert page.evaluate("[state.selected.x, state.commits.length]") == [430, 1]
    page.mouse.click(263, 173, button="middle")
    page.evaluate("state.active=false; controls.refresh()")
    page.mouse.click(263, 173)
    assert page.evaluate("state.passed") == [1, 0]


def check_resize(page):
    page.evaluate("""() => {
        state.flip = state.active = true;
        document.querySelector('#planes').style.transform = 'rotate(90deg) scaleX(-1)';
    }""")
    for handle, opposite in zip(("n", "ne", "e", "se", "s", "sw", "w", "nw"),
                                ("s", "sw", "w", "nw", "n", "ne", "e", "se")):
        page.evaluate("""() => {
            Object.assign(state.selected, {x:400,y:300,width:400,height:200,rotation:30,
                locked:false,ratioLocked:true});
            controls.refresh();
        }""")
        fixed = center(page, opposite)
        start = center(page, handle)
        drag(page, start, tuple(x + (x - a) * .2 for x, a in zip(start, fixed)))
        item = page.evaluate("state.selected")
        assert abs(item["width"] - 480) < 1, (handle, item)
        assert math.isclose(item["width"], item["height"] * 2)
        assert math.dist(center(page, opposite), fixed) < .1, (handle, item)
    assert page.evaluate("state.commits.length") == 9
    page.evaluate("state.selected.ratioLocked=false; controls.refresh()")
    fixed = center(page, "w")
    original = page.evaluate("state.selected")
    x, y = center(page, "e")
    drag(page, (x, y), (x + 10, y - 20))
    assert math.dist(center(page, "w"), fixed) < .1
    assert page.evaluate("state.selected.height") == original["height"]
    assert page.evaluate("state.selected.width") > original["width"]


def check_rotation(page):
    page.evaluate("""() => {
        document.querySelector('#planes').style.transform = '';
        state.flip=false;
        Object.assign(state.selected, {x:0,y:0,width:1200,height:800,rotation:0});
        controls.refresh();
    }""")
    x, y = center(page, "rotate")
    assert 18 <= y <= 60, "Rotation grip must remain on screen for a full-height image"
    angle = math.radians(43)
    page.keyboard.down("Shift")
    drag(page, (x, y), (233 + math.sin(angle) * 130, 158 - math.cos(angle) * 130))
    page.keyboard.up("Shift")
    assert page.evaluate("state.selected.rotation") == 45
    assert page.evaluate("state.commits.length") == 11
    # A compact layer at the top must not bury the rotation handle in the
    # layer's centre, where its starting angle is undefined.
    page.evaluate("""() => {
        Object.assign(state.selected,{x:300,y:0,width:600,height:400/3,rotation:0});
        controls.refresh();
    }""")
    x, y = center(page, "rotate")
    assert y > 68, "Use the space below a compact layer for the rotation grip"
    page.evaluate("state.selected.rotation = 0.01; controls.refresh()")
    page.mouse.click(*center(page, "rotate"))
    assert page.evaluate("state.commits.length") == 11, "Click without movement must not create an edit"
    page.mouse.move(*center(page, "rotate"))
    page.mouse.down()
    page.mouse.move(310, 50)
    page.wait_for_function("state.selected.rotation !== .01")
    page.keyboard.press("Escape")
    page.mouse.up()
    assert page.evaluate("[state.commits.length, state.selected.rotation]") == [11, .01]
    page.evaluate("controls.dispose()")
    page.mouse.click(240, 175)
    assert page.evaluate("state.passed") == [1, 0, 0]
    assert not page.locator(".eime-layer-transform").count()


if __name__ == "__main__":
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome", headless=True) as browser:
        page = browser.new_page()
        mount(page)
        check_selection(page)
        check_resize(page)
        check_rotation(page)
        print("Selection, capture, undo boundary, 8 rotated resize grips, aspect, edge and rotation snap PASS")
