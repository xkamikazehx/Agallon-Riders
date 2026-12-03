// Comunicación con la API del club (/api/...) y compresión de fotos.

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = 'GET', body, raw, contentType } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (raw !== undefined) {
    opts.body = raw;
    opts.headers['content-type'] = contentType;
  } else if (body !== undefined) {
    opts.body = JSON.stringify(body);
    opts.headers['content-type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch('/api' + path, opts);
  } catch {
    throw new ApiError(0, 'Sin conexión. Revisa tu cobertura e inténtalo de nuevo.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('sesion-caducada'));
    throw new ApiError(res.status, data.error || 'Ha ocurrido un error.');
  }
  return data;
}

// Reduce la foto a 1280 px como máximo y la convierte en JPEG ligero antes de subirla.
export async function compressImage(file, maxSide = 1280) {
  if (!file.type.startsWith('image/')) throw new Error('El archivo debe ser una imagen.');
  if (file.size > 25 * 1024 * 1024) throw new Error('La imagen es demasiado grande (máx. 25 MB).');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('No se pudo leer la imagen. Prueba con una foto JPG o PNG.');
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  for (const quality of [0.82, 0.7, 0.55]) {
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
    if (blob && blob.size <= 1_400_000) return blob;
  }
  throw new Error('La imagen es demasiado pesada incluso comprimida.');
}

export async function uploadImage(file, maxSide) {
  if (!file) return null;
  const blob = await compressImage(file, maxSide);
  const { url } = await api('/images', { method: 'POST', raw: blob, contentType: 'image/jpeg' });
  return url;
}
