//! Tiled 지도 읽기. 타일 층을 아바타 아래/위 두 장의 그림으로 굽고,
//! 충돌 격자와 자리(spots)를 뽑는다.
//!
//! 지도 크기나 타일셋 수를 가정하지 않는다. 사용자가 Tiled 로 만든 다른 지도로
//! 바꿔 끼울 수 있어야 한다.

use std::{collections::HashMap, path::Path};

use anyhow::{Context as _, bail, ensure};
use image::{Rgba, RgbaImage, imageops};
use tiled::{Layer, LayerType, PropertyValue, TileLayer};

use super::{
    Dir,
    path::{Cell, Grid},
};

/// 그리지 않고 충돌만 적는 층 이름.
const COLLISION_LAYER: &str = "collision";
/// 이 말로 시작하는 층은 아바타 위에 그린다.
const ABOVE_PREFIX: &str = "above";
/// 자리를 적어 둔 객체 층 이름.
const SPOTS_LAYER: &str = "spots";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SpotKind {
    /// 일하는 자리.
    Desk,
    /// 쉴 때 서 있는 자리.
    Lounge,
    /// 꺼져 있을 때 자는 자리.
    Rest,
    /// 책장. 읽는 툴을 쓸 때 간다. 모두가 같이 쓴다.
    Shelf,
}

/// 지도 위의 자리 하나. 좌표는 지도 원본 픽셀.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spot {
    pub x: f32,
    pub y: f32,
    pub facing: Dir,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Spots {
    pub desk: Vec<Spot>,
    pub lounge: Vec<Spot>,
    pub rest: Vec<Spot>,
    pub shelf: Vec<Spot>,
}

impl Spots {
    pub fn of(&self, kind: SpotKind) -> &[Spot] {
        match kind {
            SpotKind::Desk => &self.desk,
            SpotKind::Lounge => &self.lounge,
            SpotKind::Rest => &self.rest,
            SpotKind::Shelf => &self.shelf,
        }
    }
}

/// `desk.2` 꼴의 객체 이름을 종류와 번호로 나눈다.
pub fn parse_spot_name(name: &str) -> Option<(SpotKind, u32)> {
    let (kind, number) = name.trim().split_once('.')?;
    let kind = match kind {
        "desk" => SpotKind::Desk,
        "lounge" => SpotKind::Lounge,
        "rest" => SpotKind::Rest,
        "shelf" => SpotKind::Shelf,
        _ => return None,
    };
    Some((kind, number.parse().ok()?))
}

#[derive(Debug)]
pub struct WorldMap {
    pub tile_w: u32,
    pub tile_h: u32,
    pub grid: Grid,
    pub spots: Spots,
    /// 아바타 아래에 깔리는 층을 모두 합친 그림(원본 크기).
    pub under: RgbaImage,
    /// 아바타 위를 덮는 층을 모두 합친 그림(원본 크기).
    pub above: RgbaImage,
}

impl WorldMap {
    /// 지도 전체의 원본 픽셀 크기.
    pub fn pixel_size(&self) -> (u32, u32) {
        (self.grid.cols() * self.tile_w, self.grid.rows() * self.tile_h)
    }

    /// 지도 좌표가 속한 칸. 지도 밖이면 가장 가까운 가장자리 칸.
    pub fn cell_at(&self, x: f32, y: f32) -> Cell {
        let clamp = |value: f32, size: u32, count: u32| {
            ((value / size as f32).floor().max(0.0) as u32).min(count.saturating_sub(1))
        };
        (clamp(x, self.tile_w, self.grid.cols()), clamp(y, self.tile_h, self.grid.rows()))
    }

    /// 칸 한가운데의 지도 좌표.
    pub fn cell_center(&self, cell: Cell) -> (f32, f32) {
        ((cell.0 as f32 + 0.5) * self.tile_w as f32, (cell.1 as f32 + 0.5) * self.tile_h as f32)
    }

