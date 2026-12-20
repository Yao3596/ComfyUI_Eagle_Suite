import {Matrix4, Vector3, Euler, MathUtils} from '../eagle-pose-studio/vendor/three.module.js';

const MB=1024*1024, rad=MathUtils.degToRad, deg=MathUtils.radToDeg;
const color=v=>typeof v==='string' && /^#[a-f\d]{6}$/i.test(v);
const number=(x,d=0)=>Number.isFinite(x)?x:d;
const valid=(value,message='印前尺工程格式错误或内容不完整。')=>{if(!value)throw Error(message)};
const array=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
const papers={white:'#fff6e9',filmStock:'#fffefd',hologram:'#e4e1ec',kraft:'#c99d6c',
  corrugated:'#d1aa78',coated:'#ffffff',grey:'#dfdbd0',linen:'#f7f0df',pearl:'#f7f5f2',label:'#fffdf9'};
const finishes={gold:'gold',silver:'silver',uv:'uv',emboss:'raise',deboss:'deboss',raised:'raise',holo:'holo'};
const labels={box:'折叠盒',lid:'天地盖盒',sleeve:'抽屉盒',bottle:'瓶装',cylinder:'圆罐',pouch:'软包装'};
const decoder=new TextDecoder('utf-8',{fatal:true});
const json=bytes=>JSON.parse(decoder.decode(bytes));
function canvas(w,h,fill) {
  const c=document.createElement('canvas');
  c.width=Math.max(1,Math.round(w));c.height=Math.max(1,Math.round(h));
  const ctx=c.getContext('2d',{willReadFrequently:true});
  if(fill){ctx.fillStyle=fill;ctx.fillRect(0,0,c.width,c.height)}
  ctx.imageSmoothingQuality='high';
  return ctx;
}
async function bitmap(blob) {
  valid(blob instanceof Blob&&blob.size>=12&&blob.size<=68*MB,'图片无效或超过 68 MB。');
  const head=new DataView(await blob.slice(0,24).arrayBuffer());
  const png=head.getUint32(0)===0x89504e47;
  valid(png||head.getUint16(0)===0xffd8||
    (head.getUint32(0)===0x52494646&&head.getUint32(8)===0x57454250),'贴图仅支持 PNG、JPEG 或 WebP。');
  if(png)valid(head.byteLength===24&&head.getUint32(16)*head.getUint32(20)<=36*MB,'图片像素过多。');
  const image=await createImageBitmap(blob);
  if(image.width*image.height>36*MB){image.close();throw Error('图片像素过多。')}
  return image;
}
export async function asImage(blob) {
  const image=await bitmap(blob);
  try {
    const k=Math.min(1,2048/Math.max(image.width,image.height));
    const c=canvas(image.width*k,image.height*k);
    c.drawImage(image,0,0,c.canvas.width,c.canvas.height);
    return c.canvas.toDataURL();
  } finally {image.close()}
}

function item(type,size,stock,finish,i,custom) {
  const shape=/bottle/i.test(type)?'bottle':/can$|tube|cylinder|jar/i.test(type)?'cylinder':
    /pouch|bag/i.test(type)?'pouch':/sleeve|drawer/i.test(type)?'sleeve':/lid|telescop/i.test(type)?'lid':'box';
  const {length:w,width:d,height:h}=size;
  valid([w,h,d].every(n=>Number.isFinite(n)&&n>0&&n<=10000),'缺少有效的设计尺寸。');
  const paper=color(custom)?custom:Object.hasOwn(papers,stock)?papers[stock]:papers.white;
  const blank=canvas(2,2,paper).canvas.toDataURL();
  return {shape,w,h,d,name:labels[shape]+' · '+(i+1),product:true,paper,brand:'',subtitle:'',
    finish:finish==='gloss'?'亮膜':finish==='matte'?'哑光':'缎面',
    image:blank,faces:{side:blank,back:blank,top:blank}};
}

