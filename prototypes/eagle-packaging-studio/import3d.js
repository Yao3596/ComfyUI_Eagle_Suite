import * as T from '../eagle-pose-studio/vendor/three.module.js';
import {GLTFLoader} from '../eagle-pose-studio/vendor/loaders/GLTFLoader.js';

// A project's source string contains only the selected local file. Instances
// share static geometry and maps. The owner releases the source when neither
// the scene nor the undo/redo stacks reference it.
const MB = 1024 * 1024, maxFile = 16 * MB, maxTriangles = 250000;
const cache = new Map();
const invalid = () => { throw Error('模型数据不完整，请重新导出 GLB 2.0 或 OBJ 三角网格。'); };
const complex = () => { throw Error('模型过于复杂，请简化到 25 万三角面以内并缩小贴图。'); };
const external = () => { throw Error('请导入自包含 GLB，缓冲区和贴图须内嵌，不能引用外部文件。'); };

function decode(text) {
  let raw;
  try { raw = atob(text); } catch { invalid(); }
  if (!raw.length || raw.length > maxFile) invalid();
  const bytes = new Uint8Array(raw.length);
  for (let i=0; i<raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

// Bound the decoded texture footprint before invoking the browser's decoder.
function imageSize(bytes) {
  if (!bytes || bytes.length < 24) invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint32(0) === 0x89504e47) return [view.getUint32(16), view.getUint32(20)];
  if (view.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < bytes.length && bytes[i++] === 0xff) {
      while (bytes[i] === 0xff) i++;
      const code = bytes[i++];
      if (code >= 0xc0 && code <= 0xcf && ![0xc4,0xc8,0xcc].includes(code))
        return [view.getUint16(i+5), view.getUint16(i+3)];
      const size = view.getUint16(i);
      if (size < 2) invalid();
      i += size;
    }
  }
  throw Error('GLB 内嵌贴图请使用 PNG 或 JPEG。');
}

function inspectGLB(bytes) {
  const view = new DataView(bytes.buffer);
  if (bytes.length < 32 || view.getUint32(0,true) !== 0x46546c67 ||
      view.getUint32(4,true) !== 2 || view.getUint32(8,true) !== bytes.length ||
      view.getUint32(16,true) !== 0x4e4f534a) invalid();
  const end = 20 + view.getUint32(12,true), bin = end + 8;
  if (bin > bytes.length || view.getUint32(end+4,true) !== 0x004e4942 ||
      bin + view.getUint32(end,true) !== bytes.length) invalid();
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20,end)));
  if (json.buffers?.length !== 1 || json.buffers[0].uri !== undefined) external();
  if (json.nodes?.length > 2048 || json.meshes?.length > 512 ||
      json.materials?.length > 128 || json.images?.length > 32 ||
      json.textures?.length > 64 || json.scenes?.length > 16) complex();
  let bufferBytes = 0;
  const ranges = (json.bufferViews || []).map(b => {
    const offset = b.byteOffset ?? 0, length = b.byteLength;
    if (b.buffer !== 0 || !Number.isInteger(offset) || offset < 0 ||
        !Number.isInteger(length) || length < 1 || bin+offset+length > bytes.length) invalid();
    if ((bufferBytes+=length)>64*MB) complex();
    return bytes.subarray(bin+offset,bin+offset+length);
  });
  let pixels = 0, components = 0;
  for (const image of json.images || []) {
    const inline = image.uri !== undefined;
    if (inline && !/^data:image\/(?:png|jpeg);base64,/i.test(image.uri)) external();
    if (!inline && !['image/png','image/jpeg'].includes(image.mimeType))
      throw Error('GLB 内嵌贴图请使用 PNG 或 JPEG。');
    const [w,h] = imageSize(inline ? decode(image.uri.slice(image.uri.indexOf(',')+1)) : ranges[image.bufferView]);
    if (!w || !h || w>4096 || h>4096 || (pixels+=w*h)>16*MB) complex();
  }
  for (const a of json.accessors || []) {
    const n = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16}[a.type];
    if (!Number.isInteger(n) || !Number.isInteger(a.count) || a.count<1) invalid();
    if ((components += n*a.count)>12*MB) complex();
  }
  // Reject cyclic or exponentially shared node graphs before loader traversal.
  let nodes = 0, primitives = 0, positions = 0, faces = 0;
  function visit(index, depth) {
    if (++nodes>4096 || depth>96) complex();
    const node = json.nodes?.[index];
    if (!node) invalid();
    if (node.extensions?.EXT_mesh_gpu_instancing)
      throw Error('请先将 GLB 实例转换为独立网格。');
    if (node.mesh !== undefined) {
      for (const p of json.meshes[node.mesh].primitives) {
        const n = json.accessors[p.attributes.POSITION].count;
        const count = p.indices===undefined ? n : json.accessors[p.indices].count;
        faces += p.mode===5 || p.mode===6 ? count-2 : count/3;
        if (++primitives>512 || (positions+=n)>750000 || faces>maxTriangles) complex();
      }
    }
    for (const child of node.children || []) visit(child,depth+1);
  }
  for (const scene of json.scenes || []) for (const node of scene.nodes || []) visit(node,0);
  return pixels*4 + components*4;
}

