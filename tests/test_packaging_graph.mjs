import assert from "node:assert/strict";
import test from "node:test";
import { migratePackaging } from "../web/packaging/graph.js";

const output=["IMAGE","MASK","MASK","MASK","IMAGE","IMAGE","IMAGE","BOOLEAN","STRING","STRING","IMAGE",
  "INT","INT","INT",...Array(9).fill("FLOAT"),"STRING","STRING","STRING","IMAGE","STRING","STRING","BOOLEAN","IMAGE"];
const definition={output,output_name:output.map((_,i)=>"port"+i)};

function graph(version) {
  const links=[[2,1,0,3,0,"IMAGE"],[3,1,0,4,1,"IMAGE"],[4,1,3,4,2,"MASK"],[6,2,0,1,0,"IMAGE"]];
  return {version,last_node_id:4,last_link_id:6,state:{lastNodeId:4,lastLinkId:6},
    nodes:[{id:1,type:"EaglePackagingStudio",order:1,mode:0,pos:[0,0],size:[1210,1070],
      title:"My product",widgets_values:["a".repeat(32)],inputs:[{name:"background",link:6}],
      outputs:output.slice(0,11).map(type=>({type,links:[]}))},
      {id:2,order:0},{id:3,order:2,pos:[1270,0],size:[300,300]},{id:4,order:3}],
    links:version===1?links.map(([id,origin_id,origin_slot,target_id,target_slot,type])=>
      ({id,origin_id,origin_slot,target_id,target_slot,type})):links};
}

for (const version of [0.4,1]) test("Migrate "+version+" without losing fan-out, background or saved shot",()=>{
  const data=graph(version);
  migratePackaging(data,definition);
  const node=data.nodes[0],channels=data.nodes.at(-1);
  assert.equal(node.type,"EaglePackagingWorkbench");
  assert.equal(node.title,"My product");
  assert.equal(node.widgets_values[0],"a".repeat(32));
  assert.equal(node.inputs[0].link,6);
  assert.deepEqual(node.outputs[0].links,[7]);
  assert.equal(channels.type,"EaglePackagingChannels");
  assert.equal(channels.inputs[0].link,7);
  assert.ok(channels.pos[1]>300);
  assert.equal(channels.outputs.length,31);
  assert.deepEqual(channels.outputs[30],{name:"port30",type:"IMAGE",links:[]});
  assert.ok(channels.size[1]>=channels.outputs.length*20+10);
  assert.deepEqual(channels.outputs[0].links,[2,3]);
  assert.deepEqual(channels.outputs[3].links,[4]);
  assert.deepEqual(data.links.map(link=>version===1?link.origin_id:link[1]),[5,5,5,2,1]);
  const saved=structuredClone(data);
  migratePackaging(data,definition);
  assert.deepEqual(data,saved);
});

test("Do not guess mappings for a different output schema",()=>{
  const data=graph(0.4);
  data.nodes[0].outputs.pop();
  const saved=structuredClone(data);
  migratePackaging(data,definition);
  assert.deepEqual(data,saved);
});
