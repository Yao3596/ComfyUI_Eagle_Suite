"""V2 gacha UI on real Classic/Nodes2; draws, SQLite and queues are fixtures."""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
from playwright.sync_api import expect,sync_playwright
from check_gallery_browser_layout import install_fixture

BASE='http://127.0.0.1:8189'

def run(browser,frontend,artifacts,modern):
    mode='nodes2' if modern else 'classic'
    context=browser.new_context(viewport={'width':1800,'height':1200})
    page=context.new_page();page.set_default_timeout(10000)
    errors=[];draws=[];settings_writes=[];queues=[];cached={};lookups=[];forbidden=[];old_response=[False];backend_version=[2]
    page.on('pageerror',lambda error:errors.append(str(error)))
    install_fixture(page,BASE,modern,False,'legacy',frontend)
    defaults={'gacha_provider':'database','gacha_allocation_mode':'exact','gacha_seed':17,
      'gacha_category_counts':{'outfit':4,'expression':1},'gacha_model_planning':False,'gacha_facet_counts':{},
      'gacha_facet_modes':{'pose.gaze':'off'},'gacha_holding_mode':'daily','gacha_min_post_count':6500}
    def api(route):
        path=urlsplit(route.request.url).path
        if path in ('/prompt','/api/prompt'):
            queues.append(path);return route.fulfill(json={'prompt_id':'forbidden-fixture'})
        if path in ('/danbooru_search/search','/danbooru_search/related'):
            forbidden.append(path);return route.fulfill(json={'success':True,'results':[]})
        if path=='/danbooru_search/settings':
            if route.request.method=='POST':settings_writes.append(route.request.post_data_json)
            return route.fulfill(json={'success':True,'settings':defaults,'capabilities':{'gacha_controls_version':backend_version[0]}})
        if path=='/danbooru_search/library':
            return route.fulfill(json={'success':True,'facets':{},'bootstrap':{'ready':True}})
        if path=='/danbooru_search/exclusion_suggestions':
            query=parse_qs(urlsplit(route.request.url).query).get('q',[''])[0];lookups.append(query)
            return route.fulfill(json={'success':True,'source':'local_db','partial':False,'items':[
              {'tag':'black_hair','translation':'黑色头发','matched_by':'translation'},
              {'tag':'long_hair','translation':'长头发','matched_by':'translation'}]})
        if path=='/danbooru_search/cache_selection':
            if route.request.method=='POST':
                body=route.request.post_data_json;cached[body['node_id']]=body
                return route.fulfill(json={'success':True})
            node_id=parse_qs(urlsplit(route.request.url).query).get('node_id',[''])[0]
            return route.fulfill(json={'success':True,'found':node_id in cached,**cached.get(node_id,{})})
        if path=='/danbooru_search/gacha':
            request=route.request.post_data_json;draws.append(request)
            if old_response[0]:
                old_response[0]=False
                return route.fulfill(json={'success':True,'tags':[{'tag':'obsolete_response','source':'gacha'}]})
            if request.get('gacha_character_mode')=='fixed':
                return route.fulfill(json={'success':True,'gacha_controls_version':2,'provider':'database','replaced_tags':[],
                  'tags':[{'tag':'sitting','facets':['pose.posture'],'source':'gacha_v2'}]})
            return route.fulfill(json={'success':True,'gacha_controls_version':2,'provider':'database','data_source':'sqlite','name':'fixture validated',
              'replaced_tags':['black_hair','blue_eyes'],'tags':[{'tag':'blonde_hair','kind':'appearance','source':'gacha_database','facets':['hair.color'],'trait_slot':'hair.color','trait_slots':['hair.color']}]})
        if path=='/danbooru_search/translate_tags_batch':return route.fulfill(json={'success':True,'translations':{},'metadata':{}})
        return route.fallback()
    page.route('**/danbooru_search/**',api);page.route('**/prompt',api)
    def state():return page.evaluate("JSON.parse(window.gachaNode.widgets.find(w=>w.name==='selection_data').value||'{}')")
    def field(name,kind):return page.locator(f'[data-gacha-field="{name}"] {kind}')
    def switch(key):return page.locator(f'[data-gacha-group="{key}"]')
    def create():
        page.evaluate("""()=>{const a=window.comfyAPI.app.app;a.graph.clear();
          const n=window.LiteGraph.createNode('DanbooruVueSearchNode');n.pos=[80,70];a.graph.add(n);n.setSize([1200,1080]);
          window.gachaNode=n;a.canvas.ds.scale=.8;a.canvas.ds.offset=[20,20];a.canvas.setDirty(true,true);}""")
    try:
        page.goto(BASE,wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.DanbooruVueSearchNode)')
        create();page.locator('.dbs-task-tab[data-task="gacha"]').click()
        page.wait_for_function("JSON.parse(window.gachaNode.widgets.find(w=>w.name==='selection_data').value).gacha_controls_version===2")
        page.wait_for_timeout(900)
        assert page.locator('[data-gacha-group]').count()==8
        expect(switch('outfit')).to_have_attribute('aria-pressed','true')
        expect(switch('expression')).to_have_attribute('aria-pressed','false')
        expect(switch('interaction')).to_have_attribute('aria-pressed','false')
        assert 'gacha_category_counts' not in state() and 'gacha_facet_modes' not in state()
        first_history=state()['gacha_history_id'];assert len(first_history)==36
        assert state()['gacha_character_mode']=='fixed'
        expect(page.locator('[data-gacha-character-mode="fixed"]')).to_have_attribute('aria-pressed','true')
        assert page.locator('[data-gacha-character-group]').count()==0
        assert page.locator('.dbs-gacha-controls input[type=number]:visible').count()==0
        assert not any(word in page.locator('.dbs-gacha-controls').inner_text() for word in ('配额','84','数量分配','必选','高级精确'))
        page.screenshot(path=str(artifacts/f'{mode}-gacha-fixed.png'))

        switch('outfit').click();expect(switch('outfit')).to_have_attribute('aria-pressed','false')
        switch('outfit').click();expect(switch('outfit')).to_have_attribute('aria-pressed','true')
        page.locator('[data-gacha-character-mode="vary"]').click()
        assert page.locator('[data-gacha-character-group]').count()==4
        expect(page.locator('[data-gacha-character-group="hair"]')).to_have_attribute('aria-pressed','true')
        expect(page.locator('[data-gacha-character-group="face"]')).to_have_attribute('aria-pressed','true')
        expect(page.locator('[data-gacha-character-group="body"]')).to_have_attribute('aria-pressed','false')
        page.locator('[data-gacha-character-group="body"]').click()
        assert state()['gacha_character_groups']['body'] is True
        field('gacha_density','select').select_option('rich')
        advanced=page.locator('[data-gacha-advanced="true"]');assert not advanced.evaluate('element=>element.open')
        advanced.locator('summary').click()
        expect(field('gacha_seed','input')).to_have_value('17')
        field('gacha_seed','input').fill('0');field('gacha_seed','input').press('Tab')
        expect(field('gacha_min_post_count','input')).to_have_value('6500')
        advanced.locator('summary').click()
        page.locator('.dbs-gacha-context textarea').fill('sunset garden');page.locator('.dbs-gacha-context textarea').press('Tab')

        # IME changes only query local data; choosing a suggestion commits the
        # canonical tag, while ordinary globs retain manual-entry support.
        exclusion=page.locator('[data-exclusion-query]')
        exclusion.dispatch_event('compositionstart')
        exclusion.fill('头发');page.wait_for_timeout(350)
        assert not lookups and not state()['gacha_excluded_tags']
        exclusion.dispatch_event('compositionend')
        suggestion=page.locator('[data-exclusion-suggestion][data-tag="black_hair"]')
        expect(suggestion).to_be_visible()
        assert state()['gacha_excluded_tags']==''
        suggestion.click()
        assert state()['gacha_excluded_tags']=='black_hair'
        exclusion.fill('holding_*');exclusion.press('Enter')
        assert 'holding_*' in state()['gacha_excluded_tags']
        assert page.locator('[data-exclusion-chip]').count()==2

        # Feed actual hidden-widget data through restoration to ensure pinned
        # and trait-slot metadata survive the normal UI normalization path.
        page.evaluate("""()=>{const n=window.gachaNode,w=n.widgets.find(w=>w.name==='selection_data'),s=JSON.parse(w.value);
          s.selected_tags=[{tag:'(Black_Hair:1.25)',source:'manual'},
            {tag:'blue_eyes',source:'manual'},{tag:'smile',source:'manual'},
            {tag:'hat',source:'gacha_database',pinned:true}];
          w.value=JSON.stringify(s);n._eagleRestoreUiState();}""")
        expect(page.locator('.dbte-chip').filter(has_text='Black Hair')).to_be_visible()
        page.locator('.dbte-chip').filter(has_text='blue eyes').click(button='right')
        page.get_by_role('button',name='锁定特征',exact=True).click()
        expect(page.get_by_role('button',name='解除锁定',exact=True)).to_be_visible()
        assert next(item for item in state()['selected_tags'] if item['tag']=='blue_eyes')['pinned'] is True
        page.get_by_role('button',name='收起标签详情',exact=True).click()
        page.get_by_role('button',name='🎴 抽取搭配',exact=True).click()
        expect(page.locator('.dbte-chip').filter(has_text='blonde hair')).to_be_visible()
        assert page.locator('.dbte-chip').filter(has_text='Black Hair').count()==0
        assert any(item['tag']=='blue_eyes' and item['pinned'] for item in state()['selected_tags'])
        assert any(item['tag']=='smile' for item in state()['selected_tags'])
        assert any(item['tag']=='hat' and item['pinned'] for item in state()['selected_tags'])
        request=draws[-1]
        assert request['gacha_controls_version']==2 and request['seed']==0
        assert request['history_id']==first_history and request['gacha_history_id']==first_history
        assert request['node_id']==str(page.evaluate('window.gachaNode.id'))
        assert request['gacha_character_mode']=='vary' and request['gacha_character_groups']['body']
        assert 'sunset garden' not in request['character_tags'] and request['gacha_context']=='sunset garden'
        assert any(item.get('pinned') for item in request['selected_tags'])
        assert 'gacha_facet_counts' not in request and 'gacha_category_modes' not in request
        assert request['gacha_groups']['expression'] is False
        before_old=state()['selected_tags'];old_response[0]=True
        page.get_by_role('button',name='🎴 抽取搭配',exact=True).click()
        expect(page.locator('.dbs-gacha-status')).to_contain_text('新版用途开关')
        assert state()['selected_tags']==before_old,'an old service cannot silently ignore v2 switches'

        revision=state()['draft_revision']
        page.evaluate("""()=>window.gachaNode.onExecuted({gacha_result:[JSON.stringify({name:'执行搭配',
          warning:'角色组合候选不足，请调整变化用途',replaced_tags:['blonde_hair'],
          tags:[{tag:'red_hair',facets:['hair.color'],trait_slot:'hair.color',trait_slots:['hair.color'],source:'gacha_v2'}]})]})""")
        expect(page.locator('.dbte-chip').filter(has_text='red hair')).to_be_visible()
        expect(page.locator('.dbs-gacha-status')).to_contain_text('角色组合候选不足')
        assert state()['draft_revision']==revision,'receiving execution results must not create a new user draft'
        assert next(item for item in state()['selected_tags'] if item['tag']=='red_hair')['trait_slots']==['hair.color']
        page.evaluate("""()=>window.gachaNode.onExecuted({gacha_result:[JSON.stringify({name:'只更换姿态',replaced_tags:[],
          tags:[{tag:'sitting',source:'gacha_v2',facets:['pose.posture']}]})]})""")
        expect(page.locator('.dbte-chip').filter(has_text='red hair')).to_be_visible()
        expect(page.locator('.dbte-chip').filter(has_text='sitting')).to_be_visible()
        page.screenshot(path=str(artifacts/f'{mode}-gacha-vary.png'))
        page.locator('[data-gacha-character-mode="fixed"]').click()
        page.get_by_role('button',name='🎴 抽取搭配',exact=True).click()
        expect(page.locator('.dbte-chip').filter(has_text='red hair')).to_be_visible()
        assert page.locator('.dbte-chip').filter(has_text='Black Hair').count()==0

        page.evaluate("async()=>{const a=window.comfyAPI.app.app;await a.loadGraphData(a.graph.serialize());window.gachaNode=a.graph._nodes[0];}")
        expect(page.locator('[data-gacha-character-mode="fixed"]')).to_have_attribute('aria-pressed','true')
        assert state()['gacha_character_groups']['body'] is True
        assert next(item for item in state()['selected_tags'] if item['tag']=='blue_eyes')['pinned'] is True
        expect(page.locator('.dbte-chip').filter(has_text='red hair')).to_be_visible()
        assert state()['gacha_history_id']==first_history
        assert page.locator('[data-exclusion-chip]').count()==2
        assert not page.locator('[data-gacha-advanced="true"]').evaluate('element=>element.open')
        assert state()['gacha_seed']==0 and state()['gacha_density']=='rich'
        page.locator('.dbte-head button[title="Danbooru / 模型连接设置"]').click()
        assert page.locator('.dbs-settings-nav').get_by_role('button',name='抽卡',exact=True).count()==0
        assert page.locator('.dbs-settings-modal [data-gacha-group]').count()==0
        page.locator('.dbs-settings-modal').get_by_role('button',name='保存',exact=True).click()
        page.wait_for_function('!document.querySelector(".dbs-settings-modal")')
        assert len(settings_writes)==1 and 'gacha_groups' not in settings_writes[0]
        page.screenshot(path=str(artifacts/f'{mode}-gacha-frozen-current.png'))

        create();page.locator('.dbs-task-tab[data-task="gacha"]').click();page.wait_for_timeout(1000)
        expect(page.locator('[data-gacha-character-mode="fixed"]')).to_have_attribute('aria-pressed','true')
        expect(switch('outfit')).to_have_attribute('aria-pressed','true')
        assert state()['gacha_history_id']!=first_history
        assert state()['gacha_character_mode']=='fixed' and state()['gacha_seed']==17
        # A duplicated node also needs a new history scope, whereas ordinary
        # serialize/reload above retained the original node's ID.
        page.evaluate("""()=>{const a=window.comfyAPI.app.app,n=window.gachaNode.clone();
          n.pos=[1450,80];a.graph.add(n);window.gachaClone=n;}""")
        page.wait_for_timeout(1000)
        ids=page.evaluate("[window.gachaNode,window.gachaClone].map(n=>JSON.parse(n.widgets.find(w=>w.name==='selection_data').value).gacha_history_id)")
        assert len(set(ids))==2 and all(ids),ids
        # Older servers must leave an existing auto flag untouched but cannot
        # accept a new enable action or silently ignore the new switches.
        backend_version[0]=1;page.reload(wait_until='domcontentloaded')
        page.wait_for_function('Boolean(window.LiteGraph?.registered_node_types?.DanbooruVueSearchNode)')
        create();page.locator('.dbs-task-tab[data-task="gacha"]').click()
        expect(page.locator('.dbs-gacha-compatibility')).to_contain_text('Ctrl+F5')
        page.evaluate("""()=>{const n=window.gachaNode,w=n.widgets.find(w=>w.name==='selection_data');
          w.value=JSON.stringify({...JSON.parse(w.value),auto_gacha:true});n._eagleRestoreUiState();}""")
        auto=page.locator('.dbte-auto').filter(has_text='每次执行换卡').locator('input')
        expect(auto).to_be_checked();assert state()['auto_gacha'] is True
        auto.uncheck();expect(auto).to_be_disabled()
        expect(page.get_by_role('button',name='🎴 抽取搭配',exact=True)).to_be_disabled()
        page.screenshot(path=str(artifacts/f'{mode}-gacha-old-backend.png'))
        assert not queues and not forbidden,(queues,forbidden)
        assert lookups and not errors,(lookups,errors)
        print(json.dumps({'mode':mode,'v2_migration':True,'binary_groups':8,'character_default_fixed':True,
          'safe_replacement':True,'native_result_warning':True,'local_chinese_exclusions':True,'reload':True,
          'uuid_workflow_and_clone_isolation':True,'native_queue_calls':0}))
    except Exception:
        page.screenshot(path=str(artifacts/f'{mode}-gacha-failure.png'))
        print(json.dumps({'mode':mode,'errors':errors,'draws':draws,'state':state()},ensure_ascii=True))
        raise
    finally:context.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--frontend-dir',type=Path,required=True);parser.add_argument('--artifacts',type=Path,required=True)
    args=parser.parse_args();args.artifacts.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p,p.chromium.launch(channel='chrome',headless=True) as browser:
        for modern in (True,False):run(browser,args.frontend_dir,args.artifacts,modern)
