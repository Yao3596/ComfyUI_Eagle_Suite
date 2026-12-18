// UI purposes are independent from the stable database facet IDs.
import {displayDanbooruTag} from './danbooru_tag_format.js';

export const GACHA_GROUPS = [
  {key:'outfit',label:'服装穿搭',facets:['clothing.set','clothing.top','clothing.bottom','clothing.dress','clothing.outer','clothing.underwear','clothing.legwear','clothing.footwear','clothing.headwear','clothing.accessory','clothing.material','clothing.pattern','clothing.style','clothing.armor','clothing.collar','clothing.sleeves','clothing.handwear','clothing.jewelry','clothing.hair_ornament','clothing.traditional','clothing.detail']},
  {key:'expression',label:'表情视线',facets:['expression.emotion','expression.mouth','expression.eyes','pose.gaze']},
  {key:'pose',label:'姿态动作',facets:['pose.posture','pose.arms','pose.hands','pose.legs','action.movement']},
  {key:'interaction',label:'交互道具',facets:['action.interaction','action.object','action.holding','action.placing','action.gripping','action.clothing','scene.object','scene.food','scene.equipment','scene.instrument','scene.weapon']},
  {key:'world',label:'场景环境',facets:['scene.place','scene.furniture','scene.architecture','environment.weather','environment.time','environment.nature','environment.water','environment.sky','environment.atmosphere']},
  {key:'camera',label:'镜头构图',facets:['camera.framing','camera.angle','camera.focus']},
  {key:'visual',label:'光照画风',facets:['lighting.source','lighting.effect','style.medium','style.color','style.genre','style.effects']},
  {key:'adult',label:'成人互动',facets:['action.self_contact','action.intimate']},
];
export const GACHA_CHARACTER_GROUPS = [
  {key:'identity',label:'身份物种',facets:['identity.character','identity.person','identity.person_sfw','identity.person_nsfw','identity.species']},
  {key:'body',label:'身体肤色',facets:['body.anatomy','body.proportions','body.build','body.height','body.skin','body.features','body.shoulders','body.waist','body.limbs']},
  {key:'hair',label:'发型发色',facets:['hair.color','hair.style','hair.length']},
  {key:'face',label:'面部眼睛',facets:['face.eyes','face.features','face.shape','face.pupils','face.ears','face.brows']},
];
const GROUP_DEFAULTS={outfit:true,expression:true,pose:true,interaction:false,world:true,camera:true,visual:true,adult:false};
const CHARACTER_DEFAULTS={identity:false,body:false,hair:true,face:true};
const LEGACY_KEYS=['gacha_allocation_mode','gacha_category_counts','gacha_facet_counts','gacha_category_modes','gacha_facet_modes','gacha_facet_group_preferences','gacha_avoid_holding'];
const KIND_GROUPS={outfit:['outfit'],expression:['expression'],action:['pose','interaction'],scene:['world'],environment:['world'],composition:['camera'],lighting:['visual']};
const facetGroups=new Map([...GACHA_GROUPS,...GACHA_CHARACTER_GROUPS].flatMap(group=>group.facets.map(facet=>[facet,group.key])));
const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const integer=(value,fallback,min,max)=>Number.isFinite(Number(value))?Math.max(min,Math.min(max,Math.trunc(Number(value)))):fallback;
const choice=(value,options,fallback)=>options.includes(value)?value:fallback;
const booleans=(value,defaults)=>Object.fromEntries(Object.entries(defaults).map(([key,fallback])=>[key,typeof value?.[key]==='boolean'?value[key]:fallback]));

function historyId(value) {
  if(typeof value==='string'&&/^[\w-]{1,128}$/.test(value))return value;
  if(globalThis.crypto?.randomUUID)return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,key=>{
    const random=Math.floor(Math.random()*16);return (key==='x'?random:(random&3)|8).toString(16);
  });
}

function migrateGroups(raw) {
  let groups={...GROUP_DEFAULTS};
  if(raw.gacha_allocation_mode==='exact') {
    const fine=Object.entries(object(raw.gacha_facet_counts)).filter(([key,count])=>facetGroups.has(key)&&Number(count)>0);
    if(fine.length) {
      groups=Object.fromEntries(Object.keys(groups).map(key=>[key,false]));
      for(const [facet] of fine)if(facetGroups.get(facet) in groups)groups[facetGroups.get(facet)]=true;
    } else if(raw.gacha_category_counts&&typeof raw.gacha_category_counts==='object') {
      groups=Object.fromEntries(Object.keys(groups).map(key=>[key,false]));
      for(const [kind,targets] of Object.entries(KIND_GROUPS))if(Number(raw.gacha_category_counts[kind])>0)for(const key of targets)groups[key]=true;
    }
  }
  for(const [kind,mode] of Object.entries(object(raw.gacha_category_modes)))if(mode==='off')for(const key of KIND_GROUPS[kind]||[])groups[key]=false;
  for(const [facet,mode] of Object.entries(object(raw.gacha_facet_modes)))if(mode==='off'&&facetGroups.get(facet) in groups)groups[facetGroups.get(facet)]=false;
  return groups;
}

