// 保留 routes.js 的地球平均半径与弧度计算顺序。
#[no_mangle]
pub extern "C" fn distance(a: f64, b: f64, c: f64, d: f64) -> f64 {
    let rad = |x: f64| x * std::f64::consts::PI / 180.;
    let (x, y) = (rad(a), rad(c));
    let h =
        ((y - x) / 2.).sin().powi(2) + x.cos() * y.cos() * ((rad(d) - rad(b)) / 2.).sin().powi(2);
    2. * 6371.0088 * h.sqrt().min(1.).asin()
}
#[cfg(test)]
#[test]
fn known_distances() {
    assert_eq!(distance(0., 0., 0., 0.), 0.);
    assert!((distance(0., 179., 0., -179.) - 222.390160467).abs() < 1e-8);
}
