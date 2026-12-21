import * as T from '../eagle-pose-studio/vendor/three.module.js';
import {TransformControls} from '../eagle-pose-studio/vendor/TransformControls.js';
import {geometry,overlay} from './submesh.js';
import {primitiveNames} from './primitives.js';
import {printFinish} from './finishes.js';
import {buildModel} from './import3d.js';
import {texture} from './textures.js';
import {buildPackage} from './packages.js';
import {buildPlate,plastic} from './transparent.js';
import {buildClearCarton} from './clear-carton.js';
import {positionPivot,orbitCamera} from './spatial.js';
import {lightVector,makeLightGizmo} from './light-gizmo.js';
import {makeLens,renderIDs} from './optics.js';
import {drapeGeometry} from './physics.js';
const rad=T.MathUtils.degToRad, v=(...args)=>new T.Vector3(...args);
const mesh=(parent,geo,mat,x=0,y=0,z=0)=>{
  const m=new T.Mesh(geo,mat);m.position.set(x,y,z);m.castShadow=m.receiveShadow=true;parent.add(m);return m;
};
function paint(w,h,draw){
  const c=document.createElement('canvas');c.width=w;c.height=h;draw(c.getContext('2d'),w,h);
  const m=new T.CanvasTexture(c);m.colorSpace=T.SRGBColorSpace;m.anisotropy=8;return m;
}
const shade=paint(256,256,(c,w,h)=>{
  const g=c.createRadialGradient(128,128,0,128,128,128);
  for(const [pos,a] of [[0,.7],[.42,.48],[.66,.22],[.82,.07],[1,0]])g.addColorStop(pos,'rgba(54,28,12,'+a+')');
  c.fillStyle=g;c.fillRect(0,0,w,h);
});
const grain=paint(384,384,(c,w,h)=>{
  let seed=127; const r=()=>((seed=seed*16807%2147483647)/2147483647);
  let data=c.createImageData(w,h);
  for(let n=0;n<4*w*h;n+=4){
    const t=255-Math.pow(r(),4)*45;
    data.data.set([t,t,t,255],n);
  } c.putImageData(data,0,0);
});
grain.wrapS=grain.wrapT=T.RepeatWrapping;grain.repeat.set(2,2);
const solid=(color,opts={})=>new T.MeshStandardMaterial({color,roughness:.72,...opts});
function arc(w,h,d){
  const p=new T.Shape(),r=Math.min(h*.98,w/2);p.moveTo(-w/2,0);p.lineTo(-w/2,h-r);
  p.bezierCurveTo(-w/2,h-r*.448,-w*.276,h,0,h);
  p.bezierCurveTo(w*.276,h,w/2,h-r*.448,w/2,h-r);p.lineTo(w/2,0);p.closePath();
  return new T.ExtrudeGeometry(p,{depth:d,bevelEnabled:true,bevelSegments:3,bevelSize:.6,bevelThickness:.6,curveSegments:40}).translate(0,0,-d/2);
}
function fruit(group,o){
  const f=mesh(group,new T.SphereGeometry(1,64,48),solid(o.paper,{map:grain,bumpMap:grain,bumpScale:.7,roughness:.58}),0,o.h*.49,0);
  f.scale.set(o.w/2,o.h*.49,o.d/2);
  const stem=mesh(group,new T.CylinderGeometry(.65,1.1,6),solid('#65501d'),0,o.h,0);stem.rotation.z=.45;
  for(const side of [-1,1]){
    const geo=new T.PlaneGeometry(1,1,32,10),pos=geo.attributes.position;
    for(let i=0;i<pos.count;i++){
      const t=pos.getX(i)+.5,b=pos.getY(i)*2,k=Math.sin(t*Math.PI);
      pos.setXYZ(i,side*t*o.w*.59,(k*.115+t*.055-Math.abs(b)*k*.072)*o.w,b*k*.145*o.w);
    }
    geo.computeVertexNormals();
    const leaf=mesh(group,geo,solid(side===1?'#416229':'#668334',{side:T.DoubleSide,roughness:.56}),0,o.h+2,0);
    leaf.rotation.set(.53,side===1?-.7:.22,side===1?.05:-.35);
  }
}
function makeModel(o,invalidate){
  const root=new T.Group(); root.userData.id=o.id;
  const {w,h,d,shape}=o, box=(a,b,c,mat,x,y,z)=>mesh(root,new T.BoxGeometry(a,b,c),mat,x,y,z);
  const roughness=o.finish==='缎面'?.43:o.finish==='亮膜'?.18:.83;
  const base=solid(o.paper,{roughness}),trim=solid(o.ink,{roughness:.43});
  function art(face,px,py){
    let map;
    const image=face==='front'?o.image:o.faces?.[face];
    if(image){
      map=texture(image,invalidate);
    }else{
      map=new T.CanvasTexture(EagleArt.draw({...o,w:px,h:py,face}));
    }
    map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;
    const mat=solid('#fff',{map,roughness,side:T.DoubleSide});
    return printFinish(mat,o,face,invalidate)||mat;
  }
  function cyl(width,depth,height,y,mat,rTop=1){
    const m=mesh(root,new T.CylinderGeometry(width/2*rTop,width/2,height,96),mat,0,y,0);
    m.scale.z=depth/width;return m;
  }
  if(o.plate){
    buildPlate(root,o,{mesh,art});
  }else if(o.carton){
    buildClearCarton(root,o,{mesh,art,plastic});
  }else if(['box','sleeve','lid','cylinder','bottle','pouch'].includes(shape)){
    buildPackage(root,o,{mesh,base,trim,art});
  }else if(shape==='sphere'){
    const s=mesh(root,new T.SphereGeometry(1,64,40),base,0,h/2,0);s.scale.set(w/2,h/2,d/2);
  }else if(shape==='orange')fruit(root,o);
  else if(shape==='ring'){
    const m=mesh(root,new T.TorusGeometry(w*.41,w*.09,32,96),base,0,h/2,0);m.scale.set(1,h/w,d/(w*.18));
  }else if(shape==='arch')mesh(root,arc(w,h,d),base);
  else if(shape==='podium'){
    const plate=solid(o.paper,{map:grain,roughness:.95});
    cyl(w,d,h-.8,(h-.8)/2,plate);cyl(w-.9,d-.9,.8,h-.4,plate);
  }else if(shape==='model')root.add(buildModel(o));
  else if(shape==='panel'||(shape==='block'&&o.image)){
    const basePlate=shape==='block';
    if(basePlate)box(w,h,d,base,0,h/2,0);
    const label=art('front',w,basePlate?d:h);
    label.alphaTest=.15;
    const plate=mesh(root,new T.PlaneGeometry(w,basePlate?d:h),label,0,basePlate?h+.025:h/2,basePlate?0:d/2);
    if(basePlate)plate.rotation.x=-Math.PI/2;
    else{
      const rear=plate.clone();rear.position.z=-d/2;root.add(rear);
      for(const m of [plate,rear]){
        m.customDepthMaterial=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,map:label.map,alphaTest:.15,side:T.DoubleSide});
        m.userData.cutout=label;
      }
    }
  }
  else if(Object.hasOwn(primitiveNames,shape)||shape==='block'){
    base.side=T.DoubleSide;
    mesh(root,o.shape==='plane'&&o.drape?.length===289?drapeGeometry(o):geometry(o),base);
  }else box(w,h,d,base,0,h/2,0);
  if(!h||o.plastic)return root;
  const shadow=mesh(root,new T.PlaneGeometry(w*1.56,d*1.56),new T.MeshBasicMaterial({map:shade,opacity:.66,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1}),0,.17,0);
  shadow.rotation.x=-Math.PI/2;shadow.receiveShadow=shadow.castShadow=false;shadow.userData.ao=true;
  return root;
}
function dispose(obj){
  const mats=new Set();
  obj.traverse(m=>{
    if(m.userData.importAsset)return;
    m.geometry?.dispose();m.customDepthMaterial?.dispose();
    if(m.material)for(let mat of [m.material].flat())mats.add(mat);
    if(m.userData.cutout)mats.add(m.userData.cutout);
    for(const mat of Object.values(m.userData.passes||{}))mats.add(mat);
  });
  for(const m of mats){
    if(m.map&&m.map!==grain&&m.map!==shade)m.map.dispose();
    m.dispose();
  }
}
function extraLighting(scene){
  const slots=new Map();
  function create(type){
    const group=new T.Group(),aim=new T.Object3D(),lights=[];
    group.add(aim);
    for(let i=0;i<(type==='area'?4:1);i++){
      const lamp=type==='directional'?new T.DirectionalLight():type==='point'?new T.PointLight():new T.SpotLight();
      if(!lamp.isPointLight)lamp.target=aim;
      group.add(lamp);lights.push(lamp);
    }
    scene.add(group);
    return {type,group,aim,lights};
  }
  return function syncExtras(extras=[]){
    for(const [id,slot] of slots){
      if(extras.some(o=>o.id===id&&o.type===slot.type))continue;
      scene.remove(slot.group);
      for(const lamp of slot.lights)lamp.dispose?.();
      slots.delete(id);
    }
    for(const o of extras){
      if(!slots.has(o.id))slots.set(o.id,create(o.type));
      const {group,aim,lights}=slots.get(o.id);
      group.visible=o.enabled!==false;
      if(!group.visible)continue;
      group.position.set(o.x,o.y,o.z);
      aim.position.set(o.tx,o.ty,o.tz).sub(group.position);
      if(aim.position.lengthSq()<1e-8)aim.position.set(0,-1,0);
      // Match the key light at 300 mm. Only the key casts a shadow.
      const power=o.power*.022*(o.type==='directional'?1:300**2)/lights.length;
      let right,up;
      if(o.type==='area'){
        // No LTC textures in the editor bundle. Approximate the emitter with
        // four broad lobes sampled across a rectangle perpendicular to aim.
        const normal=aim.position.clone().normalize();
        right=normal.clone().cross(Math.abs(normal.y)>.999?v(0,0,-1):v(0,1,0)).normalize();
        up=right.clone().cross(normal);
        right.multiplyScalar(o.width/Math.sqrt(12));up.multiplyScalar(o.height/Math.sqrt(12));
      }
      lights.forEach((lamp,i)=>{
        lamp.color.set(o.color);lamp.intensity=power;
        if(o.type==='area'){
          lamp.position.copy(right).multiplyScalar(i&1?1:-1).addScaledVector(up,i&2?1:-1);
          lamp.angle=rad(89);lamp.penumbra=1;
        }else if(o.type==='spot'){
          lamp.angle=rad(T.MathUtils.clamp(o.angle,1,89));lamp.penumbra=.32;
        }
      });
    }
  };
}
export function makeWorld(canvas,notify,onLightChange){
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(30,1,1,6000);
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,preserveDrawingBuffer:true});
  let lens;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  const floor=mesh(scene,new T.PlaneGeometry(18000,18000),solid('#e8cfb9'),0,-.1,0);
  floor.rotation.x=-Math.PI/2;floor.castShadow=false;
  const grid=new T.GridHelper(1800,90,0x5876a5,0x586582);grid.position.y=.25;grid.material.transparent=true;grid.material.opacity=.29;scene.add(grid);
  const hemi=new T.HemisphereLight(0xfff7ed,0xffdfcc,1.52),sun=new T.DirectionalLight(0xfff6e7,2.2);
  const fill=new T.DirectionalLight(0xe5efff,1.2),rim=new T.DirectionalLight(0xffe5c8,1.7);
  const target=new T.Object3D();scene.add(hemi,sun,fill,rim,target);
  const syncExtras=extraLighting(scene);
  sun.target=fill.target=rim.target=target;
  sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
  Object.assign(sun.shadow.camera,{left:-350,right:350,top:350,bottom:-350,near:1,far:1900});
  sun.shadow.bias=-.00018;sun.shadow.normalBias=.25;
  const models=new Map(),ray=new T.Raycaster(),cursor=new T.Vector2();
  const gizmo=new TransformControls(camera,canvas),helper=gizmo.getHelper(),pivot=new T.Object3D();
  scene.add(helper,pivot);
  const lamp=onLightChange?makeLightGizmo(canvas,onLightChange):null;
  let lightMode=false,lightId='';
  function setLightMode(enabled,id=''){
    if(!lamp||lightMode===enabled&&lightId===id)return;
    if(lightMode)lamp.show(false);
    lightMode=enabled;lightId=id;
    gizmo.enabled=!enabled;
    if(enabled){
      if(gizmo.object)gizmo.detach();
      gizmo.axis=null;
    }
    if(enabled)lamp.show(true);
  }
  gizmo.addEventListener('change',()=>notify('paint'));
  gizmo.addEventListener('mouseDown',()=>notify('start'));
  gizmo.addEventListener('objectChange',()=>notify('move',gizmo.object));
  gizmo.addEventListener('mouseUp',()=>notify('end',gizmo.object));
  const mist=new T.Fog(0xeee0cf,940,2350);
  const white=new T.MeshBasicMaterial({color:0xffffff,side:T.DoubleSide});
  const clay=solid('#eeeeee',{side:T.DoubleSide});
  const depth=new T.ShaderMaterial({side:T.DoubleSide,uniforms:{lo:{value:0},hi:{value:1}},
    vertexShader:'varying float dist;void main(){vec4 p=modelViewMatrix*vec4(position,1.);dist=-p.z; gl_Position=projectionMatrix*p;}',
    fragmentShader:'uniform float lo; uniform float hi; varying float dist;void main(){float d=1.0-clamp((dist-lo)/(hi-lo),0.,1.)*(254./255.); gl_FragColor=vec4(vec3(d),1.);}'});
  const backdrop=new T.Color();
  function cutoutMaterial(child,pass){
    const label=child.userData.cutout,overrides=child.userData.passes||={};
    if(!scene.overrideMaterial)return label;
    if(overrides[pass])return overrides[pass];
    const mat=scene.overrideMaterial.clone();
    mat.allowOverride=false;
    if(pass==='depth'){
      mat.uniforms={...depth.uniforms,art:{value:label.map}};
      mat.vertexShader='varying vec2 tc;'+mat.vertexShader.replace('main(){','main(){tc=uv;');
      mat.fragmentShader='varying vec2 tc;uniform sampler2D art;'+mat.fragmentShader.replace('main(){','main(){if(texture2D(art,tc).a<0.15)discard;');
    }else{
      mat.map=label.map;mat.alphaTest=.15;
      mat.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>','diffuseColor.a *= texture2D(map,vMapUv).a;')};
    }
    return overrides[pass]=mat;
  }
  let state,tool,active,showGrid=false;
  let editLayer,editKey;
  function components(o,mode,indices){
    const model=models.get(o.id);
    const key=mode==='object'||!o.visible?'':[model.uuid,mode,...indices].join(',');
    if(key!==editKey){
      if(editLayer){scene.remove(editLayer);dispose(editLayer);editLayer=null}
      editKey=key;
      if(key){editLayer=overlay(o,mode,indices);scene.add(editLayer)}
    }
    if(editLayer){editLayer.matrixAutoUpdate=false;editLayer.matrix.copy(model.matrixWorld);editLayer.matrixWorldNeedsUpdate=true}
  }
  function sync(s,mode,aid,show){
    state=s;tool=mode;active=aid;showGrid=show;
    for(const [id,m] of models){
      if(!s.objects.some(o=>o.id===id)){if(gizmo.object===m)gizmo.detach();scene.remove(m);dispose(m);models.delete(id)}
    }
    for(const o of s.objects){
      let model=models.get(o.id);
      const key=[o.shape,o.w,o.h,o.d,o.paper,o.ink,o.brand,o.subtitle,o.open,o.finish,o.image,o.accent,o.craft,o.cover,o.power,o.craftMask,o.vertices,o.source,o.faces,o.drape,
        o.segments,o.plate,o.carton,o.plastic?.type,o.plastic?.light,o.plastic?.haze,o.plastic?.polish,o.plastic?.ink];
      if(!model||key.some((k,i)=>k!==model.userData.key[i])){
        if(model){if(gizmo.object===model)gizmo.detach();scene.remove(model);dispose(model)}
        model=makeModel(o,()=>notify('loaded'));model.userData.key=key;scene.add(model);models.set(o.id,model);
      }
      model.visible=o.visible;
      if(!gizmo.dragging||gizmo.object!==model){
        model.position.set(o.x,o.y,o.z);model.rotation.set(rad(o.rx||0),rad(o.ry),rad(o.rz||0),'YXZ');
      }
    }
    const selected=models.get(aid);
    if(!lightMode&&selected?.visible&&['move','rotate'].includes(mode)){
      const next=mode==='move'?'translate':'rotate';
      if(gizmo.mode!==next)gizmo.setMode(next);
      const handle=next==='rotate'?pivot:selected;
      if(handle===pivot&&!gizmo.dragging)positionPivot(pivot,s.objects.find(o=>o.id===aid));
      if(gizmo.object!==handle)gizmo.attach(handle);
      gizmo.setSize(next==='rotate'?1.2:.76);
      gizmo.showX=gizmo.showY=gizmo.showZ=true;
    }else if(gizmo.object)gizmo.detach();
    const c=s.cam,l=s.light;
    camera.fov=T.MathUtils.radToDeg(2*Math.atan(12/c.focal));camera.zoom=c.zoom/100;
    orbitCamera(camera,c);
    target.position.set(l.x,l.y,l.z);
    const direction=lightVector(l);
    sun.position.set(direction.x,direction.y,direction.z).multiplyScalar(740/100).add(target.position);
    fill.position.set(-sun.position.x,230,460).add(target.position);
    rim.position.set(255,500,-440).add(target.position);
    sun.color.set(l.tint);sun.intensity=l.key*.022;fill.intensity=l.fill*.015;rim.intensity=l.rim*.021;
    hemi.intensity=l.ambient*.018;sun.castShadow=l.shadows;
    syncExtras(l.extras);
    floor.material.color.set(l.background).multiplyScalar(.76);
    backdrop.set(l.background).multiplyScalar(.84);mist.color.copy(backdrop);
    scene.updateMatrixWorld();
  }
  function range(){
    let lo=Infinity,hi=-Infinity;
    for(const o of state.objects.filter(o=>o.product&&o.visible)){
      const m=models.get(o.id);
      for(const child of m.children){
        if(child.userData.ao)continue;
        const box=new T.Box3().setFromObject(child).applyMatrix4(camera.matrixWorldInverse);
        lo=Math.min(lo,-box.max.z);hi=Math.max(hi,-box.min.z);
      }
    }
    return {near:Math.max(1,lo-1),far:hi+1};
  }
  function paintPass(pass,w,h){
    if(canvas.width!==w||canvas.height!==h)renderer.setSize(w,h,false);
    camera.aspect=w/h;camera.updateProjectionMatrix();camera.updateMatrixWorld();
    const stage=pass==='stage'||pass==='edit';
    if(editLayer)editLayer.visible=pass==='edit'&&!lightMode;
    scene.fog=stage?mist:null;
    scene.background=stage?backdrop:(pass==='product'?null:new T.Color(0));
    renderer.setClearColor(0,0);
    scene.overrideMaterial=({depth,mask:white,clay})[pass]||null;
    floor.visible=stage&&camera.position.y>0;grid.visible=pass==='edit'&&showGrid&&floor.visible;helper.visible=pass==='edit'&&!!gizmo.object;
    for(const o of state.objects){
      const m=models.get(o.id);m.visible=o.visible&&(stage||o.product||pass==='ids');
      for(const ch of m.children)if(ch.userData.ao)ch.visible=floor.visible&&state.light.shadows;
      for(const ch of m.children)if(ch.userData.cutout)ch.material=cutoutMaterial(ch,pass);
    }
    if(pass==='depth'){
      const r=range();depth.uniforms.lo.value=r.near;depth.uniforms.hi.value=r.far;
    }
    if(pass==='ids')renderIDs(renderer,scene,camera,models,state.objects);
    else if(stage&&state.cam.dof)(lens||=makeLens(renderer))(scene,camera,state.cam,w,h);
    else renderer.render(scene,camera);
    if(pass==='edit'&&lightMode){
      const o=lightId&&state.light.extras?.find(item=>item.id===lightId);
      const matrix=camera.matrixWorldInverse;
      if(o){
        const point=v(o.x,o.y,o.z),distance=-point.clone().applyMatrix4(matrix).z;
        const mmPerPixel=2*Math.max(100,distance)/(camera.projectionMatrix.elements[5]*canvas.clientHeight);
        lamp.draw(o,matrix.elements,project(v(o.tx,o.ty,o.tz)),{source:project(point),mmPerPixel});
      }else lamp.draw(state.light,matrix.elements,project(target.position));
    }
  }
  function pick(u,t){
    cursor.set(u*2-1,1-t*2);ray.setFromCamera(cursor,camera);
    const list=ray.intersectObjects([...models.values()].filter(m=>m.visible),true);
    for(const hit of list){
      if(hit.object.userData.ao)continue;
      let m=hit.object;while(m&&!m.userData.id)m=m.parent;
      if(m)return m.userData.id;
    }
  }
  function project(vec){
    const p=vec.clone().project(camera);
    return [(p.x+1)*.5*canvas.clientWidth,(1-p.y)*.5*canvas.clientHeight,p.z];
  }
  function bounds(o){
    const m=models.get(o.id),pts=[];
    if(o.drape){
      for(const p of o.drape)pts.push(project(v(...p).applyMatrix4(m.matrixWorld)));
    }else if(o.vertices){
      for(const [x,y,z] of o.vertices)pts.push(project(v(x*o.w,y*(o.h||1),z*o.d).applyMatrix4(m.matrixWorld)));
    }else for(const x of [-1,1])for(const y of [0,1])for(const z of [-1,1])
      pts.push(project(v(x*o.w/2,y*o.h,z*o.d/2).applyMatrix4(m.matrixWorld)));
    const xs=pts.map(a=>a[0]),ys=pts.map(a=>a[1]);
    return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
  }
  function manifest(width,height){
    const {position,near,far,projectionMatrix,matrixWorldInverse,zoom}=camera,c=state.cam;
    const params=structuredClone(state);
    // P9 exchanges one view. The full timeline stays in the editable project.
    delete params.motion;
    for(const o of params.objects){
      delete o.drape;
      if(o.image||o.faces){delete o.image;delete o.faces;o.externalLabel=true}
      if(o.source){delete o.source;o.externalMesh=true}
      if(o.craftMask){delete o.craftMask;o.externalMask=true}
    }
    return {schema:'yqc.scene.v1',units:'mm',width,height,chroma:state.chroma,
      coordinates:'right-handed, +Y up, camera looks along -Z, column-major matrices',
      camera:{type:'perspective',position:position.toArray(),target:[c.x,c.y,c.z],up:camera.up.toArray(),near,far,projectionMatrix:projectionMatrix.toArray(),viewMatrix:matrixWorldInverse.toArray(),fov:camera.fov,verticalFov:camera.getEffectiveFOV(),zoom,focalLength:c.focal,sensorHeight:24},
      depthRange:range(),lights:{...state.light,direction:sun.position.clone().sub(target.position).normalize().toArray()},
      products:state.objects.filter(o=>o.product&&o.visible).map((o,index)=>({index,type:o.shape,design:{length:o.w,width:o.d,height:o.h},position:[o.x,o.y,o.z],rotation:[o.rx||0,o.ry,o.rz||0],scale:1,fold:1-o.open/100})),
      files:{product:'product.png',mask:'mask.png',depth:'depth.png',clay:'clay.png',stage:'stage.png'},eagle:params};
  }
  return {sync,paintPass,setLightMode,canvas,bounds,camera,gizmo,pick,manifest,project,components,model:id=>models.get(id)};
}