// P9 has a rendered cutout rather than artwork. Project a sample on each
// visible panel into the camera, preserving perspective and aspect ratio.
async function recoverPanels(o,p,cam,blob) {
  if(!blob||!array(cam?.projectionMatrix,16)||!array(cam.viewMatrix,16)||!array(cam.position,3))return 0;
  const matrix=new Matrix4().makeRotationFromEuler(new Euler(rad(o.rx),rad(o.ry),rad(o.rz),'YXZ'));
  matrix.scale(new Vector3().setScalar(p.scale)).setPosition(...p.position);
  const eye=new Vector3(...cam.position).applyMatrix4(matrix.clone().invert());
  const m=new Matrix4().fromArray(cam.projectionMatrix).multiply(new Matrix4().fromArray(cam.viewMatrix)).multiply(matrix);
  const image=await bitmap(blob), iw=image.width, ih=image.height;
  const src=canvas(iw,ih);
  try {src.drawImage(image,0,0)} finally {image.close()}
  const bytes=src.getImageData(0,0,iw,ih).data;
  const {w,h,d}=o, side=eye.x>0?1:-1;
  const panels=[
    ['front',w,h,[0,0,d/2],[1,0,0],[0,-1,0]],
    ['back',w,h,[0,0,-d/2],[-1,0,0],[0,-1,0]],
    ['side',d,h,[side*w/2,0,0],[0,0,-side],[0,-1,0]],
    ['top',w,d,[0,h/2,0],[1,0,0],[0,0,1]]
  ];
  let count=0;
  for(const [face,a,b,center,xAxis,yAxis] of panels){
    const origin=new Vector3(...center), x=new Vector3(...xAxis), y=new Vector3(...yAxis);
    const n=y.clone().cross(x);
    if(eye.clone().sub(origin).normalize().dot(n)<.1)continue;
    const pixels=t=>t.applyMatrix4(m).multiply(new Vector3(iw*.5,-ih*.5,0));
    const mid=pixels(origin.clone());
    const density=Math.max(pixels(origin.clone().add(x)).distanceTo(mid),pixels(origin.clone().add(y)).distanceTo(mid));
    const k=Math.min(1536/Math.max(a,b),density);
    if(!Number.isFinite(k)||k*Math.min(a,b)<8)continue;
    const ctx=canvas(a*k,b*k,o.paper), W=ctx.canvas.width,H=ctx.canvas.height;
    const frame=ctx.getImageData(0,0,W,H), dst=frame.data;
    const pt=new Vector3();let hit=0;
    for(let v=0;v<H;v++)for(let u=0;u<W;u++){
      // Stay just inside fold lines so the black transparent border cannot leak in.
      pt.copy(origin).addScaledVector(x,((u+.5)/W-.5)*a*(face==='side'?.972:.991)).addScaledVector(y,((v+.5)/H-.5)*b*.991).applyMatrix4(m);
      const px=(pt.x+1)*iw*.5-.5,py=(1-pt.y)*ih*.5-.5;
      if(!(px>=0&&px<iw-1&&py>=0&&py<ih-1&&Math.abs(pt.z)<=1))continue;
      const ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;
      const s=(iy*iw+ix)*4,t=s+iw*4,index=(v*W+u)*4;
      const s0=(1-fy)*(1-fx)*bytes[s+3],s1=(1-fy)*fx*bytes[s+7];
      const t0=fy*(1-fx)*bytes[t+3],t1=fy*fx*bytes[t+7];
      const alpha=s0+s1+t0+t1;
      if(alpha<95)continue;
      for(let c=0;c<3;c++)dst[index+c]=
        (s0*bytes[s+c]+s1*bytes[s+4+c]+t0*bytes[t+c]+t1*bytes[t+4+c])/alpha;
      hit++;
    }
    if(hit<W*H*.72)continue;
    ctx.putImageData(frame,0,0);
    if(face==='front')o.image=ctx.canvas.toDataURL();
    else o.faces[face]=ctx.canvas.toDataURL();
    count++;
  }
  return count;
}
export async function fromShot(scene,productBlob) {
  if(scene?.eagle)return {project:scene.eagle};
  const products=scene?.products;
  valid(scene?.schema==='yqc.scene.v1'&&Array.isArray(products)&&products.length&&products.length<=24,'请选择 P9 的 scene.json 或 ComfyUI 素材包。');
  const scale=Math.min(...products.map(p=>p.scale>0&&Number.isFinite(p.scale)?p.scale:1));
  const objects=products.map((p,i)=>{
    const o=item(p.type,p.design||{},p.stock,p.finish,i);
    [o.rx,o.ry,o.rz]=array(p.rotation,3)?p.rotation:[0,0,0];
    const [x,y,z]=array(p.position,3)?p.position:[0,0,0];
    const offset=new Vector3(0,o.h/2,0).applyEuler(new Euler(rad(o.rx),rad(o.ry),rad(o.rz),'YXZ'));
    o.x=x/scale-offset.x;o.z=z/scale-offset.z;
    o.y=Math.max(0,y/(p.scale>0?p.scale:scale)-offset.y);
    o.open=100*(1-number(p.fold,1));
    return o;
  });
  const c=scene.camera, first=products[0], o=objects[0];
  const n=objects.length===1&&['box','lid','sleeve'].includes(o.shape)&&!o.open&&array(first.position,3)&&first.scale>0
    ? await recoverPanels(o,first,c,productBlob) : 0;
  let cam;
  if(array(c?.position,3)&&array(c.target,3)){
    const eye=new Vector3(...c.position).sub(new Vector3(...c.target));
    const [x,y,z]=c.target.map(v=>v/scale);
    cam={x,y,z,yaw:deg(Math.atan2(eye.x,eye.z)),pitch:deg(Math.atan2(eye.y,Math.hypot(eye.x,eye.z))),
      focal:number(c.focalLength,56),zoom:68800*number(c.zoom,1)*scale/Math.max(1,eye.length())};
  }
  const note=n?'已按设计尺寸重建。可见面由快照反投影近似，带原光影，其余面保留纸色。':'已按设计尺寸重建。快照缺少独立贴图，暂用原纸色。';
  return {objects,cam,note};
}

