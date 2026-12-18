"""Three genuine A/B views in both native Comfy canvases, with isolated pixels."""
import argparse
import io
from pathlib import Path
import re

from PIL import Image
from playwright.sync_api import expect,sync_playwright
from check_gallery_browser_layout import EAGLE_PREFIX,install_fixture
from check_review_image_editor_integration import editor_definitions
from check_review_color_reference_browser import ORIGIN,create_gate


def content_box(page,which):
    return page.evaluate("""which=>{const image=document.querySelector(`[data-review-image="${which}"]`),p=image.parentElement.getBoundingClientRect();
        const s=Math.min(p.width/image.naturalWidth,p.height/image.naturalHeight),w=image.naturalWidth*s,h=image.naturalHeight*s;
        return {x:p.x+(p.width-w)/2,y:p.y+(p.height-h)/2,width:w,height:h,pane:{x:p.x,y:p.y,width:p.width,height:p.height}};}""",which)


def pixel(page,box,x,y,color):
    image=Image.open(io.BytesIO(page.screenshot())).convert('RGB')
    actual=image.getpixel((round(box['x']+box['width']*x),round(box['y']+box['height']*y)))
    assert max(abs(a-b) for a,b in zip(actual,color))<=3,(actual,color,box,x,y)


def run_case(browser,frontend,artifacts,modern):
    context=browser.new_context(viewport={'width':1700,'height':1100})
    page=context.new_page();page.set_default_timeout(10000)
    errors=[];prompts=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.on('request',lambda request:prompts.append(request.url) if request.method=='POST' and '/prompt' in request.url else None)
    install_fixture(page,ORIGIN,modern,False,'legacy',frontend)
    page.route(re.compile(r'/(?:api/)?extensions$'),lambda route:route.fulfill(json=[EAGLE_PREFIX+'js/review_gate.js']))
    page.route(re.compile(r'/(?:api/)?object_info$'),lambda route:route.fulfill(json=editor_definitions()))
    try:
        page.goto(ORIGIN,wait_until='domcontentloaded')
        page.wait_for_function('!!window.LiteGraph?.registered_node_types?.EagleReviewGate')
        create_gate(page)
        page.evaluate("""async()=>{
            const {createReviewImageEditor}=await import('/extensions/ComfyUI_Eagle_Suite/js/review_image_editor.js');
            const svg=color=>'data:image/svg+xml,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640"><rect width="480" height="640" fill="${color}"/><path d="M0 0h24v24H0z M456 0h24v24h-24z M0 616h24v24H0z M456 616h24v24h-24z" fill="white"/></svg>`);
            window.abOriginal=svg('#2f5ccb');window.abReference=svg('#db3941');window.abResult=svg('#279d67');window.abModified=svg('#8c43cd');
            window.abState={imageUrl:window.abResult,beforeUrl:window.abOriginal,referenceUrl:window.abReference,editable:true,recipe:{enabled:true},summary:'A/B fixture'};
            window.abCalls={previews:[],queues:0};window.comfyAPI.app.app.queuePrompt=async()=>{window.abCalls.queues++;return true;};
            window.abEditor=createReviewImageEditor({getState:()=>window.abState,loadModels:async()=>[],
                onPreview:async recipe=>{window.abCalls.previews.push(structuredClone(recipe));window.abState.imageUrl=window.abModified;return {imageUrl:window.abModified,summary:'实际调色结果已更新'};}});
            await window.abEditor.open();
        }""")
        dialog=page.get_by_role('dialog',name='图像调色与放大')
        mode=dialog.get_by_label('对比模式',exact=True);source=dialog.get_by_label('A 图来源',exact=True)
        expect(mode).to_have_value('side-by-side');expect(source).to_have_value('reference')
        page.wait_for_function("[...document.querySelectorAll('.eg-image-editor__stage img')].every(i=>i.complete&&i.naturalWidth===480)")
        a=content_box(page,'a');b=content_box(page,'b')
        assert a['pane']['x']+a['pane']['width']<=b['pane']['x']+1,(a,b)
        for box,color in ((a,(219,57,65)),(b,(39,157,103))):
            pixel(page,box,.5,.5,color)
            assert box['x']>=box['pane']['x']-1 and box['y']>=box['pane']['y']-1
            assert box['x']+box['width']<=box['pane']['x']+box['pane']['width']+1
            assert box['y']+box['height']<=box['pane']['y']+box['pane']['height']+1
            # Sample below the small A/B source label, still inside the white corner marker.
            for x,y in ((.025,.035),(.975,.035),(.025,.982),(.975,.982)):pixel(page,box,x,y,(255,255,255))
        if artifacts:
            artifacts.mkdir(parents=True,exist_ok=True)
            dialog.screenshot(path=str(artifacts/f'{"nodes2" if modern else "classic"}-side-by-side.png'))
        camera=page.evaluate('()=>{const d=window.comfyAPI.app.app.canvas.ds;return[d.scale,...d.offset];}')
        page.mouse.move(b['x']+b['width']*.5,b['y']+b['height']*.5);page.mouse.wheel(0,-150)
        page.wait_for_timeout(50)
        transforms=page.locator('.eg-image-editor__stage img').evaluate_all('images=>images.map(image=>image.style.transform)')
        assert transforms[0]==transforms[1] and 'scale(1)' not in transforms[0],transforms
        page.mouse.down();page.mouse.move(b['x']+b['width']*.5+40,b['y']+b['height']*.5+25,steps=5);page.mouse.up()
        moved=page.locator('.eg-image-editor__stage img').evaluate_all('images=>images.map(image=>image.style.transform)')
        assert moved[0]==moved[1] and moved[0]!=transforms[0],moved
        assert page.evaluate('()=>{const d=window.comfyAPI.app.app.canvas.ds;return[d.scale,...d.offset];}')==camera
        mode.select_option('top-bottom')
        assert page.locator('[data-review-image="b"]').evaluate('image=>image.style.transform')==moved[1]
        dialog.get_by_role('button',name='适应',exact=True).click()
        dialog.get_by_label('A/B 分割位置',exact=True).evaluate("el=>{el.value='40';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        box=content_box(page,'b');pixel(page,box,.5,.2,(219,57,65));pixel(page,box,.5,.8,(39,157,103))
        stage=dialog.locator('.eg-image-editor__stage').bounding_box();line=dialog.locator('.eg-image-editor__divider').bounding_box()
        assert abs(line['y']+line['height']/2-(stage['y']+stage['height']*.4))<2,(line,stage)
        if artifacts:dialog.screenshot(path=str(artifacts/f'{"nodes2" if modern else "classic"}-top-bottom.png'))
        mode.select_option('wipe')
        page.mouse.move(box['x']+box['width']*.3,box['y']+box['height']*.5)
        line=dialog.locator('.eg-image-editor__divider').bounding_box();first=line['x']
        assert abs(line['x']+line['width']/2-(box['x']+box['width']*.3))<2,line
        pixel(page,box,.1,.5,(219,57,65));pixel(page,box,.9,.5,(39,157,103))
        page.mouse.move(box['x']+box['width']*.75,box['y']+box['height']*.5)
        assert dialog.locator('.eg-image-editor__divider').bounding_box()['x']>first+box['width']*.4
        if artifacts:dialog.screenshot(path=str(artifacts/f'{"nodes2" if modern else "classic"}-wipe.png'))
        source.select_option('original')
        expect(page.locator('[data-review-image="a"]')).to_have_attribute('src',page.evaluate('window.abOriginal'))
        assert page.evaluate('window.abCalls.previews.length')==0,'view changes must never trigger processing'
        dialog.get_by_label('曝光',exact=True).evaluate("el=>{el.value='1';el.dispatchEvent(new Event('input',{bubbles:true}));}")
        expect(page.locator('[data-review-image="b"]')).to_have_attribute('src',page.evaluate('window.abModified'))
        expect(page.locator('[data-review-image="a"]')).to_have_attribute('src',page.evaluate('window.abOriginal'))
        assert page.evaluate('window.abCalls.previews.length')==1
        for selected in ('side-by-side','top-bottom','wipe'):
            mode.select_option(selected)
            expect(page.locator('[data-review-image="b"]')).to_have_attribute('src',page.evaluate('window.abModified'))
        page.evaluate('window.abState.referenceUrl="";window.abEditor.update()')
        expect(source.locator('option[value="reference"]')).to_have_js_property('disabled',True)
        assert page.evaluate('window.abCalls.queues')==0 and not errors and not prompts,(errors,prompts)
        dialog.get_by_role('button',name='取消',exact=True).click()
        expect(dialog).not_to_be_visible()
        page.evaluate('window.abState.recipe={enabled:false};window.abEditor.open()')
        expect(source).to_have_value('original')
        page.evaluate('window.abEditor.dispose()')
        print(('Nodes 2.0' if modern else 'Classic')+': full side-by-side pixels, top/bottom cut, hover wipe, shared zoom/pan and latest B passed',flush=True)
    finally:context.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--frontend-dir',type=Path,required=True);parser.add_argument('--artifacts',type=Path);args=parser.parse_args()
    with sync_playwright() as p,p.chromium.launch(channel='chrome',headless=True) as browser:
        for modern in (False,True):run_case(browser,args.frontend_dir,args.artifacts,modern)
