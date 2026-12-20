import * as T from '../eagle-pose-studio/vendor/three.module.js';
// A frame with opening flaps may recreate a texture. Never export it mid-load.
const loading=new Set();
export function texture(url,done){
  let settle;
  const wait=new Promise(r=>{settle=r});loading.add(wait);
  const finish=ok=>{loading.delete(wait);settle(ok);done?.()};
  return new T.TextureLoader().load(url,()=>finish(true),undefined,()=>finish(false));
}
export async function texturesReady(){
  const results=await Promise.all([...loading]);
  if(results.includes(false))throw Error('贴图读取失败，请检查图片后重新导出。');
}
