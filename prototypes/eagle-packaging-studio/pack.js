// P9 accepts a flat, comment-free ZIP with five or six stored files.
const MiB = 1024 * 1024;
const required = ["product", "mask", "depth", "clay"];
const encoder = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

async function crc32(blob) {
  let crc = 0xffffffff;
  // Reuse the original PNG Blobs in the ZIP and avoid loading all passes at once.
  const chunk = 4 * MiB;
  for (let offset = 0; offset < blob.size; offset += chunk) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + chunk).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function validatePNG(role, blob, scene) {
  if (!(blob instanceof Blob) || blob.size < 45 || blob.size > 80 * MiB) {
    throw Error(role + ".png 缺失、过小或超过 80 MiB。");
  }
  const png = new DataView(await blob.slice(0, 29).arrayBuffer());
  if (png.getUint32(0) !== 0x89504e47 || png.getUint32(4) !== 0x0d0a1a0a ||
      png.getUint32(12) !== 0x49484452 || png.getUint32(16) !== scene.width ||
      png.getUint32(20) !== scene.height || png.getUint8(24) !== 8 ||
      ![0, 2, 4, 6].includes(png.getUint8(25)) || png.getUint8(28) !== 0 ||
      (role === "product" && png.getUint8(25) !== 6)) {
    throw Error(role + ".png 格式或分辨率不符合机位要求，产品图需要 RGBA。");
  }
}

export async function makeZip(scene, passes) {
  if (scene?.schema !== "yqc.scene.v1" || scene.units !== "mm" ||
      !scene.camera || typeof scene.camera !== "object" || Array.isArray(scene.camera) ||
      !Object.keys(scene.camera).length ||
      ![scene.width, scene.height].every(n => Number.isInteger(n) && n > 0 && n <= 8192)) {
    throw Error("机位需要毫米制场景、相机和有效的输出尺寸。");
  }
  const metadata = new Blob([JSON.stringify(scene)], { type: "application/json" });
  if (metadata.size > MiB) throw Error("场景数据超过 1 MiB。");
  const entries = required.map(role => [role, passes?.[role]]);
  if (passes?.stage != null) entries.push(["stage", passes.stage]);
  for (const [role, blob] of entries) await validatePNG(role, blob, scene);
  if (entries.slice(0, 4).reduce((total, [, blob]) => total + blob.size, 0) > 240 * MiB) {
    throw Error("四张产品素材合计超过 240 MiB。");
  }
  entries.push(["scene", metadata]);
  const zip = await zipFiles(entries.map(([role,blob])=>[role+(role==="scene"?".json":".png"),blob]));
  if (zip.size > 322 * MiB) throw Error("机位 ZIP 超过 322 MiB。");
  return zip;
}
export async function zipFiles(entries) {
  const parts = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [role, blob] of entries) {
    const name = encoder.encode(role);
    if (name.length>65535 || offset+blob.size+name.length+30>=2**32) throw Error('请拆分序列，当前文件超过 ZIP 容量。');
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);          // ZIP 2.0, method 0 (stored)
    local.setUint16(12, 0x21, true);       // 1980-01-01, deterministic DOS timestamp
    local.setUint32(14, await crc32(blob), true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
    central.setUint32(42, offset, true);
    parts.push(local, name, blob);
    directory.push(central, name);
    offset += local.byteLength + name.length + blob.size;
    directorySize += central.byteLength + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  const zip = new Blob([...parts, ...directory, end], { type: "application/zip" });
  return zip;
}
