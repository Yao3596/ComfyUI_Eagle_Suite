"""Native Classic/Nodes2 collage editor; APIs, uploads and downloads are isolated fixtures."""
import argparse
import base64
import io
import importlib.util
import json
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import install_fixture, EAGLE_PREFIX

BASE = 'http://collage.fixture'
_spec=importlib.util.spec_from_file_location('collage_fixture_renderer',Path(__file__).resolve().parents[1]/'eagle_suite/collage_renderer.py')
renderer=importlib.util.module_from_spec(_spec);_spec.loader.exec_module(renderer)


def png(color, size=(160, 120)):
    image = Image.new('RGB', size, color)
    stream = io.BytesIO(); image.save(stream, 'PNG')
    return stream.getvalue()


def definitions():
    inputs = {'required': {'collage_data': ['STRING', {'default': '{}', 'multiline': True}]},
              'optional': {'images': ['IMAGE'], 'masks': ['MASK']}, 'hidden': {'unique_id': 'UNIQUE_ID'}}
    result={'EagleImageCollage': {'name': 'EagleImageCollage', 'display_name': '🦅 图像拼贴工作台',
        'description': '', 'python_module': 'custom_nodes.ComfyUI_Eagle_Suite', 'input': inputs,
        'input_order': {key: list(value) for key, value in inputs.items()},
        'output': ['IMAGE', 'MASK', 'STRING'], 'output_name': ['图像', '遮罩', '布局'],
        'output_is_list': [False]*3, 'category': '🦅 Eagle Suite/图像', 'output_node': False}}
    result['EagleCollageFixtureImage']={'name':'EagleCollageFixtureImage','display_name':'Fixture source','description':'',
        'python_module':'custom_nodes.TestFixture','input':{'required':{}},'input_order':{'required':[]},
        'output':['IMAGE'],'output_name':['image'],'output_is_list':[False],'category':'Fixture','output_node':False}
    return result


def fixture_preview(manifest,preview_max=1280):
    manifest=renderer.normalize_manifest(manifest)
    images=[]
    colors = ['#567d9a','#9a7770','#71896b','#a68b52']
    for i,_ in enumerate(manifest['items']):
        image=Image.new('RGBA',(160,120),colors[i%4]);draw=ImageDraw.Draw(image)
        draw.line([(0,0),(160,120)],fill='#ffffff55',width=2);draw.line([(160,0),(0,120)],fill='#ffffff55',width=2)
        draw.text((12,12),f'IMAGE {i+1}',fill='white');images.append(image)
    image,layout=renderer.render_collage(images,manifest,preview_max=preview_max)
    stream=io.BytesIO();image.save(stream,'PNG');data=stream.getvalue()
    return {'success':True,'preview':'data:image/png;base64,'+base64.b64encode(data).decode(),
        'layout':layout,'manifest':manifest},data


