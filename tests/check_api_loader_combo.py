"""Native classic/Nodes 2.0 API profile selector; fixture API, no model calls."""
import argparse
import ast
import json
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
from check_gallery_browser_layout import install_fixture, ROOT, EAGLE_PREFIX


def loader_definition():
    path=ROOT/'eagle_suite/api_key_node.py'
    cls=next(n for n in ast.parse(path.read_text('utf-8-sig')).body if isinstance(n,ast.ClassDef) and n.name=='EagleAPILoader')
    method=next(n for n in cls.body if isinstance(n,ast.FunctionDef) and n.name=='INPUT_TYPES')
    inputs=ast.literal_eval(next(n.value for n in method.body if isinstance(n,ast.Return)))
    return {'EagleAPILoader':{'name':'EagleAPILoader','display_name':'API configuration loader','description':'',
        'python_module':'custom_nodes.ComfyUI_Eagle_Suite','input':inputs,'input_order':{k:list(v) for k,v in inputs.items()},
        'output':['STRING','STRING','STRING','API_CONFIG','STRING'], 'output_name':['api_key','base_url','model','api_config','model_type'],
        'output_is_list':[False]*5,'category':'Eagle/API','output_node':True}}


def native_menu(page, modern, expected, screenshot=None, choose=None):
    """Open the actual installed renderer's menu with a pointer, not a widget stub."""
    if modern:
        page.locator('.lg-node').get_by_role('combobox').click()
        entries = page.get_by_role('option')
    else:
        point=page.evaluate("""()=>{const a=window.comfyAPI.app.app,n=a.graph._nodes[0],w=n.widgets.find(w=>w.name==='model_name');
          const r=a.canvas.canvas.getBoundingClientRect(),d=a.canvas.ds;
          return {x:r.x+(n.pos[0]+n.size[0]*.65+d.offset[0])*d.scale,y:r.y+(n.pos[1]+w.last_y+10+d.offset[1])*d.scale};}""")
        page.mouse.click(point['x'],point['y'])
        page.wait_for_selector('.litecontextmenu',state='attached',timeout=2500)
        entries=page.locator('.litecontextmenu .litemenu-entry')
    page.wait_for_timeout(100)
    names=[text.strip() for text in entries.all_text_contents()]
    if screenshot:
        page.screenshot(path=str(screenshot))
    assert names == expected, ('native menu entries', names, expected)
    if choose:
        entries.filter(has_text=choose).click()
    elif modern:
        page.keyboard.press('Escape')
    else:
        page.mouse.click(1150,800)