async function glbAsset(bytes) {
  const cost = inspectGLB(bytes);
  const manager = new T.LoadingManager();
  // Blob URLs here are created by GLTFLoader for validated embedded images.
  manager.setURLModifier(url => {
    if (!/^(blob:|data:image\/(?:png|jpeg);base64,)/i.test(url)) external();
    return url;
  });
  let missingImage = false;
  manager.onError = () => { missingImage = true; };
  const gltf = await new GLTFLoader(manager).parseAsync(bytes.buffer,'');
  const model = new T.Group();
  gltf.scene.updateMatrixWorld(true);
  // Keep the default scene's static meshes only. Imported cameras, lights,
  // animations and custom metadata never enter the workbench.
  gltf.scene.traverse(node => {
    if (!node.isMesh) return;
    let geo = node.geometry;
    if (node.isSkinnedMesh || node.morphTargetInfluences?.some(Boolean)) {
      const p = new T.Vector3(), count = geo.attributes.position.count;
      const position = new T.BufferAttribute(new Float32Array(count*3),3);
      for (let i=0; i<count; i++) {
        node.getVertexPosition(i,p);
        position.setXYZ(i,p.x,p.y,p.z);
      }
      geo = geo.clone();
      geo.morphAttributes = {};
      geo.setAttribute('position',position);
      geo.computeVertexNormals();
    }
    const item = new T.Mesh(geo,node.material);
    item.matrixAutoUpdate = false;
    item.matrix.copy(node.matrixWorld);
    model.add(item);
  });
  if (missingImage) {
    dispose(model);
    throw Error('无法读取 GLB 内嵌贴图。');
  }
  return {model,cost};
}

// Wavefront OBJ has no intrinsic unit or self-contained material library.
// Keep optional UVs, vertex RGB and explicit normals, ignoring mtllib paths.
// Count first to allocate bounded typed arrays rather than per-face objects.
function objAsset(bytes) {
  const text = new TextDecoder().decode(bytes).replace(/\\\r?\n/g,' ');
  function eachLine(fn) {
    for (let start=0; start<text.length;) {
      let end=text.indexOf('\n',start);
      if (end<0) end=text.length;
      if (end-start>65536) complex();
      const line=text.slice(start,end).split('#',1)[0].trim();
      if (/^(v|vt|vn|f)\s/.test(line)) fn(line.split(/\s+/));
      start=end+1;
    }
  }
  let nv=0,nt=0,nn=0,tri=0,color=false;
  eachLine(row => {
    switch(row[0]){
      case 'v': nv++; color ||= row.length>=7; break;
      case 'vt': nt++; break;
      case 'vn': nn++; break;
      case 'f':
        if(row.length<4) invalid();
        tri+=row.length-3; break;
    }
    if (tri>maxTriangles || nv+nt+nn>1500000) complex();
  });
  if (!tri || nv<3) invalid();
  const v=new Float32Array(nv*3), vt=new Float32Array(nt*2), vn=new Float32Array(nn*3);
  const rgb=color ? new Float32Array(nv*3).fill(1) : null;
  const pos=new Float32Array(tri*9), normal=nn?new Float32Array(tri*9):null;
  const uv=nt ? new Float32Array(tri*6) : null, colors=color?new Float32Array(tri*9):null;
  let iv=0,it=0,ino=0,out=0, explicit=!!nn;
  function vector(buffer,index,row,n) {
    for(let j=0;j<n;j++) {
      const value=Number(row[j+1]);
      if (!Number.isFinite(value) || Math.abs(value)>1e10) invalid();
      buffer[index*n+j]=value;
    }
  }
  function index(raw,count) {
    const n=Number(raw), i=n<0 ? count+n : n-1;
    if (!Number.isInteger(i) || i<0 || i>=count) invalid();
    return i;
  }
  function emit(token) {
    const [a,b,c]=token.split('/');
    const i=index(a,iv)*3;
    pos.set(v.subarray(i,i+3),out*3);
    if(colors) colors.set(rgb.subarray(i,i+3),out*3);
    if(b) {
      const j=index(b,it)*2;
      uv.set(vt.subarray(j,j+2),out*2);
    }
    if(c) {
      const k=index(c,ino)*3;
      normal.set(vn.subarray(k,k+3),out*3);
    } else explicit=false;
    out++;
  }
  eachLine(row=>{
    switch(row[0]){
      case 'v':
        vector(v,iv,row,3);
        if(row.length>=7) {
          const values=row.slice(4,7).map(Number);
          if(!values.every(Number.isFinite)) invalid();
          const k=Math.max(...values)>1?1/255:1;
          new T.Color(...values.map(x=>x*k)).convertSRGBToLinear().toArray(rgb,iv*3);
        }
        iv++; break;
      case 'vt': vector(vt,it++,row,2); break;
      case 'vn': vector(vn,ino++,row,3); break;
      case 'f':
        for(let i=3;i<row.length;i++){emit(row[1]);emit(row[i-1]);emit(row[i]);}
    }
  });
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(pos,3));
  if(explicit) geo.setAttribute('normal',new T.BufferAttribute(normal,3));
  else geo.computeVertexNormals();
  if(uv) geo.setAttribute('uv',new T.BufferAttribute(uv,2));
  if(colors) geo.setAttribute('color',new T.BufferAttribute(colors,3));
  const material=new T.MeshStandardMaterial({color:color?0xffffff:0xeadbc6,
    vertexColors:color,side:T.DoubleSide,roughness:.61});
  const model=new T.Group();
  model.add(new T.Mesh(geo,material));
  const cost=Object.values(geo.attributes).reduce((sum,x)=>sum+x.array.byteLength,0);
  return {model,cost};
}