def run(browser,frontend,artifacts,modern):
    mode='nodes2' if modern else 'classic'
    context=browser.new_context(viewport={'width':1800,'height':1180},accept_downloads=True)
    page=context.new_page();page.set_default_timeout(12000)
    errors=[];previews=[];uploads=[];exports=[];queues=[];available=[False]
    page.on('pageerror',lambda error:errors.append(str(error)))
    install_fixture(page,BASE,modern,False,'legacy',frontend)

    def route_api(route):
        path=urlsplit(route.request.url).path
        if path.startswith('/api/eagle_collage/'):
            path=path.removeprefix('/api')
        if path in ('/extensions','/api/extensions'):
            return route.fulfill(json=[EAGLE_PREFIX+'js/workflow_persistence.js',EAGLE_PREFIX+'js/collage_editor.js'])
        if path.removeprefix('/api').startswith('/object_info'):
            return route.fulfill(json=definitions())
        if path=='/eagle_collage/capabilities':
            return route.fulfill(json={'success':True,'version':1} if available[0] else {},status=200 if available[0] else 404)
        if path in ('/upload/image','/api/upload/image'):
            uploads.append(route.request.post_data_buffer)
            return route.fulfill(json={'name':f'server_renamed_{len(uploads)}.png','subfolder':'eagle_collage','type':'input'})
        if path in ('/view','/api/view'):
            return route.fulfill(body=png('#567d9a'),content_type='image/png')
        if path=='/eagle_collage/preview':
            manifest=route.request.post_data_json;previews.append(manifest)
            if manifest['settings']['mode'] in ('grid','comic') and len(manifest['items'])>manifest['settings']['rows']*manifest['settings']['cols']:
                return route.fulfill(status=413,json={'success':False,'error':'格子不足，请增加行列'})
            payload,_=fixture_preview(manifest);return route.fulfill(json=payload)
        if path=='/eagle_collage/export':
            manifest=route.request.post_data_json;exports.append(manifest);_,data=fixture_preview(manifest,preview_max=0)
            if manifest['settings']['format']=='jpeg':
                output=io.BytesIO();Image.open(io.BytesIO(data)).convert('RGB').save(output,'JPEG',quality=manifest['settings']['quality']);data=output.getvalue()
            return route.fulfill(body=data,content_type='image/jpeg' if manifest['settings']['format']=='jpeg' else 'image/png')
        if path in ('/prompt','/api/prompt'):
            queues.append(path);return route.fulfill(json={})
        return route.fallback()

    page.route('**/*',route_api)

    def state():return page.evaluate("JSON.parse(window.collageNode.widgets.find(w=>w.name==='collage_data').value)")
    def wait_preview():
        page.wait_for_function("document.querySelector('.ec-preview')?.naturalWidth > 0")
        expect(page.locator('.ec-footer').first).not_to_contain_text('正在生成')

    try:
        page.goto(BASE,wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.EagleImageCollage)')
        page.evaluate("""()=>{const app=window.comfyAPI.app.app;app.graph.clear();const n=window.LiteGraph.createNode('EagleImageCollage');
          n.pos=[80,70];app.graph.add(n);n.setSize([1060,780]);window.collageNode=n;app.canvas.ds.scale=.85;app.canvas.ds.offset=[20,20];app.canvas.setDirty(true,true);}""")
        expect(page.locator('.ec-footer')).to_contain_text('请重启 ComfyUI')
        page.get_by_role('button',name='纵向',exact=True).click()
        expect(page.locator('.ec-footer')).to_contain_text('请重启 ComfyUI')
        available[0]=True;page.get_by_role('button',name='重试',exact=True).click()
        expect(page.locator('.ec-footer')).to_contain_text('预览服务已就绪')
        expect(page.get_by_label('间距',exact=True)).to_have_attribute('max','160')
        expect(page.get_by_label('外边距',exact=True)).to_have_attribute('max','256')
        page.get_by_label('间距',exact=True).fill('200');page.get_by_label('间距',exact=True).press('Tab')
        expect(page.locator('.ec-footer')).to_contain_text('0–160')
        assert state()['settings']['gap']==0
        page.get_by_label('外边距',exact=True).fill('300');page.get_by_label('外边距',exact=True).press('Tab')
        expect(page.locator('.ec-footer')).to_contain_text('0–256')
        assert state()['settings']['padding']==0
        page.evaluate("""()=>{const n=window.collageNode,w=n.widgets.find(w=>w.name==='collage_data');const m=JSON.parse(w.value);m.settings.gap=200;m.settings.padding=300;w.value=JSON.stringify(m);n._eagleRestoreUiState();}""")
        expect(page.locator('.ec-footer')).to_contain_text('200')
        assert state()['settings']['gap']==200 and state()['settings']['padding']==300
        page.get_by_role('button',name='重置超限间距',exact=True).click()
        assert state()['settings']['gap']==0 and state()['settings']['padding']==0
        page.locator('.ec-file').set_input_files([
            {'name':'image10.png','mimeType':'image/png','buffer':png('#ab7272')},
            {'name':'image2.png','mimeType':'image/png','buffer':png('#7291ab')}])
        wait_preview();assert len(uploads)==2
        assert [i['filename'] for i in state()['items']]==['server_renamed_1.png','server_renamed_2.png']
        assert 'blob:' not in json.dumps(state()) and 'base64' not in json.dumps(state())
        page.get_by_role('button',name='文件名自然排序').click();wait_preview()
        assert [i['name'] for i in state()['items']]==['image2.png','image10.png']
        cards=page.locator('.ec-card');cards.nth(0).drag_to(cards.nth(1));wait_preview()
        assert [i['name'] for i in state()['items']]==['image10.png','image2.png']
        page.locator('.ec-root').evaluate("""el=>{const d=new DataTransfer();d.items.add(new File([new Uint8Array([1,2])],'pasted.png',{type:'image/png'}));el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true}));}""")
        expect(page.locator('.ec-card')).to_have_count(3);wait_preview();assert len(uploads)==3
        page.get_by_label('等宽 / px',exact=True).fill('20000');page.get_by_label('等宽 / px',exact=True).press('Tab')
        expect(page.locator('.ec-footer')).to_contain_text('1–16384')
        assert state()['settings']['size']==1024,'do not silently shrink an invalid requested output'
        for label in ['纵向','宫格','漫画','横向']:
            page.get_by_role('button',name=label,exact=True).click();wait_preview()
            assert len(previews[-1]['items'])==3
            expect(page.locator('.ec-cell')).to_have_count(3)
        page.get_by_role('button',name='漫画',exact=True).click();wait_preview()
        page.get_by_label('行数',exact=True).fill('1');page.get_by_label('行数',exact=True).press('Tab')
        page.get_by_label('列数',exact=True).fill('1');page.get_by_label('列数',exact=True).press('Tab')
        expect(page.locator('.ec-footer')).to_contain_text('不足')
        assert len(state()['items'])==3,'insufficient grid must retain every source'
        page.get_by_label('行数',exact=True).fill('2');page.get_by_label('行数',exact=True).press('Tab')
        page.get_by_label('列数',exact=True).fill('2');page.get_by_label('列数',exact=True).press('Tab');wait_preview()
        handle=page.locator('[data-vertex="4"]');box=handle.bounding_box();assert box
        before=state()['revision'];page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2);page.mouse.down();page.mouse.move(box['x']+24,box['y']+9,steps=5);page.mouse.up()
        assert state()['revision']>before and len(state()['settings']['vertices'])==9;wait_preview()
        page.get_by_role('button',name='大窗 ↗',exact=True).click()
        expect(page.locator('dialog.ec-dialog')).to_be_visible()
        dialog=page.locator('dialog');dialog.get_by_label('间距',exact=True).fill('14');dialog.get_by_label('间距',exact=True).press('Tab')
        dialog.get_by_label('缩放',exact=True).fill('2.25');dialog.get_by_label('缩放',exact=True).dispatch_event('input')
        assert state()['settings']['gap']==14 and state()['items'][2]['zoom']==2.25
        dialog.get_by_role('button',name='旋转 90°',exact=True).click();assert state()['items'][2]['rotate']==90
        dialog.get_by_role('button',name='水平翻转',exact=True).click();assert state()['items'][2]['flip_x']
        expect(dialog.locator('.ec-footer')).not_to_contain_text('正在生成')
        dialog.screenshot(path=str(artifacts/f'{mode}-dialog.png'))
        dialog.get_by_role('button',name='关闭大窗',exact=True).click();expect(page.locator('dialog')).to_have_count(0)
        assert page.get_by_label('间距',exact=True).input_value()=='14'
        page.get_by_label('透明背景 (PNG)',exact=True).check()
        page.get_by_label('JPG 质量',exact=True).fill('88');page.get_by_label('JPG 质量',exact=True).press('Tab')
        with page.expect_download() as info:page.get_by_role('button',name='PNG',exact=True).click()
        assert info.value.suggested_filename=='eagle-collage.png' and exports[-1]['settings']['gap']==14
        assert exports[-1]['settings']['format']=='png' and exports[-1]['settings']['transparent'] and exports[-1]['settings']['quality']==88
        with page.expect_download() as info:page.get_by_role('button',name='JPG',exact=True).click()
        assert info.value.suggested_filename=='eagle-collage.jpg'
        assert exports[-1]['settings']['format']=='jpeg' and exports[-1]['settings']['transparent'] and exports[-1]['settings']['quality']==88
        current=state();page.get_by_role('button',name='复位',exact=True).click()
        page.evaluate("old=>window.collageNode.onExecuted({collage_state:[JSON.stringify(old)]})",current)
        assert state()['items'][2]['zoom']==1
        page.evaluate("""()=>{const app=window.comfyAPI.app.app,n=window.collageNode;const source=window.LiteGraph.createNode('EagleCollageFixtureImage');source.pos=[2200,50];app.graph.add(source);source.connect(0,n,n.inputs.findIndex(i=>i.name==='images'));}""")
        connected=state();assert 'images' in connected['input_signature']
        page.evaluate("""()=>{const app=window.comfyAPI.app.app,n=window.collageNode;const source=window.LiteGraph.createNode('EagleCollageFixtureImage');source.pos=[2200,150];app.graph.add(source);source.connect(0,n,n.inputs.findIndex(i=>i.name==='images'));}""")
        page.evaluate("old=>window.collageNode.onExecuted({collage_state:[JSON.stringify({...old,items:[]})]})",connected)
        assert len(state()['items'])==3 and state()['input_signature']!=connected['input_signature']
        # Normal execution exposes linked sources while preserving user state and signature.
        page.evaluate("""()=>{const n=window.collageNode,m=JSON.parse(n.widgets.find(w=>w.name==='collage_data').value);m.linked_initialized=true;
          m.items.push({id:'linked-0',source:'linked',index:0,name:'上游图像',filename:'hash.png',subfolder:'eagle_collage/linked',type:'input',preview:{filename:'hash.png',subfolder:'eagle_collage/linked',type:'input'}});
          n.onExecuted({collage_state:[JSON.stringify(m)],collage_sources:[JSON.stringify(m.items.filter(i=>i.source==='linked'))]});}""")
        expect(page.locator('.ec-card')).to_have_count(4);wait_preview()
        for height in [520,950,780]:
            page.evaluate("height=>{const n=window.collageNode;n.setSize([1060,height]);window.comfyAPI.app.app.canvas.setDirty(true,true);}",height)
            page.wait_for_timeout(150)
            dims=page.locator('.ec-root').evaluate('e=>({w:e.clientWidth,h:e.clientHeight,scroll:e.scrollHeight})')
            assert 330<=dims['h']<=height and dims['scroll']<=dims['h']+2,dims
        page.evaluate("""async()=>{const app=window.comfyAPI.app.app;await app.loadGraphData(app.graph.serialize());window.collageNode=app.graph._nodes.find(n=>n.type==='EagleImageCollage');app.canvas.ds.scale=.85;app.canvas.ds.offset=[20,20];app.canvas.setDirty(true,true);}""")
        expect(page.locator('.ec-card')).to_have_count(4);wait_preview()
        assert state()['settings']['gap']==14 and state()['items'][-1]['source']=='linked'
        assert page.locator('textarea:visible').count()==0,'transport JSON must not reserve native rows'
        page.screenshot(path=str(artifacts/f'{mode}-restored.png'))
        page.get_by_role('button',name='大窗 ↗',exact=True).click();page.evaluate('window.comfyAPI.app.app.graph.remove(window.collageNode)')
        expect(page.locator('dialog.ec-dialog')).to_have_count(0)
        assert not queues and not errors,(queues,errors)
        print(json.dumps({'mode':mode,'status':'PASS','previews':len(previews),'uploads':len(uploads),'exports':len(exports),'queues':queues},ensure_ascii=False))
    except Exception:
        page.screenshot(path=str(artifacts/f'{mode}-failure.png'))
        print('browser errors:',errors)
        raise
    finally:context.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--frontend-dir',type=Path,required=True);parser.add_argument('--artifacts',type=Path,required=True)
    args=parser.parse_args();args.artifacts.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as pw:
        with pw.chromium.launch(channel='chrome',headless=True) as browser:
            for modern in (True,False):run(browser,args.frontend_dir,args.artifacts,modern)
