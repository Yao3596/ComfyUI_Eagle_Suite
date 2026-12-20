import * as T from '../eagle-pose-studio/vendor/three.module.js';

// One physical surface per printed face. The same geometry is used for the
// studio, artwork, clay, alpha and depth renders, including the open interiors.
export function buildPackage(root,o,{base,trim,art,mesh}){
  const {w,h,d,shape}=o;
  const open=T.MathUtils.clamp((o.open||0)/100,0,1);
  if(shape==='cylinder'||shape==='bottle')return roundPackage();
  if(shape==='pouch')return pouch();

  const c=Math.min(.65,w/20,d/16,h/14),inset=c*1.25;
  const inside=base.clone();inside.color.multiplyScalar(.78);
  const board=(parent,x,y,z,W,H,D,mat)=>mesh(parent,new T.BoxGeometry(W,H,D),mat,x,y,z);
  const front=art('front',w,h),back=art('back',w,h),top=art('top',w,d);
  const side=art('side',d,h);

  // Front and rear run the full width. The shorter side panels fit between
  // them. Each tray is hollow so the sleeve can slide without cutting it.
  function walls(x,y,W,H,D,printed,ends=true){
    const f=printed?front:base,b=printed?back:base,s=printed||shape==='sleeve'?side:trim;
    board(root,x,y+H/2,(D-c)/2,W,H,c,[base,base,base,base,f,inside]);
    board(root,x,y+H/2,-(D-c)/2,W,H,c,[base,base,base,base,inside,b]);
    if(ends)for(const dir of [-1,1]){
      board(root,x+dir*(W-c)/2,y+H/2,0,c,H,D-2*c,
        [dir>0?s:inside,dir<0?s:inside,base,base,base,base]);
    }
  }
  if(shape==='sleeve'){
    walls(0,0,w,h,d,true,false);
    board(root,0,h-c/2,0,w,c,d-2*c,[base,base,top,inside,base,base]);
    board(root,0,c/2,0,w,c,d-2*c,base);
    const x=w*.75*open,W=w-c,D=d-2*inset;
    board(root,x,inset+c/2,0,W,c,D,inside);
    walls(x,inset+c,W,h-2*inset-c,D,false);
  }else if(shape==='lid'){
    const foot=h*.1,lift=h*.85*open;
    board(root,0,foot/2,0,w-c,foot,d-c,trim);
    walls(0,foot,w-2*inset,h*.65,d-2*inset,false);
    walls(0,foot+lift,w,h-foot-c,d,true);
    board(root,0,h-c/2+lift,0,w,c,d,[base,base,top,inside,base,base]);
  }else{
    walls(0,0,w,h-c,d,true);
    board(root,0,c/2,0,w-2*c,c,d-2*c,inside);

    // Hinge on the lower rear edge. Keep the tongue vertical as it clears
    // the front wall, then let it follow the lid. The ears are cut back to
    // the innermost point of that sweep and only rise after the lid clears.
    const reach=d-2.2*c, length=Math.min(17,reach*.36,h*.37);
    const angle=T.MathUtils.degToRad(115*open*(2-open));
    const lid=new T.Group(),tongue=new T.Group();
    lid.position.set(0,h-c,-d/2);lid.rotation.x=-angle;root.add(lid);
    board(lid,0,c/2,d/2,w,c,d,[base,base,top,inside,base,base]);
    tongue.position.z=reach;tongue.rotation.x=Math.min(angle,T.MathUtils.degToRad(25));
    lid.add(tongue);
    board(tongue,0,-length/2,c/2,w-3*c,length,c,base);
    const earDepth=Math.sqrt(reach*reach-length*length)-1.2*c;
    const earWidth=Math.min((w-2*c)*.38,reach*.8);
    const spread=T.MathUtils.degToRad(82*Math.max(0,open-.54)/.46);
    for(const dir of [-1,1]){
      const ear=new T.Group();root.add(ear);
      ear.position.set(dir*(w/2-c),h-1.08*c,-d/2+c);
      ear.rotation.z=-dir*spread;
      board(ear,-dir*earWidth/2,-c/2,earDepth/2,earWidth,c,earDepth,base);
    }
  }

  function roundPackage(){
    const metal=new T.MeshStandardMaterial({color:o.ink,roughness:.33,metalness:.21});
    const segments=96;
    function disk(y,outer,inner,material,down=false){
      const geo=inner?new T.RingGeometry(inner,outer,segments):new T.CircleGeometry(outer,segments);
      const m=mesh(root,geo,material,0,y,0);
      m.rotation.x=down?Math.PI/2:-Math.PI/2;
      m.scale.set(w/2,d/2,1);
    }
    function wall(low,high,r0,r1,material,printed=false){
      const g=new T.CylinderGeometry(r1,r0,high-low,segments,1,true,-Math.PI);
      if(printed){
        // Reuse the middle third of the wall for the label. A second,
        // offset cylinder would intersect the rolled rim at shallow angles.
        const uv=g.attributes.uv;
        for(let i=0;i<uv.count;i++)uv.setX(i,uv.getX(i)*3-1);
        const count=segments/3*6;
        g.clearGroups();
        g.addGroup(0,count,0);g.addGroup(count,count,1);g.addGroup(count*2,count,0);
        material=[material,art('front',Math.PI*w*r0/3,high-low)];
      }
      const m=mesh(root,g,material,0,(low+high)/2,0);
      m.scale.set(w/2,1,d/2);
    }
    if(shape==='bottle'){
      disk(0,1,0,trim,true);
      wall(0,h*.67,1,1,trim,true);
      wall(h*.67,h*.82,1,.47,trim);
      wall(h*.82,h*.87,.47,.47,trim);
      disk(h*.87,.5,.47,metal,true);
      wall(h*.87,h,.5,.5,metal);
      disk(h,.5,0,metal);
    }else{
      const foot=.026*h,rim=h*.91,lift=open*.4*h;
      const lining=base.clone();lining.side=T.BackSide;lining.color.multiplyScalar(.74);
      disk(0,1,0,metal,true);
      wall(0,foot,1,1,metal);
      disk(foot,1,0,metal);
      wall(foot,rim,.978,.978,base,true);
      wall(foot,rim,.951,.951,lining);
      disk(rim,.978,.951,metal);
      // The cap slides over the lip, leaving radial clearance even at 0%.
      const under=.89*h+lift,seam=.90*h+lift,ceiling=.985*h+lift;
      const foil=new T.MeshStandardMaterial({color:'#dfab61',metalness:.35,roughness:.36});
      disk(under,1,.987,foil,true);
      wall(under,seam,1,1,foil);
      wall(seam,h+lift,1,1,metal);
      wall(under,ceiling,.987,.987,lining);
      disk(ceiling,.987,0,metal,true);
      disk(h+lift,1,0,metal);
    }
  }

  function pouch(){
    const rows=32,g=new T.BoxGeometry(w,h,d,28,rows,2),p=g.attributes.position;
    const half=Math.min(.01,.375/h);
    for(let i=0;i<p.count;i++){
      const a=p.getX(i)*2/w,row=Math.round((.5-p.getY(i)/h)*rows);
      const t=row===1?.951+half:row===2?.951-half:1-row/rows;
      p.setY(i,(t-.5)*h);
      if(row>0&&row<rows)g.attributes.uv.setY(i,t);
      p.setZ(i,p.getZ(i)*(.11+.89*(1-Math.abs(a)**3))*(.09+.91*Math.min(1,(1-t)*3.1))*(1+.035*Math.cos(16*a))/1.035);
      p.setX(i,p.getX(i)*(1-.072*Math.sin(Math.PI*t)));
    }
    // Follow the folds with a printed seam rather than a rigid bar.
    const faces=g.groups.slice();g.clearGroups();
    for(const {start,count,materialIndex:i} of faces){
      if(i===2||i===3){g.addGroup(start,count,i);continue}
      const row=count/rows;
      g.addGroup(start,row,i);g.addGroup(start+row,row,6);g.addGroup(start+row*2,count-row*2,i);
    }
    g.computeVertexNormals();
    mesh(root,g,[base,base,base,base,art('front',w,h),art('back',w,h),trim],0,h/2,0);
  }
}
