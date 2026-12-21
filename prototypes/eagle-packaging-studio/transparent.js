import * as T from '../eagle-pose-studio/vendor/three.module.js';

export const plasticNames={acrylic:'亚克力',pvc:'PVC',pet:'PET'};
export function cleanPlastic(p){
  if(!p||!Object.hasOwn(plasticNames,p.type)||typeof p.type!=='string')throw Error('不支持的透明基材。');
  const result={type:p.type};
  for(const k of ['light','haze','polish','ink']){
    if(!Number.isFinite(p[k]))throw Error('透明材质参数不完整。');
    result[k]=T.MathUtils.clamp(p[k],0,100);
  }
  return result;
}
export function cleanPlate(plate){
  const bad=()=>{throw Error('透明板刀线无效或点数超限。')};
  let left=16384;
  const check=ring=>{
    if(!Array.isArray(ring)||ring.length<3||(left-=ring.length)<0)bad();
    if(!ring.every(pt=>Array.isArray(pt)&&pt.length===2&&pt.every(n=>Number.isFinite(n)&&n>=0&&n<=1)))bad();
    return ring;
  };
  if(!Array.isArray(plate?.holes)||plate.holes.length>144)bad();
  const result={outer:check(plate.outer),holes:plate.holes.map(check)};
  if(plate.tab!=null){
    if(!Number.isFinite(plate.tab)||plate.tab<0||plate.tab>=1)bad();
    result.tab=plate.tab;
  }
  return result;
}

// A surface approximation keeps a real alpha channel when no backdrop is
// rendered. MeshPhysicalMaterial.transmission would bake the background in.
export function plastic(o,edge=false){
  const {light,haze,polish,type}=o.plastic;
  const frost=haze/100,gloss=polish/100;
  const ior=type==='pet'?1.57:type==='pvc'?1.54:1.49;
  const f0=((ior-1)/(ior+1))**2;
  const tint=new T.Color(o.paper);
  const base=1-light/100*(1-.45*frost)*(1-f0);
  const opacity=edge?Math.max(base,.32+.29*gloss):base;
  const mat=new T.MeshStandardMaterial({color:tint,roughness:.11+.6*frost+.12*(1-gloss),
    transparent:true,opacity,depthWrite:false});
  mat.customProgramCacheKey=()=>'eagle-clear-1';
  mat.onBeforeCompile=shader=>{
    shader.uniforms.polished={value:gloss*(1-.85*frost)};
    shader.fragmentShader='uniform float polished;\n'+shader.fragmentShader.replace('#include <opaque_fragment>',`
      // Fresnel rim and the two broad studio strips follow the view vector.
      vec3 eye = normalize(vViewPosition);
      float rim = pow(1.0 - clamp(abs(dot(normal,eye)), 0., 1.), 4.);
      vec3 r = reflect(-eye,normal);
      float strip = 1.0-smoothstep(.035,.21,abs(r.x+.32*r.y-.48));
      float shine = polished*(.16*strip+.12*smoothstep(.64,.94,r.y));
      float reflectance = clamp(.84*rim + shine,0.,1.);
      diffuseColor.a += (1.-diffuseColor.a)*reflectance;
      outgoingLight = mix(outgoingLight,vec3(1.),reflectance);
      #include <opaque_fragment>
    `);
  };
  return mat;
}

export function buildPlate(root,o,{mesh,art}){
  const flat=o.shape==='block',w=o.w,h=flat?o.d:o.h,t=flat?o.h:o.d;
  const coords=ring=>ring.map(([u,v])=>new T.Vector2((u-.5)*w,(.5-v)*h));
  const shape=new T.Shape(coords(o.plate.outer));
  shape.holes=o.plate.holes.map(r=>new T.Path(coords(r)));
  const geo=new T.ExtrudeGeometry(shape,{depth:t,bevelEnabled:false}).translate(0,0,-t/2);
  const body=mesh(root,geo,[plastic(o),plastic(o,true)],0,o.h/2,0);
  if(flat)body.rotation.x=-Math.PI/2;
  body.castShadow=false;
  const twoSided=o.image&&o.faces?.back;
  for(const rear of [false,true]){
    if(!(rear?o.faces?.back:o.image)||!o.plastic.ink)continue;
    const label=art(rear?'back':'front',w,h);
    Object.assign(label,{transparent:true,opacity:o.plastic.ink/100,depthWrite:false,
      side:twoSided?(rear?T.BackSide:T.FrontSide):T.DoubleSide,forceSinglePass:true,
      polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
    const print=new T.ShapeGeometry(shape);
    const {position,uv}=print.attributes;
    for(let i=0;i<uv.count;i++)uv.setXY(i,position.getX(i)/w+.5,position.getY(i)/h+.5);
    const image=mesh(body,print,label,0,0,(rear?-1:1)*t/2);
    image.receiveShadow=false;
    image.customDepthMaterial=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,
      map:label.map,alphaTest:.35,side:T.DoubleSide});
  }
}
