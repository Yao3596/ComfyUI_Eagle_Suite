import {makeZip} from './pack.js';
import {rpc} from './node-link.js';

export async function designShot(payload,chroma){
  const {product,stage,mask,depth,clay,dimensions,camera,name,kind,fold,depthRange}=payload;
  const head=new DataView(await product.slice(0,24).arrayBuffer());
  const width=head.getUint32(16),height=head.getUint32(20);
  const passes={product,stage,mask,depth,clay};
  const scene={
    schema:'yqc.scene.v1',units:'mm',source:'eagle.designer.v1',width,height,
    camera,depthRange,chroma,
    products:[{index:0,type:kind,name,design:dimensions,fold,scale:1}],
    files:Object.fromEntries(Object.keys(passes).map(k=>[k,k+'.png']))
  };
  const zip=await makeZip(scene,passes);
  const {id}=await rpc('effect',{zip});
  return {id,scene};
}

// The received image is already the final render. Never pass it through a
// proxy box, the draft renderer or automatic camera fitting on workflow load.
export function originalView(labels){
  const root=document.getElementById('original'),image=document.getElementById('originalImage');
  const tabs=document.getElementById('originalPasses');
  let id='',url='',role='',seq=0,meta;
  function release(){
    if(url)URL.revokeObjectURL(url);
    url='';image.removeAttribute('src');
  }
  function hide(){
    ++seq;id='';role='';release();
    document.body.classList.remove('show-original');
    root.hidden=true;
  }
  async function display(key,blob){
    if(!id||!Object.hasOwn(labels,key))return;
    const token=++seq;
    const file=blob||await rpc('file',{id,role:key});
    if(token!==seq)return;
    release();role=key;
    image.src=url=URL.createObjectURL(file);
    for(const b of tabs.children)b.classList.toggle('on',b.dataset.original===key);
  }
  function show(target,scene,stage){
    id=target;meta=scene;
    root.hidden=false;
    document.body.classList.add('show-original');
    document.getElementById('originalInfo').textContent=scene.width+' × '+scene.height+' px';
    tabs.innerHTML=Object.entries(labels).map(([key,n])=>`<button data-original="${key}">${n}</button>`).join('');
    return display('stage',stage);
  }
  async function save(download){
    if(role&&url)download(await (await fetch(url)).blob(),role+'.png');
  }
  async function recolor(chroma,product){
    // Workflows can share the same immutable shot. Keep their pixels and ID
    // intact when a different color is selected in this node.
    const scene={...meta,chroma},files={product};
    for(const role of ['mask','depth','clay','stage'])files[role]=await rpc('file',{id,role});
    const zip=await makeZip(scene,files);
    const result=await rpc('effect',{zip});
    return {id:result.id,scene,stage:files.stage};
  }
  return {show,hide,display,save,recolor,get active(){return !!id},get color(){return meta?.chroma}};
}