    pub fn load(path: &Path) -> anyhow::Result<Self> {
        let map = tiled::Loader::new()
            .load_tmx_map(path)
            .with_context(|| format!("{} 을 읽지 못함", path.display()))?;
        ensure!(map.orientation == tiled::Orientation::Orthogonal, "직교(orthogonal) 지도만 그릴 수 있습니다");
        ensure!(!map.infinite(), "무한 지도는 쓸 수 없습니다. Tiled 에서 고정 크기로 바꿔 주세요");
        ensure!(map.width > 0 && map.height > 0 && map.tile_width > 0 && map.tile_height > 0, "지도 크기가 0 입니다");

        let art = map.tilesets().iter().map(|tileset| TilesetArt::load(tileset)).collect::<anyhow::Result<Vec<_>>>()?;
        let (width, height) = (map.width * map.tile_width, map.height * map.tile_height);
        let mut baker = Baker {
            tile_w: map.tile_width,
            tile_h: map.tile_height,
            art,
            under: RgbaImage::new(width, height),
            above: RgbaImage::new(width, height),
            grid: Grid::new(map.width, map.height),
            spots: Vec::new(),
        };
        for layer in map.layers() {
            baker.visit(layer, 1.0)?;
        }

        // 번호 순으로 줄 세운다. 구성원 i 는 i 번째 자리를 쓴다.
        baker.spots.sort_by_key(|(kind, number, _)| (*kind as u8, *number));
        let mut spots = Spots::default();
        for (kind, _, spot) in baker.spots {
            match kind {
                SpotKind::Desk => spots.desk.push(spot),
                SpotKind::Lounge => spots.lounge.push(spot),
                SpotKind::Rest => spots.rest.push(spot),
                SpotKind::Shelf => spots.shelf.push(spot),
            }
        }
        Ok(Self {
            tile_w: map.tile_width,
            tile_h: map.tile_height,
            grid: baker.grid,
            spots,
            under: baker.under,
            above: baker.above,
        })
    }
}

/// 타일셋 하나의 그림. 한 장짜리 시트이거나 타일마다 그림이 따로다.
struct TilesetArt {
    sheet: Option<RgbaImage>,
    singles: HashMap<u32, RgbaImage>,
}

impl TilesetArt {
    fn load(tileset: &tiled::Tileset) -> anyhow::Result<Self> {
        let sheet = tileset.image.as_ref().map(load_image).transpose()?;
        let mut singles = HashMap::new();
        if sheet.is_none() {
            for (id, tile) in tileset.tiles() {
                if let Some(image) = &tile.image {
                    singles.insert(id, load_image(image)?);
                }
            }
        }
        Ok(Self { sheet, singles })
    }

    /// 타일 한 장을 잘라 낸다.
    fn tile(&self, tileset: &tiled::Tileset, id: u32) -> Option<RgbaImage> {
        let Some(sheet) = &self.sheet else {
            return self.singles.get(&id).cloned();
        };
        // columns 가 비어 있는 옛 파일은 그림 너비에서 계산한다.
        let step_x = tileset.tile_width + tileset.spacing;
        let columns = if tileset.columns > 0 {
            tileset.columns
        } else {
            (sheet.width().saturating_sub(2 * tileset.margin) + tileset.spacing) / step_x.max(1)
        };
        if columns == 0 {
            return None;
        }
        let x = tileset.margin + (id % columns) * step_x;
        let y = tileset.margin + (id / columns) * (tileset.tile_height + tileset.spacing);
        (x + tileset.tile_width <= sheet.width() && y + tileset.tile_height <= sheet.height())
            .then(|| imageops::crop_imm(sheet, x, y, tileset.tile_width, tileset.tile_height).to_image())
    }
}

fn load_image(image: &tiled::Image) -> anyhow::Result<RgbaImage> {
    let mut pixels = image::open(&image.source)
        .with_context(|| format!("타일 그림 {} 을 읽지 못함", image.source.display()))?
        .into_rgba8();
    // 투명색으로 지정된 색은 비운다.
    if let Some(key) = image.transparent_colour {
        for pixel in pixels.pixels_mut() {
            if pixel.0[..3] == [key.red, key.green, key.blue] {
                pixel.0[3] = 0;
            }
        }
    }
    Ok(pixels)
}

struct Baker {
    tile_w: u32,
    tile_h: u32,
    art: Vec<TilesetArt>,
    under: RgbaImage,
    above: RgbaImage,
    grid: Grid,
    spots: Vec<(SpotKind, u32, Spot)>,
}

