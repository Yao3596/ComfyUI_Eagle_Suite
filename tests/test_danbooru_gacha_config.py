"""Execute the real small control handlers with isolated data; no Comfy jobs."""
import ast
import asyncio
import copy
import json
from pathlib import Path
from types import SimpleNamespace
import pytest

SOURCE=Path(__file__).resolve().parents[1]/'eagle_suite/danbooru_search.py'

def handlers():
    tree=ast.parse(SOURCE.read_text('utf-8-sig'))
    names={'_gacha_runtime_settings','route_gacha','route_get_cache','route_post_cache'}
    selected=[item for item in tree.body if isinstance(item,(ast.FunctionDef,ast.AsyncFunctionDef)) and item.name in names]
    for item in selected:item.decorator_list=[]
    defaults={'gacha_provider':'database','gacha_seed':-1,'gacha_holding_mode':'none','gacha_category_counts':{'outfit':2}}
    calls=[]
    def draw(*args):
        calls.append(args)
        return {'tags':[],'provider':'database'}
    keys=next(item.value for item in tree.body if isinstance(item,ast.Assign)
      and any(isinstance(target,ast.Name) and target.id=='GACHA_NODE_SETTING_KEYS' for target in item.targets))
    namespace={'load_settings':lambda:copy.deepcopy(defaults),'asyncio':asyncio,'GACHA_NODE_SETTING_KEYS':ast.literal_eval(keys),
      '_selection_cache':{},'_normalize_reverse_scopes':lambda value:value or [],
      '_database_gacha':draw,'web':SimpleNamespace(json_response=lambda data,**_:data)}
    exec(compile(ast.Module(body=selected,type_ignores=[]),str(SOURCE),'exec'),namespace)
    return namespace,defaults,calls

def test_runtime_honors_node_planning_fields_without_changing_defaults():
    ns,defaults,_=handlers()
    overrides={'gacha_provider':'gallery','gacha_category_counts':{'outfit':0},'gacha_facet_counts':{'pose.hands':2},
      'gacha_model_planning':False,'gacha_avoid_duplicates':False,'gacha_seed':0,'gacha_online_query':'forest',
      'gacha_min_post_count':0,'enable_model_calls':True,'gacha_local_url':'unsafe'}
    result=ns['_gacha_runtime_settings'](overrides)
    for name,value in overrides.items():
        if name not in ('enable_model_calls','gacha_local_url'):assert result.get(name)==value,name
    assert 'enable_model_calls' not in result and 'gacha_local_url' not in result
    assert defaults['gacha_provider']=='database' and defaults['gacha_category_counts']=={'outfit':2}

def test_manual_draw_uses_the_same_saved_seed_and_constraints():
    ns,_,calls=handlers()
    data={'gacha_provider':'database','gacha_seed':0,'gacha_category_counts':{'outfit':3}}
    asyncio.run(ns['route_gacha'](SimpleNamespace(json=lambda:async_value(data))))
    assert calls[0][1]==0
    assert calls[0][-1]['gacha_category_counts']=={'outfit':3}

async def async_value(value):return value

def test_process_cache_round_trips_node_planning_without_model_secrets():
    ns,_,_=handlers()
    payload={'node_id':'91','gacha_provider':'database','gacha_seed':43,'gacha_facet_counts':{'pose.hands':2},
      'gacha_category_counts':{'outfit':3},'gacha_facet_modes':{'pose.hands':'required'},'gacha_api_key':'private'}
    assert asyncio.run(ns['route_post_cache'](SimpleNamespace(json=lambda:async_value(payload))))['success']
    result=asyncio.run(ns['route_get_cache'](SimpleNamespace(query={'node_id':'91'})))
    for key,value in payload.items():
        if key not in ('node_id','gacha_api_key'):assert result.get(key)==value,key
    assert 'private' not in json.dumps(result)


@pytest.mark.parametrize('provider',['rules','gallery'])
@pytest.mark.parametrize('node_seed,expected',[(None,17),(0,0)])
def test_auto_rules_and_gallery_keep_legacy_global_seed_and_explicit_zero(provider,node_seed,expected):
    tree=ast.parse(SOURCE.read_text('utf-8-sig'))
    cls=next(item for item in tree.body if isinstance(item,ast.ClassDef) and item.name=='DanbooruVueSearchNode')
    execute=next(item for item in cls.body if isinstance(item,ast.FunctionDef) and item.name=='execute')
    branch=next(item for item in execute.body if isinstance(item,ast.If) and 'auto_gacha' in ast.unparse(item.test))
    wrapper=ast.parse('def draw():\n    pass').body[0]
    wrapper.body=[ast.parse('selected_tags = []').body[0],branch,
      ast.Return(value=ast.Name(id='selected_tags',ctx=ast.Load()))]
    ast.fix_missing_locations(wrapper)
    parsed={'auto_gacha':True}
    if node_seed is not None:parsed['gacha_seed']=node_seed
    calls=[]
    def draw(*args,**kwargs):
        calls.append(args)
        return {'tags':[{'tag':'sitting','source':'gacha'}]}
    ns={'parsed':parsed,'selected_fill_only':False,'selected_tags':[],'selections':[],
      '_gacha_runtime_settings':lambda _:dict(gacha_provider=provider,gacha_seed=17),
      'character_tags':'','reverse_report':None,'enable_language_model':False,
      '_is_gacha_source':lambda _:False,'_rule_gacha':draw,'_gallery_gacha':draw,
      'logger':SimpleNamespace(warning=lambda _:None)}
    isolated=ast.parse(ast.unparse(ast.Module(body=[wrapper],type_ignores=[])))
    exec(compile(isolated,'<gacha-auto-branch>','exec'),ns)
    assert ns['draw']()==[{'tag':'sitting','source':'gacha'}]
    assert calls[0][2 if provider=='gallery' else 1]==expected
