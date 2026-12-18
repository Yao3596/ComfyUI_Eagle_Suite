/** Small, renderer-independent helpers for the Danbooru workspace. */
export function createLatestRequest() {
  let version=0, controller=null;
  return {
    begin() {
      controller?.abort();
      const ownController=controller=new AbortController();
      const ownVersion=++version;
      return {signal:ownController.signal,isCurrent:()=>version===ownVersion&&!ownController.signal.aborted};
    },
    cancel() { ++version; controller?.abort(); controller=null; },
  };
}

export function createSharedJsonReader(fetcher=async url=>(await fetch(url)).json()) {
  const cache=new Map();
  const clone=value=>typeof structuredClone==='function'?structuredClone(value):JSON.parse(JSON.stringify(value));
  const read=(url,{fresh=false,maxAge=5000}={})=>{
    let entry=cache.get(url);
    if(fresh||!entry||(entry.done&&Date.now()-entry.at>=maxAge)) {
      entry={done:false,at:0,promise:null};
      const current=entry;
      entry.promise=Promise.resolve().then(()=>fetcher(url)).then(value=>{
        if(cache.get(url)===current){current.done=true;current.at=Date.now();}
        return value;
      }).catch(error=>{if(cache.get(url)===current)cache.delete(url);throw error;});
      cache.set(url,entry);
    }
    return entry.promise.then(clone);
  };
  read.invalidate=url=>url?cache.delete(url):cache.clear();
  return read;
}

export function uniqueGalleryPosts(posts, seen) {
  return posts.filter(post => {
    if (!post || typeof post !== "object") return false;
    const keys = [];
    if (post.id != null && post.id !== "") keys.push("post:" + post.id);
    if (post.media_asset_id) keys.push("asset:" + post.media_asset_id);
    for (const field of ["md5", "pixel_hash"]) {
      if (/^[0-9a-f]{32}$/i.test(post[field] || "")) keys.push(field + ":" + post[field].toLowerCase());
    }
    if (typeof post.file_url === "string" && post.file_url) keys.push("file:" + post.file_url.split("#", 1)[0]);
    const duplicate = keys.some(key => seen.has(key));
    for (const key of keys) seen.add(key);
    return !duplicate;
  });
}

export function galleryImageSources(post) {
  return [...new Set([
    post.gallery_preview_url, post.large_file_url, post.file_url, post.preview_file_url,
  ].filter(Boolean))];
}

export function layoutGalleryPosts(posts, width, minWidth = 160, gap = 12) {
  const available = Math.max(1, width || minWidth);
  const count = Math.max(1, Math.floor((available + gap) / (minWidth + gap)));
  const cardWidth = (available - gap * (count - 1)) / count;
  const columns = Array.from({ length: count }, () => []);
  const bottoms = Array(count).fill(0);

  posts.forEach((post, index) => {
    const column = bottoms.indexOf(Math.min(...bottoms));
    const ratio = Number(post.image_height) / Number(post.image_width);
    const heightRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
    // Keep very long comics browsable. The image still fits entirely inside the card.
    const height = Math.round(cardWidth * Math.max(0.45, Math.min(heightRatio, 3)));
    const top = bottoms[column];
    columns[column].push({ post, index, top, height, left: column * (cardWidth + gap) });
    bottoms[column] += height + gap;
  });
  return { columns, cardWidth, height: Math.max(0, Math.max(...bottoms) - gap) };
}

export function visibleGalleryPosts(layout, scrollTop, viewportHeight, overscan = 360) {
  const from = Math.max(0, scrollTop - overscan);
  const to = scrollTop + viewportHeight + overscan;
  const visible = [];
  for (const column of layout.columns) {
    let start = 0;
    let end = column.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      const card = column[middle];
      if (card.top + card.height <= from) start = middle + 1;
      else end = middle;
    }
    for (let index = start; index < column.length && column[index].top < to; index++) {
      visible.push(column[index]);
    }
  }
  return visible.sort((a, b) => a.index - b.index);
}
