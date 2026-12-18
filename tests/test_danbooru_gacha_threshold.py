"""Per-node popularity filters against the actual cached candidate handlers."""
import ast
import copy
import logging
import math
import random
import re
import time
from pathlib import Path
from types import SimpleNamespace

SOURCE=Path(__file__).resolve().parents[1]/'eagle_suite/danbooru_search.py'


def runtime():
    tree=ast.parse(SOURCE.read_text('utf-8-sig'))
    names={'_gacha_runtime_settings','_load_gacha_catalog','_build_gacha_buckets','_weighted_pick','_fine_library_gacha'}
    body=[item for item in tree.body if isinstance(item,ast.FunctionDef) and item.name in names]
    keys=next(item.value for item in tree.body if isinstance(item,ast.Assign)
      and any(isinstance(target,ast.Name) and target.id=='GACHA_NODE_SETTING_KEYS' for target in item.targets))
    rows=[{'tag':name,'category':'general','post_count':count,'facets':['pose.hands'],'rating':'safe'}
      for name,count in [('standing',100),('sitting',6000),('walking',20000)]]
    reads=[];samples=[]

    class Library:
        def __init__(self,path):pass
        def gacha_catalog(self,minimum,limit):
            reads.append((minimum,limit))
            return copy.deepcopy([row for row in rows if row['post_count']>=minimum][:limit])
        def sample_pool(self,facets,minimum):
            samples.append(minimum)
            # One approved row; the other two exercise heuristic fallback.
            return copy.deepcopy([row for row in rows if row['tag']=='standing' and row['post_count']>=minimum])

    ns={'load_settings':lambda:{'gacha_min_post_count':5000,'gacha_holding_mode':'none','gacha_avoid_duplicates':False},
      'GACHA_NODE_SETTING_KEYS':ast.literal_eval(keys),'Library':Library,'LIBRARY_PATH':'fixture.sqlite3',
      'TAGS_CSV_PATH':'fixture.csv','os':SimpleNamespace(path=SimpleNamespace(isfile=lambda _:True)),
      '_load_tag_catalog':lambda:[],'_gacha_catalog_source':None,'_gacha_buckets':None,'_gacha_history':[],
      '_IDENTITY_TAG_PATTERNS':(),'_GACHA_EXCLUDED_PATTERNS':(),'PROMPT_KIND_LABELS':{'action':'动作'},
      '_infer_prompt_kind':lambda *args:'action','_infer_gacha_facets':lambda row:row.get('facets',['pose.hands']),
      '_gacha_item_allowed':lambda item,settings:True,'FACETS':{'pose.hands':('姿势/手部','action')},
      '_gacha_item':lambda tag,kind,source,cn,count:{'tag':tag,'kind':kind,'post_count':count},
      'logger':logging.getLogger('gacha-threshold-test'),'re':re,'random':random,'math':math,'time':time}
    exec(compile(ast.Module(body=body,type_ignores=[]),str(SOURCE),'exec'),ns)
    return ns,rows,reads,samples


def test_weighted_pick_uses_low_and_high_node_thresholds_not_global():
    ns,rows,_,_=runtime()
    low=ns['_weighted_pick'](rows,3,random.Random(1),set(),{'gacha_min_post_count':0})
    assert {row['tag'] for row in low}=={'standing','sitting','walking'}
    high=ns['_weighted_pick'](rows,3,random.Random(1),set(),{'gacha_min_post_count':10000})
    assert [row['tag'] for row in high]==['walking']


def test_shared_pool_is_not_pruned_by_global_threshold_and_reuses_bounded_read():
    ns,_,reads,_=runtime()
    pool=ns['_build_gacha_buckets']()
    high=ns['_weighted_pick'](pool['action'],3,random.Random(1),set(),{'gacha_min_post_count':10000})
    assert [row['tag'] for row in high]==['walking']
    same=ns['_build_gacha_buckets']()
    assert same is pool
    low=ns['_weighted_pick'](same['action'],3,random.Random(1),set(),{'gacha_min_post_count':0})
    assert {row['tag'] for row in low}=={'standing','sitting','walking'}
    assert len(reads)==1 and reads[0][0]==0 and reads[0][1]<=100000
    assert ns['_gacha_catalog_source']=='sqlite'
    ns['_gacha_buckets']=None
    ns['_build_gacha_buckets']()
    assert len(reads)==2,'existing annotation/catalog invalidation must still refresh the shared pool'


def test_facet_approved_and_heuristic_paths_obey_the_same_node_threshold():
    ns,_,reads,samples=runtime()
    high=ns['_fine_library_gacha']('',42,None,{'pose.hands':3},{'gacha_min_post_count':10000})
    assert [row['tag'] for row in high['tags']]==['walking']
    low=ns['_fine_library_gacha']('',42,None,{'pose.hands':3},{'gacha_min_post_count':0})
    assert {row['tag'] for row in low['tags']}=={'standing','sitting','walking'}
    assert samples==[10000,0]
    assert len(reads)==1,'changing node thresholds must not re-read SQLite for every draw'
