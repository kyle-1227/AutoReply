export async function keepImages(db, files) {
  const all = [];
  for (const file of files) {
    if (!/\.(png|jpe?g)$/i.test(file.name) || !["image/jpeg", "image/png"].includes(file.type) || file.size > 10 * 1024 * 1024)
      throw Error(file.name + " 仅支持 10 MB 以内的 JPG、JPEG 或 PNG");
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) throw Error(file.name + " 无法解码");
    const { width, height } = bitmap;
    bitmap.close();
    if (Math.min(width, height) < 600) throw Error(file.name + " 宽高至少 600 像素，请按后台提示核对");
    const id = crypto.randomUUID();
    all.push({ id, name: file.name, type: file.type, size: file.size, width, height, file });
  }
  await db.run(["listing_assets"], true, tx => {
    for (const asset of all) tx.put("listing_assets", asset.id, asset);
  });
  return all.map(({ file, ...meta }) => meta);
}

export async function readImage(db, meta) {
  const asset = await db.get("listing_assets", meta.id);
  if (!asset?.file || asset.name !== meta.name || asset.size !== meta.size) throw Error(`请重新选择图片 ${meta.name}`);
  return asset.file;
}