impl Baker {
    fn visit(&mut self, layer: Layer<'_>, parent_opacity: f32) -> anyhow::Result<()> {
        let opacity = parent_opacity * layer.opacity;
        match layer.layer_type() {
            LayerType::Tiles(tiles) => {
                if layer.name == COLLISION_LAYER {
                    self.mark_collision(&tiles);
                } else if layer.visible {
                    let above = layer.name.starts_with(ABOVE_PREFIX);
                    self.bake(&tiles, above, opacity, (layer.offset_x.round() as i64, layer.offset_y.round() as i64))?;
                }
            }
            LayerType::Objects(objects) => {
                if layer.name == SPOTS_LAYER {
                    for object in objects.objects() {
                        if let Some((kind, number)) = parse_spot_name(&object.name) {
                            let facing = match object.properties.get("facing") {
                                Some(PropertyValue::StringValue(text)) => Dir::parse(text).unwrap_or_default(),
                                _ => Dir::default(),
                            };
                            let spot = Spot { x: object.x + layer.offset_x, y: object.y + layer.offset_y, facing };
                            self.spots.push((kind, number, spot));
                        }
                    }
                }
            }
            LayerType::Group(group) => {
                if layer.visible {
                    for child in group.layers() {
                        self.visit(child, opacity)?;
                    }
                }
            }
            // 그림 층은 쓰지 않는다.
            LayerType::Image(_) => {}
        }
        Ok(())
    }

    fn mark_collision(&mut self, tiles: &TileLayer<'_>) {
        for row in 0..self.grid.rows() {
            for col in 0..self.grid.cols() {
                if tiles.get_tile(col as i32, row as i32).is_some() {
                    self.grid.block((col, row));
                }
            }
        }
    }

    fn bake(&mut self, tiles: &TileLayer<'_>, above: bool, opacity: f32, offset: (i64, i64)) -> anyhow::Result<()> {
        if matches!(tiles, TileLayer::Infinite(_)) {
            bail!("무한 타일 층은 쓸 수 없습니다");
        }
        let (cols, rows) = (self.grid.cols(), self.grid.rows());
        // 같은 타일을 여러 번 자르지 않도록 층 안에서 기억해 둔다.
        let mut cut: HashMap<(usize, u32, bool, bool, bool), Option<RgbaImage>> = HashMap::new();
        for row in 0..rows {
            for col in 0..cols {
                let Some(tile) = tiles.get_tile(col as i32, row as i32) else {
                    continue;
                };
                let tileset = tile.get_tileset();
                let key = (tile.tileset_index(), tile.id(), tile.flip_h, tile.flip_v, tile.flip_d);
                let art = &self.art;
                let picture = cut.entry(key).or_insert_with(|| {
                    let mut picture = art.get(key.0)?.tile(tileset, key.1)?;
                    // Tiled 순서: 대각선 뒤집기 먼저, 그다음 좌우, 상하.
                    if key.4 {
                        picture = imageops::flip_horizontal(&imageops::rotate90(&picture));
                    }
                    if key.2 {
                        picture = imageops::flip_horizontal(&picture);
                    }
                    if key.3 {
                        picture = imageops::flip_vertical(&picture);
                    }
                    Some(picture)
                });
                let Some(picture) = picture else {
                    continue;
                };
                // 칸보다 큰 타일은 칸의 왼쪽 아래에 맞춘다(Tiled 규칙).
                let x = (col * self.tile_w) as i64 + tileset.offset_x as i64 + offset.0;
                let y = ((row + 1) * self.tile_h) as i64 - picture.height() as i64 + tileset.offset_y as i64 + offset.1;
                let target = if above { &mut self.above } else { &mut self.under };
                blend(target, picture, x, y, opacity);
            }
        }
        Ok(())
    }
}

