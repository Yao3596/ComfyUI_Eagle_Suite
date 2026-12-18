import assert from 'node:assert/strict';
import {
  createLatestRequest, createSharedJsonReader, galleryImageSources, layoutGalleryPosts,
  uniqueGalleryPosts, visibleGalleryPosts,
} from '../web/js/danbooru_runtime.js';

const requests=createLatestRequest();
const first=requests.begin();
const second=requests.begin();
assert.equal(first.signal.aborted,true);
assert.equal(first.isCurrent(),false,'an older response must not replace a newer search');
assert.equal(second.isCurrent(),true);
requests.cancel();
assert.equal(second.isCurrent(),false);
assert.equal(second.signal.aborted,true);

let calls=0,resolveRead;
const read=createSharedJsonReader(()=>{calls++;return new Promise(resolve=>{resolveRead=resolve;});});
const one=read('/settings');const two=read('/settings');
await Promise.resolve();
assert.equal(calls,1,'identical node reads must share the in-flight request');
resolveRead({success:true,settings:{nested:{value:1}}});
const [a,b]=await Promise.all([one,two]);
a.settings.nested.value=2;
assert.equal(b.settings.nested.value,1,'Vue state must not be shared between nodes');
assert.equal((await read('/settings')).settings.nested.value,1);
assert.equal(calls,1);
read.invalidate('/settings');
const fresh=read('/settings');await Promise.resolve();
assert.equal(calls,2);resolveRead({success:true,settings:{}});await fresh;

const results = [
  { id: 1, image_width: 160, image_height: 320, md5: "a".repeat(32) },
  { id: 2, image_width: 320, image_height: 160, pixel_hash: "b".repeat(32) },
  { id: 3, image_width: 160, image_height: 160, file_url: "https://cdn.invalid/3.jpg" },
];
const seen = new Set();
assert.deepEqual(uniqueGalleryPosts([...results, { ...results[0] }], seen), results);
assert.deepEqual(uniqueGalleryPosts([
  { id: 4, md5: "A".repeat(32) },
  { id: 5, pixel_hash: "b".repeat(32), media_asset_id: 9 },
  { id: 6, media_asset_id: 9 },
  { id: 7, file_url: "https://cdn.invalid/3.jpg#anchor" },
  { id: 8, image_width: 160, image_height: 320 },
], seen).map(post => post.id), [8], "same image identities are suppressed across pages, while equal dimensions are retained");
assert.deepEqual(galleryImageSources({
  gallery_preview_url: "/360x360/image.jpg", large_file_url: "/sample/image.jpg",
  file_url: "/sample/image.jpg", preview_file_url: "/small.jpg",
}), ["/360x360/image.jpg", "/sample/image.jpg", "/small.jpg"]);

const layout = layoutGalleryPosts(results, 332);
assert.equal(layout.cardWidth, 160);
assert.equal(layout.height, 320);
assert.deepEqual(layout.columns.map(column => column.map(card => [card.post.id, card.top, card.height])), [
  [[1, 0, 320]],
  [[2, 0, 80], [3, 92, 160]],
]);
assert.deepEqual(visibleGalleryPosts(layout, 100, 30, 0).map(card => card.post.id), [1, 3]);
assert.equal(layoutGalleryPosts(results, 180).columns.length, 1);
assert.equal(layoutGalleryPosts([], 500).height, 0);
const longLayout = layoutGalleryPosts(Array.from({ length: 1000 }, (_, index) => ({
  id: index, image_width: index % 2 ? 320 : 160, image_height: 240,
})), 700);
const window = visibleGalleryPosts(longLayout, 6400, 400);
assert.ok(window.length > 0 && window.length < 50, "loaded pages must not create unbounded card DOM");
assert.ok(window.every(card => card.top < 7160 && card.top + card.height > 6040));
assert.equal(window.some(card => card.post.id === 0), false);
console.log('Danbooru request ownership, shared reads, image deduplication and windowed masonry: PASS');
