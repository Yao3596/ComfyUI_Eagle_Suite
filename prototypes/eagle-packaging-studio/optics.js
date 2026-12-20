import * as T from '../eagle-pose-studio/vendor/three.module.js';

// Thin-lens circle of confusion from the scene's actual perspective depth.
// Apply only to the lit stage. Geometry, alpha, ID, clay and depth stay sharp.
export function makeLens(renderer){
  const target=new T.WebGLRenderTarget(1,1,{depthTexture:new T.DepthTexture(1,1),samples:0});
  const uniforms={
    colorBuffer:{value:target.texture},depthBuffer:{value:target.depthTexture},
    size:{value:new T.Vector2()},planes:{value:new T.Vector2()},lens:{value:new T.Vector2()}
  };
  const mat=new T.ShaderMaterial({uniforms,depthTest:false,depthWrite:false,
    vertexShader:'varying vec2 tc; void main(){tc=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`
    uniform sampler2D colorBuffer,depthBuffer;
    uniform vec2 size,planes,lens;
    varying vec2 tc;
    float viewDistance(vec2 p){
      float d=texture2D(depthBuffer,p).r;
      return planes.x*planes.y/(planes.y-d*(planes.y-planes.x));
    }
    void main(){
      float z=viewDistance(tc);
      float radius=min(abs(1.-lens.x/z)*lens.y,min(size.y*.04,52.));
      vec3 sum=texture2D(colorBuffer,tc).rgb;
      float total=1.;
      if(radius>.45){
        vec2 p=vec2(1.,0.);
        for(int i=0;i<24;i++){
          p=mat2(-.73737,.67549,-.67549,-.73737)*p;
          vec2 q=tc+p*sqrt((float(i)+.5)/24.)*radius/size;
          float other=viewDistance(q);
          float weight=other<z*.95 ? smoothstep(.6,2.5,abs(1.-lens.x/other)*lens.y) : 1.;
          sum+=texture2D(colorBuffer,q).rgb*weight;total+=weight;
        }
      }
      gl_FragColor=vec4(sum/total,1.);
      #include <colorspace_fragment>
    }`});
  const quad=new T.Mesh(new T.PlaneGeometry(2,2),mat);
  quad.frustumCulled=false;
  const flat=new T.OrthographicCamera(-1,1,1,-1,0,1);
  return (scene,camera,c,w,h)=>{
    if(w*h>33554432)throw Error('景深画幅过大。');
    target.setSize(w,h);
    const f=c.focal,focus=Math.max(f+1,c.focus||c.distance||688);
    uniforms.planes.value.set(camera.near,camera.far);
    uniforms.size.value.set(w,h);
    uniforms.lens.value.set(focus,f*f*h*camera.zoom/(48*(c.aperture||4)*(focus-f)));
    renderer.setRenderTarget(target);
    try{renderer.render(scene,camera)}finally{renderer.setRenderTarget(null)}
    renderer.render(quad,flat);
    if(w*h>2500000)target.setSize(1,1);
  };
}

export function renderIDs(renderer,scene,camera,models,objects){
  const saved=[],materials=[];
  try{
    for(const o of objects){
      if(!o.visible)continue;
      const solid=new T.MeshBasicMaterial({color:o.idColor,side:T.DoubleSide,toneMapped:false});
      materials.push(solid);
      models.get(o.id).traverse(mesh=>{
        if(!mesh.isMesh||mesh.userData.ao)return;
        saved.push([mesh,mesh.material]);
        if(mesh.userData.cutout){
          const cut=solid.clone();cut.map=mesh.userData.cutout.map;cut.alphaTest=.15;
          cut.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',
            'diffuseColor.a *= texture2D(map,vMapUv).a;')};
          materials.push(cut);mesh.material=cut;
        }else mesh.material=solid;
      });
    }
    renderer.render(scene,camera);
  }finally{
    for(const [mesh,material] of saved)mesh.material=material;
    for(const material of materials)material.dispose();
  }
}
