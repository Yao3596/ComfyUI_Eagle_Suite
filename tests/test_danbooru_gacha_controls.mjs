import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeGachaConfig,gachaRequest,createGachaControls,GACHA_GROUPS,GACHA_CHARACTER_GROUPS,keepGachaTags,gachaTagIdentity,upgradeGachaWorkflow} from '../web/js/danbooru_gacha.js';

const defaults={gacha_provider:'rules',gacha_allocation_mode:'exact',gacha_seed:7,
  gacha_category_counts:{outfit:4,action:0,expression:1,scene:0,environment:0,composition:0,lighting:0},
  gacha_facet_counts:{},gacha_model_planning:false};
const a=normalizeGachaConfig({},defaults),b=normalizeGachaConfig({},defaults);
assert.equal(a.gacha_controls_version,2);assert.equal(a.gacha_provider,'rules');
assert.equal(a.gacha_groups.outfit,true);assert.equal(a.gacha_groups.pose,false);assert.equal(a.gacha_groups.world,false);
assert.equal(a.gacha_model_planning,false);assert.equal(a.gacha_seed,7);
assert.notEqual(a.gacha_history_id,b.gacha_history_id,'new nodes own independent history UUIDs');
assert.match(a.gacha_history_id,/^[\da-f-]{36}$/i);
a.gacha_groups.outfit=false;assert.equal(b.gacha_groups.outfit,true);
assert.equal(defaults.gacha_category_counts.outfit,4);
const initial=normalizeGachaConfig();
assert.equal(initial.gacha_character_mode,'fixed');
assert.deepEqual(initial.gacha_character_groups,{identity:false,body:false,hair:true,face:true});
assert.deepEqual(initial.gacha_groups,{outfit:true,expression:true,pose:true,interaction:false,world:true,camera:true,visual:true,adult:false});
const fine=normalizeGachaConfig({gacha_allocation_mode:'exact',gacha_category_counts:{outfit:4},gacha_facet_counts:{'pose.hands':2}});
assert.equal(fine.gacha_groups.pose,true);assert.equal(fine.gacha_groups.outfit,false,'nonzero legacy fine quotas replace broad quotas');
const forbidden=normalizeGachaConfig({gacha_facet_modes:{'clothing.collar':'off','pose.gaze':'off'}});
assert.equal(forbidden.gacha_groups.outfit,false);assert.equal(forbidden.gacha_groups.expression,false);
assert.equal(normalizeGachaConfig({gacha_facet_modes:{'hair.color':'off'}}).gacha_character_groups.hair,false);
const v2=normalizeGachaConfig({...initial,gacha_groups:{...initial.gacha_groups,outfit:true},gacha_category_counts:{outfit:0},gacha_facet_modes:{'clothing.collar':'off'}});
assert.equal(v2.gacha_groups.outfit,true,'old hidden quota/facet controls cannot alter v2 switches');
assert.ok(!('gacha_facet_modes' in v2));assert.ok(!('gacha_category_counts' in v2));
const saved=normalizeGachaConfig({...v2,gacha_seed:0,gacha_model_planning:false});
assert.equal(normalizeGachaConfig(JSON.parse(JSON.stringify(saved))).gacha_history_id,saved.gacha_history_id);
assert.notEqual(normalizeGachaConfig({}, {...saved}).gacha_history_id,saved.gacha_history_id,'global defaults cannot share a node history');
assert.equal(normalizeGachaConfig({gacha_avoid_holding:false}).gacha_holding_mode,'any');
const request=gachaRequest(saved);assert.equal(request.provider,'database');assert.equal(request.seed,0);
assert.equal(request.gacha_groups.outfit,true);assert.equal(request.gacha_model_planning,false);
const workflow=upgradeGachaWorkflow({selected_tags:[{tag:'blue_eyes',pinned:true}],library_enrichment_batch:35,gacha_facet_counts:{'pose.hands':3}},saved);
assert.equal(workflow.selected_tags[0].pinned,true);assert.equal(workflow.library_enrichment_batch,35);
assert.equal(workflow.gacha_history_id,saved.gacha_history_id);assert.ok(!('gacha_facet_counts' in workflow));