def run(browser,frontend,artifacts,modern):
    mode='nodes2' if modern else 'classic'
    context=browser.new_context(viewport={'width':1500,'height':1000})
    page=context.new_page();errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    install_fixture(page,'http://127.0.0.1:8189',modern,False,'legacy',frontend)
    calls=[]
    response={'mode':'success'}
    def api(route):
        path=urlparse(route.request.url).path
        if path in ('/extensions','/api/extensions'):
            return route.fulfill(json=[EAGLE_PREFIX+'js/api_key_input.js'])
        if path in ('/object_info','/api/object_info'):
            return route.fulfill(json=loader_definition())
        if path=='/api_loader/profiles':
            if response['mode']=='failure':
                return route.fulfill(json={'success':False,'error':'Temporary read failure'})
            if response['mode']=='http_error':
                return route.fulfill(status=500,json={'success':False,'error':'Temporary read failure'})
            if response['mode']=='invalid_json':
                return route.fulfill(body='temporary invalid json',content_type='text/plain')
            if response['mode']=='network_error':
                return route.abort()
            malformed={'string_profiles':'STRING','null_profiles':None,'object_profiles':{'model':'Profile C'}}
            if response['mode'] in malformed:
                return route.fulfill(json={'success':True,'profiles':malformed[response['mode']]})
            if response['mode']=='empty':
                return route.fulfill(json={'success':True,'profiles':[],'items':[],
                    'active_profile':'','config_revision':'empty'})
            if response['mode']=='changed':
                return route.fulfill(json={'success':True,'profiles':['Profile A','Profile B','Profile C'],
                    'items':[],'active_profile':'Profile A','config_revision':'changed'})
            return route.fulfill(json={'success':True,'profiles':['Profile A','Profile B'],
                'active_profile':'Profile A','config_revision':'fixture','items':[]})
        if path.startswith('/api_loader/') or path in ('/prompt','/api/prompt'):
            calls.append(path)
            return route.fulfill(json={'success':False,'error':'No writes/model requests allowed in fixture'})
        return route.fallback()
    page.route('**/*',api)
    try:
        page.goto('http://127.0.0.1:8189',wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.EagleAPILoader)')
        page.evaluate("""()=>{const a=window.comfyAPI.app.app;a.graph.clear();
          const n=window.LiteGraph.createNode('EagleAPILoader');n.pos=[180,130];a.graph.add(n);n.setSize([430,450]);
          a.canvas.ds.scale=1;a.canvas.ds.offset=[20,20];a.canvas.setDirty(true,true);}
        """)
        page.wait_for_function("window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='model_name')?.options?.values?.includes('Profile B')")
        page.wait_for_timeout(100)
        state=page.evaluate("""()=>{const n=window.comfyAPI.app.app.graph._nodes[0],w=n.widgets.find(w=>w.name==='model_name');
          return {name:w.name,type:w.type,value:w.value,last_y:w.last_y,constructor:w.constructor.name,
            draw:String(w.draw).slice(0,160),mouse:String(w.mouse||w.onMouse).slice(0,160),size:Array.from(n.size)};}""")
        print(json.dumps({'mode':mode,'widget':state}),flush=True)
        if modern:
            page.locator('.lg-node').get_by_role('combobox').click()
            page.get_by_role('option',name='Profile B',exact=True).click()
        else:
            point=page.evaluate("""()=>{const a=window.comfyAPI.app.app,n=a.graph._nodes[0],w=n.widgets.find(w=>w.name==='model_name');
              const r=a.canvas.canvas.getBoundingClientRect(),d=a.canvas.ds;
              return {x:r.x+(n.pos[0]+n.size[0]*.65+d.offset[0])*d.scale,y:r.y+(n.pos[1]+w.last_y+10+d.offset[1])*d.scale};}""")
            page.mouse.click(point['x'],point['y'])
            page.wait_for_selector('.litecontextmenu',timeout=1500)
            page.locator('.litecontextmenu .litemenu-entry').filter(has_text='Profile B').click()
        page.wait_for_function("window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='model_name')?.value==='Profile B'")
        # ComfyUI's global Refresh reloads the backend STRING input definition.
        # The dynamic profile selector must keep its own model names afterwards.
        page.evaluate('async()=>{await window.comfyAPI.app.app.refreshComboInNodes()}')
        page.wait_for_timeout(100)
        native_menu(page,modern,['Profile A','Profile B'],artifacts/f'{mode}-global-refresh.png')
        # Older refresh hooks/extensions may write the raw backend input kind.
        # Exercise our widget boundary and the real native menu's STRING path.
        page.evaluate("kind=>{window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo.options.values=kind}",
            loader_definition()['EagleAPILoader']['input']['required']['model_name'][0])
        native_menu(page,modern,['Profile A','Profile B'],artifacts/f'{mode}-string-schema-boundary.png')
        for failure in ('failure','http_error','invalid_json','network_error',
                'string_profiles','null_profiles','object_profiles'):
            response['mode']=failure
            page.evaluate("async()=>{await window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='📂 加载本地配置').callback()}")
            native_menu(page,modern,['Profile A','Profile B'],artifacts/f'{mode}-{failure}.png')
        response['mode']='success'
        prompt=page.evaluate("async()=>{const a=window.comfyAPI.app.app,p=await a.graphToPrompt();return p.output[a.graph._nodes[0].id]}")
        assert prompt['inputs']['model_name']=='Profile B',prompt
        assert not any(name.startswith('model_name#') for name in prompt['inputs']),prompt
        page.evaluate("async()=>{const a=window.comfyAPI.app.app;await a.loadGraphData(a.graph.serialize())}")
        page.wait_for_function("(()=>{const w=window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='model_name');return w?.value==='Profile B'&&w.options.values?.includes('Profile B')&&w.constructor.name==='ComboWidget'})()")
        # Migrate a workflow saved by the earlier duplicate-name implementation.
        page.evaluate("""async()=>{const a=window.comfyAPI.app.app,s=a.graph.serialize();
          s.nodes[0].widgets_values_named={'model_name#1':'Profile B'};s.nodes[0].widgets_values[0]='Profile A';
          await a.loadGraphData(s);}""")
        page.wait_for_function("(()=>{const w=window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='model_name');return w?.value==='Profile B'&&w.options.values?.includes('Profile B')})()")
        migrated=page.evaluate("async()=>{const a=window.comfyAPI.app.app,p=await a.graphToPrompt();return p.output[a.graph._nodes[0].id].inputs}")
        assert migrated['model_name']=='Profile B',migrated
        assert not any(name.startswith('model_name#') for name in migrated),migrated
        response['mode']='empty'
        page.evaluate("async()=>{await window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='📂 加载本地配置').callback()}")
        empty=page.evaluate("()=>{const w=window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo;return {value:w.value,values:w.options.values}}")
        assert empty=={'value':'','values':['']},('a valid empty list must clear the selector',empty)
        native_menu(page,modern,[''],artifacts/f'{mode}-valid-empty.png')
        response['mode']='success'
        page.evaluate("async()=>{await window.comfyAPI.app.app.graph._nodes[0].widgets.find(w=>w.name==='📂 加载本地配置').callback()}")
        native_menu(page,modern,['Profile A','Profile B'],choose='Profile B')
        response['mode']='changed'
        page.wait_for_function("window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo.options.values.includes('Profile C')",timeout=6000)
        native_menu(page,modern,['Profile A','Profile B','Profile C'],artifacts/f'{mode}-file-change.png',choose='Profile C')
        changed=page.evaluate("async()=>{const a=window.comfyAPI.app.app,p=await a.graphToPrompt();return p.output[a.graph._nodes[0].id].inputs}")
        assert changed['model_name']=='Profile C',changed
        assert not calls,calls
        assert not errors,errors
        page.screenshot(path=str(artifacts/f'{mode}-selector.png'))
        print(json.dumps({'mode':mode,'switch':'PASS','prompt_name':'model_name','global_refresh':'PASS',
            'non_array_schema_boundary':'PASS','failed_reads_preserve_models':'PASS','reload':'PASS','legacy_name_migration':'PASS'}),flush=True)
    except:
        page.screenshot(path=str(artifacts/f'{mode}-failure.png'))
        raise
    finally:context.close()


