"""H3 reference drag/drop against native renderers, with isolated upload fixtures."""
import argparse
import ast
import json
import io
from pathlib import Path
from PIL import Image, PngImagePlugin
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright
from check_gallery_browser_layout import install_fixture, ROOT, EAGLE_PREFIX

_image=io.BytesIO();Image.new('RGB',(8,8),'#6f91bc').save(_image,format='PNG');PNG=_image.getvalue()


def definitions():
    path=ROOT/'eagle_suite/h3_director_node.py'
    cls=next(n for n in ast.parse(path.read_text('utf-8-sig')).body if isinstance(n,ast.ClassDef) and n.name=='EagleH3DirectorNode')
    method=next(n for n in cls.body if isinstance(n,ast.FunctionDef) and n.name=='INPUT_TYPES')
    inputs=ast.literal_eval(next(n.value for n in method.body if isinstance(n,ast.Return)))
    return {'EagleH3DirectorNode':{'name':'EagleH3DirectorNode','display_name':'H3 Director','description':'',
        'python_module':'custom_nodes.ComfyUI_Eagle_Suite','input':inputs,'input_order':{k:list(v) for k,v in inputs.items()},
        'output':['H3_CHAIN_PLAN','STRING','INT','INT','INT','INT','H3_MEDIA_BUNDLE','STRING'],
        'output_name':['plan','summary','clip_count','width','height','video_blend_frames','media_bundle','context_loop_plan_json'],
        'output_is_list':[False]*8,'category':'Eagle Suite/H3','output_node':False}}


