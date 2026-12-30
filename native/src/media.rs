use crate::*;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use rusqlite::{params, Connection};
use std::io::Cursor;
use tauri::ipc::{InvokeBody, Request, Response};

fn raw<'a>(req: &'a Request<'_>) -> Result<&'a [u8]> {
    match req.body() {
        InvokeBody::Raw(b) if !b.is_empty() && b.len() <= 64 * 1024 * 1024 => Ok(b),
        _ => Err("文件过大或无效".into()),
    }
}
#[tauri::command]
pub fn stage(req: Request<'_>, state: tauri::State<State>) -> Result<String> {
    let b = raw(&req)?;
    if b.len() > 10 * 1024 * 1024 {
        return Err("单张照片不能超过 10 MB".into());
    }
    let mut pending = state.pending.lock().unwrap();
    pending.retain(|_, (t, _)| t.elapsed().as_secs() < 180);
    if pending.len() >= 20 {
        return Err("暂存照片过多".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    pending.insert(id.clone(), (std::time::Instant::now(), b.to_vec()));
    Ok(id)
}
pub struct Files<'a> {
    app: &'a State,
    new: Vec<PathBuf>,
    old: Vec<PathBuf>,
    pub committed: bool,
}
pub fn valid(n: &str) -> bool {
    !n.is_empty()
        && !n.starts_with('.')
        && n.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
impl<'a> Files<'a> {
    pub fn new(app: &'a State) -> Self {
        Self {
            app,
            new: vec![],
            old: vec![],
            committed: false,
        }
    }
    fn write(&mut self, item: &Value) -> Result<(String, usize)> {
        let (_, b) = self
            .app
            .pending
            .lock()
            .unwrap()
            .remove(item["token"].as_str().ok_or("缺少照片")?)
            .ok_or("照片已过期，请重试")?;
        let ext = match image::guess_format(&b) {
            Ok(ImageFormat::Jpeg) => "jpg",
            Ok(ImageFormat::Png) => "png",
            Ok(ImageFormat::WebP) => "webp",
            Ok(ImageFormat::Gif) => "gif",
            _ => return Err("不支持的图片格式".into()),
        };
        let name = format!("{}.{}", uuid::Uuid::new_v4(), ext);
        let path = self.app.root.join("uploads").join(&name);
        self.new.push(path.clone());
        fs::write(path, &b)?;
        Ok((name, b.len()))
    }
    pub fn save(&mut self, c: &Connection, id: i64, v: &Value) -> Result<()> {
        let Some(photos) = v["photos"].as_array() else {
            return Ok(());
        };
        let thumbs = v["thumbs"].as_array();
        let (count, last): (usize, i64) = c.query_row(
            "SELECT count(*),coalesce(max(sort_order),-1) FROM photos WHERE footprint_id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if count + photos.len() > 10 || thumbs.is_some_and(|a| a.len() != photos.len()) {
            return Err("每条足迹最多 10 张照片，缩略图需一一对应".into());
        }
        for (i, p) in photos.iter().enumerate() {
            let (name, size) = self.write(p)?;
            let (thumb, ts) = if let Some(t) = thumbs {
                self.write(&t[i])?
            } else {
                Default::default()
            };
            c.execute("INSERT INTO photos(footprint_id,filename,thumb_filename,original_name,sort_order,size_bytes,thumb_size_bytes,created_at) VALUES(?,?,?,?,?,?,?,?)",params![id,name,thumb,p["name"].as_str().unwrap_or(""),last+1+i as i64,size,ts,now()])?;
        }
        Ok(())
    }
    pub fn retire(
        &mut self,
        c: &Connection,
        book: i64,
        fp: Option<i64>,
        pid: Option<i64>,
    ) -> Result<()> {
        let mut q=c.prepare("SELECT filename,thumb_filename FROM photos p JOIN footprints f ON f.id=p.footprint_id WHERE f.user_id=?1 AND (?2 IS NULL OR f.id=?2) AND (?3 IS NULL OR p.id=?3)")?;
        let mut rows = q.query(params![book, fp, pid])?;
        while let Some(r) = rows.next()? {
            for idx in 0..2 {
                let n: String = r.get(idx)?;
                if valid(&n) {
                    self.old.push(self.app.root.join("uploads").join(n))
                }
            }
        }
        Ok(())
    }
}
impl Drop for Files<'_> {
    fn drop(&mut self) {
        for path in if self.committed { &self.old } else { &self.new } {
            let _ = fs::remove_file(path);
        }
    }
}

fn resize(b: &[u8], thumb: bool) -> Option<Vec<u8>> {
    let mut reader = ImageReader::new(Cursor::new(b))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(256 << 20);
    reader.limits(limits);
    let mut d = reader.into_decoder().ok()?;
    let (w, h) = d.dimensions();
    if u64::from(w) * u64::from(h) > 64000000 {
        return None;
    }
    if !thumb
        && w.max(h) <= 1800
        && b.len() <= 1258291
        && matches!(
            image::guess_format(b),
            Ok(ImageFormat::Jpeg | ImageFormat::WebP)
        )
    {
        return Some(vec![]);
    }
    let o = d.orientation().ok();
    let mut img = DynamicImage::from_decoder(d).ok()?;
    if let Some(o) = o {
        img.apply_orientation(o)
    }
    let side = if thumb { 420 } else { 1800 };
    if w.max(h) > side {
        img = img.resize(side, side, image::imageops::FilterType::Lanczos3)
    }
    let rgb = if img.color().has_alpha() {
        let mut bg = image::RgbImage::new(img.width(), img.height());
        for (p, out) in img.to_rgba8().pixels().zip(bg.pixels_mut()) {
            let a = p[3] as u32;
            for k in 0..3 {
                out[k] = ((p[k] as u32 * a + 255 * (255 - a) + 127) / 255) as u8
            }
        }
        bg
    } else {
        img.into_rgb8()
    };
    let mut out = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, if thumb { 78 } else { 85 })
        .encode_image(&rgb)
        .ok()?;
    Some(out)
}
fn metadata(b: &[u8]) -> Option<Value> {
    use exif::{In, Tag, Value as Field};
    let ex = exif::Reader::new()
        .continue_on_error(true)
        .read_from_container(&mut Cursor::new(b))
        .or_else(|e| e.distill_partial_result(|_| {}))
        .ok()?;
    let field = |t| ex.get_field(t, In::PRIMARY).map(|f| &f.value);
    let ascii = |t| {
        if let Some(Field::Ascii(v)) = field(t) {
            v.first()
                .map(|bytes| String::from_utf8_lossy(bytes).trim().to_owned())
        } else {
            None
        }
    };
    let degrees = |tag, dir| -> Option<f64> {
        let Field::Rational(r) = field(tag)? else {
            return None;
        };
        let a = r.first()?.to_f64() + r.get(1)?.to_f64() / 60. + r.get(2)?.to_f64() / 3600.;
        Some(if matches!(ascii(dir)?.as_str(), "S" | "W") {
            -a
        } else {
            a
        })
    };
    let date = [Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::DateTime]
        .into_iter()
        .find_map(|t| chrono::NaiveDateTime::parse_from_str(&ascii(t)?, "%Y:%m:%d %H:%M:%S").ok());
    let mut v = json!({"DateTimeOriginal":date.map(|d|d.format("%Y-%m-%dT%H:%M:%S").to_string()),"Make":ascii(Tag::Make),"Model":ascii(Tag::Model)});
    if let (Some(x), Some(y)) = (
        degrees(Tag::GPSLongitude, Tag::GPSLongitudeRef),
        degrees(Tag::GPSLatitude, Tag::GPSLatitudeRef),
    ) {
        v["longitude"] = json!(x);
        v["latitude"] = json!(y)
    }
    Some(v)
}
fn batch(mut b: &[u8]) -> Option<Vec<u8>> {
    use rayon::prelude::*;
    let mut chunks = Vec::new();
    while !b.is_empty() {
        if chunks.len() >= 32 {
            return None;
        }
        let size = u32::from_le_bytes(b.get(..4)?.try_into().ok()?) as usize;
        b = &b[4..];
        if size > 131072 || size > b.len() {
            return None;
        }
        let (chunk, rest) = b.split_at(size);
        chunks.push(chunk);
        b = rest;
    }
    let results: Vec<_> = chunks.par_iter().map(|chunk| metadata(chunk)).collect();
    serde_json::to_vec(&results).ok()
}
#[tauri::command]
pub async fn photo(req: Request<'_>, state: tauri::State<'_, State>) -> Result<Response> {
    let b = raw(&req)?.to_owned();
    let kind = req
        .headers()
        .get("x-task")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let (send, recv) = tokio::sync::oneshot::channel();
    state.pool.spawn(move || {
        let out = match kind.as_str() {
            "batch" => batch(&b),
            "exif" => metadata(&b).and_then(|v| serde_json::to_vec(&v).ok()),
            "thumb" | "image" => resize(&b, kind == "thumb"),
            _ => None,
        };
        let _ = send.send(out);
    });
    Ok(Response::new(
        recv.await.ok().flatten().ok_or("无法读取照片")?,
    ))
}