def run_initial_failure(browser,frontend,artifacts,modern,pending=False):
    mode='nodes2' if modern else 'classic'
    context=browser.new_context(viewport={'width':1500,'height':1000})
    page=context.new_page()
    install_fixture(page,'http://127.0.0.1:8189',modern,False,'legacy',frontend)
    state={'fail':True,'reads':0}
    held=[]
    payload={'success':True,'profiles':['Profile A','Profile B'],
        'active_profile':'Profile A','config_revision':'fixture','items':[]}
    def api(route):
        path=urlparse(route.request.url).path
        if path in ('/extensions','/api/extensions'):
            return route.fulfill(json=[EAGLE_PREFIX+'js/api_key_input.js'])
        if path in ('/object_info','/api/object_info'):
            return route.fulfill(json=loader_definition())
        if path=='/api_loader/profiles':
            state['reads']+=1
            if pending and state['fail']:
                held.append(route)
                return
            if state['fail']:
                return route.fulfill(status=500,json={'success':False,'error':'Temporary read failure'})
            return route.fulfill(json=payload)
        if path.startswith('/api_loader/'):
            raise AssertionError(('unexpected API request',path))
        return route.fallback()
    page.route('**/*',api)
    try:
        page.goto('http://127.0.0.1:8189',wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.EagleAPILoader)')
        page.evaluate("""()=>{const a=window.comfyAPI.app.app;a.graph.clear();
          const n=window.LiteGraph.createNode('EagleAPILoader');n.pos=[180,130];a.graph.add(n);n.setSize([430,450]);
          a.canvas.ds.scale=1;a.canvas.ds.offset=[20,20];a.canvas.setDirty(true,true);}""")
        page.wait_for_function("window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo?.constructor.name==='ComboWidget'")
        page.wait_for_timeout(800)
        assert state['reads']>0
        if pending:
            page.evaluate("""async()=>{const a=window.comfyAPI.app.app,s=a.graph.serialize();
              s.nodes[0].widgets_values_named={'model_name#1':'Profile B'};s.nodes[0].widgets_values[0]='Profile A';
              await a.loadGraphData(s);}""")
            page.wait_for_timeout(800)
        page.evaluate('async()=>{await window.comfyAPI.app.app.refreshComboInNodes()}')
        page.evaluate("()=>{window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo.options.values='STRING'}")
        w=page.evaluate("()=>{const w=window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo;return {value:w.value,values:w.options.values}}")
        assert isinstance(w['values'],list),w
        assert w['values']==[''],w
        native_menu(page,modern,[''],artifacts/f'{mode}-initial-{"pending" if pending else "failed"}-safe.png')
        state['fail']=False
        for route in held:
            route.fulfill(json=payload)
        page.wait_for_timeout(4500)
        values=page.evaluate("window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo.options.values")
        assert values==['Profile A','Profile B'],('successful poll must hydrate the selector after initial failure',values,state['reads'])
        if pending:
            value=page.evaluate("window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo.value")
            assert value=='Profile B',('legacy workflow choice must survive pending reads',value)
        native_menu(page,modern,['Profile A','Profile B'],artifacts/f'{mode}-failure-recovery.png',choose='Profile B')
        print(json.dumps({'mode':mode,'initial_pending' if pending else 'initial_failure_poll_recovery':'PASS','profile_reads':state['reads']}),flush=True)
    except:
        page.screenshot(path=str(artifacts/f'{mode}-initial-failure.png'))
        raise
    finally:context.close()