function dispose(model) {
  const resources=new Set(), images=new Set();
  model.traverse(m=>{
    if(!m.isMesh)return;
    resources.add(m.geometry);
    for(const mat of [m.material].flat()) {
      resources.add(mat);
      for(const value of Object.values(mat)) if(value?.isTexture) {
        resources.add(value);
        images.add(value.image);
      }
    }
  });
  for(const r of resources) r.dispose();
  for(const img of images) img?.close?.();
}

async function load(source,entry) {
  const bytes=decode(source.slice(4)), glb=source.startsWith('glb:');
  const asset=glb ? await glbAsset(bytes) : objAsset(bytes);
  const {model}=asset;
  asset.cost+=source.length;
  try {
    let used=0;
    for(const item of cache.values()) used+=item.cost||0;
    if(used+asset.cost>256*MB) throw Error('模型缓存过大，请减少模型或贴图数量。');
    if(cache.get(source)!==entry) throw Error('模型已移除。');
    const box=new T.Box3().setFromObject(model,true);
    const size=box.getSize(new T.Vector3()), center=box.getCenter(new T.Vector3());
    const max=Math.max(...size.toArray());
    if(!Number.isFinite(max)||max<=1e-10) invalid();
    model.children.forEach(m=>{
      m.castShadow=m.receiveShadow=true;
      m.userData.importAsset=true;
    });
    model.position.set(-center.x,-box.min.y,-center.z);
    // GLB uses metres. OBJ defaults to millimetres. Fit unusually tiny or
    // room-scale props into the packaging studio while retaining aspect ratio.
    const units=glb ? 1000 : 1;
    const k=max*units<5||max*units>700 ? 140/max : units;
    const [w,h,d]=size.toArray().map(n=>Math.max(5,Math.round(n*k*100)/100));
    Object.assign(entry,{model,size,cost:asset.cost});
    return {w,h,d};
  } catch(error) {
    dispose(model);
    throw error;
  }
}

export async function prepareModel(source) {
  if(typeof source!=='string'||source.length>4+Math.ceil(maxFile/3)*4||!/^(glb|obj):/.test(source)) invalid();
  if(cache.has(source)) return cache.get(source).ready;
  const entry={};
  cache.set(source,entry);
  entry.ready=load(source,entry).catch(error=>{
    if(cache.get(source)===entry)cache.delete(source);
    if(error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) invalid();
    throw error;
  });
  return entry.ready;
}

export async function readModel(file) {
  const type=file.name.split('.').pop().toLowerCase();
  if(!['glb','obj'].includes(type)) throw Error('请选择 GLB 或 OBJ 模型。');
  if(file.size>maxFile) throw Error('单个模型不能超过 16 MB。');
  const source=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error('模型文件读取失败。'));
    reader.onload=()=>resolve(type+':'+reader.result.split(',')[1]);
    reader.readAsDataURL(file);
  });
  return {source,...await prepareModel(source)};
}

export function buildModel(o) {
  const asset=cache.get(o.source);
  if(!asset?.model) throw Error('请先读取模型。');
  const root=new T.Group(), {x,y,z}=asset.size;
  root.add(asset.model.clone());
  root.scale.set(x ? o.w/x : 1, y ? o.h/y : 1, z ? o.d/z : 1);
  return root;
}

export function releaseModel(source) {
  const asset=cache.get(source);
  cache.delete(source);
  if(asset?.model) dispose(asset.model);
}
