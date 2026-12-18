// Descriptor-only state shared by the embedded editor and native dialog.
const DEFAULT_SETTINGS = { mode:'h', size:1024, rows:2, cols:2, cell_width:512, cell_height:512,
  gap:0, padding:0, background:'#ffffff', transparent:false, format:'png', quality:92, vertices:[] };
const clamp = (n, lo, hi, fallback=lo) => Math.min(hi, Math.max(lo, Number.isFinite(Number(n)) ? Number(n) : fallback));
const text = (s, fallback='') => typeof s === 'string' ? s : fallback;
export const SPACING_LIMITS = {gap:160,padding:256};
function descriptor(raw) {
  if (!raw || typeof raw !== 'object' || !raw.filename) return undefined;
  return {filename:text(raw.filename),subfolder:text(raw.subfolder,'eagle_collage'),type:raw.type === 'temp' ? 'temp' : 'input'};
}
export function createManifest(raw) {
  if (typeof raw === 'string') { try { raw=JSON.parse(raw); } catch { raw={}; } }
  raw=raw && typeof raw==='object' ? raw : {};
  const s=raw.settings || {}, settings={...DEFAULT_SETTINGS};
  settings.mode=['h','v','grid','comic'].includes(s.mode)?s.mode:'h';
  for(const key of ['size','cell_width','cell_height']) settings[key]=Math.round(clamp(s[key],1,16384,DEFAULT_SETTINGS[key]));
  for(const key of ['rows','cols']) settings[key]=Math.round(clamp(s[key],1,8,2));
  for(const [key,max] of Object.entries(SPACING_LIMITS)) {
    const value=s[key]??0,number=Number(value),label=key==='gap'?'间距':'外边距';
    if(typeof value==='boolean'||!Number.isFinite(number)||!Number.isInteger(number)||number<0||number>max)
      throw new RangeError(`${label} ${String(value)} 超出允许范围 0–${max}，需要整数`);
    settings[key]=number;
  }
  settings.background=/^#[\da-f]{6}$/i.test(s.background)?s.background:'#ffffff';
  settings.transparent=!!s.transparent;
  settings.format=['jpeg','jpg'].includes(s.format)?'jpeg':'png'; settings.quality=Math.round(clamp(s.quality,1,100,92));
  if (Array.isArray(s.vertices) && s.vertices.length===(settings.rows+1)*(settings.cols+1)) {
    const vertices=s.vertices.map(p=>[clamp(p?.[0],0,1),clamp(p?.[1],0,1)]);
    if (validVertices(vertices,settings.rows,settings.cols)) settings.vertices=vertices;
  }
  const ids=new Set();
  const items=(Array.isArray(raw.items)?raw.items:[]).slice(0,64).map((item,i)=>{
    let id=text(item?.id,`image-${i}`); if(ids.has(id))id=`${id}-${i}`;ids.add(id);
    const d=descriptor(item)||{filename:'',subfolder:'eagle_collage',type:'input'};
    const value={id,source:item?.source==='linked'?'linked':'file',...d,index:Math.round(clamp(item?.index,0,100000,0)),
      name:text(item?.name,d.filename||`图像 ${i+1}`),fit:['contain','cover'].includes(item?.fit)?item.fit:(settings.mode==='comic'?'cover':'contain'),
      zoom:clamp(item?.zoom,1,4,1),pan_x:clamp(item?.pan_x,-1,1,0),pan_y:clamp(item?.pan_y,-1,1,0),
      rotate:((Math.round(Number(item?.rotate||0)/90)*90)%360+360)%360,flip_x:!!item?.flip_x,flip_y:!!item?.flip_y};
    const preview=descriptor(item?.preview);if(preview)value.preview=preview;
    return value;
  });
  return {version:1,revision:Math.round(clamp(raw.revision,0,Number.MAX_SAFE_INTEGER,0)),input_signature:text(raw.input_signature),
    linked_initialized:!!raw.linked_initialized,settings,items};
}
export function editManifest(raw,change) {
  const next=createManifest(raw);change(next);next.revision++;
  return createManifest(next);
}
export function naturalSortItems(items) {
  return items.slice().sort((a,b)=>(a.name||a.filename).localeCompare(b.name||b.filename,undefined,{numeric:true,sensitivity:'base'}));
}
export function moveItem(items,from,to) {
  const result=items.slice();
  if(from<0||to<0||from>=items.length||to>=items.length)return result;
  result.splice(to,0,result.splice(from,1)[0]);return result;
}
export function gridVertices(rows,cols) {
  return Array.from({length:(rows+1)*(cols+1)},(_,i)=>[i%(cols+1)/cols,Math.floor(i/(cols+1))/rows]);
}
function validVertices(points,rows,cols) {
  const regular=gridVertices(rows,cols);
  for(let i=0;i<points.length;i++) {
    const r=Math.floor(i/(cols+1)),c=i%(cols+1);
    if((r===0||r===rows)&&Math.abs(points[i][1]-regular[i][1])>1e-8)return false;
    if((c===0||c===cols)&&Math.abs(points[i][0]-regular[i][0])>1e-8)return false;
  }
  for(let r=0;r<rows;r++)for(let c=0;c<cols;c++) {
    const i=r*(cols+1)+c,p=[points[i],points[i+1],points[i+cols+2],points[i+cols+1]];
    for(let j=0;j<4;j++) {
      const a=p[j],b=p[(j+1)%4],d=p[(j+2)%4];
      if((b[0]-a[0])*(d[1]-b[1])-(b[1]-a[1])*(d[0]-b[0])<.0001)return false;
    }
  }
  return true;
}
export function moveVertex(raw,index,x,y) {
  const next=createManifest(raw),s=next.settings;
  const r=Math.floor(index/(s.cols+1)),c=index%(s.cols+1);
  if(index<0||index>=(s.rows+1)*(s.cols+1)||((r===0||r===s.rows)&&(c===0||c===s.cols)))return null;
  const p=(s.vertices.length?s.vertices:gridVertices(s.rows,s.cols)).map(p=>p.slice());
  p[index]=[c===0?0:c===s.cols?1:clamp(x,0,1),r===0?0:r===s.rows?1:clamp(y,0,1)];
  if(!validVertices(p,s.rows,s.cols))return null;
  s.vertices=p;next.revision++;return next;
}
export function acceptExecution(current,incoming) {
  return !!incoming && Number(incoming.revision)===current.revision && incoming.input_signature===current.input_signature;
}
export function createPreviewQueue({current,fetchPreview,accept,fail,delay=180}) {
  let timer=null,controller=null,sequence=0,disposed=false;
  function invalidate(){clearTimeout(timer);timer=null;controller?.abort();controller=null;sequence++;}
  async function run() {
    if(disposed)return;
    const serial=sequence,snapshot=createManifest(current());
    const active=controller=new AbortController();
    try {
      const result=await fetchPreview(snapshot,active.signal);
      if(!disposed && serial===sequence && acceptExecution(current(),snapshot))accept(result,snapshot);
    } catch(error) {
      if(!disposed && serial===sequence && !active.signal.aborted)fail(error);
    } finally {if(controller===active)controller=null;}
  }
  return {schedule(){if(disposed)return;invalidate();timer=setTimeout(run,delay);},
    invalidate,dispose(){disposed=true;invalidate();}};
}