#[test]
fn sample_gps() {
    let b = include_bytes!("../../client/public/album-samples/sh-01-bund.jpg");
    let m = metadata(b).unwrap();
    assert_eq!(metadata(&b[..538]).unwrap(), m);
    assert!(batch(&[255, 255, 255, 255]).is_none());
    assert!(m["latitude"].as_f64().unwrap() > 30.);
    assert!(m["DateTimeOriginal"].is_string());
    assert_eq!(resize(b, false).unwrap().len(), 0);
    assert!(resize(b, true).unwrap().len() > 1000);
}
#[test]
fn thumbnail_honors_exif_rotation() {
    let mut b = include_bytes!("../../client/public/album-samples/sh-01-bund.jpg").to_vec();
    let (w, h) = ImageReader::new(Cursor::new(&b))
        .with_guessed_format()
        .unwrap()
        .into_dimensions()
        .unwrap();
    // 将测试副本的 EXIF Orientation 改成顺时针 90 度。
    let tag = [1, 18, 0, 3, 0, 0, 0, 1, 0, 1, 0, 0];
    let at = b.windows(tag.len()).position(|s| s == tag).unwrap();
    b[at + 9] = 6;
    let jpeg = resize(&b, true).unwrap();
    let thumb = ImageReader::new(Cursor::new(&jpeg))
        .with_guessed_format()
        .unwrap()
        .into_dimensions()
        .unwrap();
    assert_eq!(thumb.0.max(thumb.1), 420);
    assert!((thumb.0 as f64 / thumb.1 as f64 - h as f64 / w as f64).abs() < 0.01);
}
