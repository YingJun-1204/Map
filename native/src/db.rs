use crate::{media::Files, *};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;

pub fn open(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; BEGIN IMMEDIATE;")?;
    db.execute_batch(include_str!("schema.sql"))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS local_book(slot INTEGER PRIMARY KEY CHECK(slot=1),book_id INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS book_atlases(book_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,marks TEXT NOT NULL,revision INTEGER NOT NULL);
 INSERT INTO users(username,password_hash,created_at) SELECT '我的足迹','',strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE NOT EXISTS(SELECT 1 FROM users);
 INSERT OR REPLACE INTO local_book SELECT 1,COALESCE((SELECT user_id FROM footprints ORDER BY updated_at DESC,id DESC LIMIT 1),min(id)) FROM users
 HAVING NOT EXISTS(SELECT 1 FROM local_book l JOIN users u ON u.id=l.book_id WHERE slot=1);
 COMMIT;")?;
    // 旧版示例库和早期导入照片可能尚未回填文件大小。
    if let Some(root) = path.parent().and_then(Path::parent) {
        let uploads = root.join("uploads");
        let size = |name: &str| {
            if media::valid(name) {
                fs::metadata(uploads.join(name)).map_or(0, |m| m.len())
            } else {
                0
            }
        };
        let mut q=db.prepare("SELECT id,filename,thumb_filename FROM photos WHERE size_bytes=0 OR (thumb_filename<>'' AND thumb_size_bytes=0)")?;
        let rows = q
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if !rows.is_empty() {
            let tx = db.unchecked_transaction()?;
            for (id, name, thumb) in rows {
                tx.execute(
                    "UPDATE photos SET size_bytes=?,thumb_size_bytes=? WHERE id=?",
                    params![size(&name), size(&thumb), id],
                )?;
            }
            tx.commit()?;
        }
    }
    Ok(db)
}
pub fn current(c: &Connection) -> Result<i64> {
    Ok(
        c.query_row("SELECT book_id FROM local_book WHERE slot=1", [], |r| {
            r.get(0)
        })?,
    )
}
fn state(c: &Connection, id: i64) -> Result<Value> {
    let books = c
        .prepare("SELECT id,username FROM users ORDER BY id")?
        .query_map([], |r| {
            Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let cur = books.iter().find(|v| v["id"] == id).ok_or("找不到足迹册")?;
    let (n,m):(i64,i64)=c.query_row("SELECT count(distinct f.id), count(p.id) FROM footprints f LEFT JOIN photos p ON p.footprint_id=f.id WHERE f.user_id=?",[id],|r|Ok((r.get(0)?,r.get(1)?)))?;
    Ok(json!({"books":books,"current":cur,"footprints":n,"photos":m}))
}
fn storage(c: &Connection, id: i64) -> Result<Value> {
    Ok(c.query_row("SELECT count(*),coalesce(sum(size_bytes+thumb_size_bytes),0) FROM photos p JOIN footprints f ON p.footprint_id=f.id WHERE f.user_id=?",[id],|r|Ok(json!({"photoCount":r.get::<_,i64>(0)?,"usedBytes":r.get::<_,i64>(1)?,"quotaBytes":0,"unlimited":true})))?)
}
fn s<'a>(r: &'a Row, key: &str) -> rusqlite::Result<&'a str> {
    Ok(r.get_ref(key)?.as_str()?)
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Footprint<'a> {
    id: i64,
    revision: i64,
    title: &'a str,
    address: &'a str,
    city: &'a str,
    province: &'a str,
    category: &'a str,
    notes: &'a str,
    visit_date: &'a str,
    in_route: bool,
    route_mode: &'a str,
    lat: f64,
    lng: f64,
    created_at: &'a str,
    updated_at: &'a str,
    photos: Vec<Value>,
    photo_count: usize,
    partial: bool,
}

// 在 SQLite 行有效期内直接编码文本，避免为每个字段分配并排序 JSON 键。
fn visit(
    c: &Connection,
    book: i64,
    one: Option<i64>,
    compact: bool,
    mut emit: impl FnMut(Footprint<'_>) -> Result<()>,
) -> Result<()> {
    let mut photos: HashMap<i64, Vec<Value>> = HashMap::new();
    let mut counts: HashMap<i64, usize> = HashMap::new();
    let condition = if one.is_some() {
        "f.id=?2"
    } else {
        "?2 IS NULL"
    };
    let mut q=c.prepare(&format!("SELECT p.* FROM photos p JOIN footprints f ON f.id=p.footprint_id WHERE f.user_id=?1 AND {condition} ORDER BY p.footprint_id,p.sort_order,p.id"))?;
    let mut rows = q.query(params![book, one])?;
    while let Some(r) = rows.next()? {
        let id: i64 = r.get("footprint_id")?;
        let count = counts.entry(id).or_default();
        *count += 1;
        if compact && *count > 1 {
            continue;
        }
        let file = s(r, "filename")?;
        let thumb = s(r, "thumb_filename")?;
        let url = |f: &str| format!("http://manji.localhost/api/photos/{book}/{f}");
        photos.entry(r.get("footprint_id")?).or_default().push(json!({"id":r.get::<_,i64>("id")?,"name":s(r,"original_name")?,"url":url(file),"thumbUrl":url(if thumb.is_empty(){file}else{thumb})}));
    }

    let note_sql = if compact {
        "substr(notes,1,48),length(notes)>48"
    } else {
        "notes,0"
    };
    let mut q = c.prepare(&format!(
        "SELECT id, revision, title, address, city, province, category,
        visit_date, in_route, route_mode, lat, lng, created_at, updated_at, {note_sql}
        FROM footprints f WHERE user_id=?1 AND {condition} ORDER BY visit_date DESC,id DESC"
    ))?;
    let mut rows = q.query(params![book, one])?;
    while let Some(r) = rows.next()? {
        let id = r.get(0)?;
        let photo_count = counts.remove(&id).unwrap_or_default();
        emit(Footprint {
            photo_count,
            partial: compact && (photo_count > 1 || r.get::<_, bool>(15)?),
            id,
            revision: r.get(1)?,
            title: r.get_ref(2)?.as_str().map_err(|_| "足迹文本格式错误")?,
            address: r.get_ref(3)?.as_str().map_err(|_| "足迹文本格式错误")?,
            city: r.get_ref(4)?.as_str().map_err(|_| "足迹文本格式错误")?,
            province: r.get_ref(5)?.as_str().map_err(|_| "足迹文本格式错误")?,
            category: r.get_ref(6)?.as_str().map_err(|_| "足迹文本格式错误")?,
            notes: r.get_ref(14)?.as_str().map_err(|_| "足迹文本格式错误")?,
            visit_date: r.get_ref(7)?.as_str().map_err(|_| "足迹文本格式错误")?,
            in_route: r.get(8)?,
            route_mode: r.get_ref(9)?.as_str().map_err(|_| "足迹文本格式错误")?,
            lat: r.get(10)?,
            lng: r.get(11)?,
            created_at: r.get_ref(12)?.as_str().map_err(|_| "足迹文本格式错误")?,
            updated_at: r.get_ref(13)?.as_str().map_err(|_| "足迹文本格式错误")?,
            photos: photos.remove(&id).unwrap_or_default(),
        })?;
    }
    Ok(())
}
fn list(c: &Connection, book: i64, one: Option<i64>) -> Result<Vec<Value>> {
    let mut records = Vec::new();
    visit(c, book, one, one.is_none(), |row| {
        records.push(serde_json::to_value(row).map_err(|_| "足迹序列化失败")?);
        Ok(())
    })?;
    Ok(records)
}

pub fn snapshot(c: &mut Connection, book: i64) -> Result<Vec<u8>> {
    let tx = c.transaction()?;
    if current(&tx)? != book {
        return Err(conflict("足迹册已切换，请刷新后重试"));
    }
    let bytes = encode_book(&tx, book, &state(&tx, book)?)?;
    tx.commit()?;
    Ok(bytes)
}

fn encode_book(tx: &Connection, book: i64, state: &Value) -> Result<Vec<u8>> {
    use serde::ser::{SerializeSeq, Serializer};
    let count = state["footprints"].as_u64().unwrap_or_default() as usize;
    let mut bytes = Vec::with_capacity(count.saturating_mul(300).min(8 << 20) + 1024);
    bytes.extend_from_slice(br#"{"bookState":"#);
    serde_json::to_writer(&mut bytes, &state).map_err(|_| "足迹册序列化失败")?;
    bytes.extend_from_slice(br#","footprints":"#);
    let mut writer = serde_json::Serializer::new(&mut bytes);
    let mut seq = writer.serialize_seq(None).map_err(|_| "足迹序列化失败")?;
    visit(tx, book, None, true, |fp| {
        seq.serialize_element(&fp)
            .map_err(|_| Fail::from("足迹序列化失败"))
    })?;
    seq.end().map_err(|_| "足迹序列化失败")?;
    bytes.push(b'}');
    Ok(bytes)
}

fn get(c: &Connection, book: i64, id: i64) -> Result<Value> {
    list(c, book, Some(id))?
        .pop()
        .ok_or_else(|| "足迹不存在".into())
}
fn text(v: &Value, k: &str, n: usize) -> String {
    v[k].as_str().unwrap_or("").trim().chars().take(n).collect()
}
fn edit(c: &Connection, book: i64, id: Option<i64>, v: &Value, files: &mut Files) -> Result<Value> {
    let title = text(v, "title", 80);
    let date = text(v, "visitDate", 11);
    let now = now();
    let coord = |key: &str, bound: f64| {
        v[key]
            .as_f64()
            .or_else(|| text(v, key, 32).parse::<f64>().ok())
            .filter(|x| x.abs() <= bound)
            .ok_or("坐标无效")
    };
    let (lat, lng) = (coord("lat", 90.)?, coord("lng", 180.)?);
    if title.is_empty() || chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").is_err() {
        return Err("名称或日期无效".into());
    }
    let route = !matches!(v["inRoute"].as_str(), Some("false" | "0"));
    let args = params![
        title,
        text(v, "address", 200),
        text(v, "city", 40),
        text(v, "province", 40),
        lat,
        lng,
        text(v, "category", 24),
        date,
        text(v, "notes", 5000),
        route,
        now,
        book,
        id
    ];
    let id = if let Some(n) = id {
        let old = get(c, book, n)?;
        if text(v, "revision", 20).parse::<i64>().ok() != old["revision"].as_i64() {
            return Err(Fail(
                json!({"status":409,"error":"足迹已更新，请核对后重试","latest":old}),
            ));
        }
        c.execute("UPDATE footprints SET title=?1,address=?2,city=?3,province=?4,lat=?5,lng=?6,category=?7,visit_date=?8,notes=?9,in_route=?10,updated_at=?11,revision=revision+1 WHERE user_id=?12 AND id=?13",args)?;
        let remove: Vec<i64> = serde_json::from_str(v["removePhotoIds"].as_str().unwrap_or("[]"))
            .map_err(|_| "照片编号无效")?;
        for pid in remove {
            files.retire(c, book, Some(n), Some(pid))?;
            c.execute(
                "DELETE FROM photos WHERE footprint_id=? AND id=?",
                params![n, pid],
            )?;
        }
        n
    } else {
        c.execute("INSERT INTO footprints(title,address,city,province,lat,lng,category,visit_date,notes,in_route,updated_at,user_id,id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?11)",args)?;
        c.last_insert_rowid()
    };
    files.save(c, id, v)?;
    Ok(get(c, book, id)?)
}
fn atlas(c: &Connection, book: i64, method: &str, v: &Value) -> Result<Value> {
    let old: Option<(String, i64)> = c
        .query_row(
            "SELECT marks,revision FROM book_atlases WHERE book_id=?",
            [book],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let rev = old.as_ref().map_or(0, |a| a.1);
    if method == "GET" {
        return Ok(
            json!({"marks":old.map(|a|serde_json::from_str::<Value>(&a.0)).transpose().map_err(|_|"图志数据损坏")?,"revision":rev}),
        );
    }
    if v["revision"] != rev {
        return Err(conflict("图志已更新，请重新载入"));
    }
    for (k, l) in v["marks"].as_object().ok_or("图志数据无效")? {
        if !matches!(l.as_u64(), Some(1..=5))
            || !matches!(
                k.strip_suffix("0000").and_then(|s| s.parse::<u8>().ok()),
                Some(11..=15 | 21..=23 | 31..=37 | 41..=46 | 50..=54 | 61..=65 | 71 | 81 | 82)
            )
        {
            return Err("图志标记无效".into());
        }
    }
    c.execute(
        "INSERT OR REPLACE INTO book_atlases VALUES(?,?,?)",
        params![book, v["marks"].to_string(), rev + 1],
    )?;
    Ok(json!({"revision":rev+1}))
}
pub fn run(
    app: &State,
    path: &str,
    method: &str,
    expected: Option<i64>,
    v: &Value,
) -> Result<tauri::ipc::Response> {
    let mut db = app.db.lock().unwrap();
    let c = db.transaction()?;
    let mut files = Files::new(app);
    let mut book = current(&c)?;
    if expected.is_some_and(|id| id != book) {
        return Err(conflict("足迹册已切换，请刷新后重试"));
    }
    let parts: Vec<_> = path.split('/').skip(2).collect();
    let number = |n: &str| n.parse::<i64>().map_err(|_| "编号无效");
    let out = match (method, parts.as_slice()) {
        ("GET", ["config"]) => {
            let mut cfg = network::info(app);
            cfg["localBooks"] = state(&c, book)?;
            cfg
        }
        ("GET", ["account", "storage"]) => storage(&c, book)?,
        ("GET" | "PUT", ["atlas"]) if expected == Some(book) => atlas(&c, book, method, v)?,
        ("GET", ["footprints", n]) => json!({"footprint":get(&c,book,number(n)?)?}),
        ("POST", ["footprints"]) if v["batch"].is_string() => {
            let entries: Vec<Value> =
                serde_json::from_str(v["batch"].as_str().unwrap()).map_err(|_| "导入信息无效")?;
            let photos = v["photos"].as_array().ok_or("缺少照片")?;
            let thumbs = v["thumbs"].as_array();
            if entries.is_empty()
                || entries.len() > 10
                || photos.len() > 10
                || thumbs.is_some_and(|t| t.len() != photos.len())
            {
                return Err("照片数量不匹配".into());
            }
            let mut saved = vec![];
            let mut offset = 0;
            for entry in entries {
                let count = entry["count"]
                    .as_u64()
                    .filter(|n| (1..=10).contains(n))
                    .ok_or("照片数无效")? as usize;
                let end = offset + count;
                if end > photos.len() || !entry["fields"].is_object() {
                    return Err("导入信息无效".into());
                }
                let mut data = entry["fields"].clone();
                data["photos"] = json!(photos[offset..end]);
                data["thumbs"] = thumbs.map_or(Value::Null, |t| json!(t[offset..end]));
                saved.push(edit(&c, book, None, &data, &mut files)?);
                offset = end;
            }
            if offset != photos.len() {
                return Err("照片数量不匹配".into());
            }
            json!({"footprints":saved,"storage":storage(&c,book)?})
        }
        ("POST", ["footprints"]) => {
            json!({"footprint":edit(&c,book,None,v,&mut files)?,"storage":storage(&c,book)?})
        }
        ("PUT", ["footprints", n]) => {
            json!({"footprint":edit(&c,book,Some(number(n)?),v,&mut files)?,"storage":storage(&c,book)?})
        }
        ("DELETE", ["footprints", n]) => {
            let id = number(n)?;
            let rev: i64 = c
                .query_row(
                    "SELECT revision FROM footprints WHERE user_id=? AND id=?",
                    [book, id],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or("足迹不存在")?;
            if v["revision"] != rev {
                return Err(conflict("这条足迹已更新，请核对后再删除"));
            }
            files.retire(&c, book, Some(id), None)?;
            if c.execute(
                "DELETE FROM footprints WHERE user_id=? AND id=?",
                [book, id],
            )? != 1
            {
                return Err("足迹不存在".into());
            }
            json!({"ok":true,"storage":storage(&c,book)?})
        }
        ("PATCH", ["footprints", n, "route"]) => {
            let id = number(n)?;
            if c.execute("UPDATE footprints SET in_route=?,updated_at=?,revision=revision+1 WHERE user_id=? AND id=? AND revision=?",params![v["inRoute"].as_bool().ok_or("请选择路线")?,now(),book,id,v["revision"].as_i64()])?!=1{return Err(conflict("足迹已更新"))}
            json!({"footprint":get(&c,book,id)?})
        }
        ("PUT", ["route"]) => {
            let t = now();
            let changes = v["changes"].as_array().ok_or("路线无效")?;
            for x in changes {
                let mode = x["routeMode"]
                    .as_str()
                    .filter(|m| matches!(*m, "auto" | "plane" | "train" | "drive" | "ferry"))
                    .ok_or("交通方式无效")?;
                if c.execute("UPDATE footprints SET in_route=?,route_mode=?,updated_at=?,revision=revision+1 WHERE user_id=? AND id=? AND revision=?",params![x["inRoute"].as_bool().ok_or("路线无效")?,mode,t,book,x["id"].as_i64(),x["revision"].as_i64()])?!=1{return Err(conflict("路线已更新，请重新载入"))}
            }
            json!({"ok":true,"updatedAt":t,"changed":changes.len()})
        }
        ("POST", ["local", "book"])
        | ("POST", ["local", "books"])
        | ("PATCH" | "DELETE", ["local", "books", _])
        | ("GET", ["footprints"]) => {
            if parts.len() == 3 && number(parts[2])? != book {
                return Err(conflict("足迹册已切换"));
            }
            match method {
                "GET" => {}
                "DELETE" => {
                    let st = state(&c, book)?;
                    let books = st["books"].as_array().unwrap();
                    if books.len() < 2 {
                        return Err(conflict("至少保留一本足迹册"));
                    }
                    if v["name"] != st["current"]["name"]
                        || v["photos"] != st["photos"]
                        || v["footprints"] != st["footprints"]
                    {
                        return Err(conflict("名称或记录数量已变化，请刷新后确认"));
                    }
                    let token:String = c.query_row("SELECT COALESCE(MAX(id),0)||':'||COALESCE(SUM(revision),0) FROM footprints WHERE user_id=?", [book], |r| r.get(0))?;
                    if v["version"] != token {
                        return Err(conflict("册内足迹已变化，请刷新后确认"));
                    }
                    let i = books.iter().position(|b| b["id"] == book).unwrap();
                    files.retire(&c, book, None, None)?;
                    c.execute("DELETE FROM users WHERE id=?", [book])?;
                    book = books[if i + 1 < books.len() { i + 1 } else { i - 1 }]["id"]
                        .as_i64()
                        .unwrap()
                }
                "POST" if parts[1] == "book" => book = v["id"].as_i64().ok_or("足迹册无效")?,
                _ => {
                    let name = text(v, "name", 33);
                    if name.is_empty()
                        || name.chars().count() > 32
                        || name.chars().any(char::is_control)
                    {
                        return Err("请输入 1–32 个字符的足迹册名称".into());
                    }
                    if c.prepare("SELECT 1 FROM users WHERE username=?")?
                        .exists([&name])?
                    {
                        return Err(conflict("已有同名足迹册，请换个名称"));
                    }
                    if method == "PATCH" {
                        c.execute(
                            "UPDATE users SET username=? WHERE id=?",
                            params![name, book],
                        )?;
                    } else {
                        c.execute(
                            "INSERT INTO users(username,password_hash,created_at) VALUES(?,'',?)",
                            params![name, now()],
                        )?;
                        book = c.last_insert_rowid();
                    }
                }
            }
            let st = state(&c, book)?;
            if method != "GET" {
                c.execute("UPDATE local_book SET book_id=? WHERE slot=1", [book])?;
            }
            if method == "PATCH" {
                st
            } else {
                // 先生成切册快照再提交。序列化失败时切册和文件变更一起回滚。
                let bytes = encode_book(&c, book, &st)?;
                c.commit()?;
                files.committed = true;
                return Ok(tauri::ipc::Response::new(bytes));
            }
        }
        _ => return Err("未知本地请求".into()),
    };
    c.commit()?;
    files.committed = true;
    Ok(tauri::ipc::Response::new(out.to_string()))
}

#[test]
fn snapshot_matches_book_and_rejects_stale_requests() -> Result<()> {
    let mut c = open(Path::new(":memory:"))?;
    let book = current(&c)?;
    let empty: Value = serde_json::from_slice(&snapshot(&mut c, book)?).unwrap();
    assert_eq!(empty["footprints"], json!([]));
    c.execute(
        "INSERT INTO footprints(user_id,title,lat,lng,notes,visit_date,created_at,updated_at)
                  VALUES (?1,?2,31.23,121.48,?3,'2026-05-03','created','updated')",
        params![book, "测试\"地点\"", "笔记\n第二行"],
    )?;
    c.execute(
        "INSERT INTO photos(footprint_id,filename,thumb_filename,created_at)
                  VALUES (last_insert_rowid(),'original.jpg','thumb.jpg','created')",
        [],
    )?;
    let got: Value = serde_json::from_slice(&snapshot(&mut c, book)?).unwrap();
    assert_eq!(got["bookState"], state(&c, book)?);
    assert_eq!(got["footprints"], Value::Array(list(&c, book, None)?));
    assert_eq!(got["footprints"][0]["notes"], "笔记\n第二行");
    assert_eq!(got["footprints"][0]["visitDate"], "2026-05-03");
    assert_eq!(got["footprints"][0]["photos"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot(&mut c, book + 1).unwrap_err().0["status"], 409);
    Ok(())
}
