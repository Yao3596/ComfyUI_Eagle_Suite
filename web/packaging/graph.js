const legacy="EaglePackagingStudio", studio="EaglePackagingWorkbench", channels="EaglePackagingChannels";

function placement(node,nodes) {
  const x=node.pos[0]+node.size[0]+65;
  let y=node.pos[1];
  for (let i=0;i<nodes.length;i++) {
    const conflict=nodes.find(n=>n!==node&&n.pos&&n.size&&n.pos[0]<x+360&&n.pos[0]+n.size[0]>x-35&&n.pos[1]<y+715&&n.pos[1]+n.size[1]>y-75);
    if(!conflict)break;
    y=conflict.pos[1]+conflict.size[1]+80;
  }
  return [x,y];
}

export function connectChannels(node,LiteGraph,canvas) {
  const graph=node.graph;
  if(!graph||node.type!==studio)throw Error("请在新版包装工作台上操作。");
  const existing=node.getOutputNodes(0)?.find(n=>n.type===channels);
  if(existing){
    canvas?.selectNode?.(existing);
    return "已选中连接的包装通道";
  }
  const next=LiteGraph.createNode(channels);
  if(!next)throw Error("请更新并重启 ComfyUI，加载包装通道。");
  next.pos=placement(node,graph._nodes);
  graph.beforeChange?.();
  try{
    graph.add(next);
    next.setSize([325,640]);
    if(!node.connect(0,next,0)){
      graph.remove(next);
      throw Error("连接失败，请手动接出包装数据。");
    }
    canvas?.selectNode?.(next);
    return "已接出包装通道";
  }finally{graph.afterChange?.()}
}

// Migrate only complete, known workflows. Keep API prompts and unfamiliar
// schemas on the registered legacy node rather than guessing link semantics.
export function migratePackaging(workflow,definition) {
  const {nodes,links}=workflow||{};
  if(!definition?.output_name||!Array.isArray(nodes)||!Array.isArray(links)||
      !nodes.some(n=>n.type===legacy))return;
  const modern=workflow.version===1;
  if((modern&&!workflow.state)||(!modern&&workflow.version!==0.4))return;
  if(!nodes.every(n=>Number.isSafeInteger(n.id))||
     !links.every(l=>modern?Number.isSafeInteger(l?.id):Array.isArray(l)&&l.length>=6&&Number.isSafeInteger(l[0])))return;
  const state=modern?workflow.state:workflow;
  const nodeKey=modern?'lastNodeId':'last_node_id',linkKey=modern?'lastLinkId':'last_link_id';
  let nid=nodes.reduce((id,n)=>Math.max(id,n.id),state[nodeKey]||0);
  let lid=links.reduce((id,l)=>Math.max(id,modern?l.id:l[0]),state[linkKey]||0);
  for(const node of [...nodes]){
    if(node.type!==legacy||!node.size||!node.pos||node.outputs?.length!==11)continue;
    if(node.outputs.some((o,i)=>o.type!==definition.output[i]))continue;
    const outgoing=links.filter(l=>(modern?l.origin_id:l[1])===node.id);
    const slot=l=>modern?l.origin_slot:l[2];
    if(outgoing.some(l=>!node.outputs[slot(l)]))continue;
    const outputs=definition.output_name.map((name,i)=>({name,type:definition.output[i],links:[]}));
    const pos=placement(node,nodes);
    node.type=studio;
    (node.properties||={})["Node name for S&R"]=studio;
    if(["包装工作台（旧版）","包装工作台","包装预览台","🦅 包装工作台（旧版）"].includes(node.title))node.title="🦅 包装工作台";
    node.size[1]=Math.max(700,node.size[1]-190);
    node.outputs=[{name:"包装数据",type:"EAGLE_PACKAGING",links:[]}];
    if(!outgoing.length)continue;
    const id=++nid,key=++lid;
    for(const link of outgoing){
      outputs[slot(link)].links.push(modern?link.id:link[0]);
      if(modern)link.origin_id=id;else link[1]=id;
    }
    for(const n of nodes)if(n.order>node.order)n.order++;
    node.outputs[0].links.push(key);
    nodes.push({id,type:channels,pos,size:[325,640],flags:{},order:(node.order||0)+1,mode:node.mode||0,
      inputs:[{name:"package",type:"EAGLE_PACKAGING",link:key}],outputs,
      properties:{"Node name for S&R":channels},widgets_values:[]});
    links.push(modern?{id:key,origin_id:node.id,origin_slot:0,target_id:id,target_slot:0,type:"EAGLE_PACKAGING"}:
      [key,node.id,0,id,0,"EAGLE_PACKAGING"]);
    state[nodeKey]=nid;state[linkKey]=lid;
  }
}