def run(browser,frontend,artifacts,modern):
    mode='nodes2' if modern else 'classic'
    context=browser.new_context(viewport={'width':2100,'height':1300})
    page=context.new_page();errors=[];uploads=[];unexpected=[];requests=[];asset_reads=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda request: requests.append((request.method,urlparse(request.url).path)) if request.method=='POST' else None)
    install_fixture(page,'http://127.0.0.1:8189',modern,False,'legacy',frontend)
    # Mirror the capture order of the installed Goohai drag_drop_hotfix and
    # GJJ file drop guard. Only enable them for the dedicated toolbar cases.
    page.add_init_script("""{
        const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
        window.addEventListener('drop', event => {
            const file = event.dataTransfer.files[0];
            if (window.testDropGuards && file?.type.startsWith('image/') &&
                !event.target.closest("input[type=file],[data-ghh3-drop-slot],.ghh3-drop,.ghh3-dynamic")) stop(event);
        }, true);
        document.addEventListener('drop', event => {
            if (window.testDropGuards && event.dataTransfer.files[0]?.name.endsWith('.webp')) stop(event);
        }, true);
    }""")
    def api(route):
        path=urlparse(route.request.url).path
        if path.startswith('/api/h3_director/') or path.startswith('/api/eaglePromptPresets/'):
            path=path.removeprefix('/api')
        if path in ('/extensions','/api/extensions'):
            return route.fulfill(json=[EAGLE_PREFIX+'js/h3_director.js'])
        if path in ('/object_info','/api/object_info'):return route.fulfill(json=definitions())
        if path=='/h3_director/upload_media':
            uploads.append(route.request.post_data_buffer)
            return route.fulfill(json={'success':True,'item':{'id':f'media-{len(uploads)}','type':'image',
                'filename':f'h3_director/test-{len(uploads)}.png','originalName':'reference.png',
                'source':'input','managed':True}})
        if path in ('/h3_director/media','/view','/api/view'):
            query=parse_qs(urlparse(route.request.url).query)
            if query.get('filename') == ['library.png']:
                return route.fulfill(status=404)
            if query.get('filename') in (['output-ref.png'],['input-ref.png']): asset_reads.append(query)
            return route.fulfill(content_type='image/png',body=PNG)
        if path == '/api/assets/14763365-53bf-4d26-a353-f87ba422c740/content':
            return route.fulfill(content_type='image/png',body=PNG)
        if path in ('/eaglePromptPresets/director_skills','/eaglePromptPresets/director_skills/list'):
            return route.fulfill(json={'success':True,'items':[],'source':'fixture','data':[]})
        if path.startswith('/h3_director/') or path in ('/prompt','/api/prompt'):
            unexpected.append(path);return route.fulfill(json={'success':False,'error':'Fixture blocks generation'})
        return route.fallback()
    page.route('**/*',api)
    try:
        page.goto('http://127.0.0.1:8189',wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.EagleH3DirectorNode)')
        page.evaluate("""()=>{const a=window.comfyAPI.app.app;a.graph.clear();const n=window.LiteGraph.createNode('EagleH3DirectorNode');
          n.pos=[60,40];a.graph.add(n);n.setSize([1800,1100]);a.canvas.ds.scale=.9;a.canvas.ds.offset=[20,20];a.canvas.setDirty(true,true);
          window.dragEvents=[];for(const type of ['dragenter','dragover','drop'])document.addEventListener(type,e=>{
            window.dragEvents.push({type,target:e.target.className,types:[...(e.dataTransfer?.types||[])],files:e.dataTransfer?.files?.length});},true);}
        """)
        page.locator('.h3d-tabs .h3d-tab').filter(has_text='参考').click()
        zone=page.locator('.h3d-media-dropzone');zone.wait_for(state='visible')
        fixture=artifacts/'reference.png'
        metadata=PngImagePlugin.PngInfo()
        metadata.add_text('workflow',json.dumps({'version':.4,'nodes':[],'links':[],'groups':[],'config':{},'extra':{},'last_node_id':0,'last_link_id':0}))
        Image.new('RGB',(8,8),'#6f91bc').save(fixture,format='PNG',pnginfo=metadata)
        box=zone.bounding_box();point={'x':box['x']+box['width']/2,'y':box['y']+box['height']/2}
        client=context.new_cdp_session(page)
        try:
            data={'items':[],'files':[str(fixture.resolve())],'dragOperationsMask':1}
            for event in ('dragEnter','dragOver'):
                client.send('Input.dispatchDragEvent',{'type':event,**point,'data':data})
            assert zone.evaluate("el => el.classList.contains('h3d-reference-dragover')"), "File hover over a drop-zone child"
            action=zone.get_by_role('button',name='添加素材',exact=False).bounding_box()
            client.send('Input.dispatchDragEvent',{'type':'dragOver','x':action['x']+action['width']/2,
                        'y':action['y']+action['height']/2,'data':data})
            assert zone.evaluate("el => el.classList.contains('h3d-reference-dragover')"), "Hover across siblings"
            # Crossing the drop-zone boundary before releasing must remove its highlight.
            client.send('Input.dispatchDragEvent',{'type':'dragOver','x':1950,'y':650,'data':data})
            assert not zone.evaluate("el => el.classList.contains('h3d-reference-dragover')")
            client.send('Input.dispatchDragEvent',{'type':'dragOver',**point,'data':data})
            assert zone.evaluate("el => el.classList.contains('h3d-reference-dragover')")
            client.send('Input.dispatchDragEvent',{'type':'drop',**point,'data':data})
            assert not zone.evaluate("el => el.classList.contains('h3d-reference-dragover')")
            page.wait_for_function("document.querySelectorAll('.h3d-media-detail').length===1",timeout=2500)
            chrome=page.evaluate("""()=>{const a=window.comfyAPI.app.app,n=a.graph._nodes[0],d=a.canvas.ds,r=a.canvas.canvas.getBoundingClientRect();
              return {x:r.x+(n.pos[0]+n.size[0]/2+d.offset[0])*d.scale,y:r.y+(n.pos[1]+15+d.offset[1])*d.scale};}""")
            for event in ('dragEnter','dragOver','drop'):
                client.send('Input.dispatchDragEvent',{'type':event,**chrome,'data':data})
            page.wait_for_function("document.querySelectorAll('.h3d-media-detail').length===2",timeout=2500)
            # The reference tab has blank space outside its dashed drop box.
            # A PNG generated by ComfyUI must still become a reference here,
            # rather than replacing the graph with its embedded workflow.
            body=zone.locator('xpath=ancestor::div[contains(@class,"h3d-scroll-box")]').bounding_box()
            blank={'x':body['x']+body['width']/2,'y':min(body['y']+body['height']-12,1240)}
            for event in ('dragEnter','dragOver','drop'):
                client.send('Input.dispatchDragEvent',{'type':event,**blank,'data':data})
            page.wait_for_function("document.querySelectorAll('.h3d-media-detail').length===3",timeout=2500)
        finally:client.detach()
        assert len(uploads)==3,('uploads',len(uploads))
        assert page.evaluate('window.comfyAPI.app.app.graph._nodes.length')==1
        page.evaluate("""() => {
          const n = window.comfyAPI.app.app.graph._nodes[0];
          const widget = n.widgets.find(w => w.name === 'h3_state');
          const data = JSON.parse(n._h3FlushState());
          data.scenes[0].preamble = 'Use <Picture 1> and <picture 3>';
          data.scenes[0].shots = [{id:1, content:'Show <Picture 2> with @ref1'}];
          data.scenes[0].disabledTokens = ['<Picture 3>'];
          data.project.foundation = 'Style of <Picture 1>';
          widget.value = JSON.stringify(data);
          n._h3ReloadState();
        }""")
        page.locator('.h3d-tabs .h3d-tab').filter(has_text='参考').click()
        def media_order():
            return page.evaluate("""JSON.parse(window.comfyAPI.app.app.graph._nodes[0]._h3FlushState())
                .project.mediaRefs.map(item => item.id)""")

        def drag_card(cards, source, target, after, cancel=False):
            grip=cards.nth(source).get_by_role('button',name='素材排序')
            grip.scroll_into_view_if_needed()
            start=grip.bounding_box();end=cards.nth(target).bounding_box()
            x=end['x']+end['width']*(.8 if after else .2);y=end['y']+20
            page.mouse.move(start['x']+start['width']/2,start['y']+start['height']/2)
            page.mouse.down()
            page.mouse.move(x,y,steps=12)
            page.mouse.move(x+1,y)
            side='after' if after else 'before'
            assert 'drop-'+side in cards.nth(target).get_attribute('class')
            assert not page.locator('.h3d-reference-dragover').count(), "Internal moves keep just their insertion line"
            if cancel:
                page.keyboard.press('Escape')
            page.mouse.up()
            assert not page.locator('.h3d-root .dragging,.h3d-root .drop-before,.h3d-root .drop-after').count()

        details=page.locator('.h3d-media-grid > .h3d-media-detail')
        assert details.first.get_by_role('button',name='素材排序').count()==1
        assert details.first.get_attribute('draggable')!='true'
        details.last.evaluate("""card => {
            const data=new DataTransfer();data.setData('text/plain','0');
            card.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));
        }""")
        assert media_order()==['media-1','media-2','media-3']
        drag_card(details,0,2,True,cancel=True)
        assert media_order()==['media-1','media-2','media-3']
        details.first.get_by_role('button',name='素材排序').press('ArrowRight')
        assert media_order()==['media-2','media-1','media-3']
        details.nth(1).get_by_role('button',name='素材排序').press('ArrowLeft')
        assert media_order()==['media-1','media-2','media-3']
        drag_card(details,0,2,False)
        assert media_order()==['media-2','media-1','media-3']
        page.locator('.h3d-tabs .h3d-tab').filter(has_text='台本').click()
        cards=page.locator('.h3d-media-strip > .h3d-media-card')
        preamble=page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0]._h3FlushState()).scenes[0].preamble")
        cards.nth(1).get_by_role('button',name='素材排序').click()
        assert preamble==page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0]._h3FlushState()).scenes[0].preamble")
        drag_card(cards,1,2,True)
        order=page.evaluate("""()=>{const n=window.comfyAPI.app.app.graph._nodes[0];n._h3FlushState();
          return JSON.parse(n.widgets.find(w=>w.name==='h3_state').value).project.mediaRefs.map(item=>item.id);}""")
        assert order==['media-2','media-3','media-1'],('reorder',order)
        page.evaluate("""async()=>{const a=window.comfyAPI.app.app;await a.loadGraphData(a.graph.serialize());}""")
        page.locator('.h3d-tabs .h3d-tab').filter(has_text='参考').click()
        page.wait_for_function("document.querySelectorAll('.h3d-media-detail').length===3")
        restored=page.evaluate("""()=>{const n=window.comfyAPI.app.app.graph._nodes[0];n._h3FlushState();
          return JSON.parse(n.widgets.find(w=>w.name==='h3_state').value).project.mediaRefs.map(item=>item.id);}""")
        assert restored==order,('restored',restored)
        state=page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0]._h3FlushState())")
        assert state['scenes'][0]['preamble']=='Use <Picture 3> and <Picture 2>'
        assert state['scenes'][0]['shots'][0]['content']=='Show <Picture 1> with @ref3'
        assert state['scenes'][0]['disabledTokens']==['<Picture 2>']
        assert state['project']['foundation']=='Style of <Picture 3>'
        page.locator('.h3d-media-detail').last.get_by_role('button',name='移除').click()
        state=page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0]._h3FlushState())")
        assert state['scenes'][0]['shots'][0]['content']=='Show <Picture 1> with '
        assert state['project']['foundation']=='Style of '
        assert len(uploads)==3,'internal sorting/reload must not re-upload media'
        client=context.new_cdp_session(page)
        try:
            data_out={'items':[
                {'mimeType':'application/x-comfy-asset-info','data':json.dumps({'filename':'output-ref.png','subfolder':'runs','type':'output','display_name':'Frame'})},
                {'mimeType':'text/uri-list','data':'http://127.0.0.1:8189/view?filename=output-ref.png&type=output&preview=webp'},
            ],'dragOperationsMask':2}
            for event in ('dragEnter','dragOver','drop'):
                client.send('Input.dispatchDragEvent',{'type':event,**point,'data':data_out})
            page.wait_for_function("document.querySelectorAll('.h3d-media-detail').length===3",timeout=2500)
            page.locator('.h3d-tabs .h3d-tab').filter(has_text='台本').click()
            strip=page.locator('.h3d-media-strip').bounding_box()
            strip_point={'x':strip['x']+strip['width']/2,'y':strip['y']+strip['height']/2}
            data_in={'items':[{'mimeType':'text/uri-list','data':'http://127.0.0.1:8189/api/view?filename=input-ref.png&type=input'}],
                     'dragOperationsMask':1}
            for event in ('dragEnter','dragOver','drop'):
                client.send('Input.dispatchDragEvent',{'type':event,**strip_point,'data':data_in})
            page.wait_for_function("document.querySelectorAll('.h3d-media-card').length===4",timeout=2500)
        finally:client.detach()
        assert len(uploads)==5 and b'filename="output-ref.png"' in uploads[3] and b'filename="input-ref.png"' in uploads[4]
        assert asset_reads==[{'filename':['output-ref.png'],'subfolder':['runs'],'type':['output']},
                            {'filename':['input-ref.png'],'type':['input']}],asset_reads
        page.evaluate("""() => {window.testDropGuards=true;
            const n=window.comfyAPI.app.app.graph._nodes[0], state=JSON.parse(n._h3FlushState());
            state.project.mode='t2v';n.widgets.find(w=>w.name==='h3_state').value=JSON.stringify(state);n._h3ReloadState();
        }""")
        page.locator('.h3d-tabs .h3d-tab').filter(has_text='台本').click()
        assert page.evaluate("JSON.parse(window.comfyAPI.app.app.graph._nodes[0]._h3FlushState()).project.mode") == "t2v"
        toolbar=page.locator('.h3d-media-strip')
        webp=artifacts/'reference.webp'
        Image.new('RGB',(9,8),'#324759').save(webp,format='WEBP')
        asset_path='/api/assets/14763365-53bf-4d26-a353-f87ba422c740/content'
        html_only={'items':[{'mimeType':'text/html','data':'<img src="/view?type=temp&amp;filename=thumb.png">'}],
                   'dragOperationsMask':1}
        remote={'items':[
            {'mimeType':'application/x-comfy-asset-info','data':json.dumps({'filename':'library.png','type':'output','media_kind':'image'})},
            {'mimeType':'text/uri-list','data':'http://127.0.0.1:8189'+asset_path}
        ],'dragOperationsMask':1}
        client=context.new_cdp_session(page)
        try:
            for number,(target,payload) in enumerate([
                (toolbar.get_by_role('button',name='添加素材',exact=False).first,data),
                (toolbar.get_by_role('button',name='input 图片',exact=False),{'items':[],'files':[str(webp.resolve())],'dragOperationsMask':1}),
                (toolbar.locator('.h3d-media-card').first,remote),
                (toolbar.get_by_role('button',name='添加素材',exact=False).first,{**data,'dragOperationsMask':16}),
                (toolbar.locator('.h3d-media-card').first,html_only),
            ], start=5):
                target.scroll_into_view_if_needed();rect=target.bounding_box()
                location={'x':rect['x']+rect['width']/2,'y':rect['y']+rect['height']/2}
                for event in ('dragEnter','dragOver'):
                    client.send('Input.dispatchDragEvent',{'type':event,**location,'data':payload})
                assert toolbar.evaluate("el => el.classList.contains('h3d-reference-dragover')"), "Toolbar owns nested drop targets"
                client.send('Input.dispatchDragEvent',{'type':'drop',**location,'data':payload})
                assert not toolbar.evaluate("el => el.classList.contains('h3d-reference-dragover')")
                page.wait_for_function("n=>document.querySelectorAll('.h3d-media-card').length===n",arg=number,timeout=2700)
            not_an_asset={'items':[{'mimeType':'text/plain','data':'just text'}],'dragOperationsMask':1}
            for event in ('dragEnter','dragOver','drop'):
                client.send('Input.dispatchDragEvent',{'type':event,**location,'data':not_an_asset})
            assert toolbar.locator('.h3d-media-card').count()==9
        finally:client.detach()
        assert len(uploads)==10
        assert b'filename="reference.webp"' in uploads[6] and b'filename="library.png"' in uploads[7]
        assert b'filename="reference.png"' in uploads[8] and b'filename="thumb.png"' in uploads[9]
        page.evaluate("window.testDropGuards=false")
        page.screenshot(path=str(artifacts/f'{mode}-drop.png'))
        # Outside the director, ComfyUI's normal PNG workflow import still runs.
        page.evaluate('()=>{window.oldH3Node=window.comfyAPI.app.app.graph._nodes[0];}')
        outside=context.new_cdp_session(page)
        try:
            for event in ('dragEnter','dragOver','drop'):
                outside.send('Input.dispatchDragEvent',{'type':event,'x':1950,'y':650,'data':data})
            page.wait_for_function('window.comfyAPI.app.app.graph._nodes.length===0',timeout=3500)
        finally:outside.detach()
        # Newer frontends open PNG workflows in another tab, keeping the
        # original graph alive. Check cleanup when the node is actually removed.
        page.evaluate("""() => {
            const old = window.oldH3Node;
            if (old.graph && old.graph !== window.comfyAPI.app.app.graph &&
                old.graph.getNodeById(old.id) === old) old.graph.remove(old);
        }""")
        assert page.evaluate('!window.oldH3Node._h3ReceiveReferenceDrop && !window.oldH3Node._h3ReleaseReferenceDrop')
        assert len(uploads)==10,'canvas workflow import must not become a director upload'
        assert not unexpected,unexpected
        assert not errors,errors
        print(json.dumps({'mode':mode,'file_drop':'PASS','uploads':len(uploads),'reorder_reload':'PASS','canvas_import':'PASS','cleanup':'PASS'}),flush=True)
    except Exception as e:
        print(ascii(e),flush=True)
        print(json.dumps({'mode':mode,'uploads':len(uploads),'unexpected':unexpected,'errors':errors,
            'requests':requests,'events':page.evaluate('window.dragEvents||[]'),
            'status':page.locator('.h3d-root').inner_text()[-300:] if page.locator('.h3d-root').count() else 'H3 node disappeared'}),flush=True)
        page.screenshot(path=str(artifacts/f'{mode}-failure.png'))
        raise
    finally:context.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--frontend-dir',type=Path,required=True)
    parser.add_argument('--artifacts',type=Path,required=True)
    args=parser.parse_args();args.artifacts.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        with p.chromium.launch(channel='chrome',headless=True) as browser:
            for modern in (False,True):run(browser,args.frontend_dir,args.artifacts,modern)
