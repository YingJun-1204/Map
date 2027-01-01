use crate::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::sync::atomic::Ordering;
const LIMIT: i64 = 256 << 20;
pub fn open(path: &Path) -> Result<Connection> {
    let c = Connection::open(path)?;
    c.execute_batch("PRAGMA auto_vacuum=FULL;PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;
 CREATE TABLE IF NOT EXISTS tiles(id TEXT PRIMARY KEY,type TEXT NOT NULL,data BLOB NOT NULL,expires INTEGER NOT NULL,staleUntil INTEGER NOT NULL,used INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS tile_lru ON tiles(used);
 CREATE TABLE IF NOT EXISTS tile_usage(id INTEGER PRIMARY KEY CHECK(id=1),bytes INTEGER NOT NULL);
 INSERT OR REPLACE INTO tile_usage SELECT 1,COALESCE(SUM(length(data)),0) FROM tiles;
 CREATE TRIGGER IF NOT EXISTS tile_add AFTER INSERT ON tiles BEGIN UPDATE tile_usage SET bytes=bytes+length(new.data); END;
 CREATE TRIGGER IF NOT EXISTS tile_del AFTER DELETE ON tiles BEGIN UPDATE tile_usage SET bytes=bytes-length(old.data); END;
 CREATE TRIGGER IF NOT EXISTS tile_change AFTER UPDATE OF data ON tiles BEGIN UPDATE tile_usage SET bytes=bytes+length(new.data)-length(old.data); END;")?;
    Ok(c)
}
pub fn cache(app: &State, clear: bool) -> Result<Value> {
    let c = app.tiles.lock().unwrap();
    if clear {
        app.epoch.fetch_add(1, Ordering::SeqCst);
        c.execute("DELETE FROM tiles", [])?;
    }
    Ok(c.query_row(
        "SELECT (SELECT count(*) FROM tiles),bytes FROM tile_usage WHERE id=1",
        [],
        |r| Ok(json!({"count":r.get::<_,i64>(0)?,"bytes":r.get::<_,i64>(1)?,"limit":LIMIT})),
    )?)
}
pub type Image = (String, Vec<u8>);
fn millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn address(path: &str, retry: u32) -> Option<String> {
    let parts = path.split('/').collect::<Vec<_>>();
    let [style, z, x, y] = parts.as_slice() else {
        return None;
    };
    let (x, y, z) = (
        x.parse::<u32>().ok()?,
        y.parse::<u32>().ok()?,
        z.parse::<u32>().ok()?,
    );
    if !(3..=18).contains(&z)
        || x >= 1 << z
        || y >= 1 << z
        || retry > 2
        || path != format!("{style}/{z}/{x}/{y}")
    {
        return None;
    }
    let (host, query) = match *style {
        "vector" => ("webrd", "lang=zh_cn&size=1&scale=1&style=7"),
        "satellite" => ("webst", "style=6"),
        _ => return None,
    };
    Some(format!(
        "https://{host}0{}.is.autonavi.com/appmaptile?{query}&x={x}&y={y}&z={z}",
        (x + y + retry) % 4 + 1
    ))
}
fn cached(app: &State, key: &str) -> Option<(Image, bool)> {
    let now = millis();
    let db = app.tiles.lock().ok()?;
    let hit = db
        .query_row(
            "SELECT type,data,expires FROM tiles WHERE id=? AND staleUntil>?",
            params![key, now],
            |r| Ok(((r.get(0)?, r.get(1)?), r.get::<_, i64>(2)? <= now)),
        )
        .optional()
        .ok()??;
    let _ = db.execute(
        "UPDATE tiles SET used=? WHERE id=? AND used<?",
        params![now, key, now - 60000],
    );
    Some(hit)
}
async fn download(app: &State, key: &str, url: String, epoch: u64) -> Option<Image> {
    let mut res = app.http.get(url).send().await.ok()?;
    if res.status() != 200 || res.content_length().unwrap_or(0) > 1048576 {
        return None;
    }
    let headers = res.headers();
    let kind = headers
        .get("content-type")?
        .to_str()
        .ok()?
        .split(';')
        .next()?
        .to_owned();
    let policy = headers
        .get("cache-control")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let age = headers
        .get("age")
        .and_then(|v| v.to_str().ok()?.parse::<u32>().ok())
        .unwrap_or(0);
    let max = policy
        .split(',')
        .find_map(|v| v.trim().strip_prefix("max-age=")?.parse::<u32>().ok())
        .unwrap_or(3600)
        .min(86400);
    let strict = policy.contains("must-revalidate");
    let ttl = i64::from(max.saturating_sub(age)) * 1000;
    let mut data = vec![];
    while let Some(chunk) = res.chunk().await.ok()? {
        if data.len() + chunk.len() > 1048576 {
            return None;
        }
        data.extend_from_slice(&chunk)
    }
    if !match kind.as_str() {
        "image/jpeg" => data.starts_with(&[255, 216, 255]),
        "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        _ => false,
    } {
        return None;
    }
    let now = millis();
    let expires = now + ttl;
    let stale = expires + if strict { 0 } else { 30 * 86400000 };
    let db = app.tiles.lock().unwrap();
    if epoch == app.epoch.load(Ordering::SeqCst) {
        if max==0||policy.contains("no-store")||policy.contains("no-cache")||strict&&ttl==0{let _=db.execute("DELETE FROM tiles WHERE id=?",[key]);}
 else if db.execute("INSERT INTO tiles(id,type,data,expires,staleUntil,used) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET type=excluded.type,data=excluded.data,expires=excluded.expires,staleUntil=excluded.staleUntil,used=excluded.used",params![key,kind,data,expires,stale,now]).is_ok(){
 while db.query_row("SELECT bytes FROM tile_usage WHERE id=1",[],|r|r.get::<_,i64>(0)).unwrap_or(0)>LIMIT{
 if db.execute("DELETE FROM tiles WHERE id IN (SELECT id FROM tiles ORDER BY used LIMIT 32)",[]).unwrap_or(0)==0{break}
 }
 }
    }
    Some((kind, data))
}
pub async fn media(handle: tauri::AppHandle, path: String, retry: u32) -> Option<Image> {
    let app = handle.state::<State>();
    if let Some(p) = path.strip_prefix("/api/photos/") {
        let (book, name) = p.split_once('/')?;
        if !media::valid(name) {
            return None;
        }
        {
            let c = app.db.lock().ok()?;
            let id = db::current(&c).ok()?;
            if book!=id.to_string()||!c.prepare("SELECT 1 FROM photos p JOIN footprints f ON f.id=p.footprint_id WHERE f.user_id=? AND (filename=?2 OR thumb_filename=?2)").ok()?.exists(params![id,name]).ok()?{return None}
        }
        let b = fs::read(app.root.join("uploads").join(name)).ok()?;
        return Some((image::guess_format(&b).ok()?.to_mime_type().to_owned(), b));
    }
    let key = path.strip_prefix("/api/local/tiles/")?.to_string();
    let url = address(&key, retry)?;
    let epoch = app.epoch.load(Ordering::SeqCst);
    if let Some((hit, stale)) = cached(&app, &key) {
        if stale {
            let h = handle.clone();
            tauri::async_runtime::spawn(async move {
                let _ = download(&h.state::<State>(), &key, url, epoch).await;
            });
        }
        return Some(hit);
    }
    download(&app, &key, url, epoch).await
}
fn key(app: &State) -> String {
    let custom = app.key.lock().unwrap().clone();
    if custom.is_empty() {
        std::env::var("AMAP_KEY")
            .or_else(|_| std::env::var("DEFAULT_AMAP_KEY"))
            .unwrap_or_default()
    } else {
        custom
    }
}
pub fn info(app: &State) -> Value {
    let key = key(app);
    let custom = !app.key.lock().unwrap().is_empty();
    let mask = if custom && key.len() >= 12 && key.is_ascii() {
        format!("{}****{}", &key[..4], &key[key.len() - 4..])
    } else {
        String::new()
    };
    json!({"appName":"漫迹","hasAmap":!key.is_empty(),"keySettingsEnabled":true,"hasCustomKey":custom,"maskedKey":mask,"usingDefaultKey":!custom&&!key.is_empty(),"emailEnabled":false,"demoEnabled":false,"searchProvider":if key.is_empty(){"photon"}else{"amap"}})
}
async fn fetch(app: &State, url: &str, args: &[(&str, &str)]) -> Result<Value> {
    app.http
        .get(url)
        .query(args)
        .send()
        .await
        .map_err(|_| "地点服务连接失败，请检查网络")?
        .error_for_status()
        .map_err(|_| "地点服务暂不可用")?
        .json()
        .await
        .map_err(|_| "地址解析失败".into())
}
const AMAP: &str = "https://restapi.amap.com/v3/place/text";
pub async fn places(app: &State, path: &str, method: &str, v: &Value) -> Result<Value> {
    if path == "/api/settings/amap" {
        if method == "POST" {
            let k = v["key"].as_str().ok_or("Key 无效")?.trim();
            if !k.is_empty() {
                if !(16..=64).contains(&k.len()) || !k.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return Err("Key 格式无效".into());
                }
                if fetch(
                    app,
                    AMAP,
                    &[("key", k), ("keywords", "北京"), ("offset", "1")],
                )
                .await?["status"]
                    != "1"
                {
                    return Err("高德 Key 验证未通过".into());
                }
            }
            let mut current = app.key.lock().unwrap();
            write(&app.root.join("data/settings.json"), &json!({"amapKey":k}))?;
            *current = k.to_owned();
        }
        return Ok(info(app));
    }
    let u = reqwest::Url::parse(&format!("http://localhost{path}")).map_err(|_| "地址无效")?;
    let param = |name: &str| {
        u.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default()
    };
    let k = key(app);
    if u.path() == "/api/reverse" {
        if k.is_empty() {
            return Ok(json!({"result":null}));
        }
        let pos = format!("{},{}", param("lng"), param("lat"));
        let data = fetch(
            app,
            "https://restapi.amap.com/v3/geocode/regeo",
            &[
                ("key", &k),
                ("location", &pos),
                ("extensions", "all"),
                ("radius", "300"),
            ],
        )
        .await
        .unwrap_or_default();
        return Ok(json!({"reverseData":data}));
    }
    let q = param("q");
    if k.is_empty() {
        Ok(
            json!({"provider":"photon","raw":fetch(app,"https://photon.komoot.io/api/",&[("q",&q),("limit","10")]).await?}),
        )
    } else {
        let data = fetch(
            app,
            AMAP,
            &[
                ("key", &k),
                ("keywords", &q),
                ("offset", "8"),
                ("extensions", "base"),
            ],
        )
        .await?;
        if data["status"] != "1" {
            return Err("高德搜索失败，请检查 Key 或配额".into());
        }
        Ok(json!({"provider":"amap","raw":data}))
    }
}

#[test]
fn tile_usage_tracks_replace_and_clear() -> Result<()> {
    let c = open(Path::new(":memory:"))?;
    let usage = || {
        c.query_row("SELECT bytes FROM tile_usage WHERE id=1", [], |r| {
            r.get::<_, i64>(0)
        })
    };
    c.execute("INSERT INTO tiles VALUES('a','png',zeroblob(9),0,0,0)", [])?;
    assert_eq!(usage()?, 9);
    c.execute("INSERT INTO tiles VALUES('a','png',zeroblob(3),0,0,0) ON CONFLICT(id) DO UPDATE SET data=excluded.data",[])?;
    assert_eq!(usage()?, 3);
    c.execute("DELETE FROM tiles", [])?;
    assert_eq!(usage()?, 0);
    Ok(())
}