export function normalizeGachaConfig(value={},defaults={}) {
  value=object(value);defaults=object(defaults);
  const raw={...defaults,...value};
  const v2=Number(raw.gacha_controls_version)===2;
  const character=booleans(raw.gacha_character_groups,CHARACTER_DEFAULTS);
  if(!v2)for(const [facet,mode] of Object.entries(object(raw.gacha_facet_modes))) {
    const group=facetGroups.get(facet);
    if(mode==='off'&&group in character)character[group]=false;
  }
  const result={
    gacha_controls_version:2,
    gacha_groups:v2?booleans(raw.gacha_groups,GROUP_DEFAULTS):migrateGroups(raw),
    gacha_character_mode:raw.gacha_character_mode==='vary'?'vary':'fixed',
    gacha_character_groups:character,
    // Defaults may be shared globally. Only a saved node owns a history ID.
    gacha_history_id:historyId(value.gacha_history_id),
    gacha_provider:choice(raw.gacha_provider,['database','danbooru_random','gallery','rules','api_profile','local_openai','comfyui_model'],'database'),
    gacha_density:choice(raw.gacha_density,['compact','balanced','rich'],'balanced'),
    gacha_model_planning:raw.gacha_model_planning!==false,
    gacha_avoid_duplicates:raw.gacha_avoid_duplicates!==false,
    gacha_seed:integer(raw.gacha_seed,-1,-1,2147483647),
    gacha_min_post_count:integer(raw.gacha_min_post_count,5000,0,1000000),
    gacha_content_level:integer(raw.gacha_content_level,0,0,3),
  };
  const holding=Object.hasOwn(raw,'gacha_holding_mode')?raw.gacha_holding_mode:(raw.gacha_avoid_holding===false?'any':'none');
  result.gacha_holding_mode=choice(holding,['none','daily','weapon','any'],'none');
  for(const key of ['gacha_context','gacha_excluded_tags','gacha_online_query'])result[key]=typeof raw[key]==='string'?raw[key]:'';
  return result;
}

export function upgradeGachaWorkflow(value,config) {
  const result={...object(value),...normalizeGachaConfig(config)};
  for(const key of LEGACY_KEYS)delete result[key];
  return result;
}

export function gachaRequest(value) {
  const config=normalizeGachaConfig(value);
  return {...config,provider:config.gacha_provider,seed:config.gacha_seed,history_id:config.gacha_history_id};
}

export function gachaTagIdentity(value) {
  let text=String(value??'').trim();
  const weighted=text.match(/^\((.*):\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\)$/s);
  if(weighted)text=weighted[1];
  return displayDanbooruTag(text.replaceAll('\\(','(').replaceAll('\\)',')')).toLowerCase();
}

const TRAIT_COLORS='black|white|grey|gray|silver|brown|red|orange|yellow|blonde|blond|green|blue|purple|pink|aqua|cyan|multicolored|two-tone|rainbow';
const KNOWN_TRAIT=new RegExp(`^(?:(?:${TRAIT_COLORS})_(?:hair|eyes)|(?:very_long|long|medium|short|very_short|absurdly_long|shoulder-length)_hair|ponytail|high_ponytail|low_ponytail|side_ponytail|twintails|braid|twin_braids|bob_cut|hime_cut|pixie_cut|hair_bun|double_bun|wavy_hair|curly_hair|straight_hair|bald|heterochromia|(?:slit|horizontal|heart-shaped|star-shaped)_pupils|pointy_ears|long_pointy_ears|elf_ears|animal_ears|cat_ears|dog_ears|rabbit_ears|fox_ears|(?:dark|pale|tan|tanned|dark-skinned|light-skinned|blue|green|red)_skin|slim|muscular|plump|chubby|petite|curvy|fat|(?:tall|short)_female|(?:small|medium|large|huge|gigantic|flat)_breasts|\\d+(?:girl|boy|other)s?|solo|multiple_girls|multiple_boys|male|female|human|elf|dark_elf|dwarf|orc|demon|angel|vampire|mermaid|fairy|android|robot|dragon|catgirl|foxgirl|wolfgirl)$`);

export function keepGachaTags(current,replaced=[]) {
  const identities=new Set((Array.isArray(replaced)?replaced:[]).map(gachaTagIdentity));
  return (current||[]).filter(item=>{
    if(item?.pinned===true)return true;
    if(identities.has(gachaTagIdentity(item?.tag)))return false;
    const slots=[...(Array.isArray(item?.trait_slots)?item.trait_slots:[]),item?.trait_slot,...(Array.isArray(item?.facets)?item.facets:[])];
    const character=slots.some(slot=>typeof slot==='string'&&/^(identity|body|hair|face)\./.test(slot))
      ||KNOWN_TRAIT.test(gachaTagIdentity(item?.tag).replace(/\s+/g,'_'));
    return character||!String(item?.source||'').startsWith('gacha');
  });
}