const taxonomy=readFileSync(new URL('../eagle_suite/danbooru_library.py',import.meta.url),'utf8').split('FACETS = {')[1].split('\n}')[0];
const keys=[...taxonomy.matchAll(/^\s+"([\w.]+)":/gm)].map(match=>match[1]);
const mapped=[...GACHA_GROUPS,...GACHA_CHARACTER_GROUPS].flatMap(group=>group.facets);
assert.equal(keys.length,84);assert.equal(new Set(mapped).size,84);assert.equal(mapped.length,84);
assert.deepEqual([...mapped].sort(),keys.sort(),'every stable facet belongs to one semantic group');
assert.equal(gachaTagIdentity('(Black_Hair:1.25)'),'black hair');
assert.equal(gachaTagIdentity('foo\\(bar\\)'),'foo(bar)');
const keep=keepGachaTags([{tag:'(Black_Hair:1.25)'},{tag:'Blue Eyes',pinned:true},{tag:'smile',source:'manual'},
  {tag:'sitting',source:'gacha_database'},{tag:'hat',source:'gacha_database',pinned:true}],['black hair','blue_eyes']);
assert.deepEqual(keep.map(item=>item.tag),['Blue Eyes','smile','hat']);
const unchanged={tag:'red_hair',source:'gacha_v2',trait_slots:['hair.color'],facets:['hair.color']};
assert.deepEqual(keepGachaTags([unchanged,{tag:'sitting',source:'gacha_v2'}]),[unchanged],
  'a later card without a replacement must retain the current character');
assert.deepEqual(keepGachaTags([unchanged],['red_hair']),[]);
const metadataFree={tag:'(Black_Hair:1.2)',source:'gacha'};
assert.deepEqual(keepGachaTags([metadataFree,{tag:'holding_bag',source:'gacha'}]),[metadataFree],
  'known trait syntax survives old workflow metadata gaps without retaining ordinary props');
const legacyTraits=['blonde_hair','blue_eyes','long_hair','high_ponytail','heterochromia','pointy_ears']
  .map(tag=>({tag,source:'gacha'}));
const legacyExtras=['hair_ribbon','hair_ornament','headwear','hat','sitting'].map(tag=>({tag,source:'gacha'}));
assert.deepEqual(keepGachaTags([...legacyTraits,...legacyExtras]),legacyTraits,
  'old color/length/style/eye traits survive pose-only redraw and fixed mode; accessories do not');
assert.deepEqual(keepGachaTags(legacyTraits,['blonde hair','blue_eyes']).map(item=>item.tag),
  ['long_hair','high_ponytail','heterochromia','pointy_ears']);
assert.deepEqual(keepGachaTags([{tag:'blonde_hair',source:'gacha',pinned:true}],['blonde_hair']),
  [{tag:'blonde_hair',source:'gacha',pinned:true}],'pinned traits win over replacement lists');

const h=(type,props,children)=>({type,props:props||{},children});
const props={modelValue:initial,enableModelCalls:false,onChange:value=>{props.modelValue=value;}};
const render=createGachaControls({h}).setup(props);
const walk=value=>Array.isArray(value)?value.flatMap(walk):value&&typeof value==='object'?[value,...walk(value.children)]:[];
const text=value=>Array.isArray(value)?value.map(text).join(''):value&&typeof value==='object'?text(value.children):String(value??'');
const switches=()=>walk(render()).filter(item=>item.props['data-gacha-group']);
const button=key=>switches().find(item=>item.props['data-gacha-group']===key);
assert.equal(switches().length,8);assert.equal(walk(render()).filter(item=>item.props['data-gacha-character-group']).length,0);
assert.doesNotMatch(text(render()),/精确|配额|84|必选|自动 →|4–6|7–10|11–15/);
assert.equal(walk(render()).find(item=>item.props['data-gacha-advanced']==='true').props.open,undefined);
assert.equal(button('outfit').props['aria-pressed'],true);
button('outfit').props.onClick();assert.equal(props.modelValue.gacha_groups.outfit,false);
button('outfit').props.onClick();assert.equal(props.modelValue.gacha_groups.outfit,true);
walk(render()).find(item=>item.props['data-gacha-character-mode']==='vary').props.onClick();
assert.equal(props.modelValue.gacha_character_mode,'vary');
const character=()=>walk(render()).filter(item=>item.props['data-gacha-character-group']);
assert.equal(character().length,4);
assert.equal(character().find(item=>item.props['data-gacha-character-group']==='hair').props['aria-pressed'],true);
character().find(item=>item.props['data-gacha-character-group']==='body').props.onClick();
assert.equal(props.modelValue.gacha_character_groups.body,true);
walk(render()).find(item=>item.props['data-gacha-character-mode']==='fixed').props.onClick();
assert.equal(props.modelValue.gacha_character_mode,'fixed');assert.equal(character().length,0);
assert.equal(props.modelValue.gacha_history_id,initial.gacha_history_id);
console.log('Danbooru v2 migration, binary semantic switches, fixed character, history isolation and safe replacement: PASS');
