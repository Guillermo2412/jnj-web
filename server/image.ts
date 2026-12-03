import sharp from 'sharp';
import { BadRequestException } from '@nestjs/common';
import { limits } from './config';

export async function processImage(bytes: Buffer) {
  try {
    const signature = bytes.subarray(0, 12);
    const apparent = signature.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? 'jpeg' :
      signature.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'png' :
      signature.toString('ascii', 0, 4) === 'RIFF' && signature.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : '';
    if (!limits.formats.includes(apparent)) throw new Error();
    const image = sharp(bytes, { limitInputPixels: limits.pixels, failOn: 'warning' });
    const meta = await image.metadata();
    if (meta.format !== apparent || !meta.width || !meta.height ||
        meta.width > limits.edge || meta.height > limits.edge || (meta.pages || 1) !== 1) throw new Error();
    const full = await image.autoOrient().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    const thumb = await sharp(full).resize(360, 360, { fit: 'cover', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
    return { full, thumb };
  } catch {
    throw new BadRequestException('La imagen no se pudo procesar. Usa una foto JPEG, PNG o WebP dentro de los límites.');
  }
}
