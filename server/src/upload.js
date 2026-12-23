import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { config } from './config.js';

// 只接受常见位图格式；SVG 可能携带脚本，不允许用户上传
export const ALLOWED_IMAGE_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/avif', '.avif'],
]);

export const MAX_PHOTO_SIZE = 10 * 1024 * 1024; // 10MB / 张
export const MAX_PHOTOS_PER_REQUEST = 10;

/** 表单字段：photos 原图（≤10 张）+ thumbs 缩略图（≤10 张，与 photos 按下标一一对应） */
export const UPLOAD_FIELDS = [
  { name: 'photos', maxCount: MAX_PHOTOS_PER_REQUEST },
  { name: 'thumbs', maxCount: MAX_PHOTOS_PER_REQUEST },
];

const storage = multer.diskStorage({
  destination(req, file, cb) {
    cb(null, config.uploadsDir);
  },
  filename(req, file, cb) {
    const fromMime = ALLOWED_IMAGE_TYPES.get(file.mimetype);
    const fromName = path.extname(file.originalname || '').toLowerCase();
    const ext = fromMime || (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'].includes(fromName) ? fromName : '.jpg');
    cb(null, `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}${ext}`);
  },
});

export const uploadPhotos = multer({
  storage,
  limits: { fileSize: MAX_PHOTO_SIZE, files: MAX_PHOTOS_PER_REQUEST * 2, fields: 30, fieldSize: 64 * 1024 },
  fileFilter(req, file, cb) {
    if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
      return cb(Object.assign(new Error('仅支持 JPG / PNG / WebP / GIF / AVIF 格式的图片'), { status: 400 }));
    }
    cb(null, true);
  },
});