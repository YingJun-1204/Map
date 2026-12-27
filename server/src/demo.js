// 公开示例仅来自仓库，独立于任何用户（包括开发种子账号）的真实数据。
export const places = [
  {
    title: '西湖断桥残雪', category: '自然', visitDate: '2026-04-05', photo: 'xihu',
    province: '浙江省', city: '杭州市', address: '浙江省杭州市西湖区北山街', lat: 30.2589, lng: 120.1497,
    notes: '清明小长假，沿着白堤一路走到断桥。柳树刚抽出嫩芽，湖面上还浮着一层薄雾，远处的保俶塔若隐若现。中午在楼外楼点了一份西湖醋鱼，酸甜口意外地合胃口。',
  },
  {
    title: '九寨沟五花海', category: '自然', visitDate: '2026-10-06', photo: null,
    province: '四川省', city: '阿坝藏族羌族自治州', address: '四川省阿坝藏族羌族自治州九寨沟县漳扎镇', lat: 33.1570, lng: 103.9180,
    notes: '秋天的五花海像被打翻的调色盘，湖水蓝得不真实。栈道上人很多，建议早上七点就进沟，先坐观光车到最里面再往外走。',
  },
  {
    title: '黄山光明顶', category: '自然', visitDate: '2025-10-03', photo: 'huangshan',
    province: '安徽省', city: '黄山市', address: '安徽省黄山市黄山区黄山风景区', lat: 30.1346, lng: 118.1665,
    notes: '凌晨四点摸黑爬到光明顶，冻得直跺脚。太阳跃出云海的那一瞬间，整座山都安静了。迎客松前人山人海，想拍空镜一定要赶早。',
  },
  {
    title: '外滩夜景', category: '城市', visitDate: '2025-08-16', photo: 'waitan',
    province: '上海市', city: '上海市', address: '上海市黄浦区中山东一路', lat: 31.2397, lng: 121.4900,
    notes: '蓝调时刻的外滩，对岸陆家嘴的灯一盏盏亮起来。江风很大，坐轮渡来回两趟，怎么都看不厌。',
  },
  {
    title: '宽窄巷子火锅', category: '美食', visitDate: '2025-05-01', photo: 'chengdu',
    province: '四川省', city: '成都市', address: '四川省成都市青羊区宽窄巷子', lat: 30.6634, lng: 104.0530,
    notes: '来成都的第一顿火锅！红油翻滚，串串按签子称重。辣到眼泪直流还停不下筷子，配一碗冰粉正好。',
  },
  {
    title: '故宫红墙', category: '人文', visitDate: '2025-01-18', photo: 'gugong',
    province: '北京市', city: '北京市', address: '北京市东城区景山前街 4 号', lat: 39.9163, lng: 116.3972,
    notes: '赶上了北京今冬第一场雪。红墙、黄瓦、白雪，随手一拍都是壁纸。记得提前一周在公众号预约门票，周一闭馆。',
  },
  {
    title: '西安城墙骑行', category: '人文', visitDate: '2024-10-04', photo: null,
    province: '陕西省', city: '西安市', address: '陕西省西安市碑林区南大街', lat: 34.2610, lng: 108.9420,
    notes: '在城墙上租了双人自行车绕了一整圈，13.7 公里。傍晚城楼亮灯之后特别好看，永宁门下的民谣歌手唱了首《西安人的歌》。',
  },
  {
    title: '洱海生态廊道', category: '自然', visitDate: '2024-08-10', photo: 'erhai',
    province: '云南省', city: '大理白族自治州', address: '云南省大理白族自治州大理市环海西路', lat: 25.7422, lng: 100.1890,
    notes: '租了一辆自行车，沿着洱海西岸的生态廊道骑了一下午。苍山十九峰就在右手边，云压得很低，风里都是水汽。',
  },
  {
    title: '鼓浪屿', category: '城市', visitDate: '2024-06-15', photo: null,
    province: '福建省', city: '厦门市', address: '福建省厦门市思明区鼓浪屿', lat: 24.4471, lng: 118.0670,
    notes: '老别墅、三角梅和钢琴声。拐进一条没有游客的小巷，听到有人在院子里练《致爱丽丝》。',
  },
  {
    title: '泰山日出', category: '自然', visitDate: '2023-09-09', photo: null,
    province: '山东省', city: '泰安市', address: '山东省泰安市泰山区红门路', lat: 36.2546, lng: 117.1012,
    notes: '红门徒步登顶，六个小时。十八盘最后一段几乎是手脚并用，但看到日出的那一刻觉得都值了。',
  },
  {
    title: '漓江竹筏', category: '自然', visitDate: '2023-07-22', photo: null,
    province: '广西壮族自治区', city: '桂林市', address: '广西壮族自治区桂林市阳朔县兴坪镇', lat: 24.7780, lng: 110.4960,
    notes: '兴坪到九马画山，二十元人民币背景图打卡成功。船夫说雨天才是漓江最好看的时候，留个下次再来的理由。',
  },
];

export const demoFootprints = places.map(({ photo, ...place }, index) => ({
  ...place,
  id: index + 1,
  inRoute: true,
  routeMode: 'auto',
  photos: photo ? [{
    id: index + 1,
    name: `${photo}.jpg`,
    url: `/api/demo/photos/${photo}.jpg?v=2`,
    thumbUrl: `/api/demo/photos/thumbs/${photo}.jpg?v=2`,
  }] : [],
}));