// YQC1 / YQC2 and YQS1 have a big-endian length, a JSON manifest and
// inline binary resources. Never use image names or URLs from a manifest.
async function manifest(file,magic,limit){
  valid(file.size>=8);
  const header=new DataView(await file.slice(0,8).arrayBuffer());
  const length=header.getUint32(4);
  valid(magic.includes(header.getUint32(0))&&length>0&&length<=limit&&8+length<=file.size);
  return [json(await file.slice(8,8+length).arrayBuffer()),8+length];
}
async function readDesign(file,i,splitStand=false) {
  const [{state:s,images},start]=await manifest(file,[0x59514331,0x59514332],12*MB);
  valid(s?.params&&typeof s.id==='string'&&Array.isArray(images)&&images.length<=32);
  const p=s.params,o=item(s.id,{length:p.l,width:p.w,height:p.h},s.stock,s.finish,i,s.surface?.color);
  o.open=100-number(s.fold,100);
  let offset=start;
  const blobs=images.map(n=>{
    valid(Number.isSafeInteger(n)&&n>0&&n<=68*MB&&offset+n<=file.size);
    const png=file.slice(offset,offset+n,'image/png');offset+=n;
    return png;
  });
  valid(offset===file.size);
  const layers=s.layers||[];
  valid(Array.isArray(layers)&&layers.length<=32);
  const active=layers.filter(l=>l&&l.visible!==false&&l.side!=='back');
  const {w,h,d}=o,glue=number(p.glue),flap=d+number(p.tuck);
  const sheet={w:glue+2*(w+d),h:h+2*flap};
  // Approximate the unfolded sheet for a conventional tuck box. Individually
  // printed faces keep their native crop, offsets, scale and rotation.
  const panels=[
    ['front',['front','label','body'],w,h,glue+d,flap],
    ['side',['right','left','side'],d,h,glue+d+w,flap],
    ['top',['top','lid'],w,d,glue+2*d+w,flap-d],
    ['back',['back','rear'],w,h,glue+2*d+w,flap]
  ];
  const loaded=new Map();
  async function draw(ctx,layer,panel,whole=false){
    if(!layer)return;
    let img;
    if(layer.image!=null){
      const index=layer.image;
      valid(Number.isInteger(index)&&index>=0&&index<blobs.length);
      if(!loaded.has(index)){
        // Keep only a small working set of decoded full-resolution plates.
        if(loaded.size>=2){
          const oldest=loaded.keys().next().value;
          loaded.get(oldest).close();
          loaded.delete(oldest);
        }
        loaded.set(index,await bitmap(blobs[index]));
      }
      img=loaded.get(index);
    }
    const [,,pw,ph,ox,oy]=panel;
    const a=whole?sheet.w:pw,b=whole?sheet.h:ph,margin=layer.includeBleed?number(p.bleed):0;
    const width=a+2*margin,height=b+2*margin;
    ctx.save();ctx.scale(ctx.canvas.width/pw,ctx.canvas.height/ph);
    ctx.translate(a/2+width*number(layer.x)/100-(whole?ox:0),b/2+height*number(layer.y)/100-(whole?oy:0));
    ctx.rotate(rad(number(layer.angle)));
    const k=number(layer.scale,100)/100;
    ctx.scale(k*(layer.mirrorX?-1:1),k*(layer.mirrorY?-1:1)*number(layer.heightRatio,1));
    ctx.transform(1,0,number(layer.skew),1,0,0);
    if(img){
      const iw=layer.sourceWidth||img.width,ih=layer.sourceHeight||img.height;
      const fit=Math.max(width/iw,height/ih),stretch=whole&&!layer.keepRatio;
      const a=stretch?width:iw*fit,b=stretch?height:ih*fit;
      ctx.drawImage(img,-a/2,-b/2,a,b);
    }
    if(typeof layer.text==='string'&&layer.text){
      ctx.font='600 '+Math.min(width*.115,height*.09)+'px Arial, "Microsoft YaHei"';
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillStyle=color(layer.ink)?layer.ink:'#333333';
      ctx.fillText(layer.text.slice(0,800),0,layer.type==='text'?0:height*.32,width*.86);
    }
    ctx.restore();
  }
  try {
    if(splitStand&&s.id==='stand'){
      const root=p.detail||{}, yaw=number(root.baseYaw),a=rad(yaw);
      const thickness=number(root.baseT,4), objects=[];
      const inserts=[{...root,width:p.l,height:p.h,thickness:p.thickness,id:'front'},
        ...(Array.isArray(root.inserts)?root.inserts.slice(0,5):[])];
      for(const [index,piece] of [...inserts,{id:'base'}].entries()){
        const id=piece.id,base=id==='base';
        valid(index===0||base||/^insert[1-5]$/.test(id));
        const w=base?number(root.baseW,108):piece.width;
        const h=base?(root.baseShape==='circle'?w:number(root.baseD,48)):piece.height;
        const d=base?thickness:number(piece.thickness,3);
        valid([w,h,d].every(n=>Number.isFinite(n)&&n>0&&n<=3000));
        const tint=base?root.baseTint:piece.tint;
        const paper=color(tint)?tint:'#f3f6fb';
        const art=s.faces?.[id], layers=active.filter(l=>l.scope===id&&['text','print'].includes(l.type));
        const tab=base||piece.legs===0?0:Math.min(30,Math.max(0,number(piece.tabLength,thickness)));
        const k=1280/Math.max(w,h+tab);
        const full=canvas(w*k,(h+tab)*k,!art&&!layers.length?paper:null);
        const rect=[id,[id],w,h+tab,0,0];
        await draw(full,art,rect);
        for(const l of layers)await draw(full,l,rect);
        // Trim the tab from the print. Assembly uses a flat, uncut deck.
        const face=canvas(w*k,h*k);
        face.drawImage(full.canvas,0,0);
        const image=face.canvas.toDataURL();
        const x=number(piece.slotX)+number(piece.x), z=number(piece.slotZ)+number(piece.z);
        const label=root.layerNames?.[id]||(base?'底座':index?'插板 '+index:'主板');
        objects.push({shape:base?'block':'panel',name:'立牌 · '+label,product:true,
          w,h:base?d:h,d:base?h:d,paper,image,brand:'',subtitle:'',finish:'亮膜',
          x:x*Math.cos(a)+z*Math.sin(a),y:base?0:Math.max(0,thickness+number(piece.y)),
          z:z*Math.cos(a)-x*Math.sin(a),rx:0,ry:yaw+number(piece.yaw),rz:0});
      }
      return objects;
    }
    for(const panel of panels){
      const [face,keys,a,b]=panel, k=1280/Math.max(a,b);
      const base=keys.map(id=>s.faces?.[id]).find(Boolean);
      const list=active.filter(l=>keys.includes(l.scope)||l.scope==='*'||l.scope==='whole');
      if(!base&&!list.length&&!s.whole)continue;
      const ctx=canvas(a*k,b*k,o.paper);
      if(s.whole)await draw(ctx,s.whole,panel,true);
      await draw(ctx,base,panel);
      for(const l of list) {
        const whole=l.scope==='*'||l.scope==='whole';
        if(l.type==='print'||l.type==='text')await draw(ctx,l,panel,whole);
        else if(face==='front'&&!o.craft&&Object.hasOwn(finishes,l.type)){
          const mask=canvas(a*k,b*k);
          await draw(mask,l,panel,whole);
          const frame=mask.getImageData(0,0,mask.canvas.width,mask.canvas.height),bytes=frame.data;
          const key=color(l.key)?parseInt(l.key.slice(1),16):0, tolerance=number(l.tolerance);
          for(let j=0;j<bytes.length;j+=4){
            const light=(bytes[j]*.2126+bytes[j+1]*.7152+bytes[j+2]*.0722)/255;
            let v=bytes[j+3];
            if(l.method==='full')v=255;
            if(l.method==='black')v*=1-light;
            if(l.method==='white')v*=light;
            if(l.method==='color'&&Math.hypot(bytes[j]-(key>>16),bytes[j+1]-((key>>8)&255),bytes[j+2]-(key&255))>tolerance)v=0;
            bytes[j]=bytes[j+1]=bytes[j+2]=v;bytes[j+3]=255;
          }
          mask.putImageData(frame,0,0);
          Object.assign(o,{craft:finishes[l.type],cover:'mask',craftMask:mask.canvas.toDataURL(),power:number(l.strength,1)*100});
        }
      }
      if(face==='front')o.image=ctx.canvas.toDataURL();
      else o.faces[face]=ctx.canvas.toDataURL();
    }
  } finally {for(const img of loaded.values())img.close()}
  if(!o.craft&&Object.hasOwn(finishes,s.finish))Object.assign(o,{craft:finishes[s.finish],cover:'ink'});
  return o;
}
async function readShowroom(file){
  const [meta,start]=await manifest(file,[0x59515331],65528);
  valid(Array.isArray(meta.items)&&meta.items.length&&meta.items.length<=12);
  const objects=[];let offset=start;
  for(const {size} of meta.items){
    valid(Number.isSafeInteger(size)&&size>0&&offset+size<=file.size);
    objects.push(await readDesign(file.slice(offset,offset+size),objects.length));
    offset+=size;
  }
  const scale=Math.min(...objects.map((o,i)=>2.62*number(meta.items[i].params?.scale,100)/Math.max(o.w,o.d,o.h)));
  valid(scale>0);
  objects.forEach((o,i)=>{
    const p=meta.items[i].params||{};
    Object.assign(o,{x:number(p.x)/scale,y:number(p.y)/scale,z:number(p.z)/scale,
      rx:number(p.pitch),ry:number(p.yaw),rz:0,open:100-number(p.fold,100)});
  });
  const v=meta.director?.view||{}, pitch=number(v.angle,number(meta.setup?.angle,8));
  const cam={yaw:number(v.yaw),pitch,focal:number(v.focal,56),x:number(v.x)/scale,z:0,
    y:(123*Math.cos(rad(pitch))+18*Math.sin(rad(pitch))+number(v.y))/scale,
    zoom:68.8*scale*number(meta.zoom,1)};
  return {objects,cam};
}

