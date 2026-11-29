export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const originalEdit = () => ({ turn: 0, ratio: '', crop: { x: 0, y: 0, w: 1, h: 1 } });
const MAX_SIDE = 4096;
const MAX_AREA = 12_000_000;
const MIN_CROP = .035;

export function boundedSize(width, height, side = MAX_SIDE, area = MAX_AREA) {
  const scale = Math.min(1, side / width, side / height, Math.sqrt(area / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function clearCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

export function encode(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Canvas encoding failed')), type, quality);
  });
}

export function decode(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image decoding failed'));
    image.src = url;
  });
}

export function editSize(photo) {
  return photo.edit.turn % 2
    ? { width: photo.height, height: photo.width }
    : { width: photo.width, height: photo.height };
}

export function pixelCrop(photo) {
  const { width, height } = editSize(photo);
  const { x, y, w, h } = photo.edit.crop;
  const left = clamp(Math.round(x * width), 0, width - 1);
  const top = clamp(Math.round(y * height), 0, height - 1);
  return {
    x: left, y: top,
    width: Math.max(1, Math.round((x + w) * width) - left),
    height: Math.max(1, Math.round((y + h) * height) - top),
  };
}

function drawRotated(ctx, image, photo) {
  const { width, height } = editSize(photo);
  ctx.translate(width / 2, height / 2);
  ctx.rotate(photo.edit.turn * Math.PI / 2);
  ctx.drawImage(image, -photo.width / 2, -photo.height / 2, photo.width, photo.height);
}

export function paintPreview(canvas, image, photo) {
  const size = editSize(photo);
  const bounded = boundedSize(size.width, size.height, 950, 900_000);
  canvas.width = bounded.width;
  canvas.height = bounded.height;
  const ctx = canvas.getContext('2d');
  ctx.scale(bounded.width / size.width, bounded.height / size.height);
  drawRotated(ctx, image, photo);
}

function paintCrop(canvas, image, photo, rect) {
  const crop = pixelCrop(photo);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.translate(rect.x, rect.y);
  ctx.scale(rect.width / crop.width, rect.height / crop.height);
  ctx.translate(-crop.x, -crop.y);
  drawRotated(ctx, image, photo);
  ctx.restore();
}

export async function photoPng(image, photo) {
  const { width, height } = pixelCrop(photo);
  const canvas = canvasOf(width, height);
  try {
    paintCrop(canvas, image, photo, { x: 0, y: 0, width, height });
    return await encode(canvas);
  } finally {
    clearCanvas(canvas);
  }
}

export async function combinedPng(photos, layout, isCurrent) {
  const sizes = photos.map(pixelCrop);
  let positions;
  let width;
  let height;
  if (layout === 'grid') {
    const columns = Math.ceil(Math.sqrt(sizes.length));
    const rows = Math.ceil(sizes.length / columns);
    const cellW = Math.max(...sizes.map(size => size.width));
    const cellH = Math.max(...sizes.map(size => size.height));
    width = columns * cellW;
    height = rows * cellH;
    positions = sizes.map((size, i) => ({
      x: (i % columns) * cellW + (cellW - size.width) / 2,
      y: Math.floor(i / columns) * cellH + (cellH - size.height) / 2,
      width: size.width, height: size.height,
    }));
  } else {
    const vertical = layout === 'vertical';
    width = vertical ? Math.max(...sizes.map(size => size.width)) : sizes.reduce((sum, size) => sum + size.width, 0);
    height = vertical ? sizes.reduce((sum, size) => sum + size.height, 0) : Math.max(...sizes.map(size => size.height));
    let offset = 0;
    positions = sizes.map(size => {
      const rect = {
        x: vertical ? (width - size.width) / 2 : offset,
        y: vertical ? offset : (height - size.height) / 2,
        width: size.width, height: size.height,
      };
      offset += vertical ? size.height : size.width;
      return rect;
    });
  }

  const bounded = boundedSize(width, height);
  const canvas = canvasOf(bounded.width, bounded.height);
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#15171a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    for (const [index, photo] of photos.entries()) {
      if (!photo.url || !isCurrent()) return null;
      const image = await decode(photo.url);
      try {
        if (!isCurrent()) return null;
        paintCrop(canvas, image, photo, positions[index]);
      } finally {
        image.removeAttribute('src');
      }
    }
    return await encode(canvas);
  } finally {
    clearCanvas(canvas);
  }
}

export function fromCenter(cx, cy, width, height) {
  return { x: clamp(cx - width / 2, 0, 1 - width), y: clamp(cy - height / 2, 0, 1 - height), w: width, h: height };
}

export function scaleCrop(crop, factor, dx = 0, dy = 0) {
  const limit = 1 / Math.max(crop.w, crop.h);
  const minimum = Math.min(limit, MIN_CROP / Math.min(crop.w, crop.h));
  const scale = clamp(factor, minimum, limit);
  return fromCenter(crop.x + crop.w / 2 + dx, crop.y + crop.h / 2 + dy, crop.w * scale, crop.h * scale);
}

export function setRatio(crop, ratio) {
  if (!ratio) return { ...crop };
  let width = Math.min(crop.w, crop.h * ratio);
  let height = width / ratio;
  const factor = Math.min(1 / Math.max(width, height), Math.max(1, MIN_CROP / Math.min(width, height)));
  width *= factor;
  height *= factor;
  return fromCenter(crop.x + crop.w / 2, crop.y + crop.h / 2, width, height);
}

export function moveCrop(crop, handle, dx, dy, ratio) {
  if (handle === 'move') {
    return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.w), y: clamp(crop.y + dy, 0, 1 - crop.h) };
  }
  const sideX = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const sideY = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const anchorX = crop.x + crop.w * (1 - sideX) / 2;
  const anchorY = crop.y + crop.h * (1 - sideY) / 2;
  const maxW = sideX > 0 ? 1 - anchorX : sideX < 0 ? anchorX : 2 * Math.min(anchorX, 1 - anchorX);
  const maxH = sideY > 0 ? 1 - anchorY : sideY < 0 ? anchorY : 2 * Math.min(anchorY, 1 - anchorY);
  let width = crop.w + dx * sideX;
  let height = crop.h + dy * sideY;
  if (ratio) {
    const target = sideX && sideY ? (width + height / ratio) / (1 + 1 / ratio ** 2) : sideX ? width : height * ratio;
    const limit = Math.min(maxW, maxH * ratio);
    width = clamp(target, Math.min(limit, MIN_CROP * Math.max(1, ratio)), limit);
    height = width / ratio;
  } else {
    width = clamp(width, Math.min(MIN_CROP, maxW), maxW);
    height = clamp(height, Math.min(MIN_CROP, maxH), maxH);
  }
  return { x: anchorX - width * (1 - sideX) / 2, y: anchorY - height * (1 - sideY) / 2, w: width, h: height };
}

export function rotatedEdit(edit) {
  const { x, y, w, h } = edit.crop;
  return {
    turn: (edit.turn + 1) % 4,
    ratio: edit.ratio === '1' ? '1' : '',
    crop: { x: Math.max(0, 1 - y - h), y: x, w: h, h: w },
  };
}