export function createGachaControls({h}) {
  return {
    name:'GachaControls',
    props:{modelValue:{type:Object,required:true},enableModelCalls:Boolean,onChange:Function},
    setup(props) {
      const update=(key,value)=>props.onChange?.(normalizeGachaConfig({...props.modelValue,[key]:value}));
      const field=(key,label,control,hint='')=>h('label',{class:'dbs-gacha-control','data-gacha-field':key},[
        h('span',{},label),control,hint?h('small',{},hint):null,
      ]);
      const select=(key,options)=>h('select',{value:props.modelValue[key],onChange:event=>update(key,event.target.value)},options.map(([value,label])=>h('option',{value},label)));
      const number=(key,min,max)=>h('input',{class:'dbs-input-line',type:'number',min,max,step:1,value:props.modelValue[key],
        'aria-label':key,onChange:event=>update(key,integer(event.target.value,props.modelValue[key],min,max))});
      const checkbox=(key,label)=>h('label',{class:'dbs-gacha-check','data-gacha-field':key},[
        h('input',{type:'checkbox',checked:props.modelValue[key],onChange:event=>update(key,event.target.checked)}),label,
      ]);
      const toggle=(key,group,label,attribute)=>{
        const selected=props.modelValue[key][group];
        return h('button',{type:'button',class:['dbs-gacha-switch',selected?'enabled':''],[attribute]:group,'aria-pressed':selected,
          onClick:()=>update(key,{...props.modelValue[key],[group]:!selected})},[
          h('span',{},label),h('small',{},selected?'已启用':'未启用'),
        ]);
      };
      return ()=>{
        const config=props.modelValue,vary=config.gacha_character_mode==='vary';
        return h('div',{class:'dbs-gacha-controls'},[
          h('div',{class:'dbs-gacha-common'},[
            field('gacha_provider','搭配来源',select('gacha_provider',[
              ['database','本地 SQLite 词库（零网络）'],['danbooru_random','Danbooru 真实共现'],['gallery','已选画廊图片'],
              ['rules','旧版规则卡'],['api_profile','LLM · API Profile'],['local_openai','LLM · 本地服务'],['comfyui_model','LLM · ComfyUI 模型'],
            ])),
            field('gacha_density','搭配密度',select('gacha_density',[['compact','简洁'],['balanced','常规'],['rich','丰富']])),
          ]),
          h('div',{class:'dbs-gacha-switches','aria-label':'搭配用途'},GACHA_GROUPS.map(group=>toggle('gacha_groups',group.key,group.label,'data-gacha-group'))),
          h('p',{class:'dbs-settings-note'},'启用表示可参与搭配；成人互动仍受内容尺度限制。'),
          h('section',{class:'dbs-gacha-character','aria-label':'角色特征'},[
            h('div',{class:'dbs-gacha-character-head'},[
              h('strong',{},'角色特征'),
              h('div',{class:'dbs-gacha-character-modes'},[['fixed','固定角色'],['vary','允许角色变化']].map(([mode,label])=>h('button',{
                type:'button',class:['dbs-btn small',config.gacha_character_mode===mode?'primary':''],
                'data-gacha-character-mode':mode,'aria-pressed':config.gacha_character_mode===mode,onClick:()=>update('gacha_character_mode',mode),
              },label))),
            ]),
            vary?h('div',{class:'dbs-gacha-character-switches'},GACHA_CHARACTER_GROUPS.map(group=>toggle('gacha_character_groups',group.key,group.label,'data-gacha-character-group'))):null,
            h('p',{class:'dbs-settings-note'},vary?'只替换实际生成的特征，已固定标签和未变化部分保留。':'保留输入角色的身份、外貌、发型和面部特征。'),
          ]),
          h('div',{class:'dbs-gacha-checks'},[checkbox('gacha_avoid_duplicates','避免近期重复搭配')]),
          config.gacha_provider==='danbooru_random'?field('gacha_online_query','在线基础标签',h('input',{class:'dbs-input-line',value:config.gacha_online_query,
            placeholder:'可留空',onChange:event=>update('gacha_online_query',event.target.value)})):null,
          h('details',{class:'dbs-gacha-advanced','data-gacha-advanced':'true'},[
            h('summary',{},'高级请求设置'),
            h('div',{class:'dbs-gacha-common'},[
              field('gacha_seed','随机种子',number('gacha_seed',-1,2147483647),'-1 随机；固定种子并关闭去重可复现。'),
              field('gacha_min_post_count','最低标签热度',number('gacha_min_post_count',0,1000000),'只过滤本地冷门标签。'),
            ]),
            checkbox('gacha_model_planning','执行时允许已连接模型参与规划'),
            h('p',{class:'dbs-settings-note'},'生成式模型参与规划需启用 enable_language_model；local_model > clip > api_config。语义向量模型仍只负责检索。'),
            !props.enableModelCalls?h('p',{class:'dbs-settings-note'},'模型调用总开关关闭，当前使用本地规则。'):null,
          ]),
        ]);
      };
    },
  };
}