def run_out_of_order(browser,frontend,artifacts,modern):
    """The recovery poll must supersede an older pending initial read."""
    mode='nodes2' if modern else 'classic'
    context=browser.new_context(viewport={'width':1500,'height':1000})
    page=context.new_page()
    install_fixture(page,'http://127.0.0.1:8189',modern,False,'legacy',frontend)
    state={'reads':0}
    held=[]
    latest={'success':True,'profiles':['Profile A','Profile B','Profile C'],
        'active_profile':'Profile A','config_revision':'revision-new','items':[]}
    def api(route):
        path=urlparse(route.request.url).path
        if path in ('/extensions','/api/extensions'):
            return route.fulfill(json=[EAGLE_PREFIX+'js/api_key_input.js'])
        if path in ('/object_info','/api/object_info'):
            return route.fulfill(json=loader_definition())
        if path=='/api_loader/profiles':
            state['reads']+=1
            if state['reads']==1:
                held.append(route)
                return
            return route.fulfill(json=latest)
        if path.startswith('/api_loader/'):
            raise AssertionError(('unexpected API request',path))
        return route.fallback()
    page.route('**/*',api)
    try:
        page.goto('http://127.0.0.1:8189',wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.EagleAPILoader)')
        page.evaluate("""()=>{const a=window.comfyAPI.app.app;a.graph.clear();
          const n=window.LiteGraph.createNode('EagleAPILoader');n.pos=[180,130];a.graph.add(n);n.setSize([430,450]);
          a.canvas.ds.scale=1;a.canvas.ds.offset=[20,20];a.canvas.setDirty(true,true);}""")
        page.wait_for_function("window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo?.options.values.includes('Profile C')",timeout=6000)
        assert held and state['reads']>=3,('initial read must overlap watcher plus hydration',state)
        native_menu(page,modern,['Profile A','Profile B','Profile C'],choose='Profile C')
        held.pop().fulfill(json={'success':True,'profiles':['Profile A','Profile B'],
            'active_profile':'Profile A','config_revision':'revision-old','items':[]})
        page.wait_for_timeout(150)
        actual=page.evaluate("()=>{const w=window.comfyAPI.app.app.graph._nodes[0]._eagleProfileCombo;return {value:w.value,values:w.options.values}}")
        assert actual=={'value':'Profile C','values':['Profile A','Profile B','Profile C']},('stale initial read must not overwrite latest models or user choice',actual)
        page.wait_for_timeout(2300)
        native_menu(page,modern,['Profile A','Profile B','Profile C'],artifacts/f'{mode}-out-of-order.png')
        prompt=page.evaluate("async()=>{const a=window.comfyAPI.app.app,p=await a.graphToPrompt();return p.output[a.graph._nodes[0].id].inputs}")
        assert prompt['model_name']=='Profile C',('subsequent poll must preserve the user choice',prompt)
        print(json.dumps({'mode':mode,'out_of_order_initial_read':'PASS','profile_reads':state['reads']}),flush=True)
    except:
        page.screenshot(path=str(artifacts/f'{mode}-out-of-order-failure.png'))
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
            for modern in (False,True):run_initial_failure(browser,args.frontend_dir,args.artifacts,modern)
            for modern in (False,True):run_initial_failure(browser,args.frontend_dir,args.artifacts,modern,pending=True)
            for modern in (False,True):run_out_of_order(browser,args.frontend_dir,args.artifacts,modern)
