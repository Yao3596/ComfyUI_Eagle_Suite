import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

let extension;
globalThis.videoInfoTestApp={registerExtension(value){extension=value;}};
const source=fs.readFileSync(new URL('../web/js/video_saver.js',import.meta.url),'utf8')
  .replace('import { app } from "../../../scripts/app.js";','const app=globalThis.videoInfoTestApp;');
await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
delete globalThis.videoInfoTestApp;

const names=['info','duration','fps','total_frames','width','height','video','filenames','file_path'];
const types=['STRING','FLOAT','FLOAT','INT','INT','INT','VIDEO','VHS_FILENAMES','STRING'];
function definition(modern=true){return {name:'EagleVideoInfo',
  input:{required:{video_path:[modern?'VIDEO,VHS_FILENAMES,STRING':'VIDEO',{}]}},
  output:types.slice(0,modern?9:7),output_name:names.slice(0,modern?9:7)};}
function klass(){return class {
  constructor(count=7){this.size=[400,180];this.inputs=[{name:'video_path',type:'VIDEO',link:18}];
    this.outputs=names.slice(0,count).map((name,i)=>({name,type:types[i],links:[100+i]}));}
  addOutput(name,type){this.outputs.push({name,type,links:null});}
  computeSize(){return [210,230];}
  setSize(size){this.size=size;}
  configure(info){this.outputs=structuredClone(info.outputs);this.onConfigure?.(info);}
};}

test('old saved VideoInfo gains only the new tail ports and keeps all link indexes',async()=>{
  const Node=klass();await extension.beforeRegisterNodeDef(Node,definition());
  const node=new Node();const old=structuredClone(node.outputs);
  node.configure({outputs:old});
  assert.deepEqual(node.outputs.slice(0,7),old);
  assert.deepEqual(node.outputs.slice(7).map(p=>[p.name,p.type]),[['filenames','VHS_FILENAMES'],['file_path','STRING']]);
  assert.equal(node.inputs[0].type,'VIDEO,VHS_FILENAMES,STRING');
  assert.equal(node.inputs[0].link,18);
  assert.deepEqual(node.size,[400,230]);
  node.configure({outputs:structuredClone(node.outputs)});
  assert.equal(node.outputs.length,9);
});

test('native new output definition is not duplicated or reordered',async()=>{
  const Node=klass();await extension.beforeRegisterNodeDef(Node,definition());
  const node=new Node(9);const old=structuredClone(node.outputs);
  node.onNodeCreated?.();node.onConfigure?.({});
  assert.deepEqual(node.outputs,old);
});

test('old running backend never receives fabricated VHS outputs',async()=>{
  const Node=klass();await extension.beforeRegisterNodeDef(Node,definition(false));
  const node=new Node();node.onNodeCreated?.();node.configure({outputs:structuredClone(node.outputs)});
  assert.equal(node.outputs.length,7);
  assert.equal(node.inputs[0].type,'VIDEO');
});
