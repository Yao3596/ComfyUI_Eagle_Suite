export const embedded=window.parent!==window&&document.documentElement.hasAttribute('data-eagle');
let port,seq=0;
const waiting=new Map();
export function connectNode(restore){
  const channel=new MessageChannel();
  port=channel.port1;
  port.onmessage=({data})=>{
    if(data?.event==='restore')return restore(data.id);
    const job=waiting.get(data?.seq);
    if(!job)return;
    clearTimeout(job.timer);waiting.delete(data.seq);
    if(data.error)job.reject(Error(data.error));else job.resolve(data.value);
  };
  parent.postMessage('eagle-pack-ready','*',[channel.port2]);
}
export function rpc(op,args={}){
  return new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=op==='settings'?null:setTimeout(()=>{waiting.delete(id);reject(Error('节点请求超时，请检查 ComfyUI 的连接。'))},120000);
    waiting.set(id,{resolve,reject,timer});
    port.postMessage({op,seq:id,...args});
  });
}