/// `source` 를 `target` 의 (x, y) 에 알파 합성한다. 밖으로 나간 부분은 버린다.
fn blend(target: &mut RgbaImage, source: &RgbaImage, x: i64, y: i64, opacity: f32) {
    let opacity = opacity.clamp(0.0, 1.0);
    for (sx, sy, pixel) in source.enumerate_pixels() {
        let (tx, ty) = (x + sx as i64, y + sy as i64);
        if tx < 0 || ty < 0 || tx >= target.width() as i64 || ty >= target.height() as i64 {
            continue;
        }
        let alpha = pixel.0[3] as f32 / 255.0 * opacity;
        if alpha <= 0.0 {
            continue;
        }
        let under = target.get_pixel_mut(tx as u32, ty as u32);
        let under_alpha = under.0[3] as f32 / 255.0;
        let out_alpha = alpha + under_alpha * (1.0 - alpha);
        let mix = |top: u8, bottom: u8| {
            ((top as f32 * alpha + bottom as f32 * under_alpha * (1.0 - alpha)) / out_alpha).round() as u8
        };
        *under = Rgba([
            mix(pixel.0[0], under.0[0]),
            mix(pixel.0[1], under.0[1]),
            mix(pixel.0[2], under.0[2]),
            (out_alpha * 255.0).round() as u8,
        ]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::assets;

    const RED: [u8; 4] = [200, 0, 0, 255];
    const BLUE: [u8; 4] = [0, 0, 200, 255];
    const CLEAR: [u8; 4] = [0, 0, 0, 0];

    const TSX: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<tileset version="1.10" tiledversion="1.11.0" name="tiles" tilewidth="2" tileheight="2" tilecount="3" columns="3">
 <image source="tiles.png" width="6" height="2"/>
</tileset>
"#;

    /// 3x2 칸 지도. 1 = 빨강, 2 = 파랑, 3 = 왼쪽 빨강 / 오른쪽 파랑.
    const TMX: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<map version="1.10" tiledversion="1.11.0" orientation="orthogonal" renderorder="right-down" width="3" height="2" tilewidth="2" tileheight="2" infinite="0" nextlayerid="6" nextobjectid="8">
 <tileset firstgid="1" source="tiles.tsx"/>
 <layer id="1" name="ground" width="3" height="2">
  <data encoding="csv">
1,1,1,
1,0,3
</data>
 </layer>
 <layer id="2" name="above-roof" width="3" height="2">
  <data encoding="csv">
0,0,2,
0,0,0
</data>
 </layer>
 <layer id="3" name="collision" width="3" height="2">
  <data encoding="csv">
0,0,0,
0,2,0
</data>
 </layer>
 <layer id="4" name="hidden" width="3" height="2" visible="0">
  <data encoding="csv">
2,2,2,
2,2,2
</data>
 </layer>
 <objectgroup id="5" name="spots">
  <object id="1" name="desk.1" x="5" y="1"><point/></object>
  <object id="2" name="desk.0" x="1" y="1">
   <properties><property name="facing" value="up"/></properties>
   <point/>
  </object>
  <object id="3" name="shelf.0" x="3" y="3"><point/></object>
  <object id="4" name="lounge.0" x="1" y="3">
   <properties><property name="facing" value="sideways"/></properties>
   <point/>
  </object>
  <object id="5" name="rest.x" x="0" y="0"><point/></object>
  <object id="6" name="decoration" x="0" y="0"><point/></object>
 </objectgroup>
</map>
"#;

    fn write_fixture(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("nh-map-test-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let tiles = RgbaImage::from_fn(6, 2, |x, _| Rgba(if x < 2 || x == 4 { RED } else { BLUE }));
        tiles.save(dir.join("tiles.png")).unwrap();
        std::fs::write(dir.join("tiles.tsx"), TSX).unwrap();
        std::fs::write(dir.join("home.tmx"), TMX).unwrap();
        dir
    }

    #[test]
    fn 자리_이름을_나눈다() {
        assert_eq!(parse_spot_name("desk.0"), Some((SpotKind::Desk, 0)));
        assert_eq!(parse_spot_name("shelf.12"), Some((SpotKind::Shelf, 12)));
        assert_eq!(parse_spot_name(" rest.3 "), Some((SpotKind::Rest, 3)));
        assert_eq!(parse_spot_name("lounge"), None);
        assert_eq!(parse_spot_name("lounge.a"), None);
        assert_eq!(parse_spot_name("sofa.1"), None);
    }

    #[test]
    fn 지도를_읽어_두_장으로_굽는다() {
        let dir = write_fixture("bake");
        let map = WorldMap::load(&dir.join("home.tmx")).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();

        assert_eq!(map.pixel_size(), (6, 4));
        assert_eq!((map.grid.cols(), map.grid.rows()), (3, 2));

        // 아래 그림: 바닥 층만. 빈 칸은 투명, 숨긴 층은 빠진다.
        assert_eq!(map.under.get_pixel(0, 0).0, RED);
        assert_eq!(map.under.get_pixel(5, 1).0, RED);
        assert_eq!(map.under.get_pixel(2, 2).0, CLEAR);
        assert_eq!(map.under.get_pixel(4, 3).0, RED);
        assert_eq!(map.under.get_pixel(5, 3).0, BLUE);
        // 위 그림: above 로 시작하는 층만.
        assert_eq!(map.above.get_pixel(4, 0).0, BLUE);
        assert_eq!(map.above.get_pixel(0, 0).0, CLEAR);
        assert_eq!(map.above.get_pixel(4, 3).0, CLEAR);

        // 충돌 층은 그리지 않고 격자에만 적는다.
        assert!(map.grid.is_blocked((1, 1)));
        assert!(!map.grid.is_blocked((0, 0)));
        assert_eq!(map.under.get_pixel(2, 2).0, CLEAR);

        // 자리는 번호 순. 방향이 없거나 이상하면 아래를 본다.
        assert_eq!(
            map.spots.desk,
            vec![Spot { x: 1.0, y: 1.0, facing: Dir::Up }, Spot { x: 5.0, y: 1.0, facing: Dir::Down }]
        );
        assert_eq!(map.spots.shelf, vec![Spot { x: 3.0, y: 3.0, facing: Dir::Down }]);
        assert_eq!(map.spots.lounge, vec![Spot { x: 1.0, y: 3.0, facing: Dir::Down }]);
        assert!(map.spots.rest.is_empty());

        assert_eq!(map.cell_at(5.0, 1.0), (2, 0));
        assert_eq!(map.cell_at(-3.0, 99.0), (0, 1));
        assert_eq!(map.cell_center((2, 1)), (5.0, 3.0));
    }

    #[test]
    fn 겹쳐_그릴_때_알파를_섞는다() {
        let mut target = RgbaImage::from_pixel(2, 1, Rgba([0, 0, 0, 255]));
        let source = RgbaImage::from_pixel(1, 1, Rgba([255, 255, 255, 255]));
        blend(&mut target, &source, 1, 0, 0.5);
        assert_eq!(target.get_pixel(0, 0).0, [0, 0, 0, 255]);
        assert_eq!(target.get_pixel(1, 0).0, [128, 128, 128, 255]);
        // 밖으로 나가도 죽지 않는다.
        blend(&mut target, &source, -5, 7, 1.0);
    }

    /// 저장소에 실제 에셋이 있으면 계약대로 읽히는지 본다. 없으면 건너뛴다.
    #[test]
    fn 실제_에셋이_있으면_읽힌다() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let Some(assets_dir) = assets::search_upward(manifest) else {
            eprintln!("에셋이 아직 없어 건너뜀");
            return;
        };
        let map = WorldMap::load(&assets::map_path(&assets_dir)).unwrap();
        for kind in [SpotKind::Desk, SpotKind::Lounge, SpotKind::Rest, SpotKind::Shelf] {
            assert!(!map.spots.of(kind).is_empty(), "{kind:?} 자리가 하나도 없다");
        }
        let (width, height) = map.pixel_size();
        assert_eq!(map.under.dimensions(), (width, height));
        // 모든 자리는 지도 안에 있고, 책상에서 다른 자리로 걸어갈 수 있어야 한다.
        let desk = map.spots.desk[0];
        for kind in [SpotKind::Desk, SpotKind::Lounge, SpotKind::Rest, SpotKind::Shelf] {
            for spot in map.spots.of(kind) {
                assert!(spot.x >= 0.0 && spot.y >= 0.0 && spot.x < width as f32 && spot.y < height as f32);
                let path = map.grid.find_path(map.cell_at(desk.x, desk.y), map.cell_at(spot.x, spot.y));
                assert!(path.is_some(), "{kind:?} 자리 ({}, {}) 로 가는 길이 없다", spot.x, spot.y);
            }
        }

        let mut library = crate::world::sheet::SheetLibrary::open(&assets::avatars_dir(&assets_dir)).unwrap();
        let (_, sheet) = library.sheet_for("no-such-member", 0).expect("기본 아바타가 있어야 한다");
        assert!(sheet.frame_w > 0);
    }
}
