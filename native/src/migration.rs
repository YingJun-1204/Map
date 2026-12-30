//! Only the first launch of the production app imports the Electron library.
//! Stage beside the destination so a failed copy never becomes the active library.
use crate::{db, fs, json, media, read, write, Path, Result};
use rusqlite::{Connection, OpenFlags};

fn snapshot(from: &Path, to: &Path) -> Result<(Connection, i64)> {
    let source = Connection::open_with_flags(from, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let version = data_version(&source)?;
    source.execute("VACUUM INTO ?1", [to.to_str().ok_or("路径无效")?])?;
    let check = Connection::open_with_flags(to, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if check.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok" {
        return Err("数据库完整性检查失败".into());
    }
    Ok((source, version))
}

fn data_version(db: &Connection) -> Result<i64> {
    Ok(db.query_row("PRAGMA data_version", [], |r| r.get(0))?)
}

fn stage(old: &Path, tmp: &Path) -> Result<()> {
    fs::create_dir(tmp.join("data"))?;
    fs::create_dir(tmp.join("uploads"))?;
    let path = tmp.join("data/travel.db");
    let (source, version) = snapshot(&old.join("data/travel.db"), &path)?;
    let c = Connection::open(&path)?;
    // Older local databases predate optional route and thumbnail columns.
    for (table, col, def) in [
        ("footprints", "revision", "INTEGER NOT NULL DEFAULT 1"),
        ("footprints", "in_route", "INTEGER NOT NULL DEFAULT 1"),
        ("footprints", "route_mode", "TEXT NOT NULL DEFAULT 'auto'"),
        ("photos", "thumb_filename", "TEXT NOT NULL DEFAULT ''"),
        ("photos", "size_bytes", "INTEGER NOT NULL DEFAULT 0"),
        ("photos", "thumb_size_bytes", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        if !c
            .prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name=?2")?
            .exists([table, col])?
        {
            c.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {def}"))?;
        }
    }
    if c.prepare("PRAGMA foreign_key_check")?.exists([])? {
        return Err("旧库关联检查失败".into());
    }
    let mut files = c.prepare("SELECT filename FROM photos UNION SELECT thumb_filename FROM photos WHERE thumb_filename <> ''")?;
    for row in files.query_map([], |r| r.get::<_, String>(0))? {
        let name = row?;
        if !media::valid(&name) {
            return Err("照片文件名异常".into());
        }
        let src = old.join("uploads").join(&name);
        let meta = fs::symlink_metadata(&src).map_err(|_| "旧版照片缺失，请先恢复原文件")?;
        if !meta.is_file() || fs::copy(src, tmp.join("uploads").join(name))? != meta.len() {
            return Err("照片复制不完整".into());
        }
    }
    drop(files);
    drop(c);
    drop(db::open(&path)?);
    let settings = "data/settings.json";
    if old.join(settings).try_exists()? {
        fs::copy(old.join(settings), tmp.join(settings))?;
    }
    let p = read(&old.join("preferences.json"));
    write(
        &tmp.join("preview.json"),
        &json!({"close":p["closeAction"],"notice":p["keyNoticeShown"]}),
    )?;
    // A corrupt disposable cache must not prevent importing the user's records.
    let cache = "tile-cache.sqlite";
    if old.join(cache).is_file() && snapshot(&old.join(cache), &tmp.join(cache)).is_err() {
        let _ = fs::remove_file(tmp.join(cache));
    }
    if data_version(&source)? != version {
        return Err("迁移时旧库有改动，请先退出旧版".into());
    }
    Ok(())
}

pub fn import(old: &Path, dest: &Path) -> Result<()> {
    if dest.try_exists()? || !old.join("data/travel.db").try_exists()? {
        return Ok(());
    }
    let parent = dest.parent().ok_or("路径无效")?;
    fs::create_dir_all(parent)?;
    let tmp = parent.join(format!(".import-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&tmp)?;
    let result = stage(old, &tmp).and_then(|_| Ok(fs::rename(&tmp, dest)?));
    if result.is_err() {
        // Only ever remove this launch's newly created staging directory.
        let _ = fs::remove_dir_all(tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_rollback_and_retry() {
        let tmp = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let old = tmp.join("legacy");
        let dest = tmp.join("new/library");
        fs::create_dir_all(old.join("data")).unwrap();
        fs::create_dir(old.join("uploads")).unwrap();
        let db = db::open(&old.join("data/travel.db")).unwrap();
        db.execute_batch("INSERT INTO users(username,password_hash,created_at) VALUES('旧册','','');
        UPDATE local_book SET book_id=2;
        INSERT INTO book_atlases VALUES(2,'{}',3);
        INSERT INTO footprints(user_id,title,lat,lng,created_at,updated_at) VALUES(2,'西湖',30,120,'','');
        INSERT INTO photos(footprint_id,filename,thumb_filename,created_at) VALUES(1,'one.jpg','thumb.jpg','');").unwrap();
        fs::write(old.join("uploads/one.jpg"), b"original").unwrap();
        assert!(import(&old, &dest).is_err());
        assert!(!dest.exists());
        fs::write(old.join("uploads/thumb.jpg"), b"thumb").unwrap();
        import(&old, &dest).unwrap();
        let copy = db::open(&dest.join("data/travel.db")).unwrap();
        assert_eq!(db::current(&copy).unwrap(), 2);
        assert_eq!(
            copy.query_row("SELECT revision FROM book_atlases", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(fs::read(dest.join("uploads/thumb.jpg")).unwrap(), b"thumb");
        copy.execute("DELETE FROM footprints", []).unwrap();
        import(&old, &dest).unwrap();
        assert!(!copy
            .prepare("SELECT 1 FROM footprints")
            .unwrap()
            .exists([])
            .unwrap());
        assert!(db
            .prepare("SELECT 1 FROM photos")
            .unwrap()
            .exists([])
            .unwrap());
        assert_eq!(fs::read(old.join("uploads/one.jpg")).unwrap(), b"original");
        drop((db, copy));
        fs::remove_dir_all(tmp).unwrap();
    }
}