// Read only the two known P9 assets. Honor directory sizes even for archives
// using data descriptors, and stop deflation as soon as it exceeds its budget.
async function readPackage(file) {
  const bytes=new Uint8Array(await file.arrayBuffer()),view=new DataView(bytes.buffer);
  const u32=i=>view.getUint32(i,true),u16=i=>view.getUint16(i,true);
  let end=bytes.length-22;
  for(;end>=Math.max(0,bytes.length-65557);end--)if(u32(end)===0x06054b50)break;
  valid(end>=0&&u32(end)===0x06054b50&&u16(end+10)<=128,'无法识别 ZIP 素材包。');
  let ptr=u32(end+16);
  const files=new Map();
  const table=Uint32Array.from({length:256},(_,v)=>{
    for(let n=0;n<8;n++)v=(v>>>1)^((v&1)?0xedb88320:0);
    return v;
  });
  for(let i=0;i<u16(end+10);i++){
    valid(ptr+46<=end&&u32(ptr)===0x02014b50);
    const entry=ptr;
    const name=decoder.decode(bytes.subarray(ptr+46,ptr+46+u16(ptr+28)));
    ptr+=46+u16(ptr+28)+u16(ptr+30)+u16(ptr+32);
    if(name!=='scene.json'&&name!=='product.png')continue;
    const method=u16(entry+10),size=u32(entry+24),packed=u32(entry+20),local=u32(entry+42);
    valid(!files.has(name)&&!(u16(entry+8)&1)&&[0,8].includes(method)&&size>0&&size<=(name==='scene.json'?8:68)*MB,'素材包格式或容量不支持。');
    valid(local+30<=end&&u32(local)===0x04034b50);
    const start=local+30+u16(local+26)+u16(local+28);
    valid(start+packed<=end);
    let data=bytes.subarray(start,start+packed);
    if(method===8){
      const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      data=new Uint8Array(size);let pos=0;
      try{
        while(true){
          const {done,value}=await reader.read();
          if(done)break;
          valid(pos+value.length<=size);
          data.set(value,pos);pos+=value.length;
        }
        valid(pos===size);
      } finally {await reader.cancel()}
    }
    valid(size===data.length);
    let crc=0xffffffff;
    for(const b of data)crc=(crc>>>8)^table[(crc^b)&255];
    valid((~crc>>>0)===u32(entry+16),'ZIP 素材校验失败，请重新导出。');
    files.set(name,data);
  }
  valid(files.has('scene.json')&&files.has('product.png'),'素材包缺少 scene.json 或 product.png。');
  return fromShot(json(files.get('scene.json')),new Blob([files.get('product.png')],{type:'image/png'}));
}
export async function fromFile(file) {
  valid(file.size<=256*MB,'印前尺工程超过 256 MB。');
  const ext=file.name.split('.').pop().toLowerCase();
  if(ext==='zip')return readPackage(file);
  valid(ext==='yqc'||ext==='yqcs','请选择 .yqc、.yqcs 或 ComfyUI 素材包 ZIP。');
  const result=ext==='yqc'?{objects:[await readDesign(file,0,true)].flat()}:await readShowroom(file);
  if(result.objects.some(o=>o.shape==='panel')){
    result.note='立牌已按原尺寸和位置拆为独立插板与底座。各片采用平面近似，未恢复异形刀线、插脚及开槽。';
    return result;
  }
  result.note='已读取设计尺寸与独立贴图。盒型和整版贴图按近似结构显示，未嵌入的素材使用纸色。';
  if(result.objects.some(o=>o.craftMask))result.note+='已应用首个受支持的正面工艺版。';
  return result;
}
